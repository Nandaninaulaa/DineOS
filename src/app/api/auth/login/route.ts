import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { PIN_SESSION_COOKIE, recordAuditLog } from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { checkRateLimit, RATE_LIMIT_POLICIES, rateLimitResponse } from '@/lib/security/rate-limit';
import { createServerClient } from '@/lib/supabase/server';
import { resolvePostLoginDestination, revokePinSessionByCookie } from '@/services/auth';

const loginSchema = z.object({
  email: z.string().trim().email('Valid email required'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = await checkRateLimit(`login:${ip || 'local'}`, RATE_LIMIT_POLICIES.authLogin);
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many login attempts. Please wait.');
    }

    const body = await request.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid login credentials' },
        { status: 400 }
      );
    }

    const supabase = await createServerClient();
    if (!supabase) {
      return NextResponse.json(
        { error: 'Supabase Auth is not configured on this server.' },
        { status: 503 }
      );
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email: parsed.data.email,
      password: parsed.data.password,
    });

    if (error || !data.user) {
      return NextResponse.json(
        { error: error?.message || 'Invalid email or password.' },
        { status: 401 }
      );
    }

    const cookieStore = await cookies();
    // These operations are independent: resolve the destination, revoke any prior
    // terminal session, and write the audit event without serialising their latency.
    const [destination] = await Promise.all([
      resolvePostLoginDestination(data.user.id),
      revokePinSessionByCookie(cookieStore.get(PIN_SESSION_COOKIE)?.value),
      recordAuditLog({
        actorUserId: data.user.id,
        action: 'USER_LOGIN_PASSWORD',
        entityType: 'user',
        entityId: data.user.id,
        ipAddress: ip,
      }),
    ]);

    return NextResponse.json({
      redirectTo: destination.redirectTo,
      requiresSelection: destination.requiresSelection,
      membershipsCount: destination.memberships.length,
    });
  } catch (err) {
    return jsonError(err);
  }
}
