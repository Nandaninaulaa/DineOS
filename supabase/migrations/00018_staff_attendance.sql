-- Staff attendance is actual time worked, independent of planned shifts and payroll.
CREATE TABLE IF NOT EXISTS public.staff_attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES public.restaurant_members(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  clock_in_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  clock_out_at TIMESTAMPTZ,
  breaks JSONB NOT NULL DEFAULT '[]'::jsonb,
  correction_reason TEXT,
  corrected_at TIMESTAMPTZ,
  corrected_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT staff_attendance_valid_interval CHECK (clock_out_at IS NULL OR clock_out_at >= clock_in_at),
  CONSTRAINT staff_attendance_breaks_array CHECK (jsonb_typeof(breaks) = 'array')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_attendance_one_open_shift
  ON public.staff_attendance(member_id) WHERE clock_out_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_staff_attendance_restaurant_clockin
  ON public.staff_attendance(restaurant_id, clock_in_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_attendance_member_clockin
  ON public.staff_attendance(member_id, clock_in_at DESC);

CREATE TABLE IF NOT EXISTS public.staff_attendance_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  attendance_id UUID NOT NULL REFERENCES public.staff_attendance(id) ON DELETE CASCADE,
  actor_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  actor_member_id UUID NOT NULL REFERENCES public.restaurant_members(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) >= 5),
  before_record JSONB NOT NULL,
  after_record JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_staff_attendance_audit_record
  ON public.staff_attendance_audit(attendance_id, created_at DESC);

ALTER TABLE public.staff_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_attendance_audit ENABLE ROW LEVEL SECURITY;

-- The selected restaurant is held in a signed application cookie, not a database
-- JWT claim. Direct reads must fail closed for ambiguous multi-tenant sessions;
-- the server API resolves the selected membership and scopes its service-role reads.
CREATE OR REPLACE FUNCTION public.attendance_direct_read_allowed(
  p_restaurant_id UUID, p_member_id UUID, p_user_id UUID, p_manager_only BOOLEAN
) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (
    SELECT count(*) = 1 FROM public.restaurant_members rm
    JOIN public.restaurants r ON r.id = rm.restaurant_id
    WHERE rm.user_id = auth.uid() AND rm.status = 'ACTIVE' AND r.is_active
  ) AND EXISTS (
    SELECT 1 FROM public.restaurant_members rm
    JOIN public.restaurants r ON r.id = rm.restaurant_id
    WHERE rm.user_id = auth.uid() AND rm.status = 'ACTIVE' AND r.is_active
      AND rm.restaurant_id = p_restaurant_id
      AND (rm.role IN ('OWNER', 'MANAGER') OR (
        NOT p_manager_only AND rm.role IN ('WAITER', 'KITCHEN')
        AND rm.id = p_member_id AND rm.user_id = p_user_id
      ))
  );
$$;
REVOKE ALL ON FUNCTION public.attendance_direct_read_allowed(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attendance_direct_read_allowed(UUID, UUID, UUID, BOOLEAN) TO authenticated;

DROP POLICY IF EXISTS "attendance_self_or_manager_read" ON public.staff_attendance;
CREATE POLICY "attendance_self_or_manager_read" ON public.staff_attendance
  FOR SELECT USING (
    public.attendance_direct_read_allowed(restaurant_id, member_id, user_id, false)
  );

DROP POLICY IF EXISTS "attendance_audit_manager_read" ON public.staff_attendance_audit;
CREATE POLICY "attendance_audit_manager_read" ON public.staff_attendance_audit
  FOR SELECT USING (
    public.attendance_direct_read_allowed(restaurant_id, NULL, NULL, true)
  );

-- Mutations are performed only by the server-side service-role API after resolving
-- the authenticated restaurant membership and checking the actor's role.
REVOKE ALL ON public.staff_attendance, public.staff_attendance_audit FROM anon, authenticated;
GRANT SELECT ON public.staff_attendance, public.staff_attendance_audit TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.staff_attendance TO service_role;
GRANT SELECT, INSERT ON public.staff_attendance_audit TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_correct_staff_attendance(
  p_attendance_id UUID,
  p_restaurant_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_clock_in_at TIMESTAMPTZ,
  p_clock_out_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS public.staff_attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.staff_attendance%ROWTYPE;
  v_after public.staff_attendance%ROWTYPE;
BEGIN
  IF length(trim(coalesce(p_reason, ''))) < 5 OR length(p_reason) > 500 THEN
    RAISE EXCEPTION 'A correction reason between 5 and 500 characters is required.';
  END IF;
  IF p_clock_out_at IS NOT NULL AND p_clock_out_at < p_clock_in_at THEN
    RAISE EXCEPTION 'Clock-out must be at or after clock-in.';
  END IF;

  SELECT * INTO v_before
  FROM public.staff_attendance
  WHERE id = p_attendance_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attendance record not found.';
  END IF;
  IF p_clock_out_at IS NOT NULL AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_before.breaks) AS item(break_item)
    WHERE item.break_item->>'endedAt' IS NULL OR item.break_item->>'endedAt' = 'null'
  ) THEN
    RAISE EXCEPTION 'Close the active break before closing this attendance record.';
  END IF;

  -- A correction may not move either shift boundary across a recorded break.
  -- Validate every interval while the attendance row is locked so the check and
  -- the audited update observe the same version of the record.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_before.breaks) AS item(break_item)
    CROSS JOIN LATERAL (
      SELECT
        (item.break_item->>'startedAt')::timestamptz AS break_started_at,
        NULLIF(item.break_item->>'endedAt', 'null')::timestamptz AS break_ended_at
    ) AS interval
    WHERE interval.break_started_at < p_clock_in_at
       OR (interval.break_ended_at IS NOT NULL AND interval.break_ended_at < interval.break_started_at)
       OR (p_clock_out_at IS NOT NULL AND (
         interval.break_started_at > p_clock_out_at
         OR (interval.break_ended_at IS NOT NULL AND interval.break_ended_at > p_clock_out_at)
       ))
  ) THEN
    RAISE EXCEPTION 'Corrected shift boundaries must contain every recorded break interval.';
  END IF;

  UPDATE public.staff_attendance
  SET clock_in_at = p_clock_in_at,
      clock_out_at = p_clock_out_at,
      correction_reason = trim(p_reason),
      corrected_at = clock_timestamp(),
      corrected_by = p_actor_user_id,
      updated_at = clock_timestamp()
  WHERE id = p_attendance_id
  RETURNING * INTO v_after;

  INSERT INTO public.staff_attendance_audit (
    restaurant_id, attendance_id, actor_user_id, actor_member_id,
    reason, before_record, after_record
  ) VALUES (
    p_restaurant_id, p_attendance_id, p_actor_user_id, p_actor_member_id,
    trim(p_reason), to_jsonb(v_before), to_jsonb(v_after)
  );

  RETURN v_after;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_correct_staff_attendance(UUID, UUID, UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_correct_staff_attendance(UUID, UUID, UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO service_role;

-- Serialize all transitions on the same active attendance row.
CREATE OR REPLACE FUNCTION public.rpc_transition_staff_attendance(
  p_restaurant_id UUID, p_member_id UUID, p_user_id UUID, p_action TEXT
) RETURNS public.staff_attendance
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row public.staff_attendance%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_open INTEGER;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('break-start','break-end','clock-out') THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Unsupported attendance action.';
  END IF;
  SELECT * INTO v_row FROM public.staff_attendance
    WHERE restaurant_id = p_restaurant_id AND member_id = p_member_id
      AND user_id = p_user_id AND clock_out_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:You do not have an active clock-in.';
  END IF;
  v_now := clock_timestamp();
  SELECT (ordinality - 1)::integer INTO v_open
    FROM jsonb_array_elements(v_row.breaks) WITH ORDINALITY AS b(item, ordinality)
    WHERE item->>'endedAt' IS NULL LIMIT 1;
  IF p_action = 'break-start' THEN
    IF v_open IS NOT NULL THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:A break is already active.';
    END IF;
    v_row.breaks := v_row.breaks || jsonb_build_array(jsonb_build_object('startedAt', v_now, 'endedAt', NULL));
  ELSIF p_action = 'break-end' THEN
    IF v_open IS NULL THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:There is no active break to end.';
    END IF;
    v_row.breaks := jsonb_set(v_row.breaks, ARRAY[v_open::text, 'endedAt'], to_jsonb(v_now));
  ELSE
    IF v_open IS NOT NULL THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:End your active break before clocking out.';
    END IF;
    v_row.clock_out_at := v_now;
  END IF;
  UPDATE public.staff_attendance SET breaks = v_row.breaks,
    clock_out_at = v_row.clock_out_at, updated_at = v_now
    WHERE id = v_row.id RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_transition_staff_attendance(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_transition_staff_attendance(UUID, UUID, UUID, TEXT) TO service_role;
