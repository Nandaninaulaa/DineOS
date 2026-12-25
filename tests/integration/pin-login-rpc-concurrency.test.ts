import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertDisposablePinTestDatabaseUrl,
  assertPinTestResetAllowed,
  assertSafeToResetPinTestDatabase,
  readPinTestDatabaseUrl,
  writePinTestDisposableMarker,
} from './pin-test-database-guard';

/**
 * Database-backed coverage for staff PIN lockout RPCs (issue #59 / PR #61).
 *
 * These tests load the real schema and
 * `supabase/migrations/00014_atomic_pin_login_failure.sql` and execute
 * `rpc_record_pin_login_failure()` / `rpc_complete_pin_login()` in PostgreSQL.
 * They do not mock the SQL lockout logic.
 *
 * Sequential RPC behaviour runs in PGlite so `npm test` still exercises the
 * actual functions when a Postgres server is not available (PGlite is
 * single-connection, so it cannot prove row-lock concurrency).
 *
 * Concurrent valid/invalid attempts run against a real multi-connection
 * PostgreSQL server only when `PIN_TEST_DATABASE_URL` points at the dedicated
 * disposable database `dineos_pin_test` and `PIN_TEST_DATABASE_ALLOW_RESET=true`.
 * The suite never reads `DATABASE_URL` and never falls back to a default URL.
 * If `PIN_TEST_DATABASE_URL` is unset the concurrent suite is skipped; run the
 * SQL in `tests/integration/pin-login-rpc-concurrency.manual.sql` with `psql`.
 *
 * The race uses a deterministic barrier rather than a timed delay:
 *   1. Session H locks the member row (`SELECT ... FOR UPDATE`).
 *   2. Session C starts `rpc_complete_pin_login()` and blocks on that lock.
 *   3. The test waits until `pg_stat_activity` shows C waiting on a Lock.
 *   4. Session H activates the lockout and commits, releasing the row.
 *   5. Session C then re-checks the lockout under the RPC row lock and must
 *      return LOCKED without clearing the counter or creating a session.
 */

const { Pool } = pg;

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../supabase/migrations');
const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_RESTAURANT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

type RpcOutcome = {
  outcome: string;
  failed_attempts?: number;
  locked_until?: string | null;
};

type Queryable = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  exec?: (sql: string) => Promise<unknown>;
};

function loadSchemaSql(): string {
  const migration = fs.readFileSync(
    path.join(MIGRATIONS_DIR, '00002_restroos_production_schema_and_rls.sql'),
    'utf8'
  );
  const cutoff = migration.indexOf('-- 7. INVENTORY & RECIPES');
  if (cutoff === -1) {
    throw new Error('Could not locate schema boundary in 00002 migration');
  }
  return migration.slice(0, cutoff).replace('CREATE EXTENSION IF NOT EXISTS "pgcrypto";', '');
}

function loadPinRpcSql(): string {
  return fs.readFileSync(
    path.join(MIGRATIONS_DIR, '00014_atomic_pin_login_failure.sql'),
    'utf8'
  );
}

const BOOTSTRAP_SQL = `
  CREATE SCHEMA IF NOT EXISTS auth;
  CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY);
  DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
`;

async function applySql(db: Queryable, sql: string) {
  if (db.exec) {
    await db.exec(sql);
    return;
  }
  await db.query(sql);
}

async function bootstrapPinSchema(db: Queryable) {
  await applySql(db, BOOTSTRAP_SQL);
  await applySql(db, loadSchemaSql());
  await applySql(db, loadPinRpcSql());
}

async function seedMember(
  db: Queryable,
  options: { failedAttempts?: number; lockedUntilSql?: string | null } = {}
) {
  const failedAttempts = options.failedAttempts ?? 0;
  await db.query(`INSERT INTO auth.users (id) VALUES ($1) ON CONFLICT DO NOTHING`, [USER_ID]);
  await db.query(
    `INSERT INTO public.restaurants (id, slug, name, address, phone)
     VALUES ($1, 'pin-test', 'PIN Test', '1 Test Street', '+910000000000'),
            ($2, 'pin-other', 'PIN Other', '2 Test Street', '+910000000001')
     ON CONFLICT (id) DO NOTHING`,
    [RESTAURANT_ID, OTHER_RESTAURANT_ID]
  );
  await db.query(
    `INSERT INTO public.profiles (id, full_name, email)
     VALUES ($1, 'PIN Tester', 'pin-tester@example.test')
     ON CONFLICT (id) DO NOTHING`,
    [USER_ID]
  );
  await db.query(
    `INSERT INTO public.restaurant_members (
       id, restaurant_id, user_id, role, status, pin_hash, pin_failed_attempts, pin_locked_until
     ) VALUES ($1, $2, $3, 'WAITER', 'ACTIVE', 'pin-hash', $4, ${
       options.lockedUntilSql ?? 'NULL'
     })
     ON CONFLICT (id) DO UPDATE SET
       restaurant_id = EXCLUDED.restaurant_id,
       user_id = EXCLUDED.user_id,
       status = 'ACTIVE',
       pin_hash = 'pin-hash',
       pin_failed_attempts = EXCLUDED.pin_failed_attempts,
       pin_locked_until = EXCLUDED.pin_locked_until`,
    [MEMBER_ID, RESTAURANT_ID, USER_ID, failedAttempts]
  );
}

async function resetPinTables(db: Queryable) {
  await applySql(
    db,
    `TRUNCATE public.staff_pin_sessions,
              public.staff_audit_logs,
              public.restaurant_members,
              public.profiles,
              public.restaurants,
              auth.users
     RESTART IDENTITY CASCADE;`
  );
}

async function recordFailure(db: Queryable, restaurantId = RESTAURANT_ID): Promise<RpcOutcome> {
  const result = await db.query(
    `SELECT public.rpc_record_pin_login_failure($1, $2, $3, $4, 5, 15) AS result`,
    [restaurantId, MEMBER_ID, 'terminal-1', '10.0.0.1']
  );
  return result.rows[0]?.result as RpcOutcome;
}

async function completeLogin(
  db: Queryable,
  tokenHash: string,
  restaurantId = RESTAURANT_ID
): Promise<RpcOutcome> {
  const result = await db.query(
    `SELECT public.rpc_complete_pin_login($1, $2, $3, $4, $5, NOW() + interval '8 hours', $6) AS result`,
    [restaurantId, MEMBER_ID, USER_ID, 'terminal-1', tokenHash, '10.0.0.2']
  );
  return result.rows[0]?.result as RpcOutcome;
}

async function memberState(db: Queryable) {
  const result = await db.query(
    `SELECT pin_failed_attempts, pin_locked_until
     FROM public.restaurant_members
     WHERE id = $1`,
    [MEMBER_ID]
  );
  return result.rows[0] as { pin_failed_attempts: number; pin_locked_until: Date | string | null };
}

async function sessionCount(db: Queryable) {
  const result = await db.query(
    `SELECT COUNT(*)::int AS count FROM public.staff_pin_sessions WHERE member_id = $1`,
    [MEMBER_ID]
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function auditActions(db: Queryable) {
  const result = await db.query(
    `SELECT action FROM public.staff_audit_logs WHERE actor_member_id = $1 ORDER BY created_at, action`,
    [MEMBER_ID]
  );
  return result.rows.map((row) => String(row.action));
}

describe('PIN login RPCs against real PostgreSQL functions (PGlite)', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await bootstrapPinSchema(db);
  }, 30000);

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await resetPinTables(db);
    await seedMember(db, { failedAttempts: 4 });
  });

  it('re-checks an active lockout in rpc_complete_pin_login and leaves the lock in place', async () => {
    const locked = await recordFailure(db);
    expect(locked.outcome).toBe('LOCKED_NOW');

    const completion = await completeLogin(db, 'token-locked');
    expect(completion.outcome).toBe('LOCKED');

    const member = await memberState(db);
    expect(member.pin_failed_attempts).toBe(5);
    expect(member.pin_locked_until).toBeTruthy();
    expect(await sessionCount(db)).toBe(0);
    expect(await auditActions(db)).toEqual(['PIN_LOCKED']);
  });

  it('resets the counter and creates a session when the PIN is not locked', async () => {
    const completion = await completeLogin(db, 'token-success');
    expect(completion.outcome).toBe('COMPLETED');

    const member = await memberState(db);
    expect(member.pin_failed_attempts).toBe(0);
    expect(member.pin_locked_until).toBeNull();
    expect(await sessionCount(db)).toBe(1);
    expect(await auditActions(db)).toEqual(['PIN_LOGIN_SUCCESS']);
  });
});

async function connectPostgres(): Promise<pg.Pool | null> {
  const rawUrl = readPinTestDatabaseUrl();
  if (!rawUrl) return null;

  const target = assertDisposablePinTestDatabaseUrl(rawUrl);
  assertPinTestResetAllowed();

  const pool = new Pool({
    connectionString: target.connectionString,
    max: 12,
    connectionTimeoutMillis: 2000,
  });
  try {
    await pool.query('SELECT 1');
    await assertSafeToResetPinTestDatabase(pool);
    return pool;
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
}

async function waitForBlockedQuery(pool: pg.Pool, querySnippet: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const waiting = await pool.query(
      `SELECT 1
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'
         AND query ILIKE $1
       LIMIT 1`,
      [`%${querySnippet}%`]
    );
    if ((waiting.rowCount ?? 0) > 0) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for a blocked query matching ${querySnippet}`);
}

describe('PIN login RPC concurrency against PostgreSQL', () => {
  let pool: pg.Pool | null = null;

  beforeAll(async () => {
    pool = await connectPostgres();
    if (!pool) {
      console.warn(
        'Skipping PostgreSQL concurrency tests: PIN_TEST_DATABASE_URL is unset. ' +
          'Point it at the dedicated disposable database dineos_pin_test and set ' +
          'PIN_TEST_DATABASE_ALLOW_RESET=true, or run ' +
          'tests/integration/pin-login-rpc-concurrency.manual.sql with psql.'
      );
      return;
    }

    // Migrations and RPCs are schema-qualified to public/auth, so those names
    // are required for a faithful test. Reset is allowed only after the
    // fail-closed guard has verified this is the dedicated disposable database.
    await assertSafeToResetPinTestDatabase(pool);
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE');
    await pool.query('CREATE SCHEMA public');
    await pool.query('DROP SCHEMA IF EXISTS auth CASCADE');
    await bootstrapPinSchema(pool);
    await writePinTestDisposableMarker(pool);
  }, 30000);

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    if (!pool) return;
    await resetPinTables(pool);
    await seedMember(pool, { failedAttempts: 0 });
  });

  it('counts every concurrent invalid attempt and locks at the threshold', async (ctx) => {
    if (!pool) ctx.skip();
    const db = pool!;

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        db.query(
          `SELECT public.rpc_record_pin_login_failure($1, $2, $3, $4, 5, 15) AS result`,
          [RESTAURANT_ID, MEMBER_ID, `terminal-${i}`, `10.0.1.${i}`]
        )
      )
    );
    const outcomes = results.map((row) => (row.rows[0]?.result as RpcOutcome).outcome).sort();
    expect(outcomes.filter((outcome) => outcome === 'FAILED')).toHaveLength(4);
    expect(outcomes.filter((outcome) => outcome === 'LOCKED_NOW')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'LOCKED')).toHaveLength(3);

    const member = await memberState(db);
    expect(member.pin_failed_attempts).toBe(5);
    expect(member.pin_locked_until).toBeTruthy();
    expect(await sessionCount(db)).toBe(0);

    const audits = await auditActions(db);
    expect(audits.filter((action) => action === 'PIN_LOGIN_FAILED')).toHaveLength(4);
    expect(audits.filter((action) => action === 'PIN_LOCKED')).toHaveLength(1);
  });

  it('does not let an in-flight complete_pin_login clear a lockout activated while it waited', async (ctx) => {
    if (!pool) ctx.skip();
    const db = pool!;
    await seedMember(db, { failedAttempts: 4 });

    const holder = await db.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM public.restaurant_members WHERE id = $1 FOR UPDATE', [
        MEMBER_ID,
      ]);

      const completionPromise = completeLogin(db, 'token-race');
      await waitForBlockedQuery(db, 'rpc_complete_pin_login');

      await holder.query(
        `UPDATE public.restaurant_members
         SET pin_failed_attempts = 5,
             pin_locked_until = NOW() + interval '15 minutes',
             updated_at = NOW()
         WHERE id = $1`,
        [MEMBER_ID]
      );
      await holder.query('COMMIT');

      const completion = await completionPromise;
      expect(completion.outcome).toBe('LOCKED');

      const member = await memberState(db);
      expect(member.pin_failed_attempts).toBe(5);
      expect(member.pin_locked_until).toBeTruthy();
      expect(await sessionCount(db)).toBe(0);
      expect(await auditActions(db)).not.toContain('PIN_LOGIN_SUCCESS');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  });

  it('serialises a waiting valid login behind concurrent failures that activate the lockout', async (ctx) => {
    if (!pool) ctx.skip();
    const db = pool!;
    await seedMember(db, { failedAttempts: 4 });

    const holder = await db.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM public.restaurant_members WHERE id = $1 FOR UPDATE', [
        MEMBER_ID,
      ]);

      // Queue the fifth failure first, then the in-flight valid login. Both
      // block on the holder. PostgreSQL grants the row lock to waiters in
      // arrival order, so the failure activates the lockout before completion
      // re-checks it.
      const failurePromise = recordFailure(db);
      await waitForBlockedQuery(db, 'rpc_record_pin_login_failure');
      const completionPromise = completeLogin(db, 'token-race-failures');
      await waitForBlockedQuery(db, 'rpc_complete_pin_login');

      await holder.query('COMMIT');

      const [failure, completion] = await Promise.all([failurePromise, completionPromise]);
      expect(failure.outcome).toBe('LOCKED_NOW');
      expect(completion.outcome).toBe('LOCKED');

      const member = await memberState(db);
      expect(member.pin_failed_attempts).toBe(5);
      expect(member.pin_locked_until).toBeTruthy();
      expect(await sessionCount(db)).toBe(0);
      expect(await auditActions(db)).toEqual(['PIN_LOCKED']);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  });
});
