import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  capture,
  type Fixtures,
  newRefundId,
  one,
  orderStatus,
  type Payment,
  paymentState,
  paymentWebhook,
  record,
  refundWebhook,
  reserve,
  rows,
  rpc,
  seed,
  setupSchema,
} from './setup';

// Migration 00006 scenarios on an in-process Postgres. Locking needs separate
// connections: see razorpay-refunds.concurrency.test.ts.
const db = new PGlite({ extensions: { pgcrypto } });
let fx: Fixtures;

beforeAll(async () => {
  await setupSchema(db);
  fx = await seed(db);
}, 60_000);

afterAll(() => db.close());

const rejects = (code: number, call: Promise<unknown>) =>
  expect(call).rejects.toThrow(`RESTRO_ERR:${code}:`);
const cashRefund = (p: Payment, amount: number, restaurantId = fx.restaurantId) =>
  rpc(db, 'rpc_refund_payment', [restaurantId, p.id, amount, 'why', fx.userId, fx.memberId, null]);
const audits = (p: Payment) =>
  rows(db, 'SELECT action, actor_user_id FROM staff_audit_logs WHERE entity_id = $1', [p.id]);
const events = (eventId: string) =>
  rows(db, 'SELECT status FROM payment_webhook_events WHERE event_id = $1', [eventId]);
const failureReason = async (refundId: string) =>
  (await one(db, 'SELECT failure_reason FROM payment_refunds WHERE id = $1', [refundId])).failure_reason;

describe('refund confirmation', () => {
  it('records partial then full refunds only on confirmation', async () => {
    const p = await fx.payment();
    const first = await reserve(db, fx, p, 400);
    const rfnd = newRefundId();
    expect(first.created).toBe(true);
    expect(await paymentState(db, p)).toEqual({ status: 'SUCCESS', refunded: 0 });

    await record(db, fx.restaurantId, first.refund.id, 'PENDING', rfnd);
    expect((await paymentState(db, p)).refunded).toBe(0);
    expect((await record(db, fx.restaurantId, first.refund.id, 'PROCESSED', rfnd)).status).toBe('PROCESSED');
    expect(await paymentState(db, p)).toEqual({ status: 'PARTIALLY_REFUNDED', refunded: 400 });
    expect(await orderStatus(db, p.orderId)).toBe('SUCCESS');

    // Repeats and a late failure change nothing.
    await record(db, fx.restaurantId, first.refund.id, 'PROCESSED', rfnd);
    await refundWebhook(db, p, { providerRefundId: rfnd, amount: 400 });
    await record(db, fx.restaurantId, first.refund.id, 'FAILED', rfnd);
    expect((await paymentState(db, p)).refunded).toBe(400);

    await rejects(400, reserve(db, fx, p, 601));
    const rest = await reserve(db, fx, p, 600);
    await record(db, fx.restaurantId, rest.refund.id, 'PROCESSED', newRefundId());
    expect(await paymentState(db, p)).toEqual({ status: 'REFUNDED', refunded: 1000 });
    expect(await orderStatus(db, p.orderId)).toBe('REFUNDED');
    await rejects(409, reserve(db, fx, p, 1));

    const log = await audits(p);
    expect(log).toHaveLength(5);
    expect(log.every((row) => row.actor_user_id === fx.userId)).toBe(true);
  });

  it('reuses a request key, guards unconfirmed refunds and reserves pending amounts', async () => {
    const p = await fx.payment();
    const key = randomUUID();
    const first = await reserve(db, fx, p, 700, key);
    const again = await reserve(db, fx, p, 700, key);
    expect(again).toMatchObject({ created: false, refund: { id: first.refund.id } });
    await rejects(409, reserve(db, fx, p, 600, key));
    await rejects(409, reserve(db, fx, p, 100));

    await record(db, fx.restaurantId, first.refund.id, 'PENDING', newRefundId());
    await rejects(400, reserve(db, fx, p, 301));
    const second = await reserve(db, fx, p, 300);
    expect(second.created).toBe(true);
    await record(db, fx.restaurantId, second.refund.id, 'FAILED', null, 'no');
    expect(await failureReason(second.refund.id)).toBe('no');
    expect((await reserve(db, fx, p, 300)).created).toBe(true);
  });

  it('isolates tenants and denies authenticated users the RPCs', async () => {
    const p = await fx.payment();
    const other = fx.otherRestaurantId;
    await rejects(404, reserve(db, fx, p, 1, randomUUID(), other));
    const { refund } = await reserve(db, fx, p, 10);
    await rejects(404, record(db, other, refund.id, 'PROCESSED', newRefundId()));
    await rejects(404, cashRefund(p, 1, other));

    await db.exec(`
      GRANT USAGE ON SCHEMA public, auth TO authenticated;
      GRANT SELECT ON public.payment_refunds TO authenticated;
      SET test.uid = '${fx.userId}';
      SET ROLE authenticated;
    `);
    try {
      expect((await rows(db, 'SELECT * FROM payment_refunds')).length).toBeGreaterThan(0);
      await db.exec(`SET test.uid = '${randomUUID()}'`);
      expect(await rows(db, 'SELECT * FROM payment_refunds')).toHaveLength(0);
      await expect(reserve(db, fx, p, 1)).rejects.toThrow('permission denied');
      await expect(
        rpc(db, 'internal_apply_razorpay_refund_event', [null, null, null, null, null, null, null])
      ).rejects.toThrow('permission denied');
      await expect(rpc(db, 'internal_replay_razorpay_refund_events', [p.id])).rejects.toThrow(
        'permission denied'
      );
    } finally {
      await db.exec('RESET ROLE');
    }
  });

  it('accepts the webhook before the API response and ignores duplicates', async () => {
    const p = await fx.payment();
    const { refund } = await reserve(db, fx, p, 1000);
    const event = { providerRefundId: newRefundId(), reference: refund.id, eventId: randomUUID() };
    expect((await refundWebhook(db, p, event)).refund.id).toBe(refund.id);
    expect((await refundWebhook(db, p, event)).duplicate).toBe(true);
    const late = await record(db, fx.restaurantId, refund.id, 'PENDING', event.providerRefundId);
    expect(late.status).toBe('PROCESSED');
    expect((await paymentState(db, p)).refunded).toBe(1000);
  });

  it('allows failed then processed, and ignores a late pending', async () => {
    const p = await fx.payment();
    const { refund } = await reserve(db, fx, p, 500);
    const event = { providerRefundId: newRefundId(), amount: 500 };
    await refundWebhook(db, p, { ...event, status: 'FAILED', reference: refund.id, failureReason: 'bank' });
    expect((await paymentState(db, p)).refunded).toBe(0);
    expect(await failureReason(refund.id)).toBe('bank');
    await refundWebhook(db, p, { ...event, status: 'PENDING' });
    await refundWebhook(db, p, event);
    expect((await paymentState(db, p)).refunded).toBe(500);
    expect(await failureReason(refund.id)).toBeNull();
  });

  it('records dashboard refunds and parks events it cannot apply', async () => {
    const p = await fx.payment();
    const dashboard = await refundWebhook(db, p, { amount: 300, reference: 'other' });
    expect(dashboard.refund).not.toBeNull();
    expect((await paymentState(db, p)).refunded).toBe(300);

    const cases = [
      [p, 701],
      [await fx.payment({ status: 'FAILED', linked: true }), 1000],
      [{ rzpPaymentId: 'pay_unknown' }, 1],
    ] as const;
    for (const [target, amount] of cases) {
      const eventId = randomUUID();
      expect(await refundWebhook(db, target, { amount, eventId })).toEqual({
        duplicate: false,
        refund: null,
      });
      expect(await events(eventId)).toEqual([{ status: 'PENDING' }]);
    }
    expect((await paymentState(db, p)).refunded).toBe(300);
  });

  it('marks a split order refunded only when every payment is', async () => {
    const orderId = await fx.order();
    const online = await fx.payment({ orderId, amount: 500 });
    const cash = await fx.payment({ orderId, amount: 500, method: 'CASH' });
    const { refund } = await reserve(db, fx, online, 500);
    await record(db, fx.restaurantId, refund.id, 'PROCESSED', newRefundId());
    expect(await orderStatus(db, orderId)).toBe('SUCCESS');
    await cashRefund(cash, 500);
    expect(await orderStatus(db, orderId)).toBe('REFUNDED');
    expect(await audits(cash)).toHaveLength(1);
  });

  it('keeps the cash RPC for cash payments only', async () => {
    await rejects(409, cashRefund(await fx.payment(), 1));
    const cash = await fx.payment({ method: 'CASH' });
    await rejects(400, cashRefund(cash, 1001));
    await cashRefund(cash, 400);
    expect(await paymentState(db, cash)).toEqual({ status: 'PARTIALLY_REFUNDED', refunded: 400 });
    await rejects(409, reserve(db, fx, cash, 1));
  });

  it.each([1000, 400])('keeps a %i paise refund through late capture and failure events', async (amount) => {
    const p = await fx.payment();
    const { refund } = await reserve(db, fx, p, amount);
    await record(db, fx.restaurantId, refund.id, 'PROCESSED', newRefundId());
    const before = await paymentState(db, p);
    for (const type of ['payment.captured', 'order.paid', 'payment.failed']) {
      await paymentWebhook(db, p, type);
    }
    expect((await capture(db, p)).alreadyProcessed).toBe(true);
    expect(await paymentState(db, p)).toEqual(before);
  });

  it('still captures a pending payment', async () => {
    const p = await fx.payment({ status: 'PENDING' });
    await paymentWebhook(db, p, 'payment.captured');
    expect((await paymentState(db, p)).status).toBe('SUCCESS');
  });
});

describe('refund events that arrive before capture', () => {
  it('are replayed by rpc_capture_razorpay_payment', async () => {
    const p = await fx.payment({ status: 'PENDING' });
    const eventId = randomUUID();
    expect((await refundWebhook(db, p, { eventId })).refund).toBeNull();

    const result = await capture(db, p);
    expect(result.payment).toMatchObject({ status: 'REFUNDED', refunded_amount_paise: 1000 });
    expect(result.failedRefunds).toEqual([]);
    expect(await paymentState(db, p)).toEqual({ status: 'REFUNDED', refunded: 1000 });
    expect(await orderStatus(db, p.orderId)).toBe('REFUNDED');
    expect(await events(eventId)).toEqual([{ status: 'PROCESSED' }]);
  });

  it.each([
    ['pending', { status: 'PENDING' }],
    ['failed, with the payment id already set', { status: 'FAILED', linked: true }],
  ] as const)('are replayed by payment.captured when the payment is %s', async (_name, state) => {
    const p = await fx.payment(state);
    await refundWebhook(db, p, { amount: 400 });
    expect((await paymentWebhook(db, p, 'payment.captured')).failedRefunds).toEqual([]);
    expect(await paymentState(db, p)).toEqual({ status: 'PARTIALLY_REFUNDED', refunded: 400 });
  });

  it('are dated after the capture that replays them, so the refund stays the latest event', async () => {
    const p = await fx.payment({ status: 'PENDING' });
    const eventId = randomUUID();
    await refundWebhook(db, p, { eventId });

    const event = await db.transaction(async (tx) => {
      await tx.query('SELECT pg_sleep(0.01)');
      await paymentWebhook(tx, p, 'payment.captured');
      // NOW() is the time stored on the payment.captured event.
      return one(
        tx,
        'SELECT status, processed_at > NOW() AS after_capture FROM payment_webhook_events WHERE event_id = $1',
        [eventId]
      );
    });
    expect(event).toEqual({ status: 'PROCESSED', after_capture: true });
  });

  it('are stored once when redelivered, and applied once', async () => {
    const p = await fx.payment({ status: 'PENDING' });
    const event = { providerRefundId: newRefundId(), amount: 400, eventId: randomUUID() };
    await refundWebhook(db, p, event);
    expect((await refundWebhook(db, p, event)).duplicate).toBe(false);
    expect(await events(event.eventId)).toEqual([{ status: 'PENDING' }]);

    await capture(db, p);
    expect((await refundWebhook(db, p, event)).duplicate).toBe(true);
    expect((await paymentState(db, p)).refunded).toBe(400);
  });

  it('replays created and processed events of two partial refunds', async () => {
    const p = await fx.payment({ status: 'PENDING' });
    for (const amount of [300, 200]) {
      const providerRefundId = newRefundId();
      await refundWebhook(db, p, { providerRefundId, amount, status: 'PENDING' });
      await refundWebhook(db, p, { providerRefundId, amount });
    }
    await capture(db, p);
    expect(await paymentState(db, p)).toEqual({ status: 'PARTIALLY_REFUNDED', refunded: 500 });
    expect(
      await rows(db, 'SELECT amount_paise, status FROM payment_refunds WHERE payment_id = $1 ORDER BY 1', [p.id])
    ).toEqual([
      { amount_paise: 200, status: 'PROCESSED' },
      { amount_paise: 300, status: 'PROCESSED' },
    ]);
  });

  it('returns a replayed failed refund and leaves the payment successful', async () => {
    const p = await fx.payment({ status: 'PENDING' });
    await refundWebhook(db, p, { status: 'FAILED' });
    const result = await capture(db, p);
    expect(result.failedRefunds).toMatchObject([{ payment_id: p.id, status: 'FAILED' }]);
    expect(result.payment.status).toBe('SUCCESS');
    expect(await paymentState(db, p)).toEqual({ status: 'SUCCESS', refunded: 0 });
  });

  it('are not replayed by the capture of another payment', async () => {
    const parked = await fx.payment({ status: 'PENDING' });
    const captured = await fx.payment({ status: 'PENDING' });
    const eventId = randomUUID();
    await refundWebhook(db, parked, { eventId });
    await capture(db, captured);
    expect(await events(eventId)).toEqual([{ status: 'PENDING' }]);
    expect(await paymentState(db, parked)).toEqual({ status: 'PENDING', refunded: 0 });
  });
});
