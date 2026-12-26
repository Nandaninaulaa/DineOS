import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { swapCreateSchema, swapDecisionSchema } from '@/services/scheduling/swap-logic';

// This test exercises real PostgreSQL functions via PGlite. A separate
// multi-connection PostgreSQL CI run is still needed to establish lock waits.
const db = new PGlite();
const restaurant = '11111111-1111-4111-8111-111111111111';
const otherRestaurant = '99999999-9999-4999-8999-999999999999';
const alice = '22222222-2222-4222-8222-222222222222';
const bob = '33333333-3333-4333-8333-333333333333';
const manager = '44444444-4444-4444-8444-444444444444';
const cook = '55555555-5555-4555-8555-555555555555';
const outsider = '66666666-6666-4666-8666-666666666666';
const aShift = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const bShift = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const cookShift = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const outsideShift = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

type Swap = { id:string; status:string; requester_member_id:string; invited_member_id:string };
async function call(
  action:string, actor=alice, requestId:string|null=null,
  requesterShiftId:string|null=null, invitedShiftId:string|null=null,
  invitedMemberId:string|null=null, tenant=restaurant,
) {
  const {rows} = await db.query<{result:Swap}>(
    'SELECT public.rpc_staff_shift_swap($1::uuid,$2::uuid,$3::text,$4::uuid,$5::uuid,$6::uuid,$7::uuid,$8::text) AS result',
    [tenant,actor,action,requestId,requesterShiftId,invitedShiftId,invitedMemberId,null],
  );
  return rows[0].result;
}
async function propose() { return call('CREATE',alice,null,aShift,bShift,bob); }
async function status(id:string) {
  const {rows} = await db.query<{status:string}>('SELECT status FROM public.staff_shift_swap_requests WHERE id=$1',[id]);
  return rows[0].status;
}
async function assigned(shiftId:string) {
  const {rows} = await db.query<{member_id:string;version:number}>(
    'SELECT member_id,version FROM public.staff_shifts WHERE id=$1',[shiftId],
  );
  return rows[0];
}
beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.restaurants(id uuid PRIMARY KEY, timezone text);
    CREATE TABLE public.restaurant_members(
      id uuid PRIMARY KEY, restaurant_id uuid, user_id uuid, role text, status text
    );
    CREATE TABLE public.notifications(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid, user_id uuid,
      type text, title text, body text, link text, is_read boolean
    );
  `);
  await db.exec(await readFile('supabase/migrations/00010_staff_shift_scheduling.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/00023_staff_shift_swaps.sql','utf8'));
  await db.query('INSERT INTO restaurants VALUES ($1,$3),($2,$3)',
    [restaurant,otherRestaurant,'UTC']);
  for (const [id,tenant,role] of [
    [alice,restaurant,'WAITER'],[bob,restaurant,'WAITER'],
    [manager,restaurant,'MANAGER'],[cook,restaurant,'KITCHEN'],
    [outsider,otherRestaurant,'WAITER'],
  ]) {
    await db.query('INSERT INTO restaurant_members(id,restaurant_id,user_id,role,status) VALUES ($1,$2,$1,$3,$4)',
      [id,tenant,role,'ACTIVE']);
  }
}, 30000);
beforeEach(async () => {
  await db.exec('TRUNCATE public.staff_shift_swap_events, public.staff_shift_swap_requests, public.notifications, public.staff_shifts, public.staff_shift_preferences');
  for (const [id,tenant,member,role,start,end] of [
    [aShift,restaurant,alice,'WAITER','2035-04-02T09:00:00Z','2035-04-02T17:00:00Z'],
    [bShift,restaurant,bob,'WAITER','2035-04-03T09:00:00Z','2035-04-03T17:00:00Z'],
    [cookShift,restaurant,cook,'KITCHEN','2035-04-04T09:00:00Z','2035-04-04T17:00:00Z'],
    [outsideShift,otherRestaurant,outsider,'WAITER','2035-04-05T09:00:00Z','2035-04-05T17:00:00Z'],
  ]) {
    await db.query(`INSERT INTO public.staff_shifts(
      id,restaurant_id,member_id,shift_role,starts_at,ends_at,status,version
    ) VALUES ($1,$2,$3,$4,$5,$6,'PUBLISHED',1)`,[id,tenant,member,role,start,end]);
  }
});
afterAll(async()=>{ await db.close(); });

describe('manager-approved shift exchange transactions', () => {
  it('does not alter shifts until the invited staff accepts and independent manager approves',async()=>{
    const request=await propose();
    expect(request.status).toBe('PENDING_ACCEPTANCE');
    expect(await assigned(aShift)).toMatchObject({member_id:alice,version:1});
    expect(await assigned(bShift)).toMatchObject({member_id:bob,version:1});
    await expect(call('APPROVE',manager,request.id)).rejects.toThrow('independent manager');
    await expect(call('ACCEPT',alice,request.id)).rejects.toThrow('invited');
    expect((await call('ACCEPT',bob,request.id)).status).toBe('PENDING_APPROVAL');
    expect(await assigned(aShift)).toMatchObject({member_id:alice,version:1});
    expect((await call('APPROVE',manager,request.id)).status).toBe('APPROVED');
    expect(await assigned(aShift)).toMatchObject({member_id:bob,version:2});
    expect(await assigned(bShift)).toMatchObject({member_id:alice,version:2});
    const {rows:events}=await db.query('SELECT status FROM public.staff_shift_swap_events WHERE request_id=$1',[request.id]);
    expect(events).toHaveLength(3);
    const {rows:notifications}=await db.query('SELECT * FROM public.notifications');
    expect(notifications.length).toBeGreaterThanOrEqual(6);
  });
  it('prevents self-directed and duplicate (including reversed) requests',async()=>{
    await expect(call('CREATE',alice,null,aShift,aShift,alice)).rejects.toThrow('Select another');
    await propose();
    await expect(propose()).rejects.toThrow('already pending');
    await expect(call('CREATE',bob,null,bShift,aShift,alice)).rejects.toThrow('already pending');
  });
  it('rejects ineligible roles, wrong restaurant and suspended staff',async()=>{
    await expect(call('CREATE',alice,null,aShift,cookShift,cook)).rejects.toThrow('eligible');
    await expect(call('CREATE',alice,null,aShift,outsideShift,outsider)).rejects.toThrow('Shift not found');
    await db.query("UPDATE restaurant_members SET status='SUSPENDED' WHERE id=$1",[bob]);
    await expect(propose()).rejects.toThrow('active');
    await db.query("UPDATE restaurant_members SET status='ACTIVE' WHERE id=$1",[bob]);
  });
  it('checks availability and overlapping shifts before creation and again at approval',async()=>{
    await db.query(`INSERT INTO staff_shift_preferences(restaurant_id,member_id,rules)
      VALUES($1,$2,$3::jsonb)`,[restaurant,bob,JSON.stringify([{kind:'UNAVAILABLE',day:1,startMinute:0,endMinute:1440}])]);
    // 2035-04-02 is Monday? A blocked day is set explicitly below for reliability.
    await db.query(`UPDATE staff_shift_preferences SET rules=$3::jsonb WHERE restaurant_id=$1 AND member_id=$2`,
      [restaurant,bob,JSON.stringify([{kind:'UNAVAILABLE',day:1,startMinute:0,endMinute:1440},
        {kind:'UNAVAILABLE',day:2,startMinute:0,endMinute:1440},
        {kind:'UNAVAILABLE',day:3,startMinute:0,endMinute:1440},
        {kind:'UNAVAILABLE',day:4,startMinute:0,endMinute:1440},
        {kind:'UNAVAILABLE',day:5,startMinute:0,endMinute:1440},
        {kind:'UNAVAILABLE',day:6,startMinute:0,endMinute:1440},
        {kind:'UNAVAILABLE',day:7,startMinute:0,endMinute:1440}])]);
    await expect(propose()).rejects.toThrow('availability');
    await db.query('DELETE FROM staff_shift_preferences');
    const request=await propose();
    await call('ACCEPT',bob,request.id);
    await db.query(`INSERT INTO public.staff_shifts(
      restaurant_id,member_id,shift_role,starts_at,ends_at,status
    ) VALUES ($1,$2,'WAITER','2035-04-02T12:00:00Z','2035-04-02T14:00:00Z','PUBLISHED')`,
      [restaurant,bob]);
    await expect(call('APPROVE',manager,request.id)).rejects.toThrow('overlap');
    expect(await assigned(aShift)).toMatchObject({member_id:alice,version:1});
  });
  it('rejects stale versions after a manager edits either published shift',async()=>{
    const request=await propose();
    await call('ACCEPT',bob,request.id);
    await db.query('UPDATE public.staff_shifts SET version=version+1 WHERE id=$1',[bShift]);
    await expect(call('APPROVE',manager,request.id)).rejects.toThrow('version changed');
    expect(await assigned(aShift)).toMatchObject({member_id:alice,version:1});
  });
  it('makes decline, rejection and cancellation terminal',async()=>{
    const declined=await propose();
    expect((await call('DECLINE',bob,declined.id)).status).toBe('DECLINED');
    await expect(call('APPROVE',manager,declined.id)).rejects.toThrow('no longer actionable');
    const rejected=await propose();
    await call('ACCEPT',bob,rejected.id);
    expect((await call('REJECT',manager,rejected.id)).status).toBe('REJECTED');
    const cancelled=await propose();
    expect((await call('CANCEL',alice,cancelled.id)).status).toBe('CANCELLED');
  });
  it('expires pending swaps with a single audit and notification event',async()=>{
    const request=await propose();
    await db.query("UPDATE staff_shift_swap_requests SET expires_at=now()-interval '1 second' WHERE id=$1",[request.id]);
    await call('EXPIRE',alice);
    await call('EXPIRE',alice);
    expect(await status(request.id)).toBe('EXPIRED');
    await expect(call('ACCEPT',bob,request.id)).rejects.toThrow('no longer actionable');
    const {rows}=await db.query<{count:string}>(
      "SELECT count(*)::text AS count FROM staff_shift_swap_events WHERE request_id=$1 AND status='EXPIRED'",[request.id]);
    expect(rows[0].count).toBe('1');
  });
  it('rejects cross-tenant actions and repeated / competing approvals',async()=>{
    const request=await propose();
    await call('ACCEPT',bob,request.id);
    await expect(call('APPROVE',outsider,request.id,null,null,null,otherRestaurant)).rejects.toThrow('not found');
    const attempts=await Promise.allSettled([
      call('APPROVE',manager,request.id),call('APPROVE',manager,request.id),
    ]);
    expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(attempts.filter(r=>r.status==='rejected')).toHaveLength(1);
    expect(await assigned(aShift)).toMatchObject({member_id:bob,version:2});
  });
});

it('validates request and decision payloads',()=>{
  expect(swapCreateSchema.safeParse({
    requesterShiftId:aShift,invitedShiftId:bShift,invitedMemberId:bob,
  }).success).toBe(true);
  expect(swapDecisionSchema.safeParse({action:'APPROVE',requestId:aShift}).success).toBe(true);
  expect(swapDecisionSchema.safeParse({action:'HACK',requestId:aShift}).success).toBe(false);
});
