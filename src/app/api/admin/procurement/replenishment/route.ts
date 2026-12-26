import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { listReplenishmentSuggestions } from '@/services/inventory/replenishment-service';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_MANAGE);
    const suggestions = await listReplenishmentSuggestions(actor.restaurantId);
    return NextResponse.json({ suggestions }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return jsonError(error);
  }
}
