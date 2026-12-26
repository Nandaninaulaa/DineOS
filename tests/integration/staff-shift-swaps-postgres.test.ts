import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertDisposablePinTestDatabaseUrl,
  assertPinTestResetAllowed,
} from './pin-test-database-guard';

// Never use DATABASE_URL or a remote database for destructive test setup.
// Each run creates a separate throwaway database, independent of the PIN suite.
const url = process.env.PIN_TEST_DATABASE_URL;
const name = `dineos_swap_${randomUUID().replaceAll('-', '')}`;
const restaurant = '11111111-1111-4111-8111-111111111111';
const alice = '22222222-2222-4222-8222-222222222222';
const bob = '33333333-3333-4333-8333-333333333333';
const manager = '44444444-4444-4444-8444-444444444444';
const firstShift = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const secondShift = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type Swap = { id: string; status: string };
async function connect(connectionString: string): Promise<Client> {
  const client = new Client({ connectionString, connectionTimeoutMillis: 3000 });
  await client.connect();
  return client;
}
async function swap(client: Client, action: string, actor: string, requestId?: string,
  from?: string, to?: string, invite?: string): Promise<Swap> {
  const result = await client.query<{ result: Swap }>(
    'SELECT public.rpc_staff_shift_swap($1::uuid,$2::uuid,$3::text,$4::uuid,$5::uuid,$6::uuid,$7::uuid,$8::text) AS result',
    [restaurant,actor,action,requestId ?? null,from ?? null,to ?? null,invite ?? null,null],
  );
  return result.rows[0].result;
}
async function waitForLock(holderPid: number, waiterPid: number, observer: Client, settled: () => boolean) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    // A fresh statement observes the current lock wait, not a cached snapshot.
    const {rows} = await observer.query<{blocked:boolean}>(
      'SELECT $1::integer=ANY(pg_blocking_pids($2::integer)) AS blocked',
      [holderPid,waiterPid],
    );
    if (rows[0]?.blocked) return;
    if (settled()) break;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  throw new Error('Second PostgreSQL connection did not wait behind the first transaction.');
}

describe.skipIf(!url)('shift swap race safety: separate PostgreSQL connections',()=>{
  let admin: Client;
  let first: Client;
  let second: Client;
  let monitor: Client;

  beforeAll(async()=>{
    assertDisposablePinTestDatabaseUrl(url!);
    assertPinTestResetAllowed();
    admin=await connect(url!);
    const connected=await admin.query<{name:string}>('SELECT current_database() AS name');
    expect(connected.rows[0].name).toBe('dineos_pin_test');
    await admin.query(`CREATE DATABASE ${name}`);
    const target = new URL(url!);
    target.pathname=`/${name}`;
    [first,second,monitor]=await Promise.all([0,1,2].map(()=>connect(target.toString())));
    await monitor.query(`
      DO $$ BEGIN
        CREATE ROLE service_role;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE anon;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE TABLE public.restaurants(id uuid PRIMARY KEY,timezone text);
      CREATE TABLE public.restaurant_members(
        id uuid PRIMARY KEY,restaurant_id uuid,user_id uuid,role text,status text
      );
      CREATE TABLE public.notifications(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),restaurant_id uuid,user_id uuid,
        type text,title text,body text,link text,is_read boolean
      );
    `);
    await monitor.query(await readFile('supabase/migrations/00010_staff_shift_scheduling.sql','utf8'));
    await monitor.query(await readFile('supabase/migrations/00022_staff_shift_swaps.sql','utf8'));
    await monitor.query('INSERT INTO restaurants VALUES($1,$2)',[restaurant,'UTC']);
    for (const [id,role] of [[alice,'WAITER'],[bob,'WAITER'],[manager,'MANAGER']]) {
      await monitor.query(
        'INSERT INTO restaurant_members(id,restaurant_id,user_id,role,status) VALUES($1,$2,$1,$3,$4)',
        [id,restaurant,role,'ACTIVE'],
      );
    }
  },45000);
  beforeEach(async()=>{
    await monitor.query(`TRUNCATE public.staff_shift_swap_events,public.staff_shift_swap_requests,
      public.staff_shifts,public.staff_shift_preferences,public.notifications`);
    for(const [id,member,start] of [
      [firstShift,alice,'2035-04-02T09:00:00Z'],[secondShift,bob,'2035-04-03T09:00:00Z'],
    ]) {
      await monitor.query(`INSERT INTO staff_shifts(
        id,restaurant_id,member_id,shift_role,starts_at,ends_at,status,version
      ) VALUES($1,$2,$3,'WAITER',$4,$4::timestamptz + interval '8 hours','PUBLISHED',1)`,
      [id,restaurant,member,start]);
    }
  });
  afterEach(async()=>{
    await first?.query('ROLLBACK').catch(()=>undefined);
  });
  afterAll(async()=>{
    await Promise.all([first,second,monitor].filter(Boolean).map(c=>c.end()));
    if(admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(()=>undefined);
      await admin.end();
    }
  });

  it('allows exactly one of two simultaneous manager approvals',async()=>{
    const request=await swap(monitor,'CREATE',alice,undefined,firstShift,secondShift,bob);
    await swap(monitor,'ACCEPT',bob,request.id);
    const holderPid = Number((await first.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    const waiterPid = Number((await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    await first.query('BEGIN');
    await swap(first,'APPROVE',manager,request.id);
    let finished=false;
    const pending=swap(second,'APPROVE',manager,request.id).finally(()=>{finished=true;});
    pending.catch(()=>undefined);
    try {
      await waitForLock(holderPid,waiterPid,monitor,()=>finished);
      await first.query('COMMIT');
      await expect(pending).rejects.toThrow('no longer actionable');
    } finally {
      await first.query('ROLLBACK').catch(()=>undefined);
    }
    const {rows:shifts}=await monitor.query<{id:string;member_id:string;version:number}>(
      'SELECT id,member_id,version FROM staff_shifts WHERE id=ANY($1::uuid[]) ORDER BY id',
      [[firstShift,secondShift]],
    );
    expect(shifts).toMatchObject([
      {id:firstShift,member_id:bob,version:2},
      {id:secondShift,member_id:alice,version:2},
    ]);
    const {rows:audit}=await monitor.query<{count:number}>(
      "SELECT count(*)::int AS count FROM staff_shift_swap_events WHERE request_id=$1 AND status='APPROVED'",
      [request.id],
    );
    expect(audit[0].count).toBe(1);
  });

  it('serializes simultaneous reversed requests and rejects the duplicate',async()=>{
    const holderPid = Number((await first.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    const waiterPid = Number((await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    await first.query('BEGIN');
    await swap(first,'CREATE',alice,undefined,firstShift,secondShift,bob);
    let finished=false;
    const pending=swap(second,'CREATE',bob,undefined,secondShift,firstShift,alice).finally(()=>{finished=true;});
    pending.catch(()=>undefined);
    try {
      await waitForLock(holderPid,waiterPid,monitor,()=>finished);
      await first.query('COMMIT');
      await expect(pending).rejects.toThrow('already pending');
    } finally {
      await first.query('ROLLBACK').catch(()=>undefined);
    }
    const {rows}=await monitor.query<{count:number}>(
      'SELECT count(*)::int AS count FROM staff_shift_swap_requests',
    );
    expect(rows[0].count).toBe(1);
  });
});
