-- Weekly menu service windows; null = no restriction, empty arrays forbidden.
-- Each entry {day:0..6 Monday..Sunday,start:'HH:mm',end:'HH:mm'}.
ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS availability_windows jsonb DEFAULT NULL;
COMMENT ON COLUMN public.menu_items.availability_windows IS
  'Null: available anytime subject to manual, archived and inventory rules. Nonempty weekly window list in restaurant timezone.';

CREATE OR REPLACE FUNCTION public.menu_schedule_is_valid(p_schedule jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE
  item jsonb;
  d integer;
  start_min integer;
  end_min integer;
  weekly_start integer;
  weekly_end integer;
  segment record;
  previous_end integer;
  segments integer[][] := ARRAY[]::integer[][];
BEGIN
  IF p_schedule IS NULL OR p_schedule = 'null'::jsonb THEN RETURN true; END IF;
  IF jsonb_typeof(p_schedule) <> 'array' OR jsonb_array_length(p_schedule) NOT BETWEEN 1 AND 56 THEN RETURN false; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_schedule) LOOP
    IF jsonb_typeof(item) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 3
       OR NOT (item ? 'day' AND item ? 'start' AND item ? 'end')
       OR jsonb_typeof(item->'day') <> 'number'
       OR jsonb_typeof(item->'start') <> 'string'
       OR jsonb_typeof(item->'end') <> 'string'
       OR NOT (item->>'day' ~ '^[0-6]$')
       OR NOT (item->>'start' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
       OR NOT (item->>'end' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN
      RETURN false;
    END IF;
    d := (item->>'day')::integer;
    start_min := split_part(item->>'start', ':', 1)::integer*60 + split_part(item->>'start', ':', 2)::integer;
    end_min := split_part(item->>'end', ':', 1)::integer*60 + split_part(item->>'end', ':', 2)::integer;
    IF start_min = end_min THEN RETURN false; END IF;
    weekly_start := d*1440 + start_min;
    weekly_end := d*1440 + end_min + CASE WHEN end_min < start_min THEN 1440 ELSE 0 END;
    segments := array_append(segments, ARRAY[weekly_start-10080, weekly_end-10080]);
    segments := array_append(segments, ARRAY[weekly_start, weekly_end]);
    segments := array_append(segments, ARRAY[weekly_start+10080, weekly_end+10080]);
  END LOOP;
  previous_end := NULL;
  FOR segment IN
    SELECT a[1] AS first_minute, a[2] AS last_minute FROM unnest(segments) AS a ORDER BY a[1]
  LOOP
    IF previous_end IS NOT NULL AND segment.first_minute < previous_end THEN RETURN false; END IF;
    previous_end := segment.last_minute;
  END LOOP;
  RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END;
$$;

ALTER TABLE public.menu_items ADD CONSTRAINT menu_items_availability_windows_valid
  CHECK (public.menu_schedule_is_valid(availability_windows));

-- Timezone is deliberately taken from the owning restaurant. PostgreSQL AT TIME ZONE
-- resolves DST and midnight on the *actual* transaction instant, never the client clock.
CREATE OR REPLACE FUNCTION public.menu_item_in_service_window(
  p_schedule jsonb, p_timezone text, p_at timestamptz DEFAULT clock_timestamp()
) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=public AS $$
DECLARE
  local_time timestamp;
  weekday integer;
  minute_of_day integer;
  item jsonb;
  start_min integer;
  end_min integer;
  start_day integer;
BEGIN
  IF p_schedule IS NULL OR p_schedule = 'null'::jsonb THEN RETURN true; END IF;
  IF NOT public.menu_schedule_is_valid(p_schedule) THEN RETURN false; END IF;
  local_time := p_at AT TIME ZONE p_timezone;
  weekday := EXTRACT(isodow FROM local_time)::integer - 1;
  minute_of_day := EXTRACT(hour FROM local_time)::integer*60 + EXTRACT(minute FROM local_time)::integer;
  FOR item IN SELECT value FROM jsonb_array_elements(p_schedule) LOOP
    start_day := (item->>'day')::integer;
    start_min := split_part(item->>'start', ':', 1)::integer*60 + split_part(item->>'start', ':', 2)::integer;
    end_min := split_part(item->>'end', ':', 1)::integer*60 + split_part(item->>'end', ':', 2)::integer;
    IF end_min > start_min THEN
      IF weekday = start_day AND minute_of_day >= start_min AND minute_of_day < end_min THEN RETURN true; END IF;
    ELSE
      IF (weekday = start_day AND minute_of_day >= start_min)
        OR (weekday = (start_day+1)%7 AND minute_of_day < end_min) THEN RETURN true; END IF;
    END IF;
  END LOOP;
  RETURN false;
EXCEPTION WHEN invalid_parameter_value THEN RETURN false;
END;
$$;

-- Run at order insertion time inside the same transaction as stock and payments.
-- Lock menu rows until commit: concurrent staff edits cannot slip between validation
-- and checkout, and all rejected orders roll back without creating a partial order.
CREATE OR REPLACE FUNCTION public.assert_menu_items_orderable(
  p_restaurant_id uuid, p_items jsonb
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=public AS $$
DECLARE
  item jsonb;
  dish record;
  restaurant_timezone text;
BEGIN
  SELECT timezone INTO restaurant_timezone FROM public.restaurants WHERE id = p_restaurant_id;
  IF restaurant_timezone IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Restaurant timezone is unavailable.' USING ERRCODE='P0001';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    SELECT id, name, is_archived, is_available, availability_windows INTO dish
      FROM public.menu_items WHERE id = (item->>'menuItemId')::uuid
        AND restaurant_id = p_restaurant_id FOR SHARE;
    IF NOT FOUND OR dish.is_archived OR NOT dish.is_available THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:One or more menu items are currently unavailable.' USING ERRCODE='P0001';
    END IF;
    IF NOT public.menu_item_in_service_window(dish.availability_windows, restaurant_timezone) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:One or more menu items are outside their scheduled serving hours.' USING ERRCODE='P0001';
    END IF;
  END LOOP;
END;
$$;

-- Existing rpc_place_customer_order uses public.orders insert, so enforce for all
-- callers with a BEFORE INSERT guard on order_items (not only the Next.js route).
-- On violation the entire transaction and all prior inserts are rolled back.
CREATE OR REPLACE FUNCTION public.enforce_order_item_service_window()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  dish record;
BEGIN
  SELECT m.is_archived, m.is_available, m.availability_windows, r.timezone
  INTO dish FROM public.menu_items m
  JOIN public.restaurants r ON r.id=m.restaurant_id
  WHERE m.id=NEW.menu_item_id AND m.restaurant_id=NEW.restaurant_id FOR SHARE OF m;
  IF NOT FOUND OR dish.is_archived OR NOT dish.is_available THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Menu item is unavailable.' USING ERRCODE='P0001';
  END IF;
  IF NOT public.menu_item_in_service_window(dish.availability_windows, dish.timezone, clock_timestamp()) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Menu item is outside its scheduled serving hours.' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS check_order_item_service_window ON public.order_items;
CREATE TRIGGER check_order_item_service_window
  BEFORE INSERT ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.enforce_order_item_service_window();
