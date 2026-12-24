import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { mapAlert } from '@/lib/supabase/mappers';
import { notifyRestaurantStaff } from '@/services/notifications';
import {
  buildAlertDedupeKey,
  getAlertPriority,
  type FloorAlertType,
} from '@/services/orders/logic';
import type { DbAlertRow } from '@/types/database';

export async function createOrTouchAlert(params: {
  restaurantId: string;
  type: FloorAlertType;
  title: string;
  description: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  dedupeKey?: string;
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
}) {
  const db = requireSupabaseDb();
  const dedupeKey =
    params.dedupeKey ||
    (params.relatedEntityId ? buildAlertDedupeKey(params.type, params.relatedEntityId) : undefined);

  if (dedupeKey) {
    const existing = unwrapMaybe(
      await db
        .from('alerts')
        .select('*')
        .eq('restaurant_id', params.restaurantId)
        .eq('dedupe_key', dedupeKey)
        .neq('status', 'RESOLVED')
        .limit(1)
        .maybeSingle<DbAlertRow>(),
      'findDedupeAlert'
    );

    if (existing) {
      const updated = unwrapData<DbAlertRow>(
        await db
          .from('alerts')
          .update({
            title: params.title,
            description: params.description,
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id)
          .select('*')
          .single<DbAlertRow>(),
        'touchExistingAlert'
      );
      return { alert: mapAlert(updated), deduplicated: true };
    }
  }

  const { data: created, error } = await db
    .from('alerts')
    .insert({
      restaurant_id: params.restaurantId,
      type: params.type,
      priority: params.priority ?? getAlertPriority(params.type),
      status: 'OPEN',
      title: params.title,
      description: params.description,
      related_entity_type: params.relatedEntityType ?? null,
      related_entity_id: params.relatedEntityId ?? null,
      dedupe_key: dedupeKey ?? null,
    })
    .select('*')
    .single<DbAlertRow>();

  if (error || !created) {
    // Handle concurrent insert race on uq_alerts_open_dedupe gracefully
    if (dedupeKey) {
      const existing = unwrapMaybe(
        await db
          .from('alerts')
          .select('*')
          .eq('restaurant_id', params.restaurantId)
          .eq('dedupe_key', dedupeKey)
          .neq('status', 'RESOLVED')
          .limit(1)
          .maybeSingle<DbAlertRow>(),
        'findConcurrentAlert'
      );
      if (existing) {
        return { alert: mapAlert(existing), deduplicated: true };
      }
    }
    throw new DomainError('Could not record alert.', 500);
  }

  const recipients: Record<FloorAlertType, Array<'OWNER' | 'MANAGER' | 'KITCHEN' | 'WAITER'>> = {
    NEW_ORDER: ['KITCHEN', 'WAITER', 'OWNER', 'MANAGER'],
    ORDER_READY: ['WAITER', 'OWNER', 'MANAGER'],
    CALL_WAITER: ['WAITER', 'OWNER', 'MANAGER'],
    BILL_REQUEST: ['WAITER', 'OWNER', 'MANAGER'],
    LOW_STOCK: ['KITCHEN', 'OWNER', 'MANAGER'],
    PAYMENT_FAILED: ['OWNER', 'MANAGER', 'WAITER'],
    ORDER_DELAYED: ['KITCHEN', 'WAITER', 'OWNER', 'MANAGER'],
    CUSTOMER_FEEDBACK: ['OWNER', 'MANAGER'],
  };
  await notifyRestaurantStaff({
    restaurantId: params.restaurantId, roles: recipients[params.type], type: params.type,
    title: params.title, body: params.description,
    link: '/admin/alerts', roleLinks: { KITCHEN: '/kitchen', WAITER: '/staff' },
  }).catch(() => undefined);

  return { alert: mapAlert(created), deduplicated: false };
}

export async function listFloorAlerts(restaurantId: string, includeResolved = false) {
  const db = requireSupabaseDb();
  let query = db.from('alerts').select('*').eq('restaurant_id', restaurantId);
  if (!includeResolved) {
    query = query.neq('status', 'RESOLVED');
  }
  const rows = unwrapList(
    await query.order('created_at', { ascending: false }).limit(100).returns<DbAlertRow[]>(),
    'listFloorAlerts'
  );
  return rows.map(mapAlert);
}

export async function listSessionRequests(restaurantId: string, tableSessionId: string) {
  const db = requireSupabaseDb();
  const rows = unwrapList(
    await db
      .from('alerts')
      .select('id, type, status, title, description, created_at, acknowledged_at')
      .eq('restaurant_id', restaurantId)
      .eq('related_entity_id', tableSessionId)
      .in('type', ['CALL_WAITER', 'BILL_REQUEST'])
      .neq('status', 'RESOLVED')
      .order('created_at', { ascending: false })
      .returns<
        Array<
          Pick<
            DbAlertRow,
            'id' | 'type' | 'status' | 'title' | 'description' | 'created_at' | 'acknowledged_at'
          >
        >
      >(),
    'listSessionRequests'
  );

  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    status: r.status,
    title: r.title,
    description: r.description,
    createdAt: r.created_at,
    acknowledgedAt: r.acknowledged_at,
  }));
}

export async function listKitchenStockAlerts(restaurantId: string) {
  const db = requireSupabaseDb();
  const rows = unwrapList(
    await db
      .from('alerts')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('type', 'LOW_STOCK')
      .neq('status', 'RESOLVED')
      .order('created_at', { ascending: false })
      .limit(20)
      .returns<DbAlertRow[]>(),
    'listKitchenStockAlerts'
  );
  return rows.map(mapAlert);
}

export async function updateAlertStatus(
  actor: ActiveMembershipContext,
  alertId: string,
  action: 'ACKNOWLEDGE' | 'RESOLVE',
  ipAddress?: string | null
) {
  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('alerts')
      .select('*')
      .eq('id', alertId)
      .eq('restaurant_id', actor.restaurantId)
      .maybeSingle<DbAlertRow>(),
    'findAlertForUpdate'
  );

  if (!existing) {
    throw new DomainError('Alert not found.', 404);
  }

  if (existing.status === 'RESOLVED') {
    return mapAlert(existing);
  }

  const nowIso = new Date().toISOString();
  const nextStatus = action === 'ACKNOWLEDGE' ? 'ACKNOWLEDGED' : 'RESOLVED';

  const updated = unwrapData<DbAlertRow>(
    await db
      .from('alerts')
      .update({
        status: nextStatus,
        assigned_to: existing.assigned_to ?? actor.userId,
        acknowledged_by:
          action === 'ACKNOWLEDGE' ? actor.userId : existing.acknowledged_by ?? actor.userId,
        acknowledged_at: action === 'ACKNOWLEDGE' ? nowIso : existing.acknowledged_at ?? nowIso,
        resolved_by: action === 'RESOLVE' ? actor.userId : existing.resolved_by,
        resolved_at: action === 'RESOLVE' ? nowIso : existing.resolved_at,
        updated_at: nowIso,
      })
      .eq('id', existing.id)
      .select('*')
      .single<DbAlertRow>(),
    'updateAlertStatus'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: action === 'ACKNOWLEDGE' ? 'ALERT_ACKNOWLEDGED' : 'ALERT_RESOLVED',
      entity_type: 'alert',
      entity_id: existing.id,
      metadata: { alertType: existing.type, relatedEntityId: existing.related_entity_id },
      ip_address: ipAddress ?? null,
    }),
    'updateAlertStatusAudit'
  );

  return mapAlert(updated);
}
