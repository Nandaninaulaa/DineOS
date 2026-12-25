CREATE UNIQUE INDEX IF NOT EXISTS uq_members_restaurant_id ON public.restaurant_members(restaurant_id, id);
CREATE TABLE public.staff_shift_preferences (
  restaurant_id uuid NOT NULL,
  member_id uuid NOT NULL,
  rules jsonb NOT NULL DEFAULT '[]',
  version integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, member_id),
  FOREIGN KEY (restaurant_id, member_id) REFERENCES public.restaurant_members(restaurant_id,id)
);
CREATE TABLE public.staff_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  member_id uuid NOT NULL,
  shift_role text NOT NULL CHECK (shift_role IN ('OWNER','MANAGER','WAITER','KITCHEN')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','CANCELLED')),
  notes text CHECK (char_length(notes) <= 1000),
  series_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, member_id) REFERENCES public.restaurant_members(restaurant_id,id)
);
CREATE INDEX staff_shifts_schedule ON public.staff_shifts(restaurant_id, starts_at);
CREATE INDEX staff_shifts_member ON public.staff_shifts(restaurant_id, member_id, starts_at);
ALTER TABLE public.staff_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_shift_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_shifts, public.staff_shift_preferences FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.staff_shifts, public.staff_shift_preferences TO service_role;

-- Rules are weekly local-day windows, with Monday = 1 and minutes since midnight.
CREATE FUNCTION public.shift_fits_availability(p_start timestamptz, p_end timestamptz, p_zone text, p_rules jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  day date;
  first_day date := (p_start AT TIME ZONE p_zone)::date;
  last_day date := ((p_end - interval '1 microsecond') AT TIME ZONE p_zone)::date;
  segment_start timestamptz;
  segment_end timestamptz;
  rule jsonb;
  rule_start timestamptz;
  rule_end timestamptz;
  covered boolean;
  has_available boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(p_rules) r WHERE r->>'kind' = 'AVAILABLE') INTO has_available;
  FOR day IN SELECT generate_series(first_day::timestamp, last_day::timestamp, interval '1 day')::date LOOP
    segment_start := greatest(p_start, day::timestamp AT TIME ZONE p_zone);
    segment_end := least(p_end, (day + 1)::timestamp AT TIME ZONE p_zone);
    covered := false;
    FOR rule IN SELECT value FROM jsonb_array_elements(p_rules) LOOP
      IF (rule->>'day')::int <> extract(isodow FROM day)::int THEN CONTINUE; END IF;
      rule_start := (day::timestamp + make_interval(mins => (rule->>'startMinute')::int)) AT TIME ZONE p_zone;
      rule_end := (day::timestamp + make_interval(mins => (rule->>'endMinute')::int)) AT TIME ZONE p_zone;
      IF rule->>'kind' = 'UNAVAILABLE' AND rule_start < segment_end AND rule_end > segment_start THEN RETURN false; END IF;
      IF rule->>'kind' = 'AVAILABLE' AND rule_start <= segment_start AND rule_end >= segment_end THEN covered := true; END IF;
    END LOOP;
    IF has_available AND NOT covered THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE FUNCTION public.rpc_staff_schedule(p_restaurant_id uuid, p_member_id uuid, p_shift_id uuid, p_action text, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  member public.restaurant_members%ROWTYPE;
  shift public.staff_shifts%ROWTYPE;
  pref public.staff_shift_preferences%ROWTYPE;
  zone text;
  rules jsonb;
  rule jsonb;
  local_start timestamp;
  local_end timestamp;
  starts timestamptz;
  ends timestamptz;
  n integer;
  count_weeks integer;
  series uuid;
  result jsonb := '[]';
BEGIN
  -- Serialize all schedule and availability changes for this employee.
  SELECT * INTO member FROM public.restaurant_members
    WHERE id = p_member_id AND restaurant_id = p_restaurant_id FOR UPDATE;
  IF NOT FOUND OR ((member.status <> 'ACTIVE' OR member.role::text = 'CUSTOMER') AND p_action <> 'CANCEL') THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Select an active staff member.';
  END IF;
  SELECT timezone INTO zone FROM public.restaurants WHERE id = p_restaurant_id;
  SELECT * INTO pref FROM public.staff_shift_preferences WHERE restaurant_id = p_restaurant_id AND member_id = p_member_id;
  rules := coalesce(pref.rules, '[]'::jsonb);
  IF p_action = 'AVAILABILITY' THEN
    IF coalesce(pref.version, 0) <> (p_data->>'version')::int THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Availability changed. Reload and try again.';
    END IF;
    rules := p_data->'rules';
    IF jsonb_typeof(rules) IS DISTINCT FROM 'array' OR jsonb_array_length(rules) > 100 THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Invalid availability rules.';
    END IF;
    FOR rule IN SELECT value FROM jsonb_array_elements(rules) LOOP
      IF coalesce(rule->>'kind','') NOT IN ('AVAILABLE','UNAVAILABLE')
        OR coalesce((rule->>'day')::int,0) NOT BETWEEN 1 AND 7
        OR coalesce((rule->>'startMinute')::int,-1) NOT BETWEEN 0 AND 1439
        OR coalesce((rule->>'endMinute')::int,0) NOT BETWEEN 1 AND 1440
        OR (rule->>'endMinute')::int <= (rule->>'startMinute')::int THEN
        RAISE EXCEPTION 'RESTRO_ERR:400:Invalid availability window.';
      END IF;
    END LOOP;
    INSERT INTO public.staff_shift_preferences(restaurant_id,member_id,rules,version)
      VALUES (p_restaurant_id,p_member_id,rules,1)
      ON CONFLICT (restaurant_id,member_id) DO UPDATE SET rules = excluded.rules,
        version = staff_shift_preferences.version + 1, updated_at = now()
      RETURNING * INTO pref;
    RETURN to_jsonb(pref);
  END IF;
  IF p_action <> 'CREATE' THEN
    SELECT * INTO shift FROM public.staff_shifts WHERE id = p_shift_id
      AND restaurant_id = p_restaurant_id AND member_id = p_member_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Shift not found.'; END IF;
    IF shift.version <> (p_data->>'version')::int THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Shift changed. Reload and try again.';
    END IF;
    IF shift.status = 'CANCELLED' THEN RAISE EXCEPTION 'RESTRO_ERR:409:Shift is cancelled.'; END IF;
  END IF;
  IF p_action = 'CANCEL' THEN
    UPDATE public.staff_shifts SET status='CANCELLED', version=version+1, updated_at=now()
      WHERE id=shift.id RETURNING * INTO shift;
    RETURN to_jsonb(shift);
  END IF;
  IF p_action NOT IN ('CREATE','EDIT','PUBLISH') THEN RAISE EXCEPTION 'RESTRO_ERR:400:Unknown shift action.'; END IF;
  IF p_action = 'PUBLISH' AND shift.status <> 'DRAFT' THEN RAISE EXCEPTION 'RESTRO_ERR:409:Only drafts can be published.'; END IF;
  IF p_action = 'PUBLISH' THEN
    count_weeks := 1;
    starts := shift.starts_at;
    ends := shift.ends_at;
  ELSE
    local_start := (p_data->>'localStart')::timestamp;
    local_end := (p_data->>'localEnd')::timestamp;
    count_weeks := CASE WHEN p_action = 'CREATE' THEN coalesce((p_data->>'weeks')::int,1) ELSE 1 END;
    IF count_weeks NOT BETWEEN 1 AND 12 OR local_end <= local_start OR local_end - local_start > interval '24 hours' THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Invalid shift range or recurrence.';
    END IF;
    IF count_weeks > 1 THEN series := gen_random_uuid(); END IF;
  END IF;
  FOR n IN 0..count_weeks-1 LOOP
    IF p_action <> 'PUBLISH' THEN
      starts := (local_start + make_interval(weeks => n)) AT TIME ZONE zone;
      ends := (local_end + make_interval(weeks => n)) AT TIME ZONE zone;
      IF (starts AT TIME ZONE zone) <> local_start + make_interval(weeks => n)
        OR (ends AT TIME ZONE zone) <> local_end + make_interval(weeks => n) THEN
        RAISE EXCEPTION 'RESTRO_ERR:400:Shift uses a nonexistent local time.';
      END IF;
    END IF;
    IF ends <= starts OR NOT public.shift_fits_availability(starts,ends,zone,rules) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Shift is outside staff availability.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.staff_shifts s WHERE s.restaurant_id=p_restaurant_id
      AND s.member_id=p_member_id AND s.status <> 'CANCELLED' AND s.id IS DISTINCT FROM p_shift_id
      AND s.starts_at < ends AND s.ends_at > starts) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Staff member has an overlapping shift.';
    END IF;
    IF p_action = 'CREATE' THEN
      INSERT INTO public.staff_shifts(restaurant_id,member_id,shift_role,starts_at,ends_at,notes,series_id)
        VALUES(p_restaurant_id,p_member_id,member.role::text,starts,ends,nullif(p_data->>'notes',''),series)
        RETURNING * INTO shift;
    ELSIF p_action = 'EDIT' THEN
      UPDATE public.staff_shifts SET starts_at=starts, ends_at=ends, shift_role=member.role::text,
        notes=nullif(p_data->>'notes',''), version=version+1, updated_at=now()
        WHERE id=shift.id RETURNING * INTO shift;
    ELSE
      UPDATE public.staff_shifts SET status='PUBLISHED', version=version+1, updated_at=now()
        WHERE id=shift.id RETURNING * INTO shift;
    END IF;
    result := result || jsonb_build_array(to_jsonb(shift));
  END LOOP;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_staff_schedule(uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_staff_schedule(uuid,uuid,uuid,text,jsonb) TO service_role;
