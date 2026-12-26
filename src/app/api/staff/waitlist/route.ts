import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { listWaitlistGuidance } from '@/services/reservations';

// Staff-only endpoint. Never expose contact details through public/customer APIs.
export async function GET() {
  try {
    const actor = await requireRestaurantAccess(
      ['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ORDERS_WAITER_UPDATE
    );
    return NextResponse.json(await listWaitlistGuidance(actor.restaurantId), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return jsonError(err);
  }
}
