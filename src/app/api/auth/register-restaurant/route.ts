import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { checkRateLimit, RATE_LIMIT_POLICIES, rateLimitResponse } from '@/lib/security/rate-limit';
import { createRestaurantWithOwner } from '@/services/auth';

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = await checkRateLimit(
      `register-rest:${ip || 'local'}`,
      RATE_LIMIT_POLICIES.authRegister
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many requests. Please wait.');
    }

    const user = await requireAuth();
    const body = await request.json();
    const result = await createRestaurantWithOwner(user, body, ip);

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
