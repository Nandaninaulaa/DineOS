import 'server-only';
import { requireSupabaseDb, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import type { MemberRole } from '@/lib/permissions/rbac';
import { mapNotification } from '@/lib/supabase/mappers';
import type { DbNotificationRow } from '@/types/database';
import { notificationDelivery, parseWorkflowPreferences, resolvePreferences, workflowForNotification } from './preferences';

export async function notifyRestaurantStaff(params: {
  restaurantId: string;
  roles: MemberRole[];
  type: string;
  title: string;
  body: string;
  link?: string;
  roleLinks?: Partial<Record<MemberRole, string>>;
}) {
  const db = requireSupabaseDb();
  const recipients = unwrapList(
    await db
      .from('restaurant_members')
      .select('user_id, role, notification_preferences')
      .eq('restaurant_id', params.restaurantId)
      .eq('status', 'ACTIVE')
      .in('role', params.roles)
      .returns<Array<{ user_id: string; role: MemberRole; notification_preferences: unknown }>>(),
    'notifyStaffRecipients'
  );

  const restaurant = unwrapMaybe(await db.from('restaurants').select('notification_preferences')
    .eq('id', params.restaurantId).maybeSingle<{ notification_preferences: unknown }>(), 'notificationRestaurantDefaults');
  const defaults = parseWorkflowPreferences(restaurant?.notification_preferences);
  const uniqueUsers = Array.from(new Set(recipients.filter(recipient => {
    const workflow = workflowForNotification(recipient.role, params.type);
    const effective = resolvePreferences(workflow, defaults, parseWorkflowPreferences(recipient.notification_preferences));
    return notificationDelivery(params.type, effective).inApp;
  }).map(r => r.user_id)));
  if (uniqueUsers.length === 0) return [];

  const inserted = unwrapList(
    await db
      .from('notifications')
      .insert(
        uniqueUsers.map((userId) => ({
          restaurant_id: params.restaurantId,
          user_id: userId,
          type: params.type,
          title: params.title,
          body: params.body,
          link: params.roleLinks?.[recipients.find(r => r.user_id === userId)?.role ?? 'OWNER'] ?? params.link ?? null,
          is_read: false,
        }))
      )
      .select('*')
      .returns<DbNotificationRow[]>(),
    'notifyStaffInsert'
  );

  return inserted.map(mapNotification);
}

export async function listUserNotifications(userId: string, restaurantId: string) {
  const db = requireSupabaseDb();
  const rows = unwrapList(
    await db
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .eq('restaurant_id', restaurantId)
      .order('created_at', { ascending: false })
      .limit(40)
      .returns<DbNotificationRow[]>(),
    'listUserNotifications'
  );
  return rows.map(mapNotification);
}

export async function markNotificationRead(userId: string, notificationId: string, restaurantId: string) {
  const db = requireSupabaseDb();
  const updated = unwrapMaybe(
    await db
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('id', notificationId)
      .eq('user_id', userId)
      .eq('restaurant_id', restaurantId)
      .select('*')
      .maybeSingle<DbNotificationRow>(),
    'markNotificationRead'
  );
  return updated ? mapNotification(updated) : null;
}

export async function markAllNotificationsRead(userId: string, restaurantId: string) {
  const db = requireSupabaseDb();
  unwrapVoid(
    await db
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('restaurant_id', restaurantId)
      .eq('is_read', false),
    'markAllNotificationsRead'
  );
}
