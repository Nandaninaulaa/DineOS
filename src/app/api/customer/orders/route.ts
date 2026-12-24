import { NextResponse } from 'next/server';
import {
  getAuthenticatedUser,
  getDiningContextCookie,
} from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { listCustomerOrders, placeCustomerOrder } from '@/services/orders';
import { ORDER_IDEMPOTENCY_HEADER } from '@/services/orders/logic';
import { getValidatedDiningContext } from '@/services/tables';

export async function GET() {
  try {
    const [user, dining, rawCookie] = await Promise.all([
      getAuthenticatedUser(),
      getValidatedDiningContext().catch(() => null),
      getDiningContextCookie(),
    ]);

    const ordersList = await listCustomerOrders({
      tableSessionId: dining?.session.id ?? null,
      customerId: user?.id ?? null,
      guestSessionId: dining?.guestSessionId ?? rawCookie?.guestSessionId ?? null,
    });

    return NextResponse.json({
      orders: ordersList,
      activeSessionId: dining?.session.id ?? null,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const [user, dining] = await Promise.all([
      getAuthenticatedUser(),
      getValidatedDiningContext(),
    ]);

    if (!dining) {
      return NextResponse.json(
        { error: 'Your table session is inactive or expired. Please scan the table QR code again.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const result = await placeCustomerOrder(
      {
        restaurantId: dining.restaurant.id,
        tableId: dining.table.id,
        tableNumber: dining.table.tableNumber,
        tableSessionId: dining.session.id,
        customerId: user?.id ?? dining.customerId ?? null,
        guestSessionId: user ? null : dining.guestSessionId,
      },
      body,
      getClientIp(request),
      request.headers.get(ORDER_IDEMPOTENCY_HEADER)
    );

    return NextResponse.json(
      {
        order: result.order,
        idempotentReplay: result.idempotentReplay,
        idempotencyKey: result.idempotencyKey,
      },
      { status: result.idempotentReplay ? 200 : 201 }
    );
  } catch (err) {
    return jsonError(err);
  }
}
