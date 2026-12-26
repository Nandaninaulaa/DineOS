import { describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/staff/attendance/route';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { requireSupabaseDb } from '@/lib/db';

vi.mock('@/lib/auth/session', () => ({ requireRestaurantAccess: vi.fn() }));
vi.mock('@/lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/db')>(),
  requireSupabaseDb: vi.fn(),
}));

describe('attendance GET scope', () => {
  it.each(['OWNER', 'MANAGER', 'WAITER', 'KITCHEN'] as const)('scopes %s records to the active membership and restaurant', async (role) => {
    const rows = [
      { id: 'staff-a', restaurant_id: 'a', member_id: 'staff', user_id: 'other', clock_out_at: null },
      { id: 'own-a', restaurant_id: 'a', member_id: 'member-a', user_id: 'same', clock_out_at: '2026-12-26T12:00:00Z' },
      { id: 'own-b', restaurant_id: 'b', member_id: 'member-b', user_id: 'same', clock_out_at: null },
    ];
    const actor = { role, restaurantId: 'a', memberId: 'member-a', userId: 'same' };
    vi.mocked(requireRestaurantAccess).mockResolvedValue(actor as Awaited<ReturnType<typeof requireRestaurantAccess>>);
    const from = vi.fn((table: string) => {
      let data = table === 'staff_attendance' ? [...rows] : [];
      const query = {
        select: () => query,
        eq: (key: string, value: string) => {
          data = data.filter((row) => row[key as keyof typeof row] === value);
          return query;
        },
        or: () => query,
        order: () => query,
        in: () => query,
        returns: async () => ({ data, error: null }),
        maybeSingle: async () => ({ data: { timezone: 'UTC' }, error: null }),
      };
      return query;
    });
    vi.mocked(requireSupabaseDb).mockReturnValue({ from } as unknown as ReturnType<typeof requireSupabaseDb>);
    const read = async (scope: string) => {
      const response = await GET(new Request('http://localhost/api/staff/attendance' + scope));
      expect(response.status).toBe(200);
      return (await response.json()).records.map((record: { id: string }) => record.id);
    };
    expect(await read('')).toEqual(['own-a']);
    expect(await read('?scope=self')).toEqual(['own-a']);
    expect(await read('?scope=invalid')).toEqual(['own-a']);
    expect(await read('?scope=')).toEqual(['own-a']);
    expect(await read('?scope=restaurant')).toEqual(role === 'OWNER' || role === 'MANAGER' ? ['staff-a', 'own-a'] : ['own-a']);
    vi.mocked(requireRestaurantAccess).mockResolvedValue({ ...actor, restaurantId: 'b', memberId: 'member-b' } as Awaited<ReturnType<typeof requireRestaurantAccess>>);
    expect(await read('?scope=self')).toEqual(['own-b']);
    expect(await read('?scope=restaurant')).toEqual(['own-b']);
  });
});
