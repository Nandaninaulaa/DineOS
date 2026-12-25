import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapMaybe, unwrapData } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { hasPermission, PERMISSIONS } from '@/lib/permissions/rbac';
import { parseWorkflowPreferences, resolvePreferences, type Workflow, type WorkflowPreferences } from './preferences';

export function canUseWorkflow(role: string, workflow: Workflow) {
  return role === 'OWNER' || role === 'MANAGER' ||
    (role === 'KITCHEN' && workflow === 'KITCHEN') || (role === 'WAITER' && workflow === 'FLOOR');
}
export function canManageNotificationDefaults(actor: Pick<ActiveMembershipContext, 'role' | 'permissions'>) {
  return ['OWNER', 'MANAGER'].includes(actor.role) &&
    hasPermission(actor.role, actor.permissions, PERMISSIONS.STAFF_MANAGE_FLOOR);
}
export async function getNotificationSettings(actor: ActiveMembershipContext, workflow: Workflow) {
  if (!canUseWorkflow(actor.role, workflow)) throw new DomainError('Workflow unavailable for this role.', 403);
  const db = requireSupabaseDb();
  const restaurant = unwrapMaybe(await db.from('restaurants').select('notification_preferences')
    .eq('id', actor.restaurantId).maybeSingle<{ notification_preferences: unknown }>(), 'notificationDefaults');
  const member = unwrapMaybe(await db.from('restaurant_members').select('notification_preferences')
    .eq('id', actor.memberId).eq('restaurant_id', actor.restaurantId).eq('user_id', actor.userId)
    .maybeSingle<{ notification_preferences: unknown }>(), 'notificationPersonal');
  if (!restaurant || !member) throw new DomainError('Membership unavailable.', 404);
  const defaults = parseWorkflowPreferences(restaurant.notification_preferences);
  const personal = parseWorkflowPreferences(member.notification_preferences);
  return { workflow, defaults: resolvePreferences(workflow, defaults, {}),
    personal: personal[workflow] ?? {}, effective: resolvePreferences(workflow, defaults, personal),
    canManageDefaults: canManageNotificationDefaults(actor) };
}

export async function saveNotificationSettings(
  actor: ActiveMembershipContext, workflow: Workflow, scope: 'personal' | 'defaults', raw: unknown
) {
  if (!canUseWorkflow(actor.role, workflow)) throw new DomainError('Workflow unavailable for this role.', 403);
  if (scope === 'defaults' && !canManageNotificationDefaults(actor)) throw new DomainError('Manager permission required.', 403);
  const db = requireSupabaseDb();
  const settings = scope === 'defaults'
    ? unwrapData<{ notification_preferences: unknown }>(await db.from('restaurants').select('notification_preferences')
        .eq('id', actor.restaurantId).single(), 'readNotificationDefaults')
    : unwrapData<{ notification_preferences: unknown }>(await db.from('restaurant_members').select('notification_preferences')
        .eq('id', actor.memberId).eq('restaurant_id', actor.restaurantId).eq('user_id', actor.userId).single(), 'readNotificationPersonal');
  const saved: WorkflowPreferences = parseWorkflowPreferences(settings.notification_preferences);
  const parsed = parseWorkflowPreferences({ [workflow]: raw });
  saved[workflow] = parsed[workflow] ?? {};
  if (scope === 'defaults') {
    unwrapData(await db.from('restaurants').update({ notification_preferences: saved })
      .eq('id', actor.restaurantId).select('id').single(), 'saveNotificationDefaults');
  } else {
    unwrapData(await db.from('restaurant_members').update({ notification_preferences: saved })
      .eq('id', actor.memberId).eq('restaurant_id', actor.restaurantId).eq('user_id', actor.userId)
      .select('id').single(), 'saveNotificationPersonal');
  }
  return getNotificationSettings(actor, workflow);
}


export async function listWorkflowNotificationEvents(restaurantId: string, workflow: Workflow) {
  const db = requireSupabaseDb();
  const types = workflow === 'KITCHEN' ? ['NEW_ORDER', 'LOW_STOCK', 'ORDER_DELAYED'] :
    ['NEW_ORDER', 'ORDER_READY', 'CALL_WAITER', 'BILL_REQUEST', 'LOW_STOCK', 'PAYMENT_FAILED', 'ORDER_DELAYED'];
  const select = () => db.from('alerts').select('id, type, title')
    .eq('restaurant_id', restaurantId).neq('status', 'RESOLVED');
  const results = await Promise.all([
    select().in('type', types).order('created_at', { ascending: false }).limit(100)
      .returns<Array<{ id: string; type: string; title: string }>>(),
    select().in('type', workflow === 'KITCHEN' ? ['ORDER_DELAYED'] : ['PAYMENT_FAILED', 'ORDER_DELAYED'])
      .order('created_at', { ascending: false }).limit(100)
      .returns<Array<{ id: string; type: string; title: string }>>(),
  ]);
  if (results.some(r => r.error)) throw new DomainError('Could not load notification events.', 500);
  return [...new Map(results.flatMap(r => r.data ?? []).map(event => [event.id, event])).values()];
}

/** Keep operational boards available with built-in defaults if preferences cannot be loaded. */
export async function getBoardNotificationPreferences(actor: ActiveMembershipContext, workflow: Workflow) {
  try {
    return (await getNotificationSettings(actor, workflow)).effective;
  } catch {
    return resolvePreferences(workflow, {}, {});
  }
}
