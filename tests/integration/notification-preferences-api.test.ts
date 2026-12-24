import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberRole } from '@/lib/permissions/rbac';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), from: vi.fn() }));
vi.mock('@/lib/auth/session', () => {
  class AuthError extends Error {
    constructor(message: string, readonly statusCode = 401) { super(message); }
  }
  return { AuthError, requireRestaurantAccess: mocks.auth };
});
vi.mock('@/lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/db')>(),
  requireSupabaseDb: () => ({ from: mocks.from }),
}));

import { GET, PATCH } from '@/app/api/notification-preferences/route';
import { AuthError } from '@/lib/auth/session';

type Row = { id: string; restaurant_id?: string; user_id?: string; notification_preferences: unknown };
let tables: Record<string, Row[]>;
const actor = (role: MemberRole) => ({
  role, restaurantId: 'a', memberId: 'ma', userId: 'ua', permissions: [],
});
const url = 'http://localhost/api/notification-preferences';
const read = (workflow: string) => GET(new Request(url + '?workflow=' + workflow + '&restaurantId=b&memberId=mb&userId=ub'));
const write = (workflow: string, scope: string) => PATCH(new Request(url, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ workflow, scope, restaurantId: 'b', memberId: 'mb', userId: 'ub',
    preferences: { NEW_ORDER: { inApp: false } } }),
}));

beforeEach(() => {
  tables = {
    restaurants: [
      { id: 'a', notification_preferences: {} },
      { id: 'b', notification_preferences: { KITCHEN: { NEW_ORDER: { inApp: false } } } },
    ],
    restaurant_members: [
      { id: 'ma', restaurant_id: 'a', user_id: 'ua', notification_preferences: {} },
      { id: 'mb', restaurant_id: 'b', user_id: 'ub', notification_preferences: { KITCHEN: { NEW_ORDER: { sound: true } } } },
    ],
  };
  mocks.from.mockImplementation((table: string) => {
    let rows = tables[table];
    let changes: Partial<Row> | undefined;
    const finish = () => {
      if (rows.length !== 1) return { data: null, error: null };
      if (changes) Object.assign(rows[0], changes);
      return { data: structuredClone(rows[0]), error: null };
    };
    const query = {
      select: () => query,
      eq: (key: keyof Row, value: string) => {
        rows = rows.filter(row => row[key] === value);
        return query;
      },
      update: (value: Partial<Row>) => { changes = value; return query; },
      single: async () => finish(),
      maybeSingle: async () => finish(),
    };
    return query;
  });
});

describe('notification preferences API with real preference service', () => {
  it.each([['KITCHEN', 'KITCHEN', 'FLOOR'], ['WAITER', 'FLOOR', 'KITCHEN']] as const)(
    '%s can read and update only its own workflow', async (role, allowed, forbidden) => {
      mocks.auth.mockResolvedValue(actor(role));
      expect((await read(forbidden)).status).toBe(403);
      expect((await write(forbidden, 'personal')).status).toBe(403);
      expect(mocks.from).not.toHaveBeenCalled();
      expect((await read(allowed)).status).toBe(200);
      expect((await write(allowed, 'personal')).status).toBe(200);
      expect((await (await read(allowed)).json()).effective.NEW_ORDER.inApp).toBe(false);
      expect(mocks.auth).toHaveBeenCalledWith(['KITCHEN', 'WAITER', 'MANAGER', 'OWNER']);
    },
  );

  it.each([['KITCHEN', 'KITCHEN'], ['WAITER', 'FLOOR']] as const)(
    '%s cannot modify restaurant defaults', async (role, workflow) => {
      mocks.auth.mockResolvedValue(actor(role));
      expect((await write(workflow, 'defaults')).status).toBe(403);
      expect(mocks.from).not.toHaveBeenCalled();
      expect(tables.restaurants[0].notification_preferences).toEqual({});
    },
  );

  it.each(['OWNER', 'MANAGER'] as const)('%s can modify own defaults but not another tenant', async role => {
    mocks.auth.mockResolvedValue(actor(role));
    const other = structuredClone(tables.restaurants[1]);
    const otherMember = structuredClone(tables.restaurant_members[1]);
    const before = await (await read('KITCHEN')).json();
    expect(before.defaults.NEW_ORDER.inApp).toBe(true);
    expect(before.personal).toEqual({});
    expect(before.canManageDefaults).toBe(true);
    expect((await write('KITCHEN', 'defaults')).status).toBe(200);
    expect((await (await read('KITCHEN')).json()).defaults.NEW_ORDER.inApp).toBe(false);
    expect((await write('FLOOR', 'personal')).status).toBe(200);
    expect(tables.restaurant_members[0].notification_preferences).toEqual({ FLOOR: { NEW_ORDER: { inApp: false } } });
    expect(tables.restaurants[1]).toEqual(other);
    expect(tables.restaurant_members[1]).toEqual(otherMember);
  });

  it('rejects unauthenticated callers before database access', async () => {
    mocks.auth.mockRejectedValue(new AuthError('Authentication required.', 401));
    expect((await read('KITCHEN')).status).toBe(401);
    expect((await write('KITCHEN', 'personal')).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
