import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRestaurantAccess: vi.fn(),
  adjustIngredientStock: vi.fn(),
  listInventoryWastageReport: vi.fn(),
}));

vi.mock('@/lib/auth/session', () => ({
  requireRestaurantAccess: mocks.requireRestaurantAccess,
}));

vi.mock('@/services/inventory', () => ({
  adjustIngredientStock: mocks.adjustIngredientStock,
  listInventoryWastageReport: mocks.listInventoryWastageReport,
}));

vi.mock('@/lib/http/responses', () => ({
  getClientIp: () => null,
  jsonError: (error: unknown) =>
    new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    }),
}));

import { GET, POST } from '@/app/api/admin/inventory/wastage/route';
import { PERMISSIONS } from '@/lib/permissions/rbac';

describe('inventory wastage route permissions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireRestaurantAccess.mockRejectedValue(new Error('Forbidden'));
  });

  it('requires authorised inventory-view roles before returning a report', async () => {
    const response = await GET(new Request('http://localhost/api/admin/inventory/wastage'));

    expect(response.status).toBe(403);
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(
      ['OWNER', 'MANAGER'],
      PERMISSIONS.INVENTORY_VIEW
    );
    expect(mocks.listInventoryWastageReport).not.toHaveBeenCalled();
  });

  it('requires inventory-manage permission before recording wastage', async () => {
    const response = await POST(
      new Request('http://localhost/api/admin/inventory/wastage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ingredientId: 'ingredient-1',
          quantity: 1,
          reason: 'SPOILAGE',
        }),
      })
    );

    expect(response.status).toBe(403);
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(
      ['OWNER', 'MANAGER'],
      PERMISSIONS.INVENTORY_MANAGE
    );
    expect(mocks.adjustIngredientStock).not.toHaveBeenCalled();
  });
});
