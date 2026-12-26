-- Staff-only waitlist notification marker. The original arrival timestamp stays
-- in floor_bookings.starts_at and is never reset on NOTIFY or EDIT.
ALTER TABLE public.floor_bookings
  ADD COLUMN IF NOT EXISTS notified_at timestamptz;

CREATE INDEX IF NOT EXISTS floor_waitlist_active_queue
  ON public.floor_bookings(restaurant_id,starts_at,created_at,id)
  WHERE kind='WAITLIST' AND status='WAITING';

CREATE INDEX IF NOT EXISTS table_sessions_completed_seating_history
  ON public.table_sessions(restaurant_id,closed_at DESC)
  WHERE status='CLOSED' AND closed_at IS NOT NULL;

-- Callable only by the server service role, after portal RBAC validation.
-- Row lock prevents concurrent staff notifications from changing the first
-- notification timestamp, and ensures departed parties cannot be notified.
CREATE OR REPLACE FUNCTION public.rpc_mark_waitlist_notified(
  p_restaurant_id uuid, p_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=public
AS $$
DECLARE
  booking public.floor_bookings%ROWTYPE;
BEGIN
  SELECT * INTO booking
  FROM public.floor_bookings
  WHERE id=p_id AND restaurant_id=p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Waitlist entry not found.';
  END IF;
  IF booking.kind<>'WAITLIST' OR booking.status<>'WAITING' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Only actively waiting parties can be notified.';
  END IF;

  UPDATE public.floor_bookings
    SET notified_at=coalesce(notified_at,now()),updated_at=now()
    WHERE id=booking.id AND restaurant_id=p_restaurant_id
    RETURNING * INTO booking;
  RETURN to_jsonb(booking);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_mark_waitlist_notified(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_mark_waitlist_notified(uuid,uuid)
  TO service_role;
