-- Make staff PIN failed-attempt tracking atomic under concurrent logins.
--
-- Run after 00004_validate_split_participant_reconcile.sql. Adds
-- rpc_record_pin_login_failure(), which replaces the read-then-write sequence
-- previously performed by verifyStaffPinLogin() in application code. That
-- sequence read pin_failed_attempts, computed the next value in Node.js and
-- wrote the absolute value back, so concurrent incorrect PIN attempts for the
-- same member could all read the same counter and overwrite each other,
-- delaying the five-attempt lockout.
--
-- The function locks the member row (SELECT ... FOR UPDATE) so concurrent
-- failures for the same member are serialised and every failure is counted.
-- It re-checks the lockout under that row lock, increments the counter, sets
-- pin_locked_until once the threshold is reached, and writes the existing
-- PIN_LOGIN_FAILED / PIN_LOCKED audit event in the same transaction.
--
-- Rollout: purely additive. No table, column, policy or data changes and no
-- backfill are required. Existing databases only need to run this file before
-- (or together with) deploying the application change that calls the RPC.
-- Backward compatible: older application versions simply never call it.

CREATE OR REPLACE FUNCTION public.rpc_record_pin_login_failure(
  p_restaurant_id UUID,
  p_member_id UUID,
  p_device_id TEXT DEFAULT NULL,
  p_ip_address TEXT DEFAULT NULL,
  p_max_attempts INT DEFAULT 5,
  p_lock_minutes INT DEFAULT 15
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_member public.restaurant_members%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
  v_attempts INT;
  v_lock_until TIMESTAMPTZ;
  v_action TEXT;
BEGIN
  IF p_max_attempts IS NULL OR p_max_attempts < 1 OR p_lock_minutes IS NULL OR p_lock_minutes < 1 THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid PIN lockout configuration.' USING ERRCODE = 'P0001';
  END IF;

  -- Row lock serialises concurrent failures for this member.
  SELECT *
  INTO v_member
  FROM public.restaurant_members
  WHERE id = p_member_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND OR v_member.status <> 'ACTIVE' OR v_member.pin_hash IS NULL THEN
    -- Same generic outcome regardless of why the member cannot use PIN login.
    RETURN jsonb_build_object('outcome', 'UNAVAILABLE');
  END IF;

  -- Re-check the lockout while holding the row lock.
  IF v_member.pin_locked_until IS NOT NULL AND v_member.pin_locked_until > v_now THEN
    RETURN jsonb_build_object(
      'outcome', 'LOCKED',
      'failed_attempts', v_member.pin_failed_attempts,
      'locked_until', v_member.pin_locked_until
    );
  END IF;

  v_attempts := v_member.pin_failed_attempts + 1;

  IF v_attempts >= p_max_attempts THEN
    v_lock_until := v_now + make_interval(mins => p_lock_minutes);
    v_action := 'PIN_LOCKED';
  ELSE
    v_lock_until := NULL;
    v_action := 'PIN_LOGIN_FAILED';
  END IF;

  UPDATE public.restaurant_members
  SET pin_failed_attempts = v_attempts,
      pin_locked_until = v_lock_until,
      updated_at = v_now
  WHERE id = v_member.id
    AND restaurant_id = p_restaurant_id;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id,
    v_member.user_id,
    v_member.id,
    v_action,
    'restaurant_member',
    v_member.id::text,
    jsonb_build_object('deviceId', p_device_id, 'attempts', v_attempts),
    p_ip_address
  );

  RETURN jsonb_build_object(
    'outcome', CASE WHEN v_lock_until IS NULL THEN 'FAILED' ELSE 'LOCKED_NOW' END,
    'failed_attempts', v_attempts,
    'locked_until', v_lock_until
  );
END;
$$;

-- Strict execution permissions (service_role only, never anon or authenticated).
REVOKE ALL ON FUNCTION public.rpc_record_pin_login_failure(UUID, UUID, TEXT, TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_pin_login_failure(UUID, UUID, TEXT, TEXT, INT, INT) TO service_role;
