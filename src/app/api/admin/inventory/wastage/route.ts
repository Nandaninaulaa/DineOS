import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { adjustIngredientStock, listInventoryWastageReport } from '@/services/inventory';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(
      ['OWNER', 'MANAGER'],
      PERMISSIONS.INVENTORY_VIEW
    );
    const url = new URL(request.url);
    const report = await listInventoryWastageReport(actor.restaurantId, {
      from: url.searchParams.get('from'),
      to: url.searchParams.get('to'),
    });
    return NextResponse.json(report, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(
      ['OWNER', 'MANAGER'],
      PERMISSIONS.INVENTORY_MANAGE
    );
    const body = await request.json();
    if (typeof body.ingredientId !== 'string' || !body.ingredientId) {
      throw new DomainError('Select an ingredient for this wastage entry', 400);
    }

    const result = await adjustIngredientStock(
      actor,
      body.ingredientId,
      {
        movementType: 'WASTAGE',
        quantityDelta: body.quantity,
        wastageReason: body.reason,
        notes: body.notes,
      },
      getClientIp(request)
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
