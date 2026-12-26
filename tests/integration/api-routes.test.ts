import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * API-level integration tests for representative customer, kitchen,
 * waiter/floor and admin routes.
 *
 * Auth and every service are mocked, so these run with no production
 * credentials and never touch production data. What is real here is
 * the route handlers themselves plus the shared jsonError mapping, so
 * status codes, response shapes, tenant scoping (the restaurant id
 * always comes from the authenticated actor, never from the request)
 * and error handling are exercised exactly as deployed.
 */

const mocks = vi.hoisted(() => ({
  requireRestaurantAccess: vi.fn(),
  getCustomerMenuCatalog: vi.fn(),
  getPublicRestaurantBySlug: vi.fn(),
  getValidatedDiningContext: vi.fn(),
  listKitchenOrders: vi.fn(),
  getFloorOverview: vi.fn(),
  getBoardNotificationPreferences: vi.fn(),
  listWorkflowNotificationEvents: vi.fn(),
  createMenuItem: vi.fn(),
  listAdminMenuAndCategories: vi.fn(),
}));

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  },
}));

vi.mock('@/lib/auth/session', () => {
  class AuthError extends Error {
    readonly statusCode: number;
    constructor(message: string, statusCode = 401) {
      super(message);
      this.name = 'AuthError';
      this.statusCode = statusCode;
    }
  }
  return { AuthError, requireRestaurantAccess: mocks.requireRestaurantAccess };
});

vi.mock('@/services/menu', () => ({
  getCustomerMenuCatalog: mocks.getCustomerMenuCatalog,
  createMenuItem: mocks.createMenuItem,
  listAdminMenuAndCategories: mocks.listAdminMenuAndCategories,
}));

vi.mock('@/services/restaurants', () => ({
  getPublicRestaurantBySlug: mocks.getPublicRestaurantBySlug,
}));

vi.mock('@/services/tables', () => ({
  getValidatedDiningContext: mocks.getValidatedDiningContext,
}));

vi.mock('@/services/notifications/preferences-data', () => ({
  getBoardNotificationPreferences: mocks.getBoardNotificationPreferences,
  listWorkflowNotificationEvents: mocks.listWorkflowNotificationEvents,
}));

vi.mock('@/services/orders', () => ({
  listKitchenOrders: mocks.listKitchenOrders,
  getFloorOverview: mocks.getFloorOverview,
}));

import { AuthError } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { GET as customerMenu } from '@/app/api/customer/menu/route';
import { GET as kitchenOrders } from '@/app/api/kitchen/orders/route';
import { GET as staffFloor } from '@/app/api/staff/floor/route';
import {
  GET as adminMenu,
  POST as createAdminMenuItem,
} from '@/app/api/admin/menu/route';

const actor = (role: string, restaurantId = 'rest-1') => ({
  memberId: 'member-1',
  restaurantId,
  restaurantSlug: 'spice-route',
  restaurantName: 'Spice Route',
  userId: 'user-1',
  fullName: 'Test User',
  email: 'test@example.com',
  role,
  status: 'ACTIVE',
  permissions: [],
  authMethod: 'SUPABASE' as const,
});

const req = (path: string, init?: RequestInit) =>
  new Request(`http://localhost${path}`, init);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getBoardNotificationPreferences.mockResolvedValue({});
  mocks.listWorkflowNotificationEvents.mockResolvedValue([]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/customer/menu', () => {
  it('serves the catalog for a validated dining session, scoped to its restaurant', async () => {
    mocks.getValidatedDiningContext.mockResolvedValue({
      restaurant: { id: 'rest-9', name: 'Spice Route' },
      table: { id: 'table-1', number: '4' },
      session: { id: 'session-1' },
    });
    mocks.getCustomerMenuCatalog.mockResolvedValue({
      categories: [{ id: 'cat-1', name: 'Mains' }],
      items: [{ id: 'item-1', name: 'Paneer Tikka' }],
    });

    const res = await customerMenu(req('/api/customer/menu?slug=other-place'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.canOrder).toBe(true);
    expect(body.restaurant.id).toBe('rest-9');
    expect(body.items).toHaveLength(1);
    // The session wins over any slug in the request.
    expect(mocks.getCustomerMenuCatalog).toHaveBeenCalledWith('rest-9');
    expect(mocks.getPublicRestaurantBySlug).not.toHaveBeenCalled();
  });

  it('serves a read-only public menu by slug when there is no session', async () => {
    mocks.getValidatedDiningContext.mockRejectedValue(new Error('no session'));
    mocks.getPublicRestaurantBySlug.mockResolvedValue({
      id: 'rest-2',
      name: 'Spice Route',
    });
    mocks.getCustomerMenuCatalog.mockResolvedValue({ categories: [], items: [] });

    const res = await customerMenu(req('/api/customer/menu?slug=%20Spice-Route%20'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.canOrder).toBe(false);
    expect(body.table).toBeNull();
    expect(mocks.getPublicRestaurantBySlug).toHaveBeenCalledWith('spice-route');
    expect(mocks.getCustomerMenuCatalog).toHaveBeenCalledWith('rest-2');
  });

  it('404s for an unknown slug and for no session + no slug', async () => {
    mocks.getValidatedDiningContext.mockRejectedValue(new Error('no session'));
    mocks.getPublicRestaurantBySlug.mockResolvedValue(null);

    const unknown = await customerMenu(req('/api/customer/menu?slug=nope'));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'Restaurant not found.' });

    const bare = await customerMenu(req('/api/customer/menu'));
    expect(bare.status).toBe(404);
    expect((await bare.json()).error).toMatch(/Scan a table QR code/);
    expect(mocks.getCustomerMenuCatalog).not.toHaveBeenCalled();
  });
});

describe('GET /api/kitchen/orders', () => {
  it('returns tickets for an authorised kitchen actor, scoped to their restaurant', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue(actor('KITCHEN'));
    mocks.listKitchenOrders.mockResolvedValue({
      tickets: [{ id: 'order-1', status: 'PLACED' }],
      overdueThresholdMinutes: 15,
      stockAlerts: [],
    });

    const res = await kitchenOrders(
      req('/api/kitchen/orders?view=history&status=READY&restaurantId=rest-999')
    );
    expect(res.status).toBe(200);
    expect((await res.json()).tickets).toHaveLength(1);
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(
      ['KITCHEN', 'MANAGER', 'OWNER'],
      PERMISSIONS.ORDERS_VIEW
    );
    // Tenant scope comes from the actor, never the query string.
    expect(mocks.listKitchenOrders).toHaveBeenCalledWith('rest-1', 'history', {
      status: 'READY',
      search: undefined,
    }, actor('KITCHEN'));
  });

  it('defaults an unknown view to active', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue(actor('MANAGER'));
    mocks.listKitchenOrders.mockResolvedValue({ tickets: [] });

    const res = await kitchenOrders(req('/api/kitchen/orders?view=bogus'));
    expect(res.status).toBe(200);
    expect(mocks.listKitchenOrders).toHaveBeenCalledWith('rest-1', 'active', {
      status: undefined,
      search: undefined,
    }, actor('MANAGER'));
  });

  it('rejects unauthenticated and insufficient-permission callers', async () => {
    mocks.requireRestaurantAccess.mockRejectedValueOnce(
      new AuthError('Authentication required.', 401)
    );
    const unauthenticated = await kitchenOrders(req('/api/kitchen/orders'));
    expect(unauthenticated.status).toBe(401);
    expect(await unauthenticated.json()).toEqual({
      error: 'Authentication required.',
    });

    mocks.requireRestaurantAccess.mockRejectedValueOnce(
      new AuthError('Insufficient permission.', 403)
    );
    const forbidden = await kitchenOrders(req('/api/kitchen/orders'));
    expect(forbidden.status).toBe(403);
    expect(mocks.listKitchenOrders).not.toHaveBeenCalled();
  });

  it('maps service failures without leaking internals', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue(actor('KITCHEN'));
    mocks.listKitchenOrders.mockRejectedValueOnce(
      new DomainError('Kitchen is closed.', 422)
    );
    const domain = await kitchenOrders(req('/api/kitchen/orders'));
    expect(domain.status).toBe(422);
    expect(await domain.json()).toEqual({ error: 'Kitchen is closed.' });

    mocks.listKitchenOrders.mockRejectedValueOnce(
      new Error('connection string postgres://secret@host/db')
    );
    const unexpected = await kitchenOrders(req('/api/kitchen/orders'));
    expect(unexpected.status).toBe(500);
    const body = await unexpected.json();
    expect(body.error).toMatch(/unexpected server error/i);
    expect(JSON.stringify(body)).not.toContain('secret');
  });
});

describe('GET /api/staff/floor', () => {
  it('returns the floor overview for a waiter, scoped to their restaurant', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue(actor('WAITER', 'rest-7'));
    mocks.getFloorOverview.mockResolvedValue({
      tables: [{ id: 'table-1', status: 'OCCUPIED' }],
    });

    const res = await staffFloor();
    expect(res.status).toBe(200);
    expect((await res.json()).tables).toHaveLength(1);
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(
      ['OWNER', 'MANAGER', 'WAITER'],
      PERMISSIONS.ORDERS_VIEW
    );
    expect(mocks.getFloorOverview).toHaveBeenCalledWith('rest-7');
  });

  it('rejects a kitchen actor without floor access', async () => {
    mocks.requireRestaurantAccess.mockRejectedValue(
      new AuthError('Insufficient permission.', 403)
    );
    const res = await staffFloor();
    expect(res.status).toBe(403);
    expect(mocks.getFloorOverview).not.toHaveBeenCalled();
  });
});

describe('admin menu routes', () => {
  it('GET returns menu + categories for an owner, scoped to their restaurant', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue(actor('OWNER'));
    mocks.listAdminMenuAndCategories.mockResolvedValue({
      categories: [{ id: 'cat-1' }],
      items: [{ id: 'item-1' }],
    });

    const res = await adminMenu();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.categories).toHaveLength(1);
    expect(body.items).toHaveLength(1);
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(
      ['OWNER', 'MANAGER'],
      PERMISSIONS.MENU_MANAGE
    );
    expect(mocks.listAdminMenuAndCategories).toHaveBeenCalledWith('rest-1');
  });

  it('POST creates an item with 201 and passes the actor for tenant scoping', async () => {
    const owner = actor('OWNER');
    mocks.requireRestaurantAccess.mockResolvedValue(owner);
    mocks.createMenuItem.mockResolvedValue({ id: 'item-2', name: 'Dal Tadka' });

    const res = await createAdminMenuItem(
      req('/api/admin/menu', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.7, 10.0.0.1',
        },
        body: JSON.stringify({ name: 'Dal Tadka', restaurantId: 'rest-999' }),
      })
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      item: { id: 'item-2', name: 'Dal Tadka' },
    });
    // The service scopes by actor.restaurantId; a restaurantId in the
    // body cannot move the item into another tenant.
    expect(mocks.createMenuItem).toHaveBeenCalledWith(
      owner,
      { name: 'Dal Tadka', restaurantId: 'rest-999' },
      '203.0.113.7'
    );
  });

  it('POST rejects malformed JSON with 400 instead of a 500', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue(actor('MANAGER'));

    const res = await createAdminMenuItem(
      req('/api/admin/menu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not json',
      })
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/valid JSON/);
    expect(mocks.createMenuItem).not.toHaveBeenCalled();
  });

  it('POST surfaces validation failures from the service', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue(actor('MANAGER'));
    mocks.createMenuItem.mockRejectedValue(
      new DomainError('Price must be greater than zero.', 400)
    );

    const res = await createAdminMenuItem(
      req('/api/admin/menu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Free Lunch', price: 0 }),
      })
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Price must be greater than zero.',
    });
  });

  it('POST rejects unauthenticated callers before reading the body', async () => {
    mocks.requireRestaurantAccess.mockRejectedValue(
      new AuthError('Authentication required.', 401)
    );

    const res = await createAdminMenuItem(
      req('/api/admin/menu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not json',
      })
    );
    expect(res.status).toBe(401);
    expect(mocks.createMenuItem).not.toHaveBeenCalled();
  });
});
