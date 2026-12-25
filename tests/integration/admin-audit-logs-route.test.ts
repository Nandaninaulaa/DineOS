import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRestaurantAccess: vi.fn(),
  listRestaurantAuditLogs: vi.fn(),
}));

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number; headers?: Record<string, string> }) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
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

vi.mock('@/services/audit', () => ({
  listRestaurantAuditLogs: mocks.listRestaurantAuditLogs,
}));

import { AuthError } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { GET } from '@/app/api/admin/audit-logs/route';

const ACTOR_USER_ID = '11111111-1111-4111-8111-111111111111';

const actor = (role: string, restaurantId = 'rest-1') => ({
  memberId: 'member-1',
  restaurantId,
  restaurantSlug: 'spice-route',
  restaurantName: 'Spice Route',
  userId: 'user-1',
  fullName: 'Owner User',
  email: 'owner@example.com',
  role,
  status: 'ACTIVE',
  permissions: [],
  authMethod: 'SUPABASE' as const,
});

const payload = {
  logs: [
    {
      id: 'audit-1',
      createdAt: '2026-01-10T10:00:00.000Z',
      actorName: 'Asha Rao',
      action: 'TABLE_UPDATED',
      entityType: 'restaurant_table',
      entityId: 'table-1',
      metadata: { tableNumber: 'T1', capacity: 4 },
    },
  ],
  total: 1,
  page: 1,
  pageSize: 25,
  filterOptions: {
    actions: ['TABLE_UPDATED'],
    actors: [{ userId: ACTOR_USER_ID, name: 'Asha Rao' }],
  },
};

const req = (path: string) => new Request(`http://localhost${path}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRestaurantAccess.mockResolvedValue(actor('OWNER'));
  mocks.listRestaurantAuditLogs.mockResolvedValue(payload);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/admin/audit-logs', () => {
  it('requires OWNER and scopes the query to the authenticated restaurant', async () => {
    const res = await GET(
      req(
        `/api/admin/audit-logs?restaurantId=rest-2&from=2026-01-01&to=2026-01-31&action=TABLE_UPDATED&actorUserId=${ACTOR_USER_ID}&page=2&pageSize=50`
      )
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(payload);
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(['OWNER']);
    expect(mocks.listRestaurantAuditLogs).toHaveBeenCalledWith('rest-1', {
      from: '2026-01-01',
      to: '2026-01-31',
      action: 'TABLE_UPDATED',
      actorUserId: ACTOR_USER_ID,
      page: 2,
      pageSize: 50,
    });
  });

  it('ignores a client restaurantId and applies safe pagination defaults', async () => {
    const res = await GET(req('/api/admin/audit-logs?restaurantId=rest-2'));

    expect(res.status).toBe(200);
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(['OWNER']);
    expect(mocks.listRestaurantAuditLogs).toHaveBeenCalledWith('rest-1', {
      page: 1,
      pageSize: 25,
    });
  });

  it('returns 401 and 403 for unauthenticated or non-owner callers', async () => {
    mocks.requireRestaurantAccess.mockRejectedValueOnce(
      new AuthError('Active restaurant membership required', 401)
    );
    const unauthenticated = await GET(req('/api/admin/audit-logs'));
    expect(unauthenticated.status).toBe(401);
    expect(await unauthenticated.json()).toEqual({
      error: 'Active restaurant membership required',
    });

    mocks.requireRestaurantAccess.mockRejectedValueOnce(
      new AuthError('Role MANAGER is not authorized for this action', 403)
    );
    const manager = await GET(req('/api/admin/audit-logs'));
    expect(manager.status).toBe(403);
    expect(await manager.json()).toEqual({
      error: 'Role MANAGER is not authorized for this action',
    });

    expect(mocks.requireRestaurantAccess).toHaveBeenLastCalledWith(['OWNER']);
    expect(mocks.listRestaurantAuditLogs).not.toHaveBeenCalled();
  });

  it('rejects invalid dates, ranges, actions, actor ids and pagination with 400', async () => {
    const badQueries = [
      'from=2026-02-31',
      'to=2026-13-01',
      'from=2026-01-01T00:00:00Z',
      'from=2026-05-02&to=2026-05-01',
      'action=table_updated',
      'action=TABLE%20UPDATED',
      'actorUserId=not-a-uuid',
      'page=0',
      'page=1.5',
      'page=999999999',
      'pageSize=9',
      'pageSize=101',
      'pageSize=25.5',
      'pageSize=999999999',
    ];

    for (const query of badQueries) {
      const res = await GET(req(`/api/admin/audit-logs?${query}`));
      expect(res.status, query).toBe(400);
      const body = await res.json();
      expect(body.error, query).toBeTruthy();
    }

    expect(mocks.listRestaurantAuditLogs).not.toHaveBeenCalled();
  });

  it('maps service domain errors through jsonError and hides unexpected failures', async () => {
    mocks.listRestaurantAuditLogs.mockRejectedValueOnce(
      new DomainError('Restaurant not found.', 404)
    );
    const notFound = await GET(req('/api/admin/audit-logs'));
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ error: 'Restaurant not found.' });

    mocks.listRestaurantAuditLogs.mockRejectedValueOnce(
      new Error('Database password leaked in internal error')
    );
    const unexpected = await GET(req('/api/admin/audit-logs'));
    expect(unexpected.status).toBe(500);
    expect(await unexpected.json()).toEqual({
      error: 'An unexpected server error occurred. Please try again.',
    });
  });
});
