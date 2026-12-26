import { NextResponse } from 'next/server';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { checkRateLimit, RATE_LIMIT_POLICIES, rateLimitResponse } from '@/lib/security/rate-limit';
import { processRazorpayWebhook } from '@/services/payments';

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = await checkRateLimit(
      `pay-webhook:${ip || 'local'}`,
      RATE_LIMIT_POLICIES.paymentWebhook
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many webhook requests.');
    }

    const rawBody = await request.text();
    const signature = request.headers.get('x-razorpay-signature') || '';
    const eventId = request.headers.get('x-razorpay-event-id');

    const result = await processRazorpayWebhook(rawBody, signature, eventId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return jsonError(err);
  }
}
