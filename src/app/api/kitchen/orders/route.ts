import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { listKitchenOrders } from '@/services/orders';
import { getBoardNotificationPreferences, listWorkflowNotificationEvents } from '@/services/notifications/preferences-data';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(
      ['KITCHEN', 'MANAGER', 'OWNER'],
      PERMISSIONS.ORDERS_VIEW
    );
    const url = new URL(request.url);
    const view = url.searchParams.get('view') === 'history' ? 'history' : 'active';
    const status = url.searchParams.get('status') || undefined;
    const search = url.searchParams.get('search') || undefined;

    const [data, settings, notificationEvents] = await Promise.all([listKitchenOrders(actor.restaurantId, view, { status, search }, actor), getBoardNotificationPreferences(actor, 'KITCHEN'), listWorkflowNotificationEvents(actor.restaurantId, 'KITCHEN').catch(() => [])]);
    return NextResponse.json({ ...data, notificationPreferences: settings, notificationEvents });
  } catch (err) {
    return jsonError(err);
  }
}
