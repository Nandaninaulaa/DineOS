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

DROP POLICY IF EXISTS "attendance_self_or_manager_read" ON public.staff_attendance;
CREATE POLICY "attendance_self_or_manager_read" ON public.staff_attendance
  FOR SELECT USING (
    user_id = auth.uid()
    OR public.has_restaurant_role(restaurant_id, ARRAY['OWNER', 'MANAGER']::member_role[])
  );

DROP POLICY IF EXISTS "attendance_audit_manager_read" ON public.staff_attendance_audit;
CREATE POLICY "attendance_audit_manager_read" ON public.staff_attendance_audit
  FOR SELECT USING (
    public.has_restaurant_role(restaurant_id, ARRAY['OWNER', 'MANAGER']::member_role[])
  );

-- Mutations are performed only by the server-side service-role API after resolving
-- the authenticated restaurant membership and checking the actor's role.
REVOKE ALL ON public.staff_attendance, public.staff_attendance_audit FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.staff_attendance TO service_role;
GRANT SELECT, INSERT ON public.staff_attendance_audit TO service_role;
