import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { getRestaurantMenuMargins } from '@/services/inventory/margins-service';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_VIEW);
    const rawTarget = new URL(request.url).searchParams.get('target');
    const targetCostPercent = rawTarget === null ? 35 : Number(rawTarget);
    if (!Number.isFinite(targetCostPercent) || targetCostPercent < 0 || targetCostPercent > 100) {
      return NextResponse.json({ error: 'Target ingredient cost must be between 0 and 100 percent.' }, { status: 400 });
    }
    const result = await getRestaurantMenuMargins(actor.restaurantId, targetCostPercent);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
