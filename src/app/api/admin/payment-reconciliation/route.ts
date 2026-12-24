import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { getPaymentReconciliation } from '@/services/payments/reconciliation-data';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.PAYMENTS_VIEW);
    return NextResponse.json(await getPaymentReconciliation(actor.restaurantId, new URL(request.url).searchParams));
  } catch (err) {
    return jsonError(err);
  }
}

