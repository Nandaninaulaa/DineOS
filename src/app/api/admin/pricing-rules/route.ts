import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapMaybe, unwrapData, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS, hasPermission } from '@/lib/permissions/rbac';
import { pricingRulesUpdateSchema } from '@/lib/validations/schemas';
import type { TaxConfig } from '@/types/database';

export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER']);
    if (!hasPermission(actor.role, actor.permissions, PERMISSIONS.PRICING_MANAGE)) {
      throw new DomainError('You do not have permission to manage pricing rules.', 403);
    }

    const parsed = pricingRulesUpdateSchema.safeParse(await request.json());
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid pricing rules', 400);
    }

    const db = requireSupabaseDb();
    const current = unwrapMaybe(
      await db.from('restaurants').select('tax_config').eq('id', actor.restaurantId)
        .maybeSingle<{ tax_config: TaxConfig }>(),
      'getRestaurantPricingRules'
    );
    if (!current) throw new DomainError('Restaurant not found.', 404);

    const taxConfig: TaxConfig = {
      ...current.tax_config,
      serviceChargePercent: parsed.data.serviceChargePercent,
      serviceChargeApplyAfterDiscount: parsed.data.serviceChargeApplyAfterDiscount,
      discountRules: parsed.data.discountRules,
    };
    const updated = unwrapData<{ tax_config: TaxConfig }>(
      await db.from('restaurants').update({ tax_config: taxConfig, updated_at: new Date().toISOString() })
        .eq('id', actor.restaurantId).select('tax_config').single<{ tax_config: TaxConfig }>(),
      'updateRestaurantPricingRules'
    );

    unwrapVoid(
      await db.from('staff_audit_logs').insert({
        restaurant_id: actor.restaurantId,
        actor_user_id: actor.userId,
        actor_member_id: actor.memberId,
        action: 'RESTAURANT_PRICING_RULES_UPDATED',
        entity_type: 'restaurant',
        entity_id: actor.restaurantId,
        metadata: {
          serviceChargePercent: parsed.data.serviceChargePercent,
          serviceChargeApplyAfterDiscount: parsed.data.serviceChargeApplyAfterDiscount,
          discountRuleCount: parsed.data.discountRules.length,
        },
        ip_address: getClientIp(request),
      }),
      'auditRestaurantPricingRules'
    );

    return NextResponse.json({ taxConfig: updated.tax_config });
  } catch (err) {
    return jsonError(err);
  }
}
