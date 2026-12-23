import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getAuthenticatedUser,
  getOrCreateGuestSessionId,
} from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { checkRateLimit, RATE_LIMIT_POLICIES, rateLimitResponse } from '@/lib/security/rate-limit';
import { resolveTableQrAndJoinSession } from '@/services/tables';

const bodySchema = z.object({
  displayName: z.string().trim().min(1).max(60).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantSlug: string; qrToken: string }> }
) {
  try {
    const ip = getClientIp(request);
    const rl = await checkRateLimit(`qr-join:${ip || 'local'}`, RATE_LIMIT_POLICIES.qrJoin);
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many scan requests. Please wait.');
    }

    const { restaurantSlug, qrToken } = await context.params;
    const rawBody = await request.json().catch(() => ({}));
    const parsed = bodySchema.safeParse(rawBody);
    const displayName = parsed.success ? parsed.data.displayName : undefined;

    const user = await getAuthenticatedUser();
    const guestId = user ? null : await getOrCreateGuestSessionId();

    const joined = await resolveTableQrAndJoinSession({
      restaurantSlug,
      qrToken,
      customerId: user?.id ?? null,
      guestSessionId: guestId,
      displayName: displayName || user?.fullName || 'Guest Diner',
      setCookie: true,
    });

    return NextResponse.json(joined);
  } catch (err) {
    return jsonError(err);
  }
}
