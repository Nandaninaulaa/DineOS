import { NextResponse } from 'next/server';
import {
  getAuthenticatedUser,
  getDiningContextCookie,
  resolveActorContext,
} from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { checkRateLimit, RATE_LIMIT_POLICIES, rateLimitResponse } from '@/lib/security/rate-limit';
import { createRazorpayCheckoutOrder } from '@/services/payments';
import { getValidatedDiningContext } from '@/services/tables';

export async function POST(request: Request) {
  try {
    const [actor, user, dining, rawCookie] = await Promise.all([
      resolveActorContext().catch(() => null),
      getAuthenticatedUser(),
      getValidatedDiningContext().catch(() => null),
      getDiningContextCookie(),
    ]);

    const ip = getClientIp(request);
    const scopeId = actor?.userId ?? dining?.session.id ?? ip ?? 'local';
    const rl = await checkRateLimit(
      `pay-create:${scopeId}:${ip || 'local'}`,
      RATE_LIMIT_POLICIES.paymentCreateOrder
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many payment requests. Please wait and try again.');
    }

    const body = await request.json();
    const result = await createRazorpayCheckoutOrder(body, {
      staffRestaurantId: actor?.restaurantId ?? null,
      tableSessionId: dining?.session.id ?? null,
      customerId: user?.id ?? null,
      guestSessionId: dining?.guestSessionId ?? rawCookie?.guestSessionId ?? null,
    });

    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
