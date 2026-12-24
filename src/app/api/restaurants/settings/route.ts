import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { isSmtpConfigured } from '@/lib/email/smtp';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS, hasPermission } from '@/lib/permissions/rbac';
import { getRestaurantById, updateRestaurantSettings } from '@/services/restaurants';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER']);
    const restaurant = await getRestaurantById(actor.restaurantId);
    return NextResponse.json({
      restaurant,
      smtpConfigured: isSmtpConfigured(),
      canEditCoreSettings: actor.role === 'OWNER',
      canManagePricing: hasPermission(actor.role, actor.permissions, PERMISSIONS.PRICING_MANAGE),
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER'], PERMISSIONS.SETTINGS_MANAGE);
    const body = await request.json();
    const updated = await updateRestaurantSettings(actor, body, getClientIp(request));
    return NextResponse.json({ restaurant: updated });
  } catch (err) {
    return jsonError(err);
  }
}
