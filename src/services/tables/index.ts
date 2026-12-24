import 'server-only';
import {
  getDiningContextCookie,
  setDiningContextCookie,
  type ActiveMembershipContext,
  type DiningContext,
} from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { generateSecureToken } from '@/lib/security/crypto';
import {
  mapParticipant,
  mapRestaurant,
  mapTable,
  mapTableSession,
} from '@/lib/supabase/mappers';
import { createTableSchema, updateTableSchema } from '@/lib/validations/schemas';
import type {
  DbOrderRow,
  DbRestaurantRow,
  DbRestaurantTableRow,
  DbTableSessionParticipantRow,
  DbTableSessionRow,
} from '@/types/database';

export function buildTableQrUrl(appOrigin: string, restaurantSlug: string, qrToken: string): string {
  return `${appOrigin.replace(/\/$/, '')}/r/${restaurantSlug}/table/${qrToken}`;
}

export async function listTablesWithActiveSessions(restaurantId: string) {
  const db = requireSupabaseDb();

  const [tableRows, activeSessionRows] = await Promise.all([
    unwrapList(
      await db
        .from('restaurant_tables')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .order('table_number', { ascending: true })
        .returns<DbRestaurantTableRow[]>(),
      'listTables'
    ),
    unwrapList(
      await db
        .from('table_sessions')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('status', 'ACTIVE')
        .returns<DbTableSessionRow[]>(),
      'listActiveSessions'
    ),
  ]);

  const tables = tableRows.map(mapTable);
  const activeSessions = activeSessionRows.map(mapTableSession);
  const sessionIds = activeSessions.map((s) => s.id);

  const [participantRows, orderRows] =
    sessionIds.length > 0
      ? await Promise.all([
          unwrapList(
            await db
              .from('table_session_participants')
              .select('*')
              .in('table_session_id', sessionIds)
              .returns<DbTableSessionParticipantRow[]>(),
            'listSessionParticipants'
          ),
          unwrapList(
            await db
              .from('orders')
              .select('id, table_session_id, status, payment_status, total_amount_paise')
              .in('table_session_id', sessionIds)
              .returns<
                Array<
                  Pick<
                    DbOrderRow,
                    'id' | 'table_session_id' | 'status' | 'payment_status' | 'total_amount_paise'
                  >
                >
              >(),
            'listSessionOrders'
          ),
        ])
      : [[], []];

  return tables.map((tbl) => {
    const activeSession = activeSessions.find((s) => s.tableId === tbl.id) ?? null;
    const sessParticipants = activeSession
      ? participantRows.filter((p) => p.table_session_id === activeSession.id)
      : [];
    const sessOrders = activeSession
      ? orderRows.filter((o) => o.table_session_id === activeSession.id)
      : [];

    return {
      ...tbl,
      activeSession: activeSession
        ? {
            ...activeSession,
            participantCount: sessParticipants.length,
            orderCount: sessOrders.length,
            openOrdersCount: sessOrders.filter(
              (o) => !['SERVED', 'COMPLETED', 'CANCELLED'].includes(o.status)
            ).length,
            unpaidAmountPaise: sessOrders
              .filter((o) => o.status !== 'CANCELLED' && o.payment_status !== 'SUCCESS')
              .reduce((sum, o) => sum + Number(o.total_amount_paise), 0),
          }
        : null,
    };
  });
}

export async function createTable(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = createTableSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid table data', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const qrToken = generateSecureToken(32);

  const createdRow = unwrapData<DbRestaurantTableRow>(
    await db.rpc('rpc_create_table', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_table_number: input.tableNumber,
      p_section: input.section,
      p_capacity: input.capacity,
      p_qr_token: qrToken,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_create_table'
  );

  return mapTable(createdRow);
}

export async function updateTable(
  actor: ActiveMembershipContext,
  tableId: string,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = updateTableSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid table update', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const existingRow = unwrapMaybe(
    await db
      .from('restaurant_tables')
      .select('*')
      .eq('id', tableId)
      .eq('restaurant_id', actor.restaurantId)
      .maybeSingle<DbRestaurantTableRow>(),
    'findTableForUpdate'
  );

  if (!existingRow) {
    throw new DomainError('Table not found.', 404);
  }
  const existing = mapTable(existingRow);

  if (input.tableNumber && input.tableNumber !== existing.tableNumber) {
    const duplicate = unwrapMaybe(
      await db
        .from('restaurant_tables')
        .select('id')
        .eq('restaurant_id', actor.restaurantId)
        .eq('table_number', input.tableNumber)
        .maybeSingle<{ id: string }>(),
      'checkDuplicateTableNumber'
    );
    if (duplicate) {
      throw new DomainError(`Table "${input.tableNumber}" already exists.`, 409);
    }
  }

  if (input.isActive === false) {
    const activeSession = unwrapMaybe(
      await db
        .from('table_sessions')
        .select('id')
        .eq('table_id', tableId)
        .eq('status', 'ACTIVE')
        .maybeSingle<{ id: string }>(),
      'checkActiveSessionBeforeDeactivate'
    );
    if (activeSession) {
      throw new DomainError('Close the active dining session before deactivating this table.', 409);
    }
  }

  const updatedRow = unwrapData<DbRestaurantTableRow>(
    await db
      .from('restaurant_tables')
      .update({
        table_number: input.tableNumber ?? existing.tableNumber,
        section: input.section ?? existing.section,
        capacity: input.capacity ?? existing.capacity,
        is_active: input.isActive ?? existing.isActive,
        assigned_waiter_id:
          input.assignedWaiterId !== undefined ? input.assignedWaiterId : existing.assignedWaiterId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .select('*')
      .single<DbRestaurantTableRow>(),
    'updateTable'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'TABLE_UPDATED',
      entity_type: 'restaurant_table',
      entity_id: existing.id,
      metadata: input as Record<string, unknown>,
      ip_address: ipAddress ?? null,
    }),
    'updateTableAudit'
  );

  return mapTable(updatedRow);
}

export async function regenerateTableQrToken(
  actor: ActiveMembershipContext,
  tableId: string,
  ipAddress?: string | null
) {
  const db = requireSupabaseDb();
  const existingRow = unwrapMaybe(
    await db
      .from('restaurant_tables')
      .select('*')
      .eq('id', tableId)
      .eq('restaurant_id', actor.restaurantId)
      .maybeSingle<DbRestaurantTableRow>(),
    'findTableForQrRegen'
  );

  if (!existingRow) throw new DomainError('Table not found.', 404);
  const existing = mapTable(existingRow);

  const nextToken = generateSecureToken(32);

  const updatedRow = unwrapData<DbRestaurantTableRow>(
    await db
      .from('restaurant_tables')
      .update({ qr_token: nextToken, updated_at: new Date().toISOString() })
      .eq('id', existing.id)
      .select('*')
      .single<DbRestaurantTableRow>(),
    'regenerateTableQrToken'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'TABLE_QR_REGENERATED',
      entity_type: 'restaurant_table',
      entity_id: existing.id,
      metadata: { tableNumber: existing.tableNumber },
      ip_address: ipAddress ?? null,
    }),
    'regenerateTableQrTokenAudit'
  );

  return mapTable(updatedRow);
}

export async function resolveTableQrAndJoinSession(params: {
  restaurantSlug: string;
  qrToken: string;
  customerId?: string | null;
  guestSessionId?: string | null;
  displayName?: string;
  setCookie?: boolean;
}): Promise<{
  restaurant: {
    id: string;
    slug: string;
    name: string;
    address: string;
    phone: string;
    logoUrl: string | null;
    currency: string;
  };
  table: {
    id: string;
    tableNumber: string;
    section: string | null;
    capacity: number;
  };
  session: {
    id: string;
    openedAt: string;
    status: string;
  };
  participantId: string;
}> {
  const db = requireSupabaseDb();

  const restaurantRow = unwrapMaybe(
    await db
      .from('restaurants')
      .select('*')
      .eq('slug', params.restaurantSlug)
      .maybeSingle<DbRestaurantRow>(),
    'resolveQrRestaurant'
  );

  if (!restaurantRow || !restaurantRow.is_active) {
    throw new DomainError('Invalid QR code or restaurant is currently unavailable.', 404);
  }

  const tableRow = unwrapMaybe(
    await db
      .from('restaurant_tables')
      .select('*')
      .eq('restaurant_id', restaurantRow.id)
      .eq('qr_token', params.qrToken)
      .maybeSingle<DbRestaurantTableRow>(),
    'resolveQrTable'
  );

  if (!tableRow) {
    throw new DomainError('Invalid QR code or restaurant is currently unavailable.', 404);
  }
  if (!tableRow.is_active) {
    throw new DomainError('This table is currently deactivated. Please ask staff for assistance.', 410);
  }

  const restaurant = mapRestaurant(restaurantRow);
  const table = mapTable(tableRow);

  if (!restaurant.orderingPreferences.allowGuestOrders && !params.customerId) {
    throw new DomainError('Please sign in with your DineOS account to dine at this restaurant.', 401);
  }

  const identityCustomerId = params.customerId || null;
  const identityGuestId = identityCustomerId ? null : params.guestSessionId || generateSecureToken(16);

  const txResult = unwrapData<{
    session: DbTableSessionRow;
    participant: DbTableSessionParticipantRow;
  }>(
    await db.rpc('rpc_resolve_table_qr_session', {
      p_restaurant_id: restaurant.id,
      p_table_id: table.id,
      p_customer_id: identityCustomerId,
      p_guest_session_id: identityGuestId,
      p_display_name: params.displayName || 'Diner',
    }),
    'rpc_resolve_table_qr_session'
  );

  const activeSession = mapTableSession(txResult.session);
  const participant = mapParticipant(txResult.participant);

  if (params.setCookie !== false) {
    const diningCtx: DiningContext = {
      restaurantId: restaurant.id,
      restaurantSlug: restaurant.slug,
      tableId: table.id,
      tableNumber: table.tableNumber,
      tableSessionId: activeSession.id,
      participantId: participant.id,
      guestSessionId: identityGuestId,
      customerId: identityCustomerId,
    };
    await setDiningContextCookie(diningCtx);
  }

  return {
    restaurant: {
      id: restaurant.id,
      slug: restaurant.slug,
      name: restaurant.name,
      address: restaurant.address,
      phone: restaurant.phone,
      logoUrl: restaurant.logoUrl,
      currency: restaurant.currency,
    },
    table: {
      id: table.id,
      tableNumber: table.tableNumber,
      section: table.section,
      capacity: table.capacity,
    },
    session: {
      id: activeSession.id,
      openedAt: activeSession.openedAt,
      status: activeSession.status,
    },
    participantId: participant.id,
  };
}

export function validateSessionClosureEligibility(
  sessionOrders: Array<{ status: string; paymentStatus: string }>
): { eligible: boolean; reason?: string } {
  const openKitchenOrders = sessionOrders.filter(
    (o) => !['SERVED', 'COMPLETED', 'CANCELLED'].includes(o.status)
  );
  if (openKitchenOrders.length > 0) {
    return {
      eligible: false,
      reason: `Cannot close session: ${openKitchenOrders.length} order(s) are still active and not yet served/completed.`,
    };
  }

  const unpaidOrders = sessionOrders.filter(
    (o) => o.status !== 'CANCELLED' && o.paymentStatus !== 'SUCCESS'
  );
  if (unpaidOrders.length > 0) {
    return {
      eligible: false,
      reason: `Cannot close session: ${unpaidOrders.length} order(s) have pending or unreconciled payments.`,
    };
  }

  return { eligible: true };
}

export async function closeTableSession(
  actor: ActiveMembershipContext,
  sessionId: string,
  ipAddress?: string | null
) {
  const db = requireSupabaseDb();

  const closedRow = unwrapData<DbTableSessionRow>(
    await db.rpc('rpc_close_table_session', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_session_id: sessionId,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_close_table_session'
  );

  return mapTableSession(closedRow);
}

export async function transferTableSession(
  actor: ActiveMembershipContext,
  fromSessionId: string,
  toTableId: string,
  ipAddress?: string | null
) {
  const db = requireSupabaseDb();

  const updatedRow = unwrapData<DbTableSessionRow>(
    await db.rpc('rpc_transfer_table_session', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_from_session_id: fromSessionId,
      p_to_table_id: toTableId,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_transfer_table_session'
  );

  return mapTableSession(updatedRow);
}

export async function getValidatedDiningContext() {
  const cookie = await getDiningContextCookie();
  if (!cookie) return null;

  const db = requireSupabaseDb();
  const sessionRow = unwrapMaybe(
    await db
      .from('table_sessions')
      .select('*')
      .eq('id', cookie.tableSessionId)
      .maybeSingle<DbTableSessionRow>(),
    'validatedDiningSession'
  );

  if (!sessionRow || sessionRow.status !== 'ACTIVE') {
    return null;
  }

  const [tableRow, restaurantRow] = await Promise.all([
    unwrapMaybe(
      await db
        .from('restaurant_tables')
        .select('*')
        .eq('id', sessionRow.table_id)
        .maybeSingle<DbRestaurantTableRow>(),
      'validatedDiningTable'
    ),
    unwrapMaybe(
      await db
        .from('restaurants')
        .select('*')
        .eq('id', sessionRow.restaurant_id)
        .maybeSingle<DbRestaurantRow>(),
      'validatedDiningRestaurant'
    ),
  ]);

  if (!tableRow || !restaurantRow || !tableRow.is_active || !restaurantRow.is_active) {
    return null;
  }

  const session = mapTableSession(sessionRow);
  const table = mapTable(tableRow);
  const restaurant = mapRestaurant(restaurantRow);

  return {
    restaurant: {
      id: restaurant.id,
      slug: restaurant.slug,
      name: restaurant.name,
      address: restaurant.address,
      phone: restaurant.phone,
      currency: restaurant.currency,
      languageConfig: restaurant.languageConfig,
      taxConfig: restaurant.taxConfig,
      paymentConfig: {
        allowCash: restaurant.paymentConfig.allowCash,
        allowOnline: restaurant.paymentConfig.allowOnline,
        upiId: restaurant.paymentConfig.upiId ?? null,
      },
      orderingPreferences: restaurant.orderingPreferences,
    },
    table: {
      id: table.id,
      tableNumber: table.tableNumber,
      section: table.section,
    },
    session: {
      id: session.id,
      openedAt: session.openedAt,
      status: session.status,
    },
    participantId: cookie.participantId,
    customerId: cookie.customerId,
    guestSessionId: cookie.guestSessionId,
  };
}
