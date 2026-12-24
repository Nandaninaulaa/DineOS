import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Database-backed regression tests for Razorpay webhook delivery and order
 * reconciliation.
 *
 * Instead of reimplementing `rpc_process_razorpay_webhook()` or
 * `internal_reconcile_payment_success()` in JavaScript, these tests load the
 * actual schema (`00002`) and PL/pgSQL functions (`00003` + `00004`) into an
 * isolated in-memory PostgreSQL instance (`PGlite`) and run `POST` /
 * `processRazorpayWebhook()` directly against them.
 *
 * Intentionally ignored webhook transitions (per `rpc_process_razorpay_webhook`):
 * - `refund.processed`, `refund.created`, `payment.authorized`, and unknown/missing
 *   event types are recorded in `payment_webhook_events` and return
 *   `{ duplicate: false, orderId: null, failedAlert: null }` without altering
 *   payment, split-participant, or order rows.
 * - `payment.failed` only updates non-`SUCCESS` payments (`v_payment.status <> 'SUCCESS'`);
 *   once a payment is `SUCCESS`, delayed failure events are ignored.
 */

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../supabase/migrations');

function loadMigrationSql(): {
  schemaSql: string;
  reconcileSql: string;
  webhookRpcSql: string;
} {
  const m2 = fs.readFileSync(
    path.join(MIGRATIONS_DIR, '00002_restroos_production_schema_and_rls.sql'),
    'utf8'
  );
  const cutoff = m2.indexOf('-- 7. INVENTORY & RECIPES');
  if (cutoff === -1) {
    throw new Error('Could not locate schema boundary in 00002 migration');
  }
  const schemaSql = m2
    .slice(0, cutoff)
    .replace('CREATE EXTENSION IF NOT EXISTS "pgcrypto";', '');

  const m3 = fs.readFileSync(
    path.join(MIGRATIONS_DIR, '00003_supabase_rpc_functions.sql'),
    'utf8'
  );
  const fnStart = m3.indexOf('CREATE OR REPLACE FUNCTION public.rpc_process_razorpay_webhook(');
  const fnEnd = m3.indexOf('CREATE OR REPLACE FUNCTION public.rpc_confirm_split_participant_cash(');
  if (fnStart === -1 || fnEnd === -1 || fnEnd <= fnStart) {
    throw new Error('Could not extract rpc_process_razorpay_webhook from 00003 migration');
  }
  const webhookRpcSql = m3.slice(fnStart, fnEnd);

  const reconcileSql = fs.readFileSync(
    path.join(MIGRATIONS_DIR, '00004_validate_split_participant_reconcile.sql'),
    'utf8'
  );

  return { schemaSql, reconcileSql, webhookRpcSql };
}

const mocks = vi.hoisted(() => {
  let pg: PGlite | null = null;
  const createOrTouchAlert = vi.fn(async () => undefined);
  const ensureReceiptForOrder = vi.fn(async () => undefined);
  const consoleError = vi.fn();

  const setDb = (instance: PGlite | null) => {
    pg = instance;
  };

  const rpc = vi.fn(async (fnName: string, params: Record<string, unknown>) => {
    if (!pg) {
      return { data: null, error: { message: 'Test database not initialized' } };
    }
    if (fnName !== 'rpc_process_razorpay_webhook') {
      return { data: null, error: { message: `Unexpected RPC: ${fnName}` } };
    }

    try {
      const res = await pg.query<{ outcome: unknown }>(
        'SELECT public.rpc_process_razorpay_webhook($1, $2, $3::jsonb, $4, $5, $6) AS outcome',
        [
          params.p_event_id,
          params.p_event_type,
          JSON.stringify(params.p_payload ?? {}),
          params.p_razorpay_order_id ?? null,
          params.p_razorpay_payment_id ?? null,
          params.p_error_description ?? null,
        ]
      );
      return { data: res.rows[0]?.outcome ?? null, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { data: null, error: { message } };
    }
  });

  const requireSupabaseDb = vi.fn(() => ({ rpc }));

  return {
    setDb,
    createOrTouchAlert,
    ensureReceiptForOrder,
    consoleError,
    rpc,
    requireSupabaseDb,
  };
});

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
  requireSupabaseDb: mocks.requireSupabaseDb,
  unwrapData: <T>(result: { data: T | null; error: { message: string } | null }) => {
    if (result.error) throw new Error(result.error.message);
    if (result.data === null || result.data === undefined) throw new Error('No data');
    return result.data;
  },
  unwrapList: <T>(result: { data: T[] | null; error: { message: string } | null }) => {
    if (result.error) throw new Error(result.error.message);
    return result.data ?? [];
  },
  unwrapMaybe: <T>(result: { data: T | null; error: { message: string } | null }) => {
    if (result.error) throw new Error(result.error.message);
    return result.data ?? null;
  },
  unwrapVoid: (result: { error: { message: string } | null }) => {
    if (result.error) throw new Error(result.error.message);
  },
}));

vi.mock('@/services/alerts', () => ({
  createOrTouchAlert: mocks.createOrTouchAlert,
}));

vi.mock('@/services/receipts', () => ({
  ensureReceiptForOrder: mocks.ensureReceiptForOrder,
}));

import { POST } from '@/app/api/payments/razorpay/webhook/route';
import { processRazorpayWebhook } from '@/services/payments';

const WEBHOOK_SECRET = 'whsec_test_local_secret';
const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ORDER_ID = '22222222-2222-4222-8222-222222222223';
const PAYMENT_ID = '33333333-3333-4333-8333-333333333333';
const COMPETING_PAYMENT_ID = '33333333-3333-4333-8333-333333333334';
const SPLIT_ID = '44444444-4444-4444-8444-444444444444';
const PARTICIPANT_1_ID = '55555555-5555-4555-8555-555555555551';
const PARTICIPANT_2_ID = '55555555-5555-4555-8555-555555555552';
const RZP_ORDER_ID = 'order_RzpTest100';
const RZP_PAYMENT_ID = 'pay_RzpTest200';

let pg: PGlite;

function signBody(rawBody: string, secret = WEBHOOK_SECRET): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

function buildWebhookPayload(
  event: string,
  overrides: {
    paymentId?: string;
    orderId?: string;
    errorDescription?: string;
  } = {}
): string {
  return JSON.stringify({
    event,
    payload: {
      payment: {
        entity: {
          id: overrides.paymentId ?? RZP_PAYMENT_ID,
          order_id: overrides.orderId ?? RZP_ORDER_ID,
          ...(overrides.errorDescription ? { error_description: overrides.errorDescription } : {}),
        },
      },
    },
  });
}

async function seedOrderAndPayment(options: {
  paymentStatus?: 'PENDING' | 'SUCCESS' | 'FAILED';
  orderTotalPaise?: number;
  withCompetingPendingPayment?: boolean;
} = {}) {
  const paymentStatus = options.paymentStatus ?? 'PENDING';
  const orderTotalPaise = options.orderTotalPaise ?? 10000;
  const orderPaymentStatus = paymentStatus === 'SUCCESS' ? 'SUCCESS' : 'PENDING';

  await pg.query(
    `INSERT INTO public.restaurants (id, slug, name, address, phone)
     VALUES ($1, 'spice-bistro', 'Spice Bistro', '42 MG Road', '+919999999999')`,
    [RESTAURANT_ID]
  );

  await pg.query(
    `INSERT INTO public.orders (id, restaurant_id, order_number, subtotal_paise, total_amount_paise, payment_status)
     VALUES ($1, $2, 101, $3, $3, $4::payment_status)`,
    [ORDER_ID, RESTAURANT_ID, orderTotalPaise, orderPaymentStatus]
  );

  await pg.query(
    `INSERT INTO public.payments (
       id, restaurant_id, order_id, amount_paise, method, status, idempotency_key, razorpay_order_id
     ) VALUES ($1, $2, $3, $4, 'UPI'::payment_method, $5::payment_status, 'idem-primary', $6)`,
    [PAYMENT_ID, RESTAURANT_ID, ORDER_ID, orderTotalPaise, paymentStatus, RZP_ORDER_ID]
  );

  if (options.withCompetingPendingPayment) {
    await pg.query(
      `INSERT INTO public.payments (
         id, restaurant_id, order_id, amount_paise, method, status, idempotency_key, razorpay_order_id
       ) VALUES ($1, $2, $3, $4, 'UPI'::payment_method, 'PENDING'::payment_status, 'idem-competing', 'order_RzpCompeting')`,
      [COMPETING_PAYMENT_ID, RESTAURANT_ID, ORDER_ID, orderTotalPaise]
    );
  }
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY);
    DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `);

  const { schemaSql, reconcileSql, webhookRpcSql } = loadMigrationSql();
  await pg.exec(schemaSql);
  await pg.exec(reconcileSql);
  await pg.exec(webhookRpcSql);
  mocks.setDb(pg);
});

afterAll(async () => {
  mocks.setDb(null);
  await pg.close();
});

describe('Razorpay webhook & SQL reconciliation RPC regression suite', () => {
  const originalWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  beforeEach(async () => {
    vi.clearAllMocks();
    await pg.exec(`
      TRUNCATE public.payment_webhook_events,
               public.payments,
               public.split_participants,
               public.bill_splits,
               public.orders,
               public.restaurants
      RESTART IDENTITY CASCADE;
    `);
    process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    vi.spyOn(console, 'error').mockImplementation(mocks.consoleError);
  });

  afterEach(() => {
    if (originalWebhookSecret === undefined) {
      delete process.env.RAZORPAY_WEBHOOK_SECRET;
    } else {
      process.env.RAZORPAY_WEBHOOK_SECRET = originalWebhookSecret;
    }
    vi.restoreAllMocks();
  });

  it('rejects invalid signatures before parsing payload or touching the database', async () => {
    await seedOrderAndPayment();
    const request = new Request('http://localhost/api/payments/razorpay/webhook', {
      method: 'POST',
      headers: {
        'x-razorpay-signature': 'invalid_signature',
        'x-razorpay-event-id': 'evt_bad_sig',
      },
      body: '{not-valid-json',
    });

    const response = await POST(request);

    expect(response.status).toBe(401);
    expect(mocks.requireSupabaseDb).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();

    const paymentRow = await pg.query<{ status: string }>(
      'SELECT status::text FROM public.payments WHERE id = $1',
      [PAYMENT_ID]
    );
    const eventsRow = await pg.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM public.payment_webhook_events'
    );
    expect(paymentRow.rows[0]?.status).toBe('PENDING');
    expect(eventsRow.rows[0]?.count).toBe('0');
  });

  it('returns 503 when webhook secret is missing or placeholder without calling DB', async () => {
    await seedOrderAndPayment();
    process.env.RAZORPAY_WEBHOOK_SECRET = 'your_razorpay_webhook_secret';
    const rawBody = buildWebhookPayload('payment.captured');

    await expect(
      processRazorpayWebhook(rawBody, signBody(rawBody), 'evt_no_secret')
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(mocks.requireSupabaseDb).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('processes duplicate deliveries idempotently and reconciles order & competing rows once', async () => {
    await seedOrderAndPayment({ withCompetingPendingPayment: true });
    const rawBody = buildWebhookPayload('payment.captured');
    const signature = signBody(rawBody);

    const firstRes = await POST(
      new Request('http://localhost/api/payments/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signature,
          'x-razorpay-event-id': '  evt_dup_1  ',
        },
        body: rawBody,
      })
    );
    const firstJson = await firstRes.json();

    expect(firstRes.status).toBe(200);
    expect(firstJson).toEqual({
      ok: true,
      duplicate: false,
      orderId: ORDER_ID,
      failedAlert: null,
    });
    expect(mocks.ensureReceiptForOrder).toHaveBeenCalledTimes(1);

    const primary = await pg.query<{ status: string; razorpay_payment_id: string | null }>(
      'SELECT status::text, razorpay_payment_id FROM public.payments WHERE id = $1',
      [PAYMENT_ID]
    );
    const competing = await pg.query<{ status: string; failure_reason: string | null }>(
      'SELECT status::text, failure_reason FROM public.payments WHERE id = $1',
      [COMPETING_PAYMENT_ID]
    );
    const order = await pg.query<{ payment_status: string }>(
      'SELECT payment_status::text FROM public.orders WHERE id = $1',
      [ORDER_ID]
    );
    expect(primary.rows[0]).toEqual({
      status: 'SUCCESS',
      razorpay_payment_id: RZP_PAYMENT_ID,
    });
    expect(competing.rows[0]).toEqual({
      status: 'FAILED',
      failure_reason: 'Superseded by settled payment',
    });
    expect(order.rows[0]?.payment_status).toBe('SUCCESS');

    const secondRes = await POST(
      new Request('http://localhost/api/payments/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signature,
          'x-razorpay-event-id': 'evt_dup_1',
        },
        body: rawBody,
      })
    );
    const secondJson = await secondRes.json();

    expect(secondRes.status).toBe(200);
    expect(secondJson).toEqual({
      ok: true,
      duplicate: true,
      orderId: null,
      failedAlert: null,
    });
    expect(mocks.ensureReceiptForOrder).toHaveBeenCalledTimes(1);
    expect(mocks.createOrTouchAlert).not.toHaveBeenCalled();

    const eventCount = await pg.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM public.payment_webhook_events WHERE event_id = $1',
      ['evt_dup_1']
    );
    expect(eventCount.rows[0]?.count).toBe('1');
  });

  it('ignores delayed payment.failed and redundant order.paid after payment is already SUCCESS', async () => {
    await seedOrderAndPayment();

    const capturedBody = buildWebhookPayload('payment.captured');
    await processRazorpayWebhook(capturedBody, signBody(capturedBody), 'evt_captured_first');

    const staleFailedBody = buildWebhookPayload('payment.failed', {
      errorDescription: 'Bank timeout',
    });
    const failedOutcome = await processRazorpayWebhook(
      staleFailedBody,
      signBody(staleFailedBody),
      'evt_delayed_fail'
    );

    expect(failedOutcome).toEqual({
      duplicate: false,
      orderId: null,
      failedAlert: null,
    });
    expect(mocks.createOrTouchAlert).not.toHaveBeenCalled();

    const delayedOrderPaidBody = buildWebhookPayload('order.paid');
    const orderPaidOutcome = await processRazorpayWebhook(
      delayedOrderPaidBody,
      signBody(delayedOrderPaidBody),
      'evt_delayed_order_paid'
    );

    expect(orderPaidOutcome).toEqual({
      duplicate: false,
      orderId: ORDER_ID,
      failedAlert: null,
    });

    const payment = await pg.query<{ status: string; failure_reason: string | null }>(
      'SELECT status::text, failure_reason FROM public.payments WHERE id = $1',
      [PAYMENT_ID]
    );
    const order = await pg.query<{ payment_status: string }>(
      'SELECT payment_status::text FROM public.orders WHERE id = $1',
      [ORDER_ID]
    );
    expect(payment.rows[0]).toEqual({ status: 'SUCCESS', failure_reason: null });
    expect(order.rows[0]?.payment_status).toBe('SUCCESS');
  });

  it('recovers from an earlier payment.failed when a later payment.captured arrives', async () => {
    await seedOrderAndPayment();

    const failedBody = buildWebhookPayload('payment.failed', {
      paymentId: 'pay_first_attempt',
      errorDescription: 'Card declined',
    });
    const failedOutcome = await processRazorpayWebhook(
      failedBody,
      signBody(failedBody),
      'evt_out_of_order_fail'
    );

    expect(failedOutcome).toEqual({
      duplicate: false,
      orderId: ORDER_ID,
      failedAlert: {
        restaurantId: RESTAURANT_ID,
        orderId: ORDER_ID,
        reason: 'Card declined',
      },
    });
    expect(mocks.createOrTouchAlert).toHaveBeenCalledTimes(1);

    const failedPayment = await pg.query<{ status: string; failure_reason: string | null }>(
      'SELECT status::text, failure_reason FROM public.payments WHERE id = $1',
      [PAYMENT_ID]
    );
    expect(failedPayment.rows[0]).toEqual({ status: 'FAILED', failure_reason: 'Card declined' });

    const capturedBody = buildWebhookPayload('payment.captured', {
      paymentId: 'pay_retry_success',
    });
    const capturedOutcome = await processRazorpayWebhook(
      capturedBody,
      signBody(capturedBody),
      'evt_out_of_order_capture'
    );

    expect(capturedOutcome).toEqual({
      duplicate: false,
      orderId: ORDER_ID,
      failedAlert: null,
    });
    expect(mocks.ensureReceiptForOrder).toHaveBeenCalledWith(ORDER_ID);

    const verifiedPayment = await pg.query<{ status: string; razorpay_payment_id: string | null }>(
      'SELECT status::text, razorpay_payment_id FROM public.payments WHERE id = $1',
      [PAYMENT_ID]
    );
    const order = await pg.query<{ payment_status: string }>(
      'SELECT payment_status::text FROM public.orders WHERE id = $1',
      [ORDER_ID]
    );
    expect(verifiedPayment.rows[0]).toEqual({
      status: 'SUCCESS',
      razorpay_payment_id: 'pay_retry_success',
    });
    expect(order.rows[0]?.payment_status).toBe('SUCCESS');
  });

  it('reconciles split participants and rejects cross-order split participant mismatches in SQL', async () => {
    await seedOrderAndPayment({ orderTotalPaise: 10000 });
    await pg.exec('DELETE FROM public.payments');

    await pg.query(
      `INSERT INTO public.orders (id, restaurant_id, order_number, subtotal_paise, total_amount_paise, payment_status)
       VALUES ($1, $2, 102, 5000, 5000, 'PENDING'::payment_status)`,
      [OTHER_ORDER_ID, RESTAURANT_ID]
    );
    await pg.query(
      `INSERT INTO public.bill_splits (id, restaurant_id, order_id, split_type, total_amount_paise, status)
       VALUES ($1, $2, $3, 'EQUAL'::split_type, 10000, 'OPEN'::bill_split_status)`,
      [SPLIT_ID, RESTAURANT_ID, ORDER_ID]
    );
    await pg.query(
      `INSERT INTO public.split_participants (id, restaurant_id, bill_split_id, participant_name, amount_due_paise)
       VALUES
         ($1, $3, $4, 'Alice', 5000),
         ($2, $3, $4, 'Bob', 5000)`,
      [PARTICIPANT_1_ID, PARTICIPANT_2_ID, RESTAURANT_ID, SPLIT_ID]
    );

    await pg.query(
      `INSERT INTO public.payments (
         id, restaurant_id, order_id, split_participant_id, amount_paise, method, status, idempotency_key, razorpay_order_id
       ) VALUES
         ($1, $3, $4, $5, 5000, 'UPI'::payment_method, 'PENDING'::payment_status, 'idem-p1', 'order_split_1'),
         ($2, $3, $4, $6, 5000, 'UPI'::payment_method, 'PENDING'::payment_status, 'idem-p2', 'order_split_2')`,
      [PAYMENT_ID, COMPETING_PAYMENT_ID, RESTAURANT_ID, ORDER_ID, PARTICIPANT_1_ID, PARTICIPANT_2_ID]
    );

    const p1Body = buildWebhookPayload('payment.captured', {
      orderId: 'order_split_1',
      paymentId: 'pay_split_1',
    });
    await processRazorpayWebhook(p1Body, signBody(p1Body), 'evt_split_1');

    let splitRow = await pg.query<{ status: string; settled_at: Date | null }>(
      'SELECT status::text, settled_at FROM public.bill_splits WHERE id = $1',
      [SPLIT_ID]
    );
    let orderRow = await pg.query<{ payment_status: string }>(
      'SELECT payment_status::text FROM public.orders WHERE id = $1',
      [ORDER_ID]
    );
    expect(splitRow.rows[0]?.status).toBe('PARTIALLY_PAID');
    expect(splitRow.rows[0]?.settled_at).toBeNull();
    expect(orderRow.rows[0]?.payment_status).toBe('PENDING');

    const p2Body = buildWebhookPayload('order.paid', {
      orderId: 'order_split_2',
      paymentId: 'pay_split_2',
    });
    await processRazorpayWebhook(p2Body, signBody(p2Body), 'evt_split_2');

    splitRow = await pg.query<{ status: string; settled_at: Date | null }>(
      'SELECT status::text, settled_at FROM public.bill_splits WHERE id = $1',
      [SPLIT_ID]
    );
    orderRow = await pg.query<{ payment_status: string }>(
      'SELECT payment_status::text FROM public.orders WHERE id = $1',
      [ORDER_ID]
    );
    expect(splitRow.rows[0]?.status).toBe('SETTLED');
    expect(splitRow.rows[0]?.settled_at).not.toBeNull();
    expect(orderRow.rows[0]?.payment_status).toBe('SUCCESS');

    const mismatchedPaymentId = '33333333-3333-4333-8333-333333333339';
    await pg.query(
      `INSERT INTO public.payments (
         id, restaurant_id, order_id, split_participant_id, amount_paise, method, status, idempotency_key, razorpay_order_id
       ) VALUES ($1, $2, $3, $4, 5000, 'UPI'::payment_method, 'PENDING'::payment_status, 'idem-mismatch', 'order_mismatch')`,
      [mismatchedPaymentId, RESTAURANT_ID, OTHER_ORDER_ID, PARTICIPANT_1_ID]
    );

    const mismatchBody = buildWebhookPayload('payment.captured', {
      orderId: 'order_mismatch',
      paymentId: 'pay_mismatch',
    });
    await expect(
      processRazorpayWebhook(mismatchBody, signBody(mismatchBody), 'evt_mismatch')
    ).rejects.toThrow(/does not belong to this order/);

    const mismatchedPayment = await pg.query<{ status: string }>(
      'SELECT status::text FROM public.payments WHERE id = $1',
      [mismatchedPaymentId]
    );
    expect(mismatchedPayment.rows[0]?.status).toBe('PENDING');
  });

  it('records intentionally ignored refund and unknown events without modifying payment state', async () => {
    await seedOrderAndPayment({ paymentStatus: 'SUCCESS' });

    for (const event of ['refund.processed', 'refund.created', 'payment.authorized']) {
      const rawBody = buildWebhookPayload(event);
      const outcome = await processRazorpayWebhook(
        rawBody,
        signBody(rawBody),
        `evt_${event}`
      );
      expect(outcome).toEqual({
        duplicate: false,
        orderId: null,
        failedAlert: null,
      });
    }

    const payment = await pg.query<{ status: string }>(
      'SELECT status::text FROM public.payments WHERE id = $1',
      [PAYMENT_ID]
    );
    const events = await pg.query<{ event_type: string }>(
      'SELECT event_type FROM public.payment_webhook_events ORDER BY event_id'
    );
    expect(payment.rows[0]?.status).toBe('SUCCESS');
    expect(events.rows.map((r) => r.event_type)).toEqual([
      'payment.authorized',
      'refund.created',
      'refund.processed',
    ]);
    expect(mocks.createOrTouchAlert).not.toHaveBeenCalled();
    expect(mocks.ensureReceiptForOrder).not.toHaveBeenCalled();
  });

  it('safely handles malformed JSON and sparse payloads with missing payment references', async () => {
    await seedOrderAndPayment();

    const invalidJsonBody = '{"event": "payment.captured"';
    const invalidJsonRes = await POST(
      new Request('http://localhost/api/payments/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signBody(invalidJsonBody),
          'x-razorpay-event-id': 'evt_malformed_json',
        },
        body: invalidJsonBody,
      })
    );
    expect(invalidJsonRes.status).toBe(500);
    expect(mocks.rpc).not.toHaveBeenCalled();

    const sparseBody = JSON.stringify({});
    const sparseOutcome = await processRazorpayWebhook(sparseBody, signBody(sparseBody));
    expect(sparseOutcome).toEqual({
      duplicate: false,
      orderId: null,
      failedAlert: null,
    });

    const payment = await pg.query<{ status: string }>(
      'SELECT status::text FROM public.payments WHERE id = $1',
      [PAYMENT_ID]
    );
    const sparseEvents = await pg.query<{ event_type: string; restaurant_id: string | null }>(
      'SELECT event_type, restaurant_id FROM public.payment_webhook_events'
    );
    expect(payment.rows[0]?.status).toBe('PENDING');
    expect(sparseEvents.rows).toEqual([{ event_type: 'unknown', restaurant_id: null }]);
  });

  it('correlates fallback event IDs and ignores unmatched razorpay_order_id safely', async () => {
    await seedOrderAndPayment();

    const withPaymentBody = buildWebhookPayload('payment.captured', {
      paymentId: 'pay_corr_1',
      orderId: RZP_ORDER_ID,
    });
    await processRazorpayWebhook(withPaymentBody, signBody(withPaymentBody));

    const orderOnlyBody = JSON.stringify({
      event: 'order.paid',
      payload: {
        payment: {
          entity: {
            order_id: RZP_ORDER_ID,
          },
        },
      },
    });
    await processRazorpayWebhook(orderOnlyBody, signBody(orderOnlyBody));

    const unmatchedBody = buildWebhookPayload('payment.captured', {
      orderId: 'order_unknown_999',
      paymentId: 'pay_unknown_999',
    });
    const unmatchedOutcome = await processRazorpayWebhook(
      unmatchedBody,
      signBody(unmatchedBody),
      'evt_unmatched'
    );
    expect(unmatchedOutcome).toEqual({
      duplicate: false,
      orderId: null,
      failedAlert: null,
    });

    const recorded = await pg.query<{ event_id: string; restaurant_id: string | null }>(
      'SELECT event_id, restaurant_id FROM public.payment_webhook_events ORDER BY processed_at, event_id'
    );
    expect(recorded.rows).toEqual([
      { event_id: 'payment.captured:pay_corr_1', restaurant_id: RESTAURANT_ID },
      { event_id: `order.paid:${RZP_ORDER_ID}`, restaurant_id: RESTAURANT_ID },
      { event_id: 'evt_unmatched', restaurant_id: null },
    ]);
  });
});
