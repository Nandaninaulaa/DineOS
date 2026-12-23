import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  capture,
  type Db,
  type Fixtures,
  type Json,
  newRefundId,
  one,
  orderStatus,
  paymentState,
  paymentWebhook,
  record,
  refundWebhook,
  reserve,
  seed,
  setupSchema,
} from './setup';

// Needs a real Postgres server whose user may create databases and roles, e.g.
// TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
// Everything runs in a throwaway database that is dropped afterwards.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('refund concurrency', () => {
  const database = `dineos_test_${randomUUID().replaceAll('-', '')}`;
  const clients: Client[] = [];
  let admin: Client;
  let a: Db;
  let b: Db;
  let monitor: Db;
  let fx: Fixtures;

  const connect = async (connectionString: string) => {
    const client = new Client({ connectionString });
    await client.connect();
    return client;
  };
  const pid = async (db: Db): Promise<number> => (await one(db, 'SELECT pg_backend_pid() AS pid')).pid;

  beforeAll(async () => {
    admin = await connect(url!);
    await admin.query(`CREATE DATABASE ${database}`);
    const target = new URL(url!);
    target.pathname = `/${database}`;
    [a, b, monitor] = await Promise.all(
      [0, 1, 2].map(async () => {
        const client = await connect(target.href);
        clients.push(client);
        return {
          query: (sql: string, params?: unknown[]) => client.query(sql, params),
          exec: (sql: string) => client.query(sql),
        };
      })
    );
    await setupSchema(monitor);
    fx = await seed(monitor);
  }, 60_000);

  afterEach(async () => {
    await a.exec('ROLLBACK');
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.end()));
    await admin?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin?.end();
  });

  // Runs first on A inside an open transaction, waits until second is really
  // blocked by it on B, then commits A.
  async function race(
    first: (db: Db) => Promise<Json>,
    second: (db: Db) => Promise<Json>
  ): Promise<[Json, Json]> {
    const [holder, waiter] = [await pid(a), await pid(b)];
    await a.exec('BEGIN');
    const firstResult = await first(a);
    let settled = false;
    const pending = second(b).finally(() => (settled = true));
    pending.catch(() => {});
    const deadline = Date.now() + 5_000;
    while (
      !(await one(monitor, 'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked', [holder, waiter]))
        .blocked
    ) {
      if (settled || Date.now() > deadline) {
        await a.exec('ROLLBACK');
        await pending.catch(() => {});
        throw new Error('the second call was never blocked by the first');
      }
    }
    await a.exec('COMMIT');
    return [firstResult, await pending];
  }

  const refundCount = async (paymentId: string) =>
    (await one(monitor, 'SELECT COUNT(*)::int AS n FROM payment_refunds WHERE payment_id = $1', [paymentId])).n;

  it('rejects the second of two reservations that exceed the balance', async () => {
    const p = await fx.payment();
    await expect(
      race(
        (db) => reserve(db, fx, p, 700),
        (db) => reserve(db, fx, p, 700)
      )
    ).rejects.toThrow(/RESTRO_ERR:(400|409):/);
    expect(await refundCount(p.id)).toBe(1);
  });

  it('returns the same refund for the same request key', async () => {
    const p = await fx.payment();
    const key = randomUUID();
    const [first, second] = await race(
      (db) => reserve(db, fx, p, 700, key),
      (db) => reserve(db, fx, p, 700, key)
    );
    expect(second).toMatchObject({ created: false, refund: { id: first.refund.id } });
    expect(await refundCount(p.id)).toBe(1);
  });

  it('applies an event delivered twice at once only once', async () => {
    const p = await fx.payment();
    const event = { providerRefundId: newRefundId(), amount: 400, eventId: randomUUID() };
    const [first, second] = await race(
      (db) => refundWebhook(db, p, event),
      (db) => refundWebhook(db, p, event)
    );
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect((await paymentState(monitor, p)).refunded).toBe(400);
  });

  it('applies a refund event that arrives during an uncommitted capture', async () => {
    const p = await fx.payment({ status: 'PENDING' });
    const [, event] = await race(
      (db) => capture(db, p),
      (db) => refundWebhook(db, p)
    );
    expect(event.refund.status).toBe('PROCESSED');
    expect(await paymentState(monitor, p)).toEqual({ status: 'REFUNDED', refunded: 1000 });
  });

  it.each([
    ['rpc_capture_razorpay_payment', capture],
    ['rpc_process_razorpay_webhook', (db: Db, p: Parameters<typeof capture>[1]) =>
      paymentWebhook(db, p, 'payment.captured')],
  ])('replays an uncommitted refund event in %s', async (_name, captureCall) => {
    const p = await fx.payment({ status: 'PENDING' });
    await race(
      (db) => refundWebhook(db, p),
      (db) => captureCall(db, p)
    );
    expect(await paymentState(monitor, p)).toEqual({ status: 'REFUNDED', refunded: 1000 });
  });

  it('marks an order refunded when its two payments are refunded at once', async () => {
    const orderId = await fx.order();
    const payments = [
      await fx.payment({ orderId, amount: 500 }),
      await fx.payment({ orderId, amount: 500 }),
    ];
    const refunds = [
      await reserve(monitor, fx, payments[0], 500),
      await reserve(monitor, fx, payments[1], 500),
    ];
    const [first, second] = refunds.map(
      ({ refund }) =>
        (db: Db) =>
          record(db, fx.restaurantId, refund.id, 'PROCESSED', newRefundId())
    );
    await race(first, second);
    expect(await orderStatus(monitor, orderId)).toBe('REFUNDED');
  });
});
