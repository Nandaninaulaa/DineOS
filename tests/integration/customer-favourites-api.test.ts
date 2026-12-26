import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError } from '@/lib/auth/session';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), auth: vi.fn(), list: vi.fn(), save: vi.fn(), remove: vi.fn(),
}));
vi.mock('@/lib/auth/session', () => {
  class AuthError extends Error {
    constructor(message: string, public statusCode = 401) { super(message); }
  }
  return { AuthError, getAuthenticatedUser: mocks.getUser, requireAuth: mocks.auth };
});
vi.mock('@/services/favourites', async (original) => ({
  ...await original<typeof import('@/services/favourites')>(),
  listCustomerFavourites: mocks.list,
  saveCustomerFavourite: mocks.save,
  removeCustomerFavourite: mocks.remove,
}));

import { GET, POST, DELETE } from '@/app/api/customer/favourites/route';

const restaurantId = '11111111-1111-4111-8111-111111111111';
const menuItemId = '22222222-2222-4222-8222-222222222222';
const url = `http://localhost/api/customer/favourites?restaurantId=${restaurantId}`;
const body = (input: object, method: 'POST' | 'DELETE' = 'POST') =>
  new Request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });

beforeEach(() => {
  mocks.getUser.mockResolvedValue({ id: 'account-a' });
  mocks.auth.mockResolvedValue({ id: 'account-a' });
  mocks.list.mockResolvedValue([menuItemId]);
  mocks.save.mockResolvedValue(undefined);
  mocks.remove.mockResolvedValue(undefined);
});

describe('customer favourites API', () => {
  it('requires a real account for mutations and creates no guest identity', async () => {
    mocks.getUser.mockResolvedValue(null);
    mocks.auth.mockRejectedValue(new AuthError('Authentication required', 401));
    expect(await (await GET(new Request(url))).json()).toEqual({ authenticated: false, menuItemIds: [] });
    expect((await POST(body({ restaurantId, menuItemId }))).status).toBe(401);
    expect((await DELETE(body({ restaurantId, menuItemId }, 'DELETE'))).status).toBe(401);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
  it('reads only the logged-in customer and requested restaurant', async () => {
    expect((await GET(new Request(url))).status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith('account-a', restaurantId);
    expect((await GET(new Request(url.replace(restaurantId, 'other')))).status).toBe(400);
  });
  it('uses server identity, not a forged customer ID, for duplicate-safe saves', async () => {
    expect((await POST(body({ restaurantId, menuItemId, customerId: 'account-b' }))).status).toBe(400);
    expect((await POST(body({ restaurantId, menuItemId }))).status).toBe(200);
    expect((await POST(body({ restaurantId, menuItemId }))).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save).toHaveBeenCalledWith('account-a', restaurantId, menuItemId);
  });
  it('removes using authenticated customer scope and validates item IDs', async () => {
    expect((await DELETE(body({ restaurantId, menuItemId }, 'DELETE'))).status).toBe(200);
    expect(mocks.remove).toHaveBeenCalledWith('account-a', restaurantId, menuItemId);
    expect((await DELETE(body({ restaurantId, menuItemId: 'invalid' }, 'DELETE'))).status).toBe(400);
  });
});
