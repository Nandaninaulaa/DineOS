import { NextResponse } from 'next/server';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { checkRateLimit, RATE_LIMIT_POLICIES, rateLimitResponse } from '@/lib/security/rate-limit';
import { customerRequestSchema } from '@/lib/validations/schemas';
import { createOrTouchAlert, listSessionRequests } from '@/services/alerts';
import { buildAlertDedupeKey } from '@/services/orders/logic';
import { getValidatedDiningContext } from '@/services/tables';

export async function GET() {
  try {
    const dining = await getValidatedDiningContext();
    if (!dining) {
      return NextResponse.json({ requests: [] });
    }
    const requests = await listSessionRequests(dining.restaurant.id, dining.session.id);
    return NextResponse.json({ requests });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const dining = await getValidatedDiningContext();
    if (!dining) {
      return NextResponse.json(
        { error: 'Join a table QR session first to send a waiter or bill request.' },
        { status: 401 }
      );
    }

    const ip = getClientIp(request);
    const rl = await checkRateLimit(
      `cust-req:${dining.session.id}:${ip || 'local'}`,
      RATE_LIMIT_POLICIES.customerRequest
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Request already sent recently. Floor staff is on the way.');
    }

    const body = await request.json();
    const parsed = customerRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid request type' },
        { status: 400 }
      );
    }

    const { type, note } = parsed.data;
    const isBill = type === 'BILL_REQUEST';
    const title = isBill
      ? `Bill requested · Table ${dining.table.tableNumber}`
      : `Waiter called · Table ${dining.table.tableNumber}`;
    const description =
      note?.trim() ||
      (isBill
        ? `Table ${dining.table.tableNumber} asked for their consolidated bill.`
        : `Guest at Table ${dining.table.tableNumber} requested table assistance.`);

    const result = await createOrTouchAlert({
      restaurantId: dining.restaurant.id,
      type,
      title,
      description,
      relatedEntityType: 'table_session',
      relatedEntityId: dining.session.id,
      dedupeKey: buildAlertDedupeKey(type, dining.session.id),
    });

    return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
  } catch (err) {
    return jsonError(err);
  }
}
