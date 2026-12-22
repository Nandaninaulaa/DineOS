import 'server-only';
import {
  clearActiveRestaurantCookie,
  clearPinSessionCookie,
  getUserMemberships,
  setActiveRestaurantCookie,
  setPinSessionCookie,
  type AuthenticatedUser,
} from '@/lib/auth/session';
import { getSupabaseDb, requireSupabaseDb, unwrapData, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { getPortalRouteForRole, type MemberRole } from '@/lib/permissions/rbac';
import { generateSecureToken, hashToken, verifyPin, verifySignedPayload } from '@/lib/security/crypto';
import { checkRateLimit } from '@/lib/security/rate-limit';
import { mapMember, mapRestaurant } from '@/lib/supabase/mappers';
import { pinLoginSchema, registerRestaurantSchema } from '@/lib/validations/schemas';
import type {
  DbRestaurantMemberRow,
  DbRestaurantRow,
} from '@/types/database';

export { DomainError };

const PIN_MAX_FAILED_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 15;

type PinLoginFailureResult = {
  outcome: 'FAILED' | 'LOCKED_NOW' | 'LOCKED' | 'UNAVAILABLE';
  failed_attempts?: number;
  locked_until?: string | null;
};

type PinLoginCompletionResult = {
  outcome: 'COMPLETED' | 'LOCKED' | 'UNAVAILABLE';
  locked_until?: string | null;
};

export async function createRestaurantWithOwner(
  user: AuthenticatedUser,
  rawInput: unknown,
  ipAddress?: string | null
) {
  if (!user.emailConfirmedAt) {
    throw new DomainError(
      'Please verify your email address before creating a restaurant.',
      403
    );
  }

  const parsed = registerRestaurantSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid registration input', 400);
  }

  const input = parsed.data;
  const db = requireSupabaseDb();

  const existingSlug = unwrapMaybe(
    await db.from('restaurants').select('id').eq('slug', input.slug).maybeSingle<{ id: string }>(),
    'checkSlug'
  );

  if (existingSlug) {
    throw new DomainError('That restaurant URL slug is already taken. Choose another.', 409);
  }

  const rpcRes = unwrapData<{
    restaurant: DbRestaurantRow;
    member: DbRestaurantMemberRow;
  }>(
    await db.rpc('rpc_create_restaurant_with_owner', {
      p_user_id: user.id,
      p_user_email: user.email,
      p_full_name: input.fullName,
      p_phone: input.phone,
      p_slug: input.slug,
      p_restaurant_name: input.restaurantName,
      p_address: input.address,
      p_restaurant_email: input.email || user.email || '',
      p_currency: input.currency,
      p_timezone: input.timezone,
      p_restaurant_type: input.restaurantType,
      p_tax_rate_percent: input.taxRatePercent,
      p_service_charge_percent: input.serviceChargePercent,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_create_restaurant_with_owner'
  );

  const restaurant = mapRestaurant(rpcRes.restaurant);
  const member = mapMember(rpcRes.member);

  await setActiveRestaurantCookie(restaurant.id);

  return {
    restaurant,
    member,
    redirectTo: '/admin',
  };
}

export async function selectActiveRestaurant(userId: string, restaurantId: string) {
  const memberships = await getUserMemberships(userId);
  const matched = memberships.find((m) => m.restaurantId === restaurantId);
  if (!matched) {
    throw new DomainError('You do not have an active membership for this restaurant.', 403);
  }
  await setActiveRestaurantCookie(matched.restaurantId);
  return {
    restaurantId: matched.restaurantId,
    role: matched.role as MemberRole,
    redirectTo: getPortalRouteForRole(matched.role as MemberRole),
  };
}

export async function resolvePostLoginDestination(userId: string): Promise<{
  redirectTo: string;
  requiresSelection: boolean;
  memberships: Awaited<ReturnType<typeof getUserMemberships>>;
}> {
  const memberships = await getUserMemberships(userId);

  if (memberships.length === 0) {
    await clearActiveRestaurantCookie();
    return {
      redirectTo: '/customer',
      requiresSelection: false,
      memberships,
    };
  }

  if (memberships.length === 1) {
    const only = memberships[0];
    await setActiveRestaurantCookie(only.restaurantId);
    return {
      redirectTo: getPortalRouteForRole(only.role as MemberRole),
      requiresSelection: false,
      memberships,
    };
  }

  return {
    redirectTo: '/select-restaurant',
    requiresSelection: true,
    memberships,
  };
}

export async function verifyStaffPinLogin(
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = pinLoginSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid PIN login payload', 400);
  }
  const input = parsed.data;

  const rate = await checkRateLimit(`pin:${input.restaurantSlug}:${ipAddress || 'unknown'}`, {
    limit: 15,
    windowSeconds: 300,
  });
  if (!rate.allowed) {
    throw new DomainError('Too many PIN attempts from this device. Please wait 5 minutes.', 429);
  }

  const db = requireSupabaseDb();

  const restaurant = unwrapMaybe(
    await db
      .from('restaurants')
      .select('id, name, slug, is_active')
      .eq('slug', input.restaurantSlug)
      .maybeSingle<Pick<DbRestaurantRow, 'id' | 'name' | 'slug' | 'is_active'>>(),
    'pinLoginRestaurant'
  );

  if (!restaurant || !restaurant.is_active) {
    throw new DomainError('Restaurant not found or inactive.', 404);
  }

  const member = unwrapMaybe(
    await db
      .from('restaurant_members')
      .select('id, user_id, role, status, pin_hash, pin_failed_attempts, pin_locked_until')
      .eq('id', input.memberId)
      .eq('restaurant_id', restaurant.id)
      .maybeSingle<
        Pick<
          DbRestaurantMemberRow,
          'id' | 'user_id' | 'role' | 'status' | 'pin_hash' | 'pin_failed_attempts' | 'pin_locked_until'
        >
      >(),
    'pinLoginMember'
  );

  if (!member || member.status !== 'ACTIVE' || !member.pin_hash) {
    throw new DomainError('Staff member is not active or PIN login is not enabled.', 403);
  }

  if (member.pin_locked_until && new Date(member.pin_locked_until).getTime() > Date.now()) {
    throw new DomainError('This staff PIN is temporarily locked due to failed attempts.', 423);
  }

  const valid = verifyPin(input.pin, member.pin_hash);
  if (!valid) {
    // The increment, lockout decision and audit event happen atomically in
    // the database under a row lock, so concurrent failures cannot lose
    // increments or bypass the lockout threshold.
    const failure = unwrapData<PinLoginFailureResult>(
      await db.rpc('rpc_record_pin_login_failure', {
        p_restaurant_id: restaurant.id,
        p_member_id: member.id,
        p_device_id: input.deviceId,
        p_ip_address: ipAddress ?? null,
        p_max_attempts: PIN_MAX_FAILED_ATTEMPTS,
        p_lock_minutes: PIN_LOCK_MINUTES,
      }),
      'rpc_record_pin_login_failure'
    );

    if (failure.outcome === 'UNAVAILABLE') {
      throw new DomainError('Staff member is not active or PIN login is not enabled.', 403);
    }

    if (failure.outcome === 'LOCKED') {
      // Another concurrent attempt locked the PIN after our initial check.
      throw new DomainError('This staff PIN is temporarily locked due to failed attempts.', 423);
    }

    if (failure.outcome === 'LOCKED_NOW') {
      throw new DomainError(
        `Incorrect PIN. Account locked for ${PIN_LOCK_MINUTES} minutes.`,
        401
      );
    }

    const attempts = Number(failure.failed_attempts ?? 0);
    throw new DomainError(
      `Incorrect PIN (${Math.max(PIN_MAX_FAILED_ATTEMPTS - attempts, 0)} attempts remaining).`,
      401
    );
  }

  const rawSessionToken = generateSecureToken(32);
  const tokenHash = hashToken(rawSessionToken);
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();

  // Re-checks the lockout under the member row lock before resetting the
  // failure counter or creating a session, so a correct PIN that raced with
  // concurrent failures cannot clear a lockout that was just activated.
  const completion = unwrapData<PinLoginCompletionResult>(
    await db.rpc('rpc_complete_pin_login', {
      p_restaurant_id: restaurant.id,
      p_member_id: member.id,
      p_user_id: member.user_id,
      p_device_id: input.deviceId,
      p_token_hash: tokenHash,
      p_expires_at: expiresAt,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_complete_pin_login'
  );

  if (completion.outcome === 'LOCKED') {
    throw new DomainError('This staff PIN is temporarily locked due to failed attempts.', 423);
  }

  if (completion.outcome !== 'COMPLETED') {
    throw new DomainError('Staff member is not active or PIN login is not enabled.', 403);
  }

  await setPinSessionCookie(rawSessionToken, 8 * 60 * 60);

  return {
    restaurantId: restaurant.id,
    role: member.role as MemberRole,
    redirectTo: getPortalRouteForRole(member.role as MemberRole),
  };
}

export async function revokePinSessionByCookie(rawSignedCookie?: string | null) {
  await clearPinSessionCookie();
  if (!rawSignedCookie) return;
  const parsed = verifySignedPayload<{ rawToken: string }>(rawSignedCookie);
  if (!parsed?.rawToken) return;
  const db = getSupabaseDb();
  if (!db) return;
  await db
    .from('staff_pin_sessions')
    .update({ revoked_at: new Date().toISOString() })
    .eq('token_hash', hashToken(parsed.rawToken));
}
