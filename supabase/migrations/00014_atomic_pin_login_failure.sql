-- Make staff PIN failed-attempt tracking atomic under concurrent logins.
--
-- Run after the latest previously applied migration. On current main that is
-- 00011_order_submission_idempotency.sql; other open PRs may land 00006,
-- 00007, 00012 and 00013 first. Adds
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

-- Successful PIN login must not clear a lockout that concurrent failed
-- attempts activated after this request passed its initial lockout check.
--
-- rpc_complete_pin_login() previously reset pin_failed_attempts and
-- pin_locked_until unconditionally and then created the PIN session. A
-- correct-PIN request could pass the application lockout check, wait while
-- concurrent incorrect attempts reached the fifth failure and locked the
-- member, and then clear that active lockout and create a session.
--
-- The function now locks the member row (SELECT ... FOR UPDATE, scoped by id
-- and restaurant_id) and re-checks the lockout, member status and PIN
-- availability while holding that lock, before resetting the counter or
-- creating a session. It returns a JSONB outcome instead of VOID:
--   COMPLETED   - counter/lockout reset and session created (as before)
--   LOCKED      - the PIN is currently locked; nothing was changed
--   UNAVAILABLE - member missing, inactive or PIN login disabled; nothing changed
-- The return type changes from VOID, so the function is dropped and recreated,
-- and its service_role-only execution grants are restored below.

DROP FUNCTION IF EXISTS public.rpc_complete_pin_login(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT);

CREATE FUNCTION public.rpc_complete_pin_login(
  p_restaurant_id UUID,
  p_member_id UUID,
  p_user_id UUID,
  p_device_id TEXT,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_member public.restaurant_members%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  -- Same row lock as rpc_record_pin_login_failure(), so successes and
  -- failures for one member are serialised against each other.
  SELECT *
  INTO v_member
  FROM public.restaurant_members
  WHERE id = p_member_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_member.status <> 'ACTIVE'
     OR v_member.pin_hash IS NULL
     OR v_member.user_id <> p_user_id THEN
    RETURN jsonb_build_object('outcome', 'UNAVAILABLE');
  END IF;

  -- Re-check the lockout while holding the row lock.
  IF v_member.pin_locked_until IS NOT NULL AND v_member.pin_locked_until > v_now THEN
    RETURN jsonb_build_object(
      'outcome', 'LOCKED',
      'locked_until', v_member.pin_locked_until
    );
  END IF;

  UPDATE public.restaurant_members
  SET pin_failed_attempts = 0,
      pin_locked_until = NULL,
      last_active_at = v_now,
      updated_at = v_now
  WHERE id = v_member.id
    AND restaurant_id = p_restaurant_id;

  INSERT INTO public.staff_pin_sessions (restaurant_id, member_id, device_id, token_hash, expires_at)
  VALUES (p_restaurant_id, p_member_id, p_device_id, p_token_hash, p_expires_at);

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id,
    p_user_id,
    p_member_id,
    'PIN_LOGIN_SUCCESS',
    'staff_pin_session',
    p_member_id::text,
    jsonb_build_object('deviceId', p_device_id),
    p_ip_address
  );

  RETURN jsonb_build_object('outcome', 'COMPLETED');
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_complete_pin_login(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_complete_pin_login(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT) TO service_role;
