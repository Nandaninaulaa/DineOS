-- Single-table bookings and walk-ins. Contact details are staff-only.
CREATE TABLE public.floor_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('RESERVATION', 'WAITLIST')),
  status text NOT NULL CHECK (status IN ('WAITING', 'PENDING', 'CONFIRMED', 'CANCELLED', 'SEATED', 'NO_SHOW')),
  guest_name text NOT NULL CHECK (char_length(guest_name) BETWEEN 1 AND 120),
  contact text CHECK (char_length(contact) <= 200),
  notes text CHECK (char_length(notes) <= 1000),
  party_size integer NOT NULL CHECK (party_size BETWEEN 1 AND 40),
  table_id uuid REFERENCES public.restaurant_tables(id),
  starts_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 720),
  table_session_id uuid REFERENCES public.table_sessions(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'RESERVATION' AND status <> 'WAITING' AND table_id IS NOT NULL)
      OR (kind = 'WAITLIST' AND status IN ('WAITING', 'CANCELLED', 'SEATED', 'NO_SHOW')))
);
CREATE INDEX floor_bookings_schedule ON public.floor_bookings(restaurant_id, starts_at, status);
CREATE INDEX floor_bookings_table ON public.floor_bookings(table_id, starts_at)
  WHERE kind = 'RESERVATION' AND status IN ('PENDING', 'CONFIRMED', 'SEATED');
ALTER TABLE public.floor_bookings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.floor_bookings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.floor_bookings TO service_role;

-- Opening hours use the configured local weekday and HH:MM-HH:MM.
-- An end earlier than the start denotes an overnight opening.
CREATE FUNCTION public.floor_within_hours(p_start timestamptz, p_minutes integer, p_zone text, p_hours jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  local_day date := (p_start AT TIME ZONE p_zone)::date;
  d date;
  hours text;
  opens time;
  closes time;
  opening timestamptz;
  closing timestamptz;
BEGIN
  FOR d IN SELECT local_day UNION ALL SELECT local_day - 1 LOOP
    hours := p_hours ->> (ARRAY['mon','tue','wed','thu','fri','sat','sun'])[extract(isodow FROM d)::int];
    IF hours IS NULL OR hours !~ '^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
      CONTINUE;
    END IF;
    opens := split_part(hours, '-', 1)::time;
    closes := split_part(hours, '-', 2)::time;
    IF opens = closes THEN CONTINUE; END IF;
    opening := (d + opens) AT TIME ZONE p_zone;
    closing := ((d + CASE WHEN closes < opens THEN 1 ELSE 0 END) + closes) AT TIME ZONE p_zone;
    IF p_start >= opening AND p_start + make_interval(mins => p_minutes) <= closing THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END;
$$;

-- All booking writes go through one transaction. Lock the destination table
-- before checking availability so concurrent staff cannot double-book it.
CREATE FUNCTION public.rpc_floor_booking(p_restaurant_id uuid, p_id uuid, p_action text, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  b public.floor_bookings%ROWTYPE;
  t public.restaurant_tables%ROWTYPE;
  r public.restaurants%ROWTYPE;
  target uuid;
  local_start timestamp;
  start_time timestamptz;
  minutes integer;
  size integer;
  booking_kind text;
  session_id uuid;
  new_status text;
BEGIN
  SELECT * INTO r FROM public.restaurants WHERE id = p_restaurant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Restaurant not found.'; END IF;
  IF p_action <> 'CREATE' THEN
    SELECT * INTO b FROM public.floor_bookings WHERE id = p_id AND restaurant_id = p_restaurant_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Booking not found.'; END IF;
  END IF;
  IF p_action IN ('CREATE', 'EDIT') THEN
    IF p_action = 'EDIT' AND b.status NOT IN ('PENDING', 'CONFIRMED', 'WAITING') THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This booking cannot be edited.';
    END IF;
    booking_kind := CASE WHEN p_action = 'CREATE' THEN p_data->>'kind' ELSE b.kind END;
    IF p_action = 'EDIT' AND (p_data->>'kind') IS DISTINCT FROM b.kind THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Booking kind cannot be changed.';
    END IF;
    size := (p_data->>'partySize')::int;
    minutes := (p_data->>'durationMinutes')::int;
    IF booking_kind = 'RESERVATION' THEN
      target := (p_data->>'tableId')::uuid;
      local_start := (p_data->>'localStart')::timestamp;
      start_time := local_start AT TIME ZONE r.timezone;
      IF (start_time AT TIME ZONE r.timezone) <> local_start THEN
        RAISE EXCEPTION 'RESTRO_ERR:400:This local time does not exist.';
      END IF;
      IF start_time < now() THEN RAISE EXCEPTION 'RESTRO_ERR:400:Reservation must be in the future.'; END IF;
      IF NOT public.floor_within_hours(start_time, minutes, r.timezone, r.opening_hours) THEN
        RAISE EXCEPTION 'RESTRO_ERR:400:Reservation must fit within opening hours.';
      END IF;
    ELSE
      target := NULL;
      start_time := CASE WHEN p_action = 'CREATE' THEN now() ELSE b.starts_at END;
    END IF;
  ELSIF p_action = 'SEAT' THEN
    IF b.status NOT IN ('CONFIRMED', 'WAITING') THEN RAISE EXCEPTION 'RESTRO_ERR:409:Confirm the reservation before seating.'; END IF;
    target := CASE WHEN b.kind = 'RESERVATION' THEN b.table_id ELSE (p_data->>'tableId')::uuid END;
    size := b.party_size;
    minutes := b.duration_minutes;
    start_time := now();
    booking_kind := b.kind;
    IF NOT public.floor_within_hours(start_time, 1, r.timezone, r.opening_hours) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Restaurant is outside opening hours.';
    END IF;
  ELSIF p_action IN ('CONFIRM', 'CANCEL', 'NO_SHOW') THEN
    IF (p_action = 'CONFIRM' AND b.status <> 'PENDING')
      OR (p_action = 'CANCEL' AND b.status NOT IN ('PENDING', 'CONFIRMED', 'WAITING'))
      OR (p_action = 'NO_SHOW' AND b.status NOT IN ('CONFIRMED', 'WAITING')) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Invalid booking status transition.';
    END IF;
    new_status := CASE p_action WHEN 'CONFIRM' THEN 'CONFIRMED' WHEN 'CANCEL' THEN 'CANCELLED' ELSE 'NO_SHOW' END;
    UPDATE public.floor_bookings SET status = new_status, updated_at = now() WHERE id = b.id RETURNING * INTO b;
    RETURN to_jsonb(b);
  ELSE
    RAISE EXCEPTION 'RESTRO_ERR:400:Unknown booking action.';
  END IF;
  IF size IS NULL OR size NOT BETWEEN 1 AND 40 OR minutes IS NULL OR minutes NOT BETWEEN 15 AND 720
    OR booking_kind NOT IN ('RESERVATION', 'WAITLIST') THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid party size or duration.';
  END IF;
  IF target IS NOT NULL THEN
    SELECT * INTO t FROM public.restaurant_tables
      WHERE id = target AND restaurant_id = p_restaurant_id AND is_active FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Active table not found.'; END IF;
    IF size > t.capacity THEN RAISE EXCEPTION 'RESTRO_ERR:400:Party exceeds table capacity.'; END IF;
    IF EXISTS (SELECT 1 FROM public.floor_bookings f WHERE f.table_id = target
      AND f.restaurant_id = p_restaurant_id AND f.id IS DISTINCT FROM p_id
      AND f.kind = 'RESERVATION' AND f.status IN ('PENDING', 'CONFIRMED', 'SEATED')
      AND f.starts_at < start_time + make_interval(mins => minutes)
      AND f.starts_at + make_interval(mins => f.duration_minutes) > start_time) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Table is reserved during this window.';
    END IF;
    IF (p_action = 'SEAT' OR (start_time <= now() AND start_time + make_interval(mins => minutes) > now()))
      AND EXISTS (SELECT 1 FROM public.table_sessions WHERE table_id = target AND status = 'ACTIVE') THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Table has an active dining session.';
    END IF;
  ELSIF booking_kind = 'RESERVATION' OR p_action = 'SEAT' THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Select a table.';
  END IF;
  IF p_action = 'SEAT' THEN
    BEGIN
      INSERT INTO public.table_sessions(restaurant_id, table_id, status) VALUES (p_restaurant_id, target, 'ACTIVE') RETURNING id INTO session_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Table has an active dining session.';
    END;
    UPDATE public.floor_bookings SET status = 'SEATED', table_id = target, table_session_id = session_id,
      updated_at = now() WHERE id = b.id RETURNING * INTO b;
  ELSIF p_action = 'CREATE' THEN
    INSERT INTO public.floor_bookings(restaurant_id, kind, status, guest_name, contact, notes, party_size, table_id, starts_at, duration_minutes)
    VALUES (p_restaurant_id, booking_kind, CASE WHEN booking_kind = 'WAITLIST' THEN 'WAITING' ELSE 'PENDING' END,
      p_data->>'guestName', nullif(p_data->>'contact',''), nullif(p_data->>'notes',''), size, target, start_time, minutes)
    RETURNING * INTO b;
  ELSE
    UPDATE public.floor_bookings SET guest_name = p_data->>'guestName', contact = nullif(p_data->>'contact',''),
      notes = nullif(p_data->>'notes',''), party_size = size, table_id = target, starts_at = start_time,
      duration_minutes = minutes, updated_at = now() WHERE id = b.id RETURNING * INTO b;
  END IF;
  RETURN to_jsonb(b);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_floor_booking(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_floor_booking(uuid, uuid, text, jsonb) TO service_role;
