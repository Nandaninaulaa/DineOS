import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Unit and route-level regression tests for Razorpay webhook delivery edge cases.
 *
 * State transitions in the in-memory `rpc_process_razorpay_webhook` handler mirror
 * `supabase/migrations/00003_supabase_rpc_functions.sql`:
 * - Duplicate `event_id` inserts hit `ON CONFLICT DO NOTHING` and return
 *   `{ duplicate: true, orderId: null, failedAlert: null }`.
 * - `payment.captured` and `order.paid` transition non-`SUCCESS` payments to `SUCCESS`
 *   and reconcile the order once; repeats after `SUCCESS` do not re-reconcile.
 * - `payment.failed` only updates payments where `status <> 'SUCCESS'`, preventing
 *   delayed failures from regressing a settled payment.
 * - Unsupported or informational events (such as `refund.processed` or `payment.authorized`)
 *   are recorded in `payment_webhook_events` and intentionally leave payment state untouched.
 */

interface FakePaymentRecord {
  id: string;
  orderId: string;
  restaurantId: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  razorpayOrderId: string;
  razorpayPaymentId: string | null;
  failureReason: string | null;
  reconcileCount: number;
}

interface FakeWebhookEventRecord {
  eventId: string;
  eventType: string;
  restaurantId: string | null;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  errorDescription: string | null;
}

const mocks = vi.hoisted(() => {
  const paymentsByOrderId = new Map<string, FakePaymentRecord>();
  const webhookEvents: FakeWebhookEventRecord[] = [];
  const createOrTouchAlert = vi.fn(async () => undefined);
  const ensureReceiptForOrder = vi.fn(async () => undefined);
  const consoleError = vi.fn();

  const rpc = vi.fn(async (fnName: string, params: Record<string, unknown>) => {
    if (fnName !== 'rpc_process_razorpay_webhook') {
      return { data: null, error: { message: `Unexpected RPC: ${fnName}` } };
    }

    const eventId = String(params.p_event_id);
    const eventType = String(params.p_event_type);
    const rzpOrderId = params.p_razorpay_order_id ? String(params.p_razorpay_order_id) : null;
    const rzpPaymentId = params.p_razorpay_payment_id
      ? String(params.p_razorpay_payment_id)
      : null;
    const errorDescription = params.p_error_description
      ? String(params.p_error_description)
      : null;

    if (webhookEvents.some((ev) => ev.eventId === eventId)) {
      return {
        data: { duplicate: true, orderId: null, failedAlert: null },
        error: null,
      };
    }

    const eventRecord: FakeWebhookEventRecord = {
      eventId,
      eventType,
      restaurantId: null,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      errorDescription,
    };
    webhookEvents.push(eventRecord);

    if (!rzpOrderId) {
      return {
        data: { duplicate: false, orderId: null, failedAlert: null },
        error: null,
      };
    }

    const payment = paymentsByOrderId.get(rzpOrderId);
    if (!payment) {
      return {
        data: { duplicate: false, orderId: null, failedAlert: null },
        error: null,
      };
    }

    eventRecord.restaurantId = payment.restaurantId;

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      if (payment.status !== 'SUCCESS') {
        payment.status = 'SUCCESS';
        if (rzpPaymentId) {
          payment.razorpayPaymentId = rzpPaymentId;
        }
        payment.reconcileCount += 1;
      }
      return {
        data: { duplicate: false, orderId: payment.orderId, failedAlert: null },
        error: null,
      };
    }

    if (eventType === 'payment.failed' && payment.status !== 'SUCCESS') {
      const reason = errorDescription?.trim() || 'Online payment failed';
      payment.status = 'FAILED';
      if (rzpPaymentId) {
        payment.razorpayPaymentId = rzpPaymentId;
      }
      payment.failureReason = reason;
      return {
        data: {
          duplicate: false,
          orderId: payment.orderId,
          failedAlert: {
            restaurantId: payment.restaurantId,
            orderId: payment.orderId,
            reason,
          },
        },
        error: null,
      };
    }

    return {
      data: { duplicate: false, orderId: null, failedAlert: null },
      error: null,
    };
  });

  const requireSupabaseDb = vi.fn(() => ({ rpc }));

  return {
    paymentsByOrderId,
    webhookEvents,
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
const RZP_ORDER_ID = 'order_RzpTest100';
const RZP_PAYMENT_ID = 'pay_RzpTest200';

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

function seedPendingPayment(status: FakePaymentRecord['status'] = 'PENDING'): FakePaymentRecord {
  const record: FakePaymentRecord = {
    id: '33333333-3333-4333-8333-333333333333',
    orderId: ORDER_ID,
    restaurantId: RESTAURANT_ID,
    status,
    razorpayOrderId: RZP_ORDER_ID,
    razorpayPaymentId: null,
    failureReason: null,
    reconcileCount: status === 'SUCCESS' ? 1 : 0,
  };
  mocks.paymentsByOrderId.set(RZP_ORDER_ID, record);
  return record;
}

describe('Razorpay webhook idempotency, ordering, and security', () => {
  const originalWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.paymentsByOrderId.clear();
    mocks.webhookEvents.length = 0;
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
    const payment = seedPendingPayment();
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
    expect(mocks.webhookEvents).toHaveLength(0);
    expect(payment.status).toBe('PENDING');
  });

  it('returns 503 when webhook secret is missing or placeholder without calling DB', async () => {
    seedPendingPayment();
    process.env.RAZORPAY_WEBHOOK_SECRET = 'your_razorpay_webhook_secret';
    const rawBody = buildWebhookPayload('payment.captured');

    await expect(
      processRazorpayWebhook(rawBody, signBody(rawBody), 'evt_no_secret')
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(mocks.requireSupabaseDb).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('processes duplicate deliveries idempotently without repeating reconciliation or receipts', async () => {
    const payment = seedPendingPayment();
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
    expect(payment.status).toBe('SUCCESS');
    expect(payment.razorpayPaymentId).toBe(RZP_PAYMENT_ID);
    expect(payment.reconcileCount).toBe(1);
    expect(mocks.ensureReceiptForOrder).toHaveBeenCalledTimes(1);
    expect(mocks.webhookEvents[0]?.eventId).toBe('evt_dup_1');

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
    expect(payment.reconcileCount).toBe(1);
    expect(mocks.ensureReceiptForOrder).toHaveBeenCalledTimes(1);
    expect(mocks.createOrTouchAlert).not.toHaveBeenCalled();
  });

  it('ignores delayed payment.failed and duplicate order.paid after payment is already SUCCESS', async () => {
    const payment = seedPendingPayment();

    const capturedBody = buildWebhookPayload('payment.captured');
    await processRazorpayWebhook(capturedBody, signBody(capturedBody), 'evt_captured_first');
    expect(payment.status).toBe('SUCCESS');
    expect(payment.reconcileCount).toBe(1);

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
    expect(payment.status).toBe('SUCCESS');
    expect(payment.failureReason).toBeNull();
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
    expect(payment.status).toBe('SUCCESS');
    expect(payment.reconcileCount).toBe(1);
  });

  it('recovers from an earlier payment.failed when a later payment.captured arrives', async () => {
    const payment = seedPendingPayment();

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
    expect(payment.status).toBe('FAILED');
    expect(payment.failureReason).toBe('Card declined');
    expect(mocks.createOrTouchAlert).toHaveBeenCalledTimes(1);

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
    expect(payment.status).toBe('SUCCESS');
    expect(payment.razorpayPaymentId).toBe('pay_retry_success');
    expect(payment.reconcileCount).toBe(1);
    expect(mocks.ensureReceiptForOrder).toHaveBeenCalledWith(ORDER_ID);
  });

  it('leaves payment state untouched for intentionally ignored refund and unknown events', async () => {
    const payment = seedPendingPayment('SUCCESS');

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

    expect(payment.status).toBe('SUCCESS');
    expect(payment.reconcileCount).toBe(1);
    expect(mocks.createOrTouchAlert).not.toHaveBeenCalled();
    expect(mocks.ensureReceiptForOrder).not.toHaveBeenCalled();
  });

  it('safely handles malformed JSON and minimal payloads with missing payment references', async () => {
    const payment = seedPendingPayment();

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
    expect(mocks.rpc).toHaveBeenCalledWith(
      'rpc_process_razorpay_webhook',
      expect.objectContaining({
        p_event_type: 'unknown',
        p_razorpay_order_id: null,
        p_razorpay_payment_id: null,
      })
    );
    expect(payment.status).toBe('PENDING');
  });

  it('correlates fallback event IDs using eventType and payment/order references when header is absent', async () => {
    seedPendingPayment();

    const withPaymentBody = buildWebhookPayload('payment.captured', {
      paymentId: 'pay_corr_1',
      orderId: RZP_ORDER_ID,
    });
    await processRazorpayWebhook(withPaymentBody, signBody(withPaymentBody));
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      'rpc_process_razorpay_webhook',
      expect.objectContaining({
        p_event_id: 'payment.captured:pay_corr_1',
        p_event_type: 'payment.captured',
        p_razorpay_order_id: RZP_ORDER_ID,
        p_razorpay_payment_id: 'pay_corr_1',
      })
    );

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
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      'rpc_process_razorpay_webhook',
      expect.objectContaining({
        p_event_id: `order.paid:${RZP_ORDER_ID}`,
        p_event_type: 'order.paid',
        p_razorpay_order_id: RZP_ORDER_ID,
        p_razorpay_payment_id: null,
      })
    );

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
  });
});
