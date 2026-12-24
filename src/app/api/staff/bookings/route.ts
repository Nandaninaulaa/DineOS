import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { DomainError } from '@/lib/errors';
import { listBookings, changeBooking } from '@/services/reservations';
import { bookingFilterSchema } from '@/services/reservations/logic';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ORDERS_WAITER_UPDATE);
    const params = new URL(request.url).searchParams;
    const parsed = bookingFilterSchema.safeParse({
      date: params.get('date') || undefined, status: params.get('status') || undefined,
    });
    if (!parsed.success) throw new DomainError('Invalid booking filters.', 400);
    return NextResponse.json(await listBookings(actor.restaurantId, parsed.data), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ORDERS_WAITER_UPDATE);
    const booking = await changeBooking(actor, null, 'CREATE', await request.json());
    return NextResponse.json({ booking }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
