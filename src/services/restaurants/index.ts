import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { encryptSecret } from '@/lib/security/crypto';
import { mapRestaurant } from '@/lib/supabase/mappers';
import { restaurantSettingsSchema } from '@/lib/validations/schemas';
import type { DbRestaurantRow } from '@/types/database';

export async function getRestaurantById(restaurantId: string) {
  const db = requireSupabaseDb();
  const row = unwrapMaybe(
    await db
      .from('restaurants')
      .select('*')
      .eq('id', restaurantId)
      .maybeSingle<DbRestaurantRow>(),
    'getRestaurantById'
  );
  if (!row) throw new DomainError('Restaurant not found', 404);
  const restaurant = mapRestaurant(row);
  return {
    ...restaurant,
    paymentConfig: {
      ...restaurant.paymentConfig,
      razorpayKeySecretEncrypted: restaurant.paymentConfig.razorpayKeySecretEncrypted
        ? '***CONFIGURED***'
        : null,
    },
  };
}

export async function getPublicRestaurantBySlug(slug: string) {
  const db = requireSupabaseDb();
  const row = unwrapMaybe(
    await db
      .from('restaurants')
      .select('*')
      .eq('slug', slug)
      .maybeSingle<DbRestaurantRow>(),
    'getPublicRestaurantBySlug'
  );

  if (!row || !row.is_active) {
    return null;
  }

  const restaurant = mapRestaurant(row);
  return {
    id: restaurant.id,
    slug: restaurant.slug,
    name: restaurant.name,
    logoUrl: restaurant.logoUrl,
    coverImageUrl: restaurant.coverImageUrl,
    address: restaurant.address,
    phone: restaurant.phone,
    email: restaurant.email,
    currency: restaurant.currency,
    timezone: restaurant.timezone,
    languageConfig: restaurant.languageConfig,
    restaurantType: restaurant.restaurantType,
    openingHours: restaurant.openingHours,
    taxConfig: restaurant.taxConfig,
    orderingPreferences: restaurant.orderingPreferences,
    isActive: restaurant.isActive,
    paymentConfig: {
      allowCash: restaurant.paymentConfig.allowCash,
      allowOnline: restaurant.paymentConfig.allowOnline,
    },
  };
}

export async function updateRestaurantSettings(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  if (actor.role !== 'OWNER') {
    throw new DomainError('Only restaurant owners can update core restaurant settings.', 403);
  }

  const parsed = restaurantSettingsSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid settings payload', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const currentRow = unwrapMaybe(
    await db
      .from('restaurants')
      .select('*')
      .eq('id', actor.restaurantId)
      .maybeSingle<DbRestaurantRow>(),
    'getCurrentRestaurantSettings'
  );

  if (!currentRow) throw new DomainError('Restaurant not found', 404);
  const current = mapRestaurant(currentRow);

  const encryptedSecret = input.paymentConfig.razorpayKeySecret?.trim()
    ? encryptSecret(input.paymentConfig.razorpayKeySecret.trim())
    : current.paymentConfig.razorpayKeySecretEncrypted ?? null;

  const updatedProgress = {
    ...current.onboardingProgress,
    profileCompleted: true,
    paymentsConfigured: Boolean(
      input.paymentConfig.allowCash ||
        (input.paymentConfig.allowOnline && (input.paymentConfig.razorpayKeyId || input.paymentConfig.upiId))
    ),
  };

  const updatedRow = unwrapData<DbRestaurantRow>(
    await db
      .from('restaurants')
      .update({
        name: input.name,
        address: input.address,
        phone: input.phone,
        email: input.email || null,
        logo_url: input.logoUrl || null,
        cover_image_url: input.coverImageUrl || null,
        currency: input.currency,
        timezone: input.timezone,
        restaurant_type: input.restaurantType,
        opening_hours: {
          mon: input.openingHours.mon ?? '09:00-23:00',
          tue: input.openingHours.tue ?? '09:00-23:00',
          wed: input.openingHours.wed ?? '09:00-23:00',
          thu: input.openingHours.thu ?? '09:00-23:00',
          fri: input.openingHours.fri ?? '09:00-23:00',
          sat: input.openingHours.sat ?? '09:00-23:00',
          sun: input.openingHours.sun ?? '09:00-23:00',
        },
        tax_config: {
          taxRatePercent: input.taxConfig.taxRatePercent,
          serviceChargePercent: input.taxConfig.serviceChargePercent,
          gstin: input.taxConfig.gstin || null,
          legalName: input.taxConfig.legalName || null,
          cgstPercent: input.taxConfig.cgstPercent,
          sgstPercent: input.taxConfig.sgstPercent,
          pricesIncludeTax: Boolean(input.taxConfig.pricesIncludeTax),
          serviceChargeApplyAfterDiscount: input.taxConfig.serviceChargeApplyAfterDiscount ?? true,
          discountRules: input.taxConfig.discountRules ?? [],
        },
        payment_config: {
          allowCash: input.paymentConfig.allowCash,
          allowOnline: input.paymentConfig.allowOnline,
          upiId: input.paymentConfig.upiId || null,
          razorpayKeyId: input.paymentConfig.razorpayKeyId || null,
          razorpayKeySecretEncrypted: encryptedSecret,
        },
        ordering_preferences: input.orderingPreferences,
        language_config: input.languageConfig ?? current.languageConfig,
        onboarding_progress: updatedProgress,
        updated_at: new Date().toISOString(),
      })
      .eq('id', actor.restaurantId)
      .select('*')
      .single<DbRestaurantRow>(),
    'updateRestaurantSettings'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'RESTAURANT_SETTINGS_UPDATED',
      entity_type: 'restaurant',
      entity_id: actor.restaurantId,
      ip_address: ipAddress ?? null,
    }),
    'updateRestaurantSettingsAudit'
  );

  return mapRestaurant(updatedRow);
}
