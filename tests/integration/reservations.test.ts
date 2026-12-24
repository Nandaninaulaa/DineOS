import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { bookingInputSchema, dateQueryBounds, localDateSchema, restaurantDate, restaurantLocalInput } from '@/services/reservations/logic';

const restaurant = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const table = '33333333-3333-4333-8333-333333333333';
const otherTable = '44444444-4444-4444-8444-444444444444';
const db = new PGlite();
const hours = Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(d => [d, '09:00-23:00']));
const input = {
  kind: 'RESERVATION', guestName: 'Example Guest', contact: 'example@example.test', notes: '',
  partySize: 3, durationMinutes: 90, tableId: table, localStart: '2035-06-01T12:00',
};
async function call(restaurantId: string, id: string | null, action: string, data: unknown) {
  const result = await db.query<{ booking: { id: string; status: string; starts_at: string; table_session_id: string | null } }>(
    'SELECT rpc_floor_booking($1::uuid, $2::uuid, $3, $4::jsonb) AS booking',
    [restaurantId, id, action, JSON.stringify(data)]
  );
  return result.rows[0].booking;
}
beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE restaurants(id uuid PRIMARY KEY, timezone text, opening_hours jsonb);
    CREATE TABLE restaurant_tables(id uuid PRIMARY KEY, restaurant_id uuid, capacity int, is_active boolean);
    CREATE TABLE table_sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid, table_id uuid, status text);
    CREATE UNIQUE INDEX one_session ON table_sessions(table_id) WHERE status = 'ACTIVE';
  `);
  await db.exec(await readFile('supabase/migrations/00006_reservations_waitlist.sql', 'utf8'));
  await db.query('INSERT INTO restaurants VALUES ($1, $2, $3), ($4, $2, $3)',
    [restaurant, 'Asia/Kolkata', JSON.stringify(hours), other]);
  await db.query('INSERT INTO restaurant_tables VALUES ($1, $2, 4, true), ($3, $4, 8, true)',
    [table, restaurant, otherTable, other]);
}, 30000);
afterAll(async () => { await db.close(); });

describe('booking transactions', () => {
  it('checks capacity, tenant ownership, hours and overlapping windows', async () => {
    await expect(call(restaurant, null, 'CREATE', { ...input, partySize: 5 })).rejects.toThrow('Party exceeds');
    await expect(call(restaurant, null, 'CREATE', { ...input, tableId: otherTable })).rejects.toThrow('Active table not found');
    await expect(call(restaurant, null, 'CREATE', { ...input, localStart: '2035-06-01T22:00' })).rejects.toThrow('opening hours');
    const booking = await call(restaurant, null, 'CREATE', input);
    expect(booking.status).toBe('PENDING');
    expect(new Date(booking.starts_at).toISOString()).toBe('2035-06-01T06:30:00.000Z');
    await expect(call(restaurant, null, 'CREATE', { ...input, localStart: '2035-06-01T13:00' })).rejects.toThrow('reserved');
    const adjacent = await call(restaurant, null, 'CREATE', { ...input, localStart: '2035-06-01T13:30' });
    expect(adjacent.status).toBe('PENDING');
    await expect(call(other, booking.id, 'CANCEL', {})).rejects.toThrow('Booking not found');
    await call(restaurant, booking.id, 'CANCEL', {});
    expect((await call(restaurant, null, 'CREATE', input)).status).toBe('PENDING');
  });
  it('enforces transitions and edits without changing booking kind', async () => {
    const booking = await call(restaurant, null, 'CREATE', { ...input, localStart: '2035-06-02T12:00' });
    await expect(call(restaurant, booking.id, 'SEAT', {})).rejects.toThrow('Confirm');
    await expect(call(restaurant, booking.id, 'EDIT', { kind: 'WAITLIST' })).rejects.toThrow('kind');
    expect((await call(restaurant, booking.id, 'CONFIRM', {})).status).toBe('CONFIRMED');
    expect((await call(restaurant, booking.id, 'NO_SHOW', {})).status).toBe('NO_SHOW');
    await expect(call(restaurant, booking.id, 'CONFIRM', {})).rejects.toThrow('transition');
  });
  it('opens one dining session when seating a waitlisted party', async () => {
    await db.query('UPDATE restaurants SET opening_hours = $1 WHERE id = $2',
      [JSON.stringify(Object.fromEntries(Object.keys(hours).map(d => [d, '00:00-23:59']))), restaurant]);
    const booking = await call(restaurant, null, 'CREATE', { kind: 'WAITLIST', guestName: 'Walk-in', partySize: 2, durationMinutes: 30 });
    expect(booking.status).toBe('WAITING');
    const seated = await call(restaurant, booking.id, 'SEAT', { tableId: table });
    expect(seated.status).toBe('SEATED');
    expect(seated.table_session_id).toBeTruthy();
    await expect(call(restaurant, booking.id, 'SEAT', { tableId: table })).rejects.toThrow('Confirm');
    const second = await call(restaurant, null, 'CREATE', { kind: 'WAITLIST', guestName: 'Second', partySize: 2, durationMinutes: 30 });
    await expect(call(restaurant, second.id, 'SEAT', { tableId: table })).rejects.toThrow('active dining session');
  });
  it('handles overnight hours and DST gaps', async () => {
    const result = await db.query<{ ok: boolean }>(
      "SELECT floor_within_hours('2035-06-02 01:00+00', 30, 'UTC', '{\"fri\":\"22:00-03:00\"}') AS ok"
    );
    expect(result.rows[0].ok).toBe(true);
    await db.query('UPDATE restaurants SET timezone = $1, opening_hours = $2 WHERE id = $3',
      ['America/New_York', JSON.stringify(hours), restaurant]);
    await expect(call(restaurant, null, 'CREATE', { ...input, localStart: '2035-03-11T02:30' })).rejects.toThrow('does not exist');
  });
});

describe('booking input and local dates', () => {
  it('validates party sizes, duration, dates and required table selection', () => {
    expect(bookingInputSchema.safeParse(input).success).toBe(true);
    for (const change of [{ partySize: 0 }, { durationMinutes: 10 }, { tableId: '' }, { localStart: '2035-02-30T12:00' }]) {
      expect(bookingInputSchema.safeParse({ ...input, ...change }).success).toBe(false);
    }
    expect(localDateSchema.safeParse('2035-02-30').success).toBe(false);
  });
  it('groups instants by restaurant date across midnight and DST', () => {
    expect(restaurantDate('2035-06-01T20:00:00Z', 'Asia/Kolkata')).toBe('2035-06-02');
    expect(restaurantLocalInput('2035-03-11T07:30:00Z', 'America/New_York')).toBe('2035-03-11T03:30');
    expect(dateQueryBounds('2035-06-01').from).toBe('2035-05-31T00:00:00.000Z');
  });
});
