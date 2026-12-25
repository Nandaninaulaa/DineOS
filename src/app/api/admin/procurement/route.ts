import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { listProcurement } from '@/services/procurement';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_MANAGE);
    const search = new URL(request.url).searchParams.get('search') || '';
    return NextResponse.json(await listProcurement(actor.restaurantId, search), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) { return jsonError(err); }
}
