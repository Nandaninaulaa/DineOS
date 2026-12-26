import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { getRestaurantMenuMargins, updateRestaurantMarginTarget } from '@/services/inventory/margins-service';
import { marginTargetSchema } from '@/lib/validations/schemas';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_VIEW);
    const result = await getRestaurantMenuMargins(actor.restaurantId);
    return NextResponse.json(
      { ...result, canEditTarget: actor.role === 'OWNER' },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return jsonError(error);
  }
}

/** The owner's target is persistent per restaurant, not a client-side heuristic. */
export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER'], PERMISSIONS.SETTINGS_MANAGE);
    const parsed = marginTargetSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: 'Target must be between 0 and 100 percent.' }, { status: 400 });
    const targetCostPercent = await updateRestaurantMarginTarget(actor.restaurantId, parsed.data.targetCostPercent);
    return NextResponse.json({ targetCostPercent });
  } catch (error) {
    return jsonError(error);
  }
}
