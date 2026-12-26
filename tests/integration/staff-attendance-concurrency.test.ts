import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const url = process.env.ATTENDANCE_TEST_DATABASE_URL;
const restaurant = '11111111-1111-4111-8111-111111111111';
const member = '22222222-2222-4222-8222-222222222222';
const user = '33333333-3333-4333-8333-333333333333';

describe.skipIf(!url)('Attendance RPC PostgreSQL concurrency', () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    const target = new URL(url!);
    if (!['postgres:', 'postgresql:'].includes(target.protocol) ||
        !['localhost', '127.0.0.1', 'postgres'].includes(target.hostname) ||
        target.pathname !== '/dineos_attendance_test' || target.search ||
        process.env.ATTENDANCE_TEST_DATABASE_ALLOW_SETUP !== 'true') {
      throw new Error('Use an explicitly dedicated local dineos_attendance_test database.');
    }
    pool = new pg.Pool({ connectionString: url, max: 4, statement_timeout: 10000 });
    const result = await pool.query("SELECT current_database() AS name, to_regclass('public.staff_attendance') AS attendance");
    if (result.rows[0].name !== 'dineos_attendance_test' || result.rows[0].attendance) {
      throw new Error('Attendance test requires a fresh disposable database.');
    }
    const schema = fs.readFileSync(path.resolve(import.meta.dirname, '../../supabase/migrations/00002_restroos_production_schema_and_rls.sql'), 'utf8');
    const cutoff = schema.indexOf('-- 7. INVENTORY & RECIPES');
    if (cutoff < 0) throw new Error('Schema boundary missing');
    await pool.query(`CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id UUID PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS
        'SELECT nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
      
      DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
    await pool.query(schema.slice(0, cutoff));
    await pool.query('GRANT USAGE ON SCHEMA auth TO authenticated');
    await pool.query(`CREATE OR REPLACE FUNCTION public.has_restaurant_role(UUID, public.member_role[])
      RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';`);
    await pool.query(fs.readFileSync(path.resolve(import.meta.dirname, '../../supabase/migrations/00018_staff_attendance.sql'), 'utf8'));
    await pool.query('INSERT INTO auth.users(id) VALUES ($1)', [user]);
    await pool.query("INSERT INTO public.profiles(id, full_name, email) VALUES ($1, 'Attendance tester', 'attendance@example.test')", [user]);
    await pool.query("INSERT INTO public.restaurants(id, slug, name, address, phone) VALUES ($1, 'attendance-test', 'Attendance test', 'Test street', '+910000000000')", [restaurant]);
    await pool.query("INSERT INTO public.restaurant_members(id, restaurant_id, user_id, role, status) VALUES ($1,$2,$3,'WAITER','ACTIVE')", [member, restaurant, user]);
  }, 30000);
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    await pool.query('DELETE FROM public.staff_attendance WHERE member_id=$1', [member]);
    await pool.query('INSERT INTO public.staff_attendance(restaurant_id,member_id,user_id) VALUES ($1,$2,$3)', [restaurant,member,user]);
  });
  const rpc = (action: string) => pool.query('SELECT public.rpc_transition_staff_attendance($1,$2,$3,$4)', [restaurant,member,user,action]);
  async function race(a: string, b: string) {
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM public.staff_attendance WHERE member_id=$1 FOR UPDATE', [member]);
      const outcomes = Promise.allSettled([rpc(a), rpc(b)]);
      let blocked = false;
      try {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          // PostgreSQL caches activity snapshots within a transaction.
          await holder.query('SELECT pg_stat_clear_snapshot()');
          const r = await holder.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT public.rpc_transition_staff_attendance%'");
          if (r.rows[0].n === 2) { blocked = true; break; }
          await new Promise(resolve => setTimeout(resolve, 20));
        }
      } finally { await holder.query('ROLLBACK'); }
      const results = await outcomes;
      expect(blocked).toBe(true);
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find(r => r.status === 'rejected');
      expect(rejected?.reason?.message).toContain('RESTRO_ERR:409:');
      return (await pool.query('SELECT breaks, clock_out_at FROM public.staff_attendance WHERE member_id=$1', [member])).rows[0];
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  }
  it('serializes simultaneous break starts', async () => {
    const row = await race('break-start','break-start');
    expect(row.breaks).toHaveLength(1);
    expect(row.breaks[0].endedAt).toBeNull();
    expect(row.clock_out_at).toBeNull();
  }, 15000);
  it('serializes simultaneous break ends', async () => {
    await rpc('break-start');
    const row = await race('break-end','break-end');
    expect(row.breaks).toHaveLength(1);
    expect(row.breaks[0].endedAt).toBeTruthy();
    expect(row.clock_out_at).toBeNull();
  }, 15000);
  it('never closes a shift with an active break', async () => {
    const row = await race('break-start','clock-out');
    if (row.clock_out_at) expect(row.breaks).toEqual([]);
    else {
      expect(row.breaks).toHaveLength(1);
      expect(row.breaks[0].endedAt).toBeNull();
    }
  }, 15000);
  it('denies ambiguous direct reads for a user with two active restaurants', async () => {
    const otherRestaurant = '44444444-4444-4444-8444-444444444444';
    const otherMember = '55555555-5555-4555-8555-555555555555';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("INSERT INTO public.restaurants(id, slug, name, address, phone) VALUES ($1, 'attendance-other', 'Other restaurant', 'Test street', '+910000000001')", [otherRestaurant]);
      await client.query("INSERT INTO public.restaurant_members(id, restaurant_id, user_id, role, status) VALUES ($1,$2,$3,'WAITER','ACTIVE')", [otherMember, otherRestaurant, user]);
      await client.query('INSERT INTO public.staff_attendance(restaurant_id,member_id,user_id) VALUES ($1,$2,$3)', [otherRestaurant, otherMember, user]);
      await client.query('SET LOCAL ROLE authenticated');
      await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [user]);
      expect((await client.query('SELECT restaurant_id FROM public.staff_attendance')).rows).toEqual([]);
      await client.query('RESET ROLE');
      await client.query('DELETE FROM public.staff_attendance WHERE member_id=$1', [otherMember]);
      await client.query('DELETE FROM public.restaurant_members WHERE id=$1', [otherMember]);
      await client.query('SET LOCAL ROLE authenticated');
      expect((await client.query('SELECT restaurant_id FROM public.staff_attendance')).rows).toEqual([{ restaurant_id: restaurant }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  const correctRpc = (clockInAt: string, clockOutAt: string | null) =>
    pool.query('SELECT public.rpc_correct_staff_attendance($1,$2,$3,$4,$5,$6,$7)', [
      '66666666-6666-4666-8666-666666666666', restaurant, user, member,
      clockInAt, clockOutAt, 'Verified correction',
    ]);

  it('rejects a corrected clock-in that moves past a recorded break', async () => {
    const clockIn = '2026-01-01T08:00:00.000Z';
    const clockOut = '2026-01-01T18:00:00.000Z';
    await pool.query(
      "UPDATE public.staff_attendance SET id=$1, clock_in_at=$2, clock_out_at=$3, breaks=$4::jsonb WHERE member_id=$5",
      ['66666666-6666-4666-8666-666666666666', clockIn, clockOut,
       JSON.stringify([{ startedAt: '2026-01-01T09:00:00.000Z', endedAt: '2026-01-01T09:30:00.000Z' }]), member],
    );
    await expect(correctRpc('2026-01-01T10:00:00.000Z', clockOut))
      .rejects.toThrow('Corrected shift boundaries must contain every recorded break interval.');
    const row = (await pool.query('SELECT clock_in_at FROM public.staff_attendance WHERE id=$1', ['66666666-6666-4666-8666-666666666666'])).rows[0];
    expect(new Date(row.clock_in_at).toISOString()).toBe(clockIn);
  });

  it('rejects a corrected clock-out that ends before a recorded break', async () => {
    const clockIn = '2026-01-01T08:00:00.000Z';
    const clockOut = '2026-01-01T18:00:00.000Z';
    await pool.query(
      "UPDATE public.staff_attendance SET id=$1, clock_in_at=$2, clock_out_at=$3, breaks=$4::jsonb WHERE member_id=$5",
      ['66666666-6666-4666-8666-666666666666', clockIn, clockOut,
       JSON.stringify([{ startedAt: '2026-01-01T12:00:00.000Z', endedAt: '2026-01-01T12:30:00.000Z' }]), member],
    );
    await expect(correctRpc(clockIn, '2026-01-01T11:00:00.000Z'))
      .rejects.toThrow('Corrected shift boundaries must contain every recorded break interval.');
    const row = (await pool.query('SELECT clock_out_at FROM public.staff_attendance WHERE id=$1', ['66666666-6666-4666-8666-666666666666'])).rows[0];
    expect(new Date(row.clock_out_at).toISOString()).toBe(clockOut);
  });

});
