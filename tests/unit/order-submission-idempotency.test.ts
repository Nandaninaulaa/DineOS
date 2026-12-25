import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import {
  buildOrderActorKey,
  isOrderIdempotencyExpired,
  ORDER_IDEMPOTENCY_HEADER,
  ORDER_IDEMPOTENCY_TTL_SECONDS,
  resolveOrderIdempotencyKey,
  serializeCanonicalOrderPayload,
} from '@/services/orders/logic';
import { hashToken } from '@/lib/security/crypto';

const RESTAURANT_A = '11111111-1111-4111-8111-111111111111';
const RESTAURANT_B = '22222222-2222-4222-8222-222222222222';
const TABLE_A = '33333333-3333-4333-8333-333333333333';
const SESSION_A = '44444444-4444-4444-8444-444444444444';
const SESSION_B = '55555555-5555-4555-8555-555555555555';
const CUSTOMER_A = '66666666-6666-4666-8666-666666666666';
const CUSTOMER_B = '77777777-7777-4777-8777-777777777777';
const MENU_ITEM_1 = '88888888-8888-4888-8888-888888888888';
const MENU_ITEM_2 = '99999999-9999-4999-8999-999999999999';
const CUST_OPT_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CUST_OPT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

interface FakeIdemRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  actor_key: string;
  idempotency_key: string;
  payload_hash: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  order_id: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

interface FakeOrderRow {
  id: string;
  restaurant_id: string;
  table_id: string | null;
  table_session_id: string | null;
  customer_id: string | null;
  guest_session_id: string | null;
  order_number: number;
  status: 'PLACED' | 'ACCEPTED';
  subtotal_paise: number;
  tax_amount_paise: number;
  service_charge_paise: number;
  discount_amount_paise: number;
  total_amount_paise: number;
  payment_status: 'PENDING';
  preferred_payment_method: 'CASH' | 'UPI';
  special_instructions: string | null;
  idempotency_key: string | null;
  inventory_deducted_at: string | null;
  inventory_restored_at: string | null;
  created_at: string;
  updated_at: string;
}

function createFakeOrderDb() {
  const idemRows: FakeIdemRow[] = [];
  const orders: FakeOrderRow[] = [];
  const paymentsCreated: Array<{ orderId: string; amountPaise: number }> = [];
  let seq = 0;
  let itemAvailable = true;
  let allowGuestOrders = true;
  let allowCash = true;
  let rpcDelayMs = 0;
  let simulateTimeoutAfterCommit = false;

  const restFor = (id: string) => ({
    id,
    slug: id === RESTAURANT_A ? 'rest-a' : 'rest-b',
    name: id === RESTAURANT_A ? 'Rest A' : 'Rest B',
    logo_url: null,
    cover_image_url: null,
    address: 'Addr',
    phone: '9999999999',
    email: null,
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    restaurant_type: 'DINE_IN',
    opening_hours: {},
    tax_config: { taxRatePercent: 5, serviceChargePercent: 0, pricesIncludeTax: false },
    payment_config: { allowCash, allowOnline: true, upiId: null, razorpayKeyId: null },
    ordering_preferences: {
      autoAcceptOrders: false,
      allowGuestOrders,
      enableGames: true,
      autoOutOfStockOnZeroInventory: true,
      overdueThresholdMinutes: 20,
    },
    onboarding_progress: {},
    order_sequence: seq,
    is_active: true,
    created_at: '2026-12-22T00:00:00Z',
    updated_at: '2026-12-22T00:00:00Z',
  });

  const filterRows = <T extends Record<string, unknown>>(
    rows: T[],
    filters: Array<{ col: string; val: unknown; op: 'eq' | 'in' }>
  ) =>
    rows.filter((r) =>
      filters.every((f) =>
        f.op === 'in' ? (f.val as unknown[]).includes(r[f.col]) : r[f.col] === f.val
      )
    );

  const makeQuery = (table: string) => {
    const filters: Array<{ col: string; val: unknown; op: 'eq' | 'in' }> = [];
    const chain = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        filters.push({ col, val, op: 'eq' });
        return chain;
      },
      in: (col: string, val: unknown[]) => {
        filters.push({ col, val, op: 'in' });
        return chain;
      },
      maybeSingle: async () => {
        if (table === 'table_sessions') {
          const id = filters.find((f) => f.col === 'id')?.val as string;
          const restId = filters.find((f) => f.col === 'restaurant_id')?.val as string;
          return {
            data: {
              id,
              restaurant_id: restId,
              table_id: TABLE_A,
              status: 'ACTIVE',
              started_at: '2026-12-22T00:00:00Z',
              closed_at: null,
              total_amount_paise: 0,
            },
            error: null,
          };
        }
        if (table === 'restaurant_tables') {
          const id = filters.find((f) => f.col === 'id')?.val as string;
          return {
            data: {
              id,
              restaurant_id: RESTAURANT_A,
              table_number: 'T1',
              section: 'Main',
              capacity: 4,
              qr_token: 'qr',
              is_active: true,
              created_at: '2026-12-22T00:00:00Z',
              updated_at: '2026-12-22T00:00:00Z',
            },
            error: null,
          };
        }
        if (table === 'restaurants') {
          const id = filters.find((f) => f.col === 'id')?.val as string;
          return { data: restFor(id), error: null };
        }
        if (table === 'order_idempotency_keys') {
          const matched = filterRows(idemRows as unknown as Array<Record<string, unknown>>, filters);
          return { data: matched[0] ?? null, error: null };
        }
        if (table === 'orders') {
          const matched = filterRows(orders as unknown as Array<Record<string, unknown>>, filters);
          return { data: matched[0] ?? null, error: null };
        }
        return { data: null, error: null };
      },
      returns: async () => {
        if (table === 'menu_items') {
          const restId = filters.find((f) => f.col === 'restaurant_id')?.val as string;
          return {
            data: [
              {
                id: MENU_ITEM_1,
                restaurant_id: restId,
                category_id: 'cat-1',
                name: 'Paneer Tikka',
                description: null,
                price_paise: 25000,
                image_url: null,
                dietary_type: 'VEG',
                prep_time_minutes: 15,
                is_available: itemAvailable,
                is_popular: false,
                is_recommended: false,
                is_archived: false,
                created_at: '2026-12-22T00:00:00Z',
                updated_at: '2026-12-22T00:00:00Z',
              },
              {
                id: MENU_ITEM_2,
                restaurant_id: restId,
                category_id: 'cat-1',
                name: 'Masala Chai',
                description: null,
                price_paise: 5000,
                image_url: null,
                dietary_type: 'VEG',
                prep_time_minutes: 5,
                is_available: true,
                is_popular: false,
                is_recommended: false,
                is_archived: false,
                created_at: '2026-12-22T00:00:00Z',
                updated_at: '2026-12-22T00:00:00Z',
              },
            ],
            error: null,
          };
        }
        if (table === 'menu_item_customizations') {
          const restId = filters.find((f) => f.col === 'restaurant_id')?.val as string;
          return {
            data: [
              {
                id: CUST_OPT_1,
                restaurant_id: restId,
                menu_item_id: MENU_ITEM_1,
                group_name: 'Spice',
                option_type: 'ADDON',
                name: 'Extra Mint',
                price_delta_paise: 2000,
                is_required: false,
                max_selections: 2,
                is_available: true,
                display_order: 1,
                created_at: '2026-12-22T00:00:00Z',
                updated_at: '2026-12-22T00:00:00Z',
              },
              {
                id: CUST_OPT_2,
                restaurant_id: restId,
                menu_item_id: MENU_ITEM_1,
                group_name: 'Spice',
                option_type: 'ADDON',
                name: 'Extra Lemon',
                price_delta_paise: 1000,
                is_required: false,
                max_selections: 2,
                is_available: true,
                display_order: 2,
                created_at: '2026-12-22T00:00:00Z',
                updated_at: '2026-12-22T00:00:00Z',
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
    };
    return chain;
  };

  let lockPromise: Promise<void> = Promise.resolve();

  const rpc = async (fn: string, params: Record<string, unknown>) => {
    if (fn !== 'rpc_place_customer_order_with_pricing_snapshot') {
      return { data: null, error: { message: `Unexpected RPC ${fn}` } };
    }

    // Serialize transactionally like pg_advisory_xact_lock
    let release!: () => void;
    const prev = lockPromise;
    lockPromise = new Promise<void>((res) => {
      release = res;
    });
    await prev;

    try {
      if (rpcDelayMs > 0) {
        await new Promise((res) => setTimeout(res, rpcDelayMs));
      }

      const key = params.p_idempotency_key as string | null;
      const hash = params.p_payload_hash as string | null;
      const restId = params.p_restaurant_id as string;
      const sessionId = params.p_table_session_id as string;
      const customerId = params.p_customer_id as string | null;
      const guestSessionId = params.p_guest_session_id as string | null;
      const actorKey = buildOrderActorKey(customerId, guestSessionId, sessionId);

      if (key) {
        const now = new Date();
        for (let i = idemRows.length - 1; i >= 0; i--) {
          if (
            idemRows[i].restaurant_id === restId &&
            idemRows[i].table_session_id === sessionId &&
            idemRows[i].actor_key === actorKey &&
            idemRows[i].idempotency_key === key &&
            isOrderIdempotencyExpired(idemRows[i].expires_at, now)
          ) {
            const expiredOrderId = idemRows[i].order_id;
            if (expiredOrderId) {
              const expiredOrder = orders.find((o) => o.id === expiredOrderId);
              if (expiredOrder && expiredOrder.idempotency_key === key) {
                expiredOrder.idempotency_key = null;
              }
            }
            idemRows.splice(i, 1);
          }
        }

        const existing = idemRows.find(
          (r) =>
            r.restaurant_id === restId &&
            r.table_session_id === sessionId &&
            r.actor_key === actorKey &&
            r.idempotency_key === key
        );
        if (existing) {
          if (existing.payload_hash !== hash) {
            return {
              data: null,
              error: {
                message: 'RESTRO_ERR:409:Idempotency key cannot be reused with different order details.',
              },
            };
          }
          if (existing.status === 'COMPLETED' && existing.order_id) {
            const ord = orders.find((o) => o.id === existing.order_id);
            if (ord) {
              return {
                data: { order: ord, lowStockTriggered: [], idempotentReplay: true },
                error: null,
              };
            }
          }
          return {
            data: null,
            error: {
              message: 'RESTRO_ERR:409:This order submission is already in progress. Please retry shortly.',
            },
          };
        }
      }

      if (
        key &&
        orders.some(
          (o) =>
            o.restaurant_id === restId &&
            o.table_session_id === sessionId &&
            buildOrderActorKey(o.customer_id, o.guest_session_id, o.table_session_id ?? '') ===
              actorKey &&
            o.idempotency_key === key
        )
      ) {
        return {
          data: null,
          error: {
            message:
              'duplicate key value violates unique constraint "uq_orders_restaurant_session_actor_idempotency"',
          },
        };
      }

      seq += 1;
      const orderId = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
      const newOrder: FakeOrderRow = {
        id: orderId,
        restaurant_id: restId,
        table_id: params.p_table_id as string,
        table_session_id: sessionId,
        customer_id: customerId,
        guest_session_id: guestSessionId,
        order_number: seq,
        status: params.p_initial_status as 'PLACED' | 'ACCEPTED',
        subtotal_paise: params.p_subtotal_paise as number,
        tax_amount_paise: params.p_tax_amount_paise as number,
        service_charge_paise: params.p_service_charge_paise as number,
        discount_amount_paise: params.p_discount_amount_paise as number,
        total_amount_paise: params.p_total_amount_paise as number,
        payment_status: 'PENDING',
        preferred_payment_method: params.p_payment_method as 'CASH' | 'UPI',
        special_instructions: (params.p_special_instructions as string | null) ?? null,
        idempotency_key: key,
        inventory_deducted_at: null,
        inventory_restored_at: null,
        created_at: '2026-12-22T00:00:00Z',
        updated_at: '2026-12-22T00:00:00Z',
      };
      orders.push(newOrder);
      paymentsCreated.push({ orderId, amountPaise: newOrder.total_amount_paise });

      if (key && hash) {
        const ttlSec = Number(params.p_ttl_seconds ?? ORDER_IDEMPOTENCY_TTL_SECONDS);
        idemRows.push({
          id: `idem-${seq}`,
          restaurant_id: restId,
          table_session_id: sessionId,
          actor_key: actorKey,
          idempotency_key: key,
          payload_hash: hash,
          status: 'COMPLETED',
          order_id: orderId,
          expires_at: new Date(Date.now() + ttlSec * 1000).toISOString(),
          created_at: '2026-12-22T00:00:00Z',
          updated_at: '2026-12-22T00:00:00Z',
        });
      }

      if (simulateTimeoutAfterCommit) {
        simulateTimeoutAfterCommit = false;
        itemAvailable = false; // Last unit consumed by committed order
        throw new Error('Network gateway timeout after DB commit');
      }

      return {
        data: { order: newOrder, lowStockTriggered: [], idempotentReplay: false },
        error: null,
      };
    } finally {
      release();
    }
  };

  return {
    db: { from: makeQuery, rpc },
    orders,
    idemRows,
    paymentsCreated,
    setAvailable: (v: boolean) => {
      itemAvailable = v;
    },
    setAllowGuestOrders: (v: boolean) => {
      allowGuestOrders = v;
    },
    setAllowCash: (v: boolean) => {
      allowCash = v;
    },
    setRpcDelayMs: (ms: number) => {
      rpcDelayMs = ms;
    },
    setSimulateTimeoutAfterCommit: (v: boolean) => {
      simulateTimeoutAfterCommit = v;
    },
  };
}

const mocks = vi.hoisted(() => ({
  fakeDb: null as ReturnType<typeof createFakeOrderDb> | null,
  createOrTouchAlert: vi.fn().mockResolvedValue(undefined),
  ensureReceiptForOrder: vi.fn().mockResolvedValue(undefined),
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getAuthenticatedUser: vi.fn(),
  getValidatedDiningContext: vi.fn(),
}));

vi.mock('server-only', () => ({}));

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  },
}));

vi.mock('@/lib/db', () => ({
  requireSupabaseDb: () => mocks.fakeDb!.db,
  unwrapData: <T>(res: { data: T | null; error: { message: string } | null }) => {
    if (res.error) {
      const m = /^RESTRO_ERR:(\d{3}):([\s\S]+)$/.exec(res.error.message);
      if (m) {
        const err = new Error(m[2]) as Error & { statusCode: number };
        err.statusCode = Number(m[1]);
        err.name = 'DomainError';
        throw err;
      }
      throw new Error(res.error.message);
    }
    return res.data as T;
  },
  unwrapList: <T>(res: { data: T[] | null }) => res.data ?? [],
  unwrapMaybe: <T>(res: { data: T | null }) => res.data ?? null,
}));

vi.mock('@/lib/security/rate-limit', async () => {
  const actual = await vi.importActual<typeof import('@/lib/security/rate-limit')>(
    '@/lib/security/rate-limit'
  );
  return {
    ...actual,
    checkRateLimit: mocks.checkRateLimit,
  };
});

vi.mock('@/services/alerts', () => ({
  createOrTouchAlert: mocks.createOrTouchAlert,
  listFloorAlerts: vi.fn().mockResolvedValue([]),
  listKitchenStockAlerts: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/services/receipts', () => ({
  ensureReceiptForOrder: mocks.ensureReceiptForOrder,
}));

vi.mock('@/lib/auth/session', () => {
  class AuthError extends Error {
    readonly statusCode: number;
    constructor(message: string, statusCode = 401) {
      super(message);
      this.name = 'AuthError';
      this.statusCode = statusCode;
    }
  }
  return {
    AuthError,
    getAuthenticatedUser: mocks.getAuthenticatedUser,
    getDiningContextCookie: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('@/services/tables', () => ({
  getValidatedDiningContext: mocks.getValidatedDiningContext,
}));

describe('Customer Order Submission Idempotency (#53)', () => {
  beforeEach(() => {
    mocks.fakeDb = createFakeOrderDb();
    mocks.createOrTouchAlert.mockClear();
    mocks.ensureReceiptForOrder.mockClear();
    mocks.checkRateLimit.mockResolvedValue({ allowed: true });
    mocks.getAuthenticatedUser.mockResolvedValue({ id: CUSTOMER_A });
    mocks.getValidatedDiningContext.mockResolvedValue({
      restaurant: { id: RESTAURANT_A },
      table: { id: TABLE_A, tableNumber: 'T1' },
      session: { id: SESSION_A },
      customerId: CUSTOMER_A,
      guestSessionId: null,
    });
  });

  const baseDining = {
    restaurantId: RESTAURANT_A,
    tableId: TABLE_A,
    tableNumber: 'T1',
    tableSessionId: SESSION_A,
    customerId: CUSTOMER_A,
    guestSessionId: null,
  };

  it('canonicalizes equivalent payloads identically and validates keys', () => {
    const s1 = serializeCanonicalOrderPayload({
      items: [
        { menuItemId: MENU_ITEM_2, quantity: 1, customizationIds: [] },
        {
          menuItemId: MENU_ITEM_1,
          quantity: 2,
          customizationIds: [CUST_OPT_2, CUST_OPT_1],
          specialInstructions: ' Less spicy ',
        },
      ],
      specialInstructions: ' Serve together ',
      paymentMethod: 'CASH',
    });
    const s2 = serializeCanonicalOrderPayload({
      items: [
        {
          menuItemId: MENU_ITEM_1,
          quantity: 2,
          customizationIds: [CUST_OPT_1, CUST_OPT_2],
          specialInstructions: 'Less spicy',
        },
        { menuItemId: MENU_ITEM_2, quantity: 1, customizationIds: [] },
      ],
      specialInstructions: 'Serve together',
      paymentMethod: 'CASH',
    });
    expect(s1).toBe(s2);
    expect(hashToken(s1)).toBe(hashToken(s2));

    expect(
      resolveOrderIdempotencyKey({ headerKey: 'ord-key-1234', bodyKey: 'ord-key-5678' })
    ).toEqual({
      ok: false,
      message: 'Conflicting Idempotency-Key header and body idempotencyKey values.',
    });
    expect(resolveOrderIdempotencyKey({ headerKey: 'bad' }).ok).toBe(false);
    expect(resolveOrderIdempotencyKey({ headerKey: 'ord-valid-key-1' })).toEqual({
      ok: true,
      key: 'ord-valid-key-1',
    });
  });

  it('prevents double submission and replays the original order with no duplicate payment or alerts', async () => {
    const { placeCustomerOrder } = await import('@/services/orders');
    const payload = {
      items: [{ menuItemId: MENU_ITEM_1, quantity: 2, customizationIds: [CUST_OPT_1] }],
      paymentMethod: 'UPI' as const,
      idempotencyKey: 'ord-double-tap-001',
    };

    const first = await placeCustomerOrder(baseDining, payload, '127.0.0.1');
    const second = await placeCustomerOrder(baseDining, payload, '127.0.0.1');

    expect(first.idempotentReplay).toBe(false);
    expect(second.idempotentReplay).toBe(true);
    expect(second.order.id).toBe(first.order.id);
    expect(second.order.orderNumber).toBe(first.order.orderNumber);
    // Server pricing: (25000 + 2000) * 2 = 54000 subtotal + 5% tax (2700) = 56700
    expect(first.order.totalAmountPaise).toBe(56700);
    expect(mocks.fakeDb!.orders).toHaveLength(1);
    expect(mocks.fakeDb!.paymentsCreated).toHaveLength(1);
    expect(mocks.createOrTouchAlert).toHaveBeenCalledTimes(1);
    expect(mocks.ensureReceiptForOrder).toHaveBeenCalledTimes(1);
  });

  it('handles concurrent duplicate requests atomically without creating multiple orders', async () => {
    const { placeCustomerOrder } = await import('@/services/orders');
    mocks.fakeDb!.setRpcDelayMs(30);

    const payload = {
      items: [{ menuItemId: MENU_ITEM_1, quantity: 1, customizationIds: [] }],
      paymentMethod: 'CASH' as const,
      idempotencyKey: 'ord-concurrent-001',
    };

    const [r1, r2] = await Promise.all([
      placeCustomerOrder(baseDining, payload, '127.0.0.1'),
      placeCustomerOrder(baseDining, payload, '127.0.0.1'),
    ]);

    expect(r1.order.id).toBe(r2.order.id);
    expect([r1.idempotentReplay, r2.idempotentReplay].sort()).toEqual([false, true]);
    expect(mocks.fakeDb!.orders).toHaveLength(1);
    expect(mocks.fakeDb!.paymentsCreated).toHaveLength(1);
  });

  it('rejects reuse of the same key with a materially different payload (409)', async () => {
    const { placeCustomerOrder } = await import('@/services/orders');
    await placeCustomerOrder(
      baseDining,
      {
        items: [{ menuItemId: MENU_ITEM_1, quantity: 1, customizationIds: [] }],
        paymentMethod: 'CASH',
        idempotencyKey: 'ord-mismatch-001',
      },
      '127.0.0.1'
    );

    await expect(
      placeCustomerOrder(
        baseDining,
        {
          items: [{ menuItemId: MENU_ITEM_1, quantity: 2, customizationIds: [] }],
          paymentMethod: 'CASH',
          idempotencyKey: 'ord-mismatch-001',
        },
        '127.0.0.1'
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(mocks.fakeDb!.orders).toHaveLength(1);
  });

  it('safely replays original order after an ambiguous timeout even when stock drops afterwards', async () => {
    const { placeCustomerOrder } = await import('@/services/orders');
    mocks.fakeDb!.setSimulateTimeoutAfterCommit(true);

    const payload = {
      items: [{ menuItemId: MENU_ITEM_1, quantity: 1, customizationIds: [] }],
      paymentMethod: 'UPI' as const,
      idempotencyKey: 'ord-timeout-retry-001',
    };

    await expect(placeCustomerOrder(baseDining, payload, '127.0.0.1')).rejects.toThrow(
      'Network gateway timeout'
    );
    expect(mocks.fakeDb!.orders).toHaveLength(1);

    const retried = await placeCustomerOrder(baseDining, payload, '127.0.0.1');
    expect(retried.idempotentReplay).toBe(true);
    expect(retried.order.id).toBe(mocks.fakeDb!.orders[0].id);
    expect(mocks.fakeDb!.orders).toHaveLength(1);
  });

  it('isolates idempotency keys across restaurants, table sessions, and customers', async () => {
    const { placeCustomerOrder } = await import('@/services/orders');
    const sharedKey = 'ord-shared-client-key-1';
    const payload = {
      items: [{ menuItemId: MENU_ITEM_2, quantity: 1, customizationIds: [] }],
      paymentMethod: 'CASH' as const,
      idempotencyKey: sharedKey,
    };

    const orderRestA = await placeCustomerOrder(baseDining, payload, '127.0.0.1');
    const orderRestB = await placeCustomerOrder(
      { ...baseDining, restaurantId: RESTAURANT_B },
      payload,
      '127.0.0.1'
    );
    const orderSessionB = await placeCustomerOrder(
      { ...baseDining, tableSessionId: SESSION_B },
      payload,
      '127.0.0.1'
    );
    const orderCustomerB = await placeCustomerOrder(
      { ...baseDining, customerId: CUSTOMER_B },
      payload,
      '127.0.0.1'
    );
    const orderGuest1 = await placeCustomerOrder(
      { ...baseDining, customerId: null, guestSessionId: 'guest-shared-table-1' },
      payload,
      '127.0.0.1'
    );
    const orderGuest2 = await placeCustomerOrder(
      { ...baseDining, customerId: null, guestSessionId: 'guest-shared-table-2' },
      payload,
      '127.0.0.1'
    );

    const uniqueIds = new Set([
      orderRestA.order.id,
      orderRestB.order.id,
      orderSessionB.order.id,
      orderCustomerB.order.id,
      orderGuest1.order.id,
      orderGuest2.order.id,
    ]);
    expect(uniqueIds.size).toBe(6);
    expect(mocks.fakeDb!.orders).toHaveLength(6);
  });

  it('aligns migration 00011 orders unique index with actor-scoped idempotency', () => {
    const sql = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/00011_order_submission_idempotency.sql'),
      'utf8'
    );
    expect(sql).toContain('DROP INDEX IF EXISTS public.uq_orders_restaurant_session_idempotency;');
    expect(sql).toContain('uq_orders_restaurant_session_actor_idempotency');
    expect(sql).toMatch(/ON public\.orders\s*\(\s*restaurant_id,\s*table_session_id,/);
    expect(sql).toContain("WHEN customer_id IS NOT NULL THEN 'customer:' || customer_id::text");
    expect(sql).toContain("ELSE 'session:' || table_session_id::text");
  });

  it('enforces key expiry and preserves availability/permission validation', async () => {
    expect(isOrderIdempotencyExpired('2026-12-22T00:00:00Z', new Date('2026-12-22T00:00:00Z'))).toBe(true);
    expect(isOrderIdempotencyExpired('2026-12-23T00:00:00Z', new Date('2026-12-22T00:00:00Z'))).toBe(false);

    const { placeCustomerOrder } = await import('@/services/orders');
    const first = await placeCustomerOrder(
      baseDining,
      {
        items: [{ menuItemId: MENU_ITEM_2, quantity: 1, customizationIds: [] }],
        paymentMethod: 'CASH',
        idempotencyKey: 'ord-expiry-001',
      },
      '127.0.0.1'
    );
    // Simulate key expiring past its 24h TTL
    mocks.fakeDb!.idemRows[0].expires_at = '2020-01-01T00:00:00Z';

    const afterExpiry = await placeCustomerOrder(
      baseDining,
      {
        items: [{ menuItemId: MENU_ITEM_2, quantity: 1, customizationIds: [] }],
        paymentMethod: 'CASH',
        idempotencyKey: 'ord-expiry-001',
      },
      '127.0.0.1'
    );
    expect(afterExpiry.idempotentReplay).toBe(false);
    expect(afterExpiry.order.id).not.toBe(first.order.id);

    // Permission check still enforced
    mocks.fakeDb!.setAllowGuestOrders(false);
    await expect(
      placeCustomerOrder(
        { ...baseDining, customerId: null, guestSessionId: 'guest-1' },
        {
          items: [{ menuItemId: MENU_ITEM_2, quantity: 1, customizationIds: [] }],
          paymentMethod: 'CASH',
          idempotencyKey: 'ord-perm-001',
        },
        '127.0.0.1'
      )
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('POST /api/customer/orders returns 201 on create, 200 on replay, and 400 on header mismatch', async () => {
    const { POST } = await import('@/app/api/customer/orders/route');
    const body = {
      items: [{ menuItemId: MENU_ITEM_1, quantity: 1, customizationIds: [] }],
      paymentMethod: 'CASH',
      idempotencyKey: 'ord-http-route-001',
    };

    const res1 = await POST(
      new Request('http://localhost/api/customer/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ORDER_IDEMPOTENCY_HEADER]: 'ord-http-route-001',
        },
        body: JSON.stringify(body),
      })
    );
    expect(res1.status).toBe(201);
    const json1 = await res1.json();
    expect(json1.idempotentReplay).toBe(false);

    const res2 = await POST(
      new Request('http://localhost/api/customer/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ORDER_IDEMPOTENCY_HEADER]: 'ord-http-route-001',
        },
        body: JSON.stringify(body),
      })
    );
    expect(res2.status).toBe(200);
    const json2 = await res2.json();
    expect(json2.idempotentReplay).toBe(true);
    expect(json2.order.id).toBe(json1.order.id);

    const conflictHeaderRes = await POST(
      new Request('http://localhost/api/customer/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ORDER_IDEMPOTENCY_HEADER]: 'ord-http-route-other',
        },
        body: JSON.stringify(body),
      })
    );
    expect(conflictHeaderRes.status).toBe(400);
    void NextResponse;
  });
});
