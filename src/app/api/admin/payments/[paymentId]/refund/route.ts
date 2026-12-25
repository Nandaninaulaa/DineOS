import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { refundPaymentRecord } from '@/services/payments';

export async function POST(
  request: Request,
  context: { params: Promise<{ paymentId: string }> }
) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.PAYMENTS_REFUND);
    const { paymentId } = await context.params;
    const body = await request.json();
    const result = await refundPaymentRecord(actor, paymentId, body, getClientIp(request));
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
