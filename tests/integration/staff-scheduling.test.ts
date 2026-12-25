import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { addDays, localDate, localInput, scheduleActionSchema, weekStart } from '@/services/scheduling/logic';

const db = new PGlite();
const restaurant = '11111111-1111-4111-8111-111111111111';
const member = '22222222-2222-4222-8222-222222222222';
const inactive = '33333333-3333-4333-8333-333333333333';
async function call(action: string, data: unknown, id: string | null = null, memberId = member) {
  const result = await db.query<{ result: Array<{ id: string; version: number; status: string; starts_at: string }> }>(
    'SELECT rpc_staff_schedule($1,$2,$3,$4,$5::jsonb) AS result',
    [restaurant, memberId, id, action, JSON.stringify(data)]
  );
  return result.rows[0].result;
}
const shift = { localStart: '2035-03-04T09:00', localEnd: '2035-03-04T17:00', weeks: 2, notes: '' };
beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE restaurants(id uuid PRIMARY KEY, timezone text);
    CREATE TABLE restaurant_members(id uuid PRIMARY KEY, restaurant_id uuid, role text, status text);
  `);
  await db.exec(await readFile('supabase/migrations/00010_staff_shift_scheduling.sql', 'utf8'));
  await db.query("INSERT INTO restaurants VALUES ($1,'America/New_York')", [restaurant]);
  await db.query("INSERT INTO restaurant_members VALUES ($1,$2,'WAITER','ACTIVE'),($3,$2,'WAITER','SUSPENDED')",
    [member, restaurant, inactive]);
}, 30000);
afterAll(async () => { await db.close(); });

describe('shift scheduling transactions', () => {
  it('creates weekly local shifts across DST and rejects overlaps and inactive staff', async () => {
    const shifts = await call('CREATE', shift);
    expect(shifts).toHaveLength(2);
    expect(shifts[0].starts_at).toContain('14:00:00');
    expect(shifts[1].starts_at).toContain('13:00:00');
    await expect(call('CREATE', { ...shift, weeks: 1 })).rejects.toThrow('overlapping');
    await expect(call('CREATE', shift, null, inactive)).rejects.toThrow('active staff');
    await expect(call('CREATE', { ...shift, localStart: '2035-03-11T02:30', localEnd: '2035-03-11T04:00', weeks: 1 })).rejects.toThrow('nonexistent');
  });
  it('rejects stale changes and preserves published shifts', async () => {
    const shifts = await call('CREATE', { ...shift, localStart: '2035-04-01T09:00', localEnd: '2035-04-01T17:00', weeks: 1 });
    const s = shifts[0];
    const results = await Promise.allSettled([
      call('PUBLISH', { version: s.version }, s.id),
      call('CANCEL', { version: s.version }, s.id),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
  });
  it('enforces weekly availability and blocked windows', async () => {
    await call('AVAILABILITY', { version: 0, rules: [
      { kind: 'AVAILABLE', day: 1, startMinute: 540, endMinute: 1020 },
      { kind: 'UNAVAILABLE', day: 1, startMinute: 720, endMinute: 780 },
    ] });
    await expect(call('AVAILABILITY', { version: 0, rules: [] })).rejects.toThrow('changed');
    await expect(call('CREATE', { ...shift, localStart: '2035-04-02T10:00', localEnd: '2035-04-02T14:00', weeks: 1 })).rejects.toThrow('availability');
    const result = await call('CREATE', { ...shift, localStart: '2035-04-02T09:00', localEnd: '2035-04-02T12:00', weeks: 1 });
    expect(result[0].status).toBe('DRAFT');
  });
});
it('groups dates locally and validates ranges', () => {
  expect(localDate('2035-06-01T20:00:00Z', 'Asia/Kolkata')).toBe('2035-06-02');
  expect(localInput('2035-03-11T13:00:00Z', 'America/New_York')).toBe('2035-03-11T09:00');
  expect(weekStart('2035-06-03')).toBe('2035-05-28');
  expect(addDays('2035-03-10', 2)).toBe('2035-03-12');
  expect(scheduleActionSchema.safeParse({ action: 'CREATE', memberId: member, ...shift, weeks: 13 }).success).toBe(false);
});
