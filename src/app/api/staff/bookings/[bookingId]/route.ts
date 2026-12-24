import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { DomainError } from '@/lib/errors';
import { changeBooking } from '@/services/reservations';
import { bookingActionSchema, bookingIdSchema } from '@/services/reservations/logic';

type Context = { params: Promise<{ bookingId: string }> };

async function access(context: Context) {
  const actor = await requireRestaurantAccess(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ORDERS_WAITER_UPDATE);
  const { bookingId } = await context.params;
  if (!bookingIdSchema.safeParse(bookingId).success) throw new DomainError('Invalid booking ID.', 400);
  return { actor, bookingId };
}

export async function PATCH(request: Request, context: Context) {
  try {
    const { actor, bookingId } = await access(context);
    return NextResponse.json({ booking: await changeBooking(actor, bookingId, 'EDIT', await request.json()) });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { actor, bookingId } = await access(context);
    const parsed = bookingActionSchema.safeParse(await request.json());
    if (!parsed.success) throw new DomainError('Invalid booking action.', 400);
    return NextResponse.json({ booking: await changeBooking(actor, bookingId, parsed.data.action, parsed.data) });
  } catch (err) {
    return jsonError(err);
  }
}
