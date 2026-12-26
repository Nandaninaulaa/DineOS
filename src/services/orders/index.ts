import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { PERMISSIONS, hasPermission } from '@/lib/permissions/rbac';
import { hashToken } from '@/lib/security/crypto';
import { checkRateLimit, RATE_LIMIT_POLICIES } from '@/lib/security/rate-limit';
import {
  mapCustomization,
  mapMenuItem,
  mapOrder,
  mapOrderItem,
  mapOrderStatusHistory,
  mapPayment,
  mapRestaurant,
  mapTable,
  mapTableSession,
} from '@/lib/supabase/mappers';
import {
  confirmCashPaymentSchema,
  placeOrderSchema,
  updateOrderStatusSchema,
} from '@/lib/validations/schemas';
import { createOrTouchAlert, listFloorAlerts, listKitchenStockAlerts } from '@/services/alerts';
import {
  buildAlertDedupeKey,
  buildOrderActorKey,
  canTransitionOrderStatus,
  isOrderIdempotencyExpired,
  KITCHEN_ACTIVE_STATUSES,
  KITCHEN_HISTORY_STATUSES,
  ORDER_IDEMPOTENCY_TTL_SECONDS,
  projectOrderForKitchen,
  resolveOrderIdempotencyKey,
  serializeCanonicalOrderPayload,
  validateCustomizationSelections,
  type OrderStatus,
  type PaymentStatus,
} from '@/services/orders/logic';
import { ensureReceiptForOrder } from '@/services/receipts';
import { calculateConfigurableOrderPricing } from '@/services/orders/pricing-rules';
import { estimateOrderPreparation } from '@/services/orders/preparation-estimate';
import { getMenuAvailability } from '@/services/menu/availability';
import type {
  DbMenuItemCustomizationRow,
  DbMenuItemRow,
  DbOrderIdempotencyKeyRow,
  DbOrderItemRow,
  DbOrderRow,
  DbOrderStatusHistoryRow,
  DbPaymentRow,
  DbRestaurantRow,
  DbRestaurantTableRow,
  DbTableSessionParticipantRow,
  DbTableSessionRow,
  OrderItemModel,
} from '@/types/database';

export interface ValidatedDiningSessionInput {
  restaurantId: string;
  tableId: string;
  tableNumber: string;
  tableSessionId: string;
  customerId: string | null;
  guestSessionId: string | null;
}

export interface PlaceCustomerOrderResult {
  order: ReturnType<typeof mapOrder>;
  idempotentReplay: boolean;
  idempotencyKey: string | null;
}

export async function placeCustomerOrder(
  dining: ValidatedDiningSessionInput,
  rawInput: unknown,
  ipAddress?: string | null,
  headerIdempotencyKey?: string | null
): Promise<PlaceCustomerOrderResult> {
  const rl = await checkRateLimit(
    `place-order:${dining.tableSessionId}:${ipAddress || 'local'}`,
    RATE_LIMIT_POLICIES.placeOrder
  );
  if (!rl.allowed) {
    throw new DomainError(
      rl.unavailable
        ? 'Order rate-limiting service is temporarily unavailable. Please try again shortly.'
        : 'Too many orders placed in a short window. Please wait a moment.',
      rl.unavailable ? 503 : 429
    );
  }

  const parsed = placeOrderSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid order request', 400);
  }
  const input = parsed.data;
  const resolvedKey = resolveOrderIdempotencyKey({
    headerKey: headerIdempotencyKey,
    bodyKey: input.idempotencyKey,
  });
  if (!resolvedKey.ok) {
    throw new DomainError(resolvedKey.message, 400);
  }
  const idempotencyKey = resolvedKey.key;
  const db = requireSupabaseDb();
  const itemIds = Array.from(new Set(input.items.map((i) => i.menuItemId)));

  const sessionRow = unwrapMaybe(
    await db
      .from('table_sessions')
      .select('*')
      .eq('id', dining.tableSessionId)
      .eq('restaurant_id', dining.restaurantId)
      .maybeSingle<DbTableSessionRow>(),
    'placeOrderSession'
  );

  if (!sessionRow || sessionRow.status !== 'ACTIVE') {
    throw new DomainError('Your table session is no longer active. Please scan the table QR again.', 409);
  }

  const [tableRow, restaurantRow] = await Promise.all([
    unwrapMaybe(
      await db
        .from('restaurant_tables')
        .select('*')
        .eq('id', sessionRow.table_id)
        .maybeSingle<DbRestaurantTableRow>(),
      'placeOrderTable'
    ),
    unwrapMaybe(
      await db
        .from('restaurants')
        .select('*')
        .eq('id', sessionRow.restaurant_id)
        .maybeSingle<DbRestaurantRow>(),
      'placeOrderRestaurant'
    ),
  ]);

  if (!tableRow || !restaurantRow || !tableRow.is_active || !restaurantRow.is_active) {
    throw new DomainError('Your table session is no longer active. Please scan the table QR again.', 409);
  }

  const restaurant = mapRestaurant(restaurantRow);
  const table = mapTable(tableRow);

  if (!restaurant.orderingPreferences.allowGuestOrders && !dining.customerId) {
    throw new DomainError('Please sign in with your DineOS account to place an order.', 401);
  }

  if (input.paymentMethod === 'CASH' && !restaurant.paymentConfig.allowCash) {
    throw new DomainError('Cash payments are not enabled at this restaurant.', 400);
  }
  if (input.paymentMethod === 'UPI' && !restaurant.paymentConfig.allowOnline) {
    throw new DomainError('Online UPI payments are not enabled at this restaurant.', 400);
  }

  const actorKey = buildOrderActorKey(dining.customerId, dining.guestSessionId, sessionRow.id);
  const payloadHash = idempotencyKey ? hashToken(serializeCanonicalOrderPayload(input)) : null;

  if (idempotencyKey && payloadHash) {
    const existingIdem = unwrapMaybe(
      await db
        .from('order_idempotency_keys')
        .select('*')
        .eq('restaurant_id', restaurant.id)
        .eq('table_session_id', sessionRow.id)
        .eq('actor_key', actorKey)
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle<DbOrderIdempotencyKeyRow>(),
      'placeOrderIdempotencyLookup'
    );

    if (existingIdem && !isOrderIdempotencyExpired(existingIdem.expires_at)) {
      if (existingIdem.payload_hash !== payloadHash) {
        throw new DomainError('Idempotency key cannot be reused with different order details.', 409);
      }
      if (existingIdem.status === 'COMPLETED' && existingIdem.order_id) {
        const existingOrderRow = unwrapMaybe(
          await db
            .from('orders')
            .select('*')
            .eq('id', existingIdem.order_id)
            .eq('restaurant_id', restaurant.id)
            .maybeSingle<DbOrderRow>(),
          'placeOrderIdempotencyReplayOrder'
        );
        if (existingOrderRow) {
          return {
            order: mapOrder(existingOrderRow),
            idempotentReplay: true,
            idempotencyKey,
          };
        }
      } else {
        throw new DomainError(
          'This order submission is already in progress. Please retry shortly.',
          409
        );
      }
    }
  }

  const [dbMenuRows, dbCustRows] = await Promise.all([
    unwrapList(
      await db
        .from('menu_items')
        .select('*')
        .eq('restaurant_id', restaurant.id)
        .in('id', itemIds)
        .returns<DbMenuItemRow[]>(),
      'placeOrderMenuItems'
    ),
    unwrapList(
      await db
        .from('menu_item_customizations')
        .select('*')
        .eq('restaurant_id', restaurant.id)
        .in('menu_item_id', itemIds)
        .returns<DbMenuItemCustomizationRow[]>(),
      'placeOrderCustomizations'
    ),
  ]);

  const menuMap = new Map(dbMenuRows.map((m) => [m.id, mapMenuItem(m)]));
  for (const reqItem of input.items) {
    const found = menuMap.get(reqItem.menuItemId);
    if (!found || found.isArchived) {
      throw new DomainError('One or more items in your cart are no longer on the menu.', 400);
    }
    if (!found.isAvailable) {
      throw new DomainError(`"${found.name}" is currently out of stock.`, 409);
    }
    const availability = getMenuAvailability({
      isArchived: found.isArchived,
      isAvailable: found.isAvailable,
      schedule: found.availabilityWindows,
      timeZone: restaurant.timezone,
    });
    if (!availability.available) {
      throw new DomainError(`"${found.name}" is outside its scheduled serving hours.`, 409);
    }
  }

  const custByItem = new Map<string, ReturnType<typeof mapCustomization>[]>();
  for (const c of dbCustRows) {
    const mapped = mapCustomization(c);
    const arr = custByItem.get(mapped.menuItemId) ?? [];
    arr.push(mapped);
    custByItem.set(mapped.menuItemId, arr);
  }

  const preparedLines = input.items.map((reqItem) => {
    const dish = menuMap.get(reqItem.menuItemId)!;
    const availableCusts = custByItem.get(dish.id) ?? [];
    const custResult = validateCustomizationSelections(
      availableCusts.map((c) => ({
        id: c.id,
        groupName: c.groupName,
        optionType: c.optionType,
        name: c.name,
        priceDeltaPaise: c.priceDeltaPaise,
        isRequired: c.isRequired,
        maxSelections: c.maxSelections,
        isAvailable: c.isAvailable,
      })),
      reqItem.customizationIds
    );
    if (!custResult.valid) {
      throw new DomainError(`${dish.name}: ${custResult.reason}`, 400);
    }

    const customDelta = custResult.snapshots.reduce((s, c) => s + c.priceDeltaPaise, 0);
    const unitWithCust = dish.pricePaise + customDelta;
    const lineTotalPaise = unitWithCust * reqItem.quantity;

    return {
      menuItemId: dish.id,
      categoryId: dish.categoryId,
      itemNameSnapshot: dish.name,
      quantity: reqItem.quantity,
      basePricePaise: dish.pricePaise,
      unitPriceSnapshotPaise: dish.pricePaise,
      customizations: custResult.snapshots,
      specialInstructions: reqItem.specialInstructions || null,
      totalPricePaise: lineTotalPaise,
    };
  });

  const pricing = calculateConfigurableOrderPricing({
    lines: preparedLines,
    taxConfig: restaurant.taxConfig,
    customerId: dining.customerId,
  });
  const initialStatus: OrderStatus = restaurant.orderingPreferences.autoAcceptOrders
    ? 'ACCEPTED'
    : 'PLACED';

  const rpcRes = unwrapData<{
    order: DbOrderRow;
    lowStockTriggered: Array<{
      ingredientId: string;
      name: string;
      unit: string;
      newQty: number;
      threshold: number;
    }>;
    idempotentReplay?: boolean;
  }>(
    await db.rpc('rpc_place_customer_order_with_pricing_snapshot', {
      p_restaurant_id: restaurant.id,
      p_table_id: table.id,
      p_table_session_id: sessionRow.id,
      p_customer_id: dining.customerId,
      p_guest_session_id: dining.guestSessionId,
      p_initial_status: initialStatus,
      p_subtotal_paise: pricing.subtotalPaise,
      p_tax_amount_paise: pricing.taxAmountPaise,
      p_service_charge_paise: pricing.serviceChargePaise,
      p_discount_amount_paise: pricing.discountAmountPaise,
      p_total_amount_paise: pricing.totalAmountPaise,
      p_payment_method: input.paymentMethod,
      p_special_instructions: input.specialInstructions || null,
      p_items: preparedLines.map((line) => ({
        menuItemId: line.menuItemId,
        itemNameSnapshot: line.itemNameSnapshot,
        quantity: line.quantity,
        unitPriceSnapshotPaise: line.unitPriceSnapshotPaise,
        customizations: line.customizations,
        specialInstructions: line.specialInstructions,
        totalPricePaise: line.totalPricePaise,
      })),
      p_pricing_snapshot: pricing.pricingSnapshot,
      p_idempotency_key: idempotencyKey,
      p_payload_hash: payloadHash,
      p_ttl_seconds: ORDER_IDEMPOTENCY_TTL_SECONDS,
    }),
    'rpc_place_customer_order'
  );

  const createdOrder = mapOrder(rpcRes.order);
  if (rpcRes.idempotentReplay) {
    return {
      order: createdOrder,
      idempotentReplay: true,
      idempotencyKey,
    };
  }

  for (const ls of rpcRes.lowStockTriggered ?? []) {
    await createOrTouchAlert({
      restaurantId: createdOrder.restaurantId,
      type: 'LOW_STOCK',
      title: `Low stock: ${ls.name}`,
      description: `${ls.name} is at ${Number(ls.newQty).toFixed(3)} ${ls.unit} (threshold ${Number(ls.threshold).toFixed(3)} ${ls.unit})`,
      relatedEntityType: 'ingredient',
      relatedEntityId: ls.ingredientId,
      dedupeKey: buildAlertDedupeKey('LOW_STOCK', ls.ingredientId),
    });
  }

  await createOrTouchAlert({
    restaurantId: createdOrder.restaurantId,
    type: 'NEW_ORDER',
    title: `New order #${createdOrder.orderNumber} · Table ${table.tableNumber}`,
    description: `${input.items.reduce((s, i) => s + i.quantity, 0)} item(s) waiting for kitchen action`,
    relatedEntityType: 'order',
    relatedEntityId: createdOrder.id,
    dedupeKey: buildAlertDedupeKey('NEW_ORDER', createdOrder.id),
  });

  await ensureReceiptForOrder(createdOrder.id).catch((e) =>
    console.error('[Receipt auto-gen on order]', e)
  );

  return {
    order: createdOrder,
    idempotentReplay: false,
    idempotencyKey,
  };
}

export async function listCustomerOrders(params: {
  tableSessionId?: string | null;
  customerId?: string | null;
  guestSessionId?: string | null;
}) {
  const db = requireSupabaseDb();

  const queries: Array<PromiseLike<DbOrderRow[]>> = [];
  if (params.tableSessionId) {
    queries.push(
      db
        .from('orders')
        .select('*')
        .eq('table_session_id', params.tableSessionId)
        .order('created_at', { ascending: false })
        .limit(50)
        .returns<DbOrderRow[]>()
        .then((res) => unwrapList(res, 'listOrdersBySession'))
    );
  }
  if (params.customerId) {
    queries.push(
      db
        .from('orders')
        .select('*')
        .eq('customer_id', params.customerId)
        .order('created_at', { ascending: false })
        .limit(50)
        .returns<DbOrderRow[]>()
        .then((res) => unwrapList(res, 'listOrdersByCustomer'))
    );
  }
  if (params.guestSessionId) {
    queries.push(
      db
        .from('orders')
        .select('*')
        .eq('guest_session_id', params.guestSessionId)
        .order('created_at', { ascending: false })
        .limit(50)
        .returns<DbOrderRow[]>()
        .then((res) => unwrapList(res, 'listOrdersByGuest'))
    );
  }

  if (queries.length === 0) {
    return [];
  }

  const resultSets = await Promise.all(queries);
  const byId = new Map<string, DbOrderRow>();
  for (const list of resultSets) {
    for (const row of list) {
      byId.set(row.id, row);
    }
  }

  const orderRows = Array.from(byId.values())
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 50);

  if (orderRows.length === 0) return [];

  const orderIds = orderRows.map((o) => o.id);
  const restaurantIds = Array.from(new Set(orderRows.map((o) => o.restaurant_id)));
  const tableIds = Array.from(
    new Set(orderRows.map((o) => o.table_id).filter((id): id is string => Boolean(id)))
  );

  const [itemRows, restRows, tableRows] = await Promise.all([
    unwrapList(
      await db.from('order_items').select('*').in('order_id', orderIds).returns<DbOrderItemRow[]>(),
      'listCustomerOrderItems'
    ),
    unwrapList(
      await db
        .from('restaurants')
        .select('id, name, slug')
        .in('id', restaurantIds)
        .returns<Array<Pick<DbRestaurantRow, 'id' | 'name' | 'slug'>>>(),
      'listCustomerOrderRestaurants'
    ),
    tableIds.length > 0
      ? unwrapList(
          await db
            .from('restaurant_tables')
            .select('id, table_number')
            .in('id', tableIds)
            .returns<Array<Pick<DbRestaurantTableRow, 'id' | 'table_number'>>>(),
          'listCustomerOrderTables'
        )
      : [],
  ]);

  const restMap = new Map(restRows.map((r) => [r.id, r]));
  const tableMap = new Map(tableRows.map((t) => [t.id, t]));
  const itemsByOrder = new Map<string, OrderItemModel[]>();
  for (const item of itemRows) {
    const mapped = mapOrderItem(item);
    const arr = itemsByOrder.get(mapped.orderId) ?? [];
    arr.push(mapped);
    itemsByOrder.set(mapped.orderId, arr);
  }

  return orderRows.map((row) => {
    const o = mapOrder(row);
    const rest = restMap.get(o.restaurantId);
    const tbl = o.tableId ? tableMap.get(o.tableId) : undefined;
    return {
      id: o.id,
      restaurantId: o.restaurantId,
      restaurantName: rest?.name ?? 'Restaurant',
      restaurantSlug: rest?.slug ?? '',
      tableId: o.tableId,
      tableNumber: tbl?.table_number ?? null,
      tableSessionId: o.tableSessionId,
      orderNumber: o.orderNumber,
      status: o.status,
      subtotalPaise: o.subtotalPaise,
      taxAmountPaise: o.taxAmountPaise,
      serviceChargePaise: o.serviceChargePaise,
      discountAmountPaise: o.discountAmountPaise,
      totalAmountPaise: o.totalAmountPaise,
      paymentStatus: o.paymentStatus,
      preferredPaymentMethod: o.preferredPaymentMethod,
      specialInstructions: o.specialInstructions,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      items: itemsByOrder.get(o.id) ?? [],
    };
  });
}

export async function getCustomerOrderDetail(
  orderId: string,
  params: {
    tableSessionId?: string | null;
    customerId?: string | null;
    guestSessionId?: string | null;
  }
) {
  const db = requireSupabaseDb();

  const orderRowRaw = unwrapMaybe(
    await db.from('orders').select('*').eq('id', orderId).maybeSingle<DbOrderRow>(),
    'getCustomerOrderDetail'
  );

  if (!orderRowRaw) {
    throw new DomainError('Order not found.', 404);
  }

  const o = mapOrder(orderRowRaw);

  const ownsOrder =
    Boolean(params.tableSessionId && o.tableSessionId === params.tableSessionId) ||
    Boolean(params.customerId && o.customerId === params.customerId) ||
    Boolean(params.guestSessionId && o.guestSessionId === params.guestSessionId);

  if (!ownsOrder) {
    throw new DomainError('You do not have access to this order.', 403);
  }

  const [restRow, tableRow, itemRows, historyRows, paymentRows] = await Promise.all([
    unwrapMaybe(
      await db
        .from('restaurants')
        .select('id, name, slug, phone')
        .eq('id', o.restaurantId)
        .maybeSingle<Pick<DbRestaurantRow, 'id' | 'name' | 'slug' | 'phone'>>(),
      'getCustomerOrderRestaurant'
    ),
    o.tableId
      ? unwrapMaybe(
          await db
            .from('restaurant_tables')
            .select('id, table_number')
            .eq('id', o.tableId)
            .maybeSingle<Pick<DbRestaurantTableRow, 'id' | 'table_number'>>(),
          'getCustomerOrderTable'
        )
      : null,
    unwrapList(
      await db.from('order_items').select('*').eq('order_id', o.id).returns<DbOrderItemRow[]>(),
      'getCustomerOrderItems'
    ),
    unwrapList(
      await db
        .from('order_status_history')
        .select('*')
        .eq('order_id', o.id)
        .order('changed_at', { ascending: true })
        .returns<DbOrderStatusHistoryRow[]>(),
      'getCustomerOrderHistory'
    ),
    unwrapList(
      await db
        .from('payments')
        .select('id, amount_paise, method, status, confirmed_at, created_at')
        .eq('order_id', o.id)
        .returns<
          Array<Pick<DbPaymentRow, 'id' | 'amount_paise' | 'method' | 'status' | 'confirmed_at' | 'created_at'>>
        >(),
      'getCustomerOrderPayments'
    ),
  ]);

  // Only access preparation settings after authenticating this order's owner.
  // The menu query is restricted to this order's restaurant and item IDs.
  const currentItemIds = [...new Set(itemRows.map((row) => row.menu_item_id).filter((id): id is string => Boolean(id)))];
  const preparationRows = currentItemIds.length > 0
    ? unwrapList(
        await db.from('menu_items').select('id, prep_time_minutes')
          .eq('restaurant_id', o.restaurantId)
          .in('id', currentItemIds)
          .returns<Array<Pick<DbMenuItemRow, 'id' | 'prep_time_minutes'>>>(),
        'getCustomerOrderPrepSettings'
      )
    : [];
  const prepByItem = new Map(preparationRows.map((item) => [item.id, item.prep_time_minutes]));
  const preparationEstimate = estimateOrderPreparation({
    status: o.status,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    history: historyRows.map((event) => ({
      newStatus: event.new_status,
      changedAt: event.changed_at,
    })),
    itemPrepMinutes: itemRows.map((item) => (
      item.menu_item_id ? prepByItem.get(item.menu_item_id) : undefined
    )),
    asOfMs: Date.now(),
  });

  return {
    id: o.id,
    restaurantId: o.restaurantId,
    restaurantName: restRow?.name ?? 'Restaurant',
    restaurantSlug: restRow?.slug ?? '',
    restaurantPhone: restRow?.phone ?? '',
    tableId: o.tableId,
    tableNumber: tableRow?.table_number ?? null,
    tableSessionId: o.tableSessionId,
    customerId: o.customerId,
    guestSessionId: o.guestSessionId,
    orderNumber: o.orderNumber,
    status: o.status,
    subtotalPaise: o.subtotalPaise,
    taxAmountPaise: o.taxAmountPaise,
    serviceChargePaise: o.serviceChargePaise,
    discountAmountPaise: o.discountAmountPaise,
    totalAmountPaise: o.totalAmountPaise,
    paymentStatus: o.paymentStatus,
    preferredPaymentMethod: o.preferredPaymentMethod,
    specialInstructions: o.specialInstructions,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    preparationEstimate,
    items: itemRows.map(mapOrderItem),
    history: historyRows.map(mapOrderStatusHistory),
    payments: paymentRows.map((p) => ({
      id: p.id,
      amountPaise: Number(p.amount_paise),
      method: p.method,
      status: p.status,
      confirmedAt: p.confirmed_at,
      createdAt: p.created_at,
    })),
  };
}

export async function cancelCustomerOrder(
  orderId: string,
  params: {
    tableSessionId?: string | null;
    customerId?: string | null;
    guestSessionId?: string | null;
  }
) {
  const db = requireSupabaseDb();

  const updatedRow = unwrapData<DbOrderRow>(
    await db.rpc('rpc_cancel_customer_order', {
      p_order_id: orderId,
      p_table_session_id: params.tableSessionId ?? null,
      p_customer_id: params.customerId ?? null,
      p_guest_session_id: params.guestSessionId ?? null,
    }),
    'rpc_cancel_customer_order'
  );

  return mapOrder(updatedRow);
}

export async function listKitchenOrders(
  restaurantId: string,
  view: 'active' | 'history' = 'active',
  filters?: { status?: string; search?: string },
  actor?: ActiveMembershipContext
) {
  const db = requireSupabaseDb();

  const restaurant = unwrapMaybe(
    await db
      .from('restaurants')
      .select('ordering_preferences')
      .eq('id', restaurantId)
      .maybeSingle<Pick<DbRestaurantRow, 'ordering_preferences'>>(),
    'kitchenRestaurantPrefs'
  );

  const overdueThreshold = restaurant?.ordering_preferences?.overdueThresholdMinutes ?? 15;
  const targetStatuses: readonly OrderStatus[] =
    view === 'history' ? KITCHEN_HISTORY_STATUSES : KITCHEN_ACTIVE_STATUSES;

  const orderRows = unwrapList(
    await db
      .from('orders')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .in('status', targetStatuses)
      .order(view === 'history' ? 'updated_at' : 'created_at', { ascending: view !== 'history' })
      .limit(view === 'history' ? 60 : 100)
      .returns<DbOrderRow[]>(),
    'listKitchenOrders'
  );

  const orderIds = orderRows.map((o) => o.id);
  const tableIds = Array.from(
    new Set(orderRows.map((o) => o.table_id).filter((id): id is string => Boolean(id)))
  );

  const [itemRows, tableRows] = await Promise.all([
    orderIds.length > 0
      ? unwrapList(
          await db.from('order_items').select('*').in('order_id', orderIds).returns<DbOrderItemRow[]>(),
          'listKitchenOrderItems'
        )
      : [],
    tableIds.length > 0
      ? unwrapList(
          await db
            .from('restaurant_tables')
            .select('id, table_number, section')
            .in('id', tableIds)
            .returns<Array<Pick<DbRestaurantTableRow, 'id' | 'table_number' | 'section'>>>(),
          'listKitchenOrderTables'
        )
      : [],
  ]);

  const tableMap = new Map(tableRows.map((t) => [t.id, t]));
  const itemsByOrder = new Map<string, OrderItemModel[]>();
  for (const item of itemRows) {
    const mapped = mapOrderItem(item);
    const arr = itemsByOrder.get(mapped.orderId) ?? [];
    arr.push(mapped);
    itemsByOrder.set(mapped.orderId, arr);
  }

  // Existing orders created before station configuration have no persisted station
  // tickets, so they continue through the original whole-order kitchen queue.
  const stationRows = unwrapList(
    await db.from('preparation_stations').select('id,name,is_active,display_order')
      .eq('restaurant_id',restaurantId).order('display_order')
      .returns<Array<{id:string;name:string;is_active:boolean;display_order:number}>>(),
    'kitchenStationList'
  );
  const memberStationRows = actor?.role === 'KITCHEN'
    ? unwrapList(await db.from('preparation_station_members').select('station_id')
        .eq('restaurant_id',restaurantId).eq('member_id',actor.memberId)
        .returns<Array<{station_id:string}>>(), 'kitchenMemberStations')
    : [];
  const allowedStationIds = actor?.role === 'KITCHEN'
    ? new Set(memberStationRows.map(row=>row.station_id))
    : new Set(stationRows.map(row=>row.id));
  const visibleStations = stationRows.filter(row=>allowedStationIds.has(row.id));

  type StationTicketRow = {
    id:string;order_id:string;station_id:string;status:OrderStatus;
    created_at:string;updated_at:string;
  };
  const stationRowsForOrders:StationTicketRow[] = [];
  // PostgREST may cap each response. Never misclassify an unreturned station
  // ticket as a legacy order (which could disclose another station's items).
  if(orderIds.length){
    for(let offset=0;;offset+=250){
      if(offset>=5000)throw new DomainError('Kitchen station ticket page limit exceeded.',503);
      const page=unwrapList(await db.from('preparation_station_tickets')
        .select('id,order_id,station_id,status,created_at,updated_at')
        .eq('restaurant_id',restaurantId).in('order_id',orderIds)
        .order('id').range(offset,offset+249)
        .returns<StationTicketRow[]>(),'kitchenStationTickets');
      stationRowsForOrders.push(...page);
      if(page.length<250)break;
    }
  }
  // Detect station-managed orders before permission filtering. A kitchen member
  // must never see another station's work as a legacy order ticket.
  const stationManagedOrderIds = new Set(stationRowsForOrders.map(row=>row.order_id));
  const accessibleTickets = stationRowsForOrders.filter(row=>allowedStationIds.has(row.station_id));
  const accessibleTicketIds = accessibleTickets.map(row=>row.id);
  const stationItemRows:Array<{ticket_id:string;order_item_id:string}> = [];
  for(let groupStart=0;groupStart<accessibleTicketIds.length;groupStart+=75){
    const group=accessibleTicketIds.slice(groupStart,groupStart+75);
    for(let offset=0;;offset+=250){
      if(offset>=10000)throw new DomainError('Kitchen station item page limit exceeded.',503);
      const page=unwrapList(await db.from('preparation_station_ticket_items')
        .select('ticket_id,order_item_id').eq('restaurant_id',restaurantId)
        .in('ticket_id',group).order('ticket_id').order('order_item_id')
        .range(offset,offset+249)
        .returns<Array<{ticket_id:string;order_item_id:string}>>(),'kitchenStationTicketItems');
      stationItemRows.push(...page);
      if(page.length<250)break;
    }
  }
  const stationItemsByTicket = new Map<string,Set<string>>();
  for (const row of stationItemRows) {
    const items=stationItemsByTicket.get(row.ticket_id) ?? new Set<string>();
    items.add(row.order_item_id);
    stationItemsByTicket.set(row.ticket_id,items);
  }
  const orderById=new Map(orderRows.map(row=>[row.id,row]));
  const stationById=new Map(stationRows.map(row=>[row.id,row]));
  const stationTickets = accessibleTickets.flatMap(ticket=>{
    const row=orderById.get(ticket.order_id);
    if(!row)return [];
    const tbl=row.table_id?tableMap.get(row.table_id):undefined;
    const permitted=stationItemsByTicket.get(ticket.id) ?? new Set<string>();
    const status=view==='history'?row.status:ticket.status;
    return [{
      ...projectOrderForKitchen({
        id:ticket.id,orderNumber:Number(row.order_number),
        tableNumber:tbl?.table_number||'—',tableSection:tbl?.section??null,
        status,specialInstructions:row.special_instructions,
        createdAt:row.created_at,updatedAt:ticket.updated_at,
        items:(itemsByOrder.get(row.id)??[])
          .filter(item=>permitted.has(item.id))
          .map(item=>({id:item.id,itemNameSnapshot:item.itemNameSnapshot,
            quantity:item.quantity,customizationSnapshot:item.customizationSnapshot,
            specialInstructions:item.specialInstructions})),
      },overdueThreshold),
      stationTicketId:ticket.id,
      stationId:ticket.station_id,
      stationName:stationById.get(ticket.station_id)?.name ?? 'Station',
      orderId:row.id,
      orderStatus:row.status,
    }];
  });

  let tickets = orderRows.map((row) => {
    const tbl = row.table_id ? tableMap.get(row.table_id) : undefined;
    return projectOrderForKitchen(
      {
        id: row.id,
        orderNumber: Number(row.order_number),
        tableNumber: tbl?.table_number || '—',
        tableSection: tbl?.section ?? null,
        status: row.status,
        specialInstructions: row.special_instructions,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        items: (itemsByOrder.get(row.id) ?? []).map((it) => ({
          id: it.id,
          itemNameSnapshot: it.itemNameSnapshot,
          quantity: it.quantity,
          customizationSnapshot: it.customizationSnapshot,
          specialInstructions: it.specialInstructions,
        })),
      },
      overdueThreshold
    );
  });

  tickets = tickets.filter(ticket=>!stationManagedOrderIds.has(ticket.id)).concat(stationTickets);

  if (filters?.status && filters.status !== 'ALL') {
    tickets = tickets.filter((t) => t.status === filters.status);
  }
  if (filters?.search?.trim()) {
    const q = filters.search.trim().toLowerCase();
    tickets = tickets.filter(
      (t) =>
        String(t.orderNumber).includes(q) ||
        t.tableNumber.toLowerCase().includes(q) ||
        t.items.some((i) => i.itemNameSnapshot.toLowerCase().includes(q))
    );
  }

  const stockAlerts = await listKitchenStockAlerts(restaurantId);

  return {
    tickets,
    overdueThresholdMinutes: overdueThreshold,
    stockAlerts,
    stations:visibleStations.map(row=>({id:row.id,name:row.name,isActive:row.is_active})),
  };
}

export async function transitionOrderStatus(
  actor: ActiveMembershipContext,
  orderId: string,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = updateOrderStatusSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid status update', 400);
  }
  const input = parsed.data;

  if (['ACCEPTED', 'PREPARING', 'READY'].includes(input.status)) {
    if (!hasPermission(actor.role, actor.permissions, PERMISSIONS.ORDERS_KITCHEN_UPDATE)) {
      throw new DomainError('Missing permission to perform kitchen order transitions.', 403);
    }
  } else if (['SERVED', 'COMPLETED'].includes(input.status)) {
    if (!hasPermission(actor.role, actor.permissions, PERMISSIONS.ORDERS_WAITER_UPDATE)) {
      throw new DomainError('Missing permission to perform floor service transitions.', 403);
    }
  } else if (input.status === 'CANCELLED') {
    if (!hasPermission(actor.role, actor.permissions, PERMISSIONS.ORDERS_CANCEL)) {
      throw new DomainError('Missing permission to cancel orders.', 403);
    }
  }

  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('orders')
      .select('id, status, payment_status')
      .eq('id', orderId)
      .eq('restaurant_id', actor.restaurantId)
      .maybeSingle<Pick<DbOrderRow, 'id' | 'status' | 'payment_status'>>(),
    'findOrderForTransition'
  );

  if (!existing) {
    throw new DomainError('Order not found.', 404);
  }

  // Station-managed kitchen phases are updated per station through the
  // serialized ticket RPC; the original route remains for old/legacy orders.
  if (['ACCEPTED','PREPARING','READY'].includes(input.status)) {
    const stationManaged = unwrapList(
      await db.from('preparation_station_tickets').select('id')
        .eq('restaurant_id',actor.restaurantId).eq('order_id',existing.id)
        .limit(1).returns<Array<{id:string}>>(),'stationManagedOrderGuard'
    );
    if (stationManaged.length) {
      throw new DomainError('Use station tickets to advance this order.',409);
    }
  }

  const check = canTransitionOrderStatus(
    existing.status as OrderStatus,
    input.status,
    actor.role,
    existing.payment_status as PaymentStatus
  );
  if (!check.allowed) {
    throw new DomainError(check.reason || 'Transition not allowed.', 409);
  }

  const rpcRes = unwrapData<{
    order: DbOrderRow;
    tableNumber: string;
    lowStockTriggered: Array<{
      ingredientId: string;
      name: string;
      unit: string;
      newQty: number;
      threshold: number;
    }>;
  }>(
    await db.rpc('rpc_transition_order_status', {
      p_restaurant_id: actor.restaurantId,
      p_order_id: existing.id,
      p_expected_status: existing.status,
      p_next_status: input.status,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_notes: input.notes || null,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_transition_order_status'
  );

  const updated = mapOrder(rpcRes.order);

  for (const ls of rpcRes.lowStockTriggered ?? []) {
    await createOrTouchAlert({
      restaurantId: actor.restaurantId,
      type: 'LOW_STOCK',
      title: `Low stock: ${ls.name}`,
      description: `${ls.name} is at ${Number(ls.newQty).toFixed(3)} ${ls.unit} (threshold ${Number(ls.threshold).toFixed(3)} ${ls.unit})`,
      relatedEntityType: 'ingredient',
      relatedEntityId: ls.ingredientId,
      dedupeKey: buildAlertDedupeKey('LOW_STOCK', ls.ingredientId),
    });
  }

  if (input.status === 'READY') {
    await createOrTouchAlert({
      restaurantId: actor.restaurantId,
      type: 'ORDER_READY',
      title: `Food ready · Order #${updated.orderNumber} (Table ${rpcRes.tableNumber || '—'})`,
      description: 'Kitchen marked this order ready for pickup and table service.',
      relatedEntityType: 'order',
      relatedEntityId: updated.id,
      dedupeKey: buildAlertDedupeKey('ORDER_READY', updated.id),
    });
  }

  return updated;
}

export async function confirmCashPayment(
  actor: ActiveMembershipContext,
  orderId: string,
  rawInput: unknown,
  ipAddress?: string | null
) {
  if (!hasPermission(actor.role, actor.permissions, PERMISSIONS.PAYMENTS_CONFIRM_CASH)) {
    throw new DomainError('Missing permission to confirm cash payments.', 403);
  }

  const parsed = confirmCashPaymentSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid cash confirmation input', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const rpcRes = unwrapData<{
    order: DbOrderRow;
    payment: DbPaymentRow;
  }>(
    await db.rpc('rpc_confirm_cash_payment', {
      p_restaurant_id: actor.restaurantId,
      p_order_id: orderId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_collected_amount_paise: input.collectedAmountPaise ?? null,
      p_notes: input.notes || null,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_confirm_cash_payment'
  );

  const result = {
    order: mapOrder(rpcRes.order),
    payment: mapPayment(rpcRes.payment),
  };

  await ensureReceiptForOrder(result.order.id).catch((e) =>
    console.error('[Receipt update on cash confirm]', e)
  );

  return result;
}

export async function getFloorOverview(restaurantId: string) {
  const db = requireSupabaseDb();

  const [tableRows, activeSessionRows, floorAlerts] = await Promise.all([
    unwrapList(
      await db
        .from('restaurant_tables')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .order('table_number', { ascending: true })
        .returns<DbRestaurantTableRow[]>(),
      'floorTables'
    ),
    unwrapList(
      await db
        .from('table_sessions')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('status', 'ACTIVE')
        .returns<DbTableSessionRow[]>(),
      'floorActiveSessions'
    ),
    listFloorAlerts(restaurantId, false),
  ]);

  const tables = tableRows.map(mapTable);
  const activeSessions = activeSessionRows.map(mapTableSession);
  const sessionIds = activeSessions.map((s) => s.id);

  const [participants, sessionOrders] =
    sessionIds.length > 0
      ? await Promise.all([
          unwrapList(
            await db
              .from('table_session_participants')
              .select('*')
              .in('table_session_id', sessionIds)
              .returns<DbTableSessionParticipantRow[]>(),
            'floorParticipants'
          ),
          unwrapList(
            await db
              .from('orders')
              .select('*')
              .in('table_session_id', sessionIds)
              .order('created_at', { ascending: false })
              .returns<DbOrderRow[]>(),
            'floorSessionOrders'
          ),
        ])
      : [[], []];

  const orderIds = sessionOrders.map((o) => o.id);
  const itemRows =
    orderIds.length > 0
      ? unwrapList(
          await db.from('order_items').select('*').in('order_id', orderIds).returns<DbOrderItemRow[]>(),
          'floorOrderItems'
        )
      : [];

  const itemsByOrder = new Map<string, OrderItemModel[]>();
  for (const item of itemRows) {
    const mapped = mapOrderItem(item);
    const arr = itemsByOrder.get(mapped.orderId) ?? [];
    arr.push(mapped);
    itemsByOrder.set(mapped.orderId, arr);
  }

  const enrichedOrders = sessionOrders.map((row) => {
    const o = mapOrder(row);
    return {
      ...o,
      tableNumber: tables.find((t) => t.id === o.tableId)?.tableNumber || '—',
      items: itemsByOrder.get(o.id) ?? [],
    };
  });

  const enrichedTables = tables.map((tbl) => {
    const session = activeSessions.find((s) => s.tableId === tbl.id) ?? null;
    const sessParticipants = session
      ? participants.filter((p) => p.table_session_id === session.id)
      : [];
    const sessOrders = session
      ? enrichedOrders.filter((o) => o.tableSessionId === session.id)
      : [];
    const tableAlerts = session
      ? floorAlerts.filter(
          (a) =>
            a.relatedEntityId === session.id ||
            sessOrders.some((o) => o.id === a.relatedEntityId)
        )
      : [];

    const activeOrders = sessOrders.filter((o) => o.status !== 'CANCELLED');
    const unpaidAmountPaise = activeOrders
      .filter((o) => o.paymentStatus !== 'SUCCESS')
      .reduce((sum, o) => sum + o.totalAmountPaise, 0);

    return {
      ...tbl,
      activeSession: session
        ? {
            ...session,
            participantCount: sessParticipants.length,
            orders: sessOrders,
            unpaidAmountPaise,
            readyCount: sessOrders.filter((o) => o.status === 'READY').length,
            activeCount: sessOrders.filter((o) =>
              ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'].includes(o.status)
            ).length,
          }
        : null,
      alerts: tableAlerts,
    };
  });

  return {
    tables: enrichedTables,
    orders: enrichedOrders,
    alerts: floorAlerts,
  };
}
