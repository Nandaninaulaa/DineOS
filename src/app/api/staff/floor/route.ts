import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { getFloorOverview } from '@/services/orders';
import { getBoardNotificationPreferences, listWorkflowNotificationEvents } from '@/services/notifications/preferences-data';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(
      ['OWNER', 'MANAGER', 'WAITER'],
      PERMISSIONS.ORDERS_VIEW
    );
    const [overview, settings, notificationEvents] = await Promise.all([getFloorOverview(actor.restaurantId), getBoardNotificationPreferences(actor, 'FLOOR'), listWorkflowNotificationEvents(actor.restaurantId, 'FLOOR').catch(() => [])]);
    return NextResponse.json({ ...overview, notificationPreferences: settings, notificationEvents });
  } catch (err) {
    return jsonError(err);
  }
}
