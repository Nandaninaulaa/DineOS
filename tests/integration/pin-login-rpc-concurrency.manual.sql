-- Manual verification for supabase/migrations/00014_atomic_pin_login_failure.sql
--
-- Prerequisites:
--   1. A dedicated disposable PostgreSQL database (never a shared app or
--      Supabase database) with the DineOS schema prefix from 00002 plus
--      00014_atomic_pin_login_failure.sql.
--   2. Roles anon, authenticated and service_role, plus auth.users.
--   3. Three psql sessions against that database.
--
-- Session H holds the member row lock so the valid-login RPC is in flight
-- before concurrent failures activate the lockout. That barrier is
-- deterministic: Session C stays blocked until Session H commits.
--
-- Replace the UUIDs if you seed different ids.

-- ========== setup (any session) ==========
INSERT INTO auth.users (id)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1')
ON CONFLICT DO NOTHING;

INSERT INTO public.restaurants (id, slug, name, address, phone)
VALUES (
  '11111111-1111-4111-8111-111111111111',
  'pin-manual',
  'PIN Manual',
  '1 Test Street',
  '+910000000000'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, full_name, email)
VALUES (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  'PIN Tester',
  'pin-tester@example.test'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.restaurant_members (
  id, restaurant_id, user_id, role, status, pin_hash, pin_failed_attempts, pin_locked_until
) VALUES (
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  '11111111-1111-4111-8111-111111111111',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  'WAITER',
  'ACTIVE',
  'pin-hash',
  4,
  NULL
)
ON CONFLICT (id) DO UPDATE SET
  pin_failed_attempts = 4,
  pin_locked_until = NULL,
  status = 'ACTIVE',
  pin_hash = 'pin-hash';

DELETE FROM public.staff_pin_sessions
WHERE member_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
DELETE FROM public.staff_audit_logs
WHERE actor_member_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

-- ========== Session H ==========
BEGIN;
SELECT id
FROM public.restaurant_members
WHERE id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'
FOR UPDATE;

-- ========== Session F (starts while H holds the lock) ==========
-- This call blocks until Session H commits.
SELECT public.rpc_record_pin_login_failure(
  '11111111-1111-4111-8111-111111111111',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  'terminal-fail',
  '10.0.0.8',
  5,
  15
);

-- ========== Session C (starts while H holds the lock) ==========
-- This call also blocks until Session H commits. Start it after Session F
-- so the failure is queued first; both wait on the same row lock.
SELECT public.rpc_complete_pin_login(
  '11111111-1111-4111-8111-111111111111',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  'terminal-ok',
  'manual-race-token',
  NOW() + interval '8 hours',
  '10.0.0.9'
);

-- Confirm both waiters are blocked (run from Session H or a fourth session):
-- SELECT pid, wait_event_type, state, query
-- FROM pg_stat_activity
-- WHERE query ILIKE '%rpc_%pin_login%'
--   AND wait_event_type = 'Lock';

-- ========== Session H ==========
COMMIT;

-- Expected:
--   Session F returns {"outcome":"LOCKED_NOW", ...}
--   Session C returns {"outcome":"LOCKED", ...}
--   restaurant_members.pin_failed_attempts = 5
--   restaurant_members.pin_locked_until is in the future
--   no staff_pin_sessions row was inserted for this member
--   staff_audit_logs contains PIN_LOCKED and does not contain PIN_LOGIN_SUCCESS
--
-- SELECT pin_failed_attempts, pin_locked_until
-- FROM public.restaurant_members
-- WHERE id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
--
-- SELECT COUNT(*) FROM public.staff_pin_sessions
-- WHERE member_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
