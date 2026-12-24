import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(), list: vi.fn(), change: vi.fn(),
}));
vi.mock('@/lib/auth/session', () => ({
  AuthError: class AuthError extends Error { statusCode = 403; },
  requireRestaurantAccess: mocks.access,
}));
vi.mock('@/services/reservations', () => ({
  listBookings: mocks.list, changeBooking: mocks.change,
}));
import { GET, POST } from '@/app/api/staff/bookings/route';
import { POST as action } from '@/app/api/staff/bookings/[bookingId]/route';
import { PERMISSIONS } from '@/lib/permissions/rbac';

const actor = { restaurantId: 'active-restaurant', role: 'WAITER' };
const id = '33333333-3333-4333-8333-333333333333';
beforeEach(() => {
  mocks.access.mockReset().mockResolvedValue(actor);
  mocks.list.mockReset().mockResolvedValue({ bookings: [], timezone: 'UTC' });
  mocks.change.mockReset().mockResolvedValue({ id });
});

describe('booking routes', () => {
  it('uses the active restaurant and requires floor permissions', async () => {
    const res = await GET(new Request('http://localhost/api/staff/bookings?restaurantId=other&date=2035-06-01&status=WAITING'));
    expect(res.status).toBe(200);
    expect(mocks.access).toHaveBeenCalledWith(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ORDERS_WAITER_UPDATE);
    expect(mocks.list).toHaveBeenCalledWith('active-restaurant', { date: '2035-06-01', status: 'WAITING' });
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });
  it('rejects invalid filters and does not access data when permission is denied', async () => {
    expect((await GET(new Request('http://localhost/api/staff/bookings?date=2035-02-30'))).status).toBe(400);
    mocks.access.mockRejectedValue(new (await import('@/lib/auth/session')).AuthError('Denied'));
    expect((await GET(new Request('http://localhost/api/staff/bookings'))).status).toBe(403);
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it('passes the authenticated actor to writes and validates actions', async () => {
    const create = await POST(new Request('http://localhost/api/staff/bookings', {
      method: 'POST', body: JSON.stringify({ restaurantId: 'other' }),
    }));
    expect(create.status).toBe(201);
    expect(mocks.change).toHaveBeenCalledWith(actor, null, 'CREATE', { restaurantId: 'other' });
    const invalid = await action(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ action: 'DELETE' }),
    }), { params: Promise.resolve({ bookingId: id }) });
    expect(invalid.status).toBe(400);
    expect(mocks.change).toHaveBeenCalledTimes(1);
  });
});
