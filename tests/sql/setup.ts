import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// SQL rows and RPC results are untyped JSON.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

/** The part of a connection that PGlite and pg have in common. */
export interface Db {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
  exec(sql: string): Promise<unknown>;
}

// What a Supabase project provides before the first migration runs.
const BOOTSTRAP = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
END $$;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT, raw_user_meta_data JSONB);
CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql
  AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id TEXT PRIMARY KEY, name TEXT, public BOOLEAN);
CREATE TABLE storage.objects (id UUID, bucket_id TEXT, name TEXT, owner UUID);
`;

const MIGRATIONS = [
  '00002_restroos_production_schema_and_rls.sql',
  '00003_supabase_rpc_functions.sql',
  '00004_validate_split_participant_reconcile.sql',
  '00006_razorpay_refund_confirmation.sql',
  // Applied twice to prove it can be re-run.
  '00006_razorpay_refund_confirmation.sql',
];

export async function setupSchema(db: Db) {
  await db.exec(BOOTSTRAP);
  for (const file of MIGRATIONS) {
    await db.exec(readFileSync(path.resolve(__dirname, '../../supabase/migrations', file), 'utf8'));
  }
}

export async function rows(db: Db, sql: string, params: unknown[] = []): Promise<Json[]> {
  return (await db.query(sql, params)).rows as Json[];
}

export async function one(db: Db, sql: string, params: unknown[] = []): Promise<Json> {
  return (await rows(db, sql, params))[0];
}

export async function rpc(db: Db, fn: string, args: unknown[]): Promise<Json> {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await one(db, `SELECT public.${fn}(${placeholders}) AS result`, args)).result;
}

export interface Payment {
  id: string;
  orderId: string;
  /** The Razorpay ids this payment has, or will get when captured. */
  rzpOrderId: string;
  rzpPaymentId: string;
}

export const newRefundId = () => `rfnd_${randomUUID()}`;

export async function seed(db: Db) {
  const restaurant = async (): Promise<string> =>
    (
      await one(
        db,
        "INSERT INTO restaurants (slug, name, address, phone) VALUES ($1, 'A', 'x', '1') RETURNING id",
        [randomUUID()]
      )
    ).id;
  const restaurantId = await restaurant();
  const otherRestaurantId = await restaurant();
  const userId = randomUUID();
  await rows(db, 'INSERT INTO auth.users (id) VALUES ($1)', [userId]);
  await rows(db, 'INSERT INTO profiles (id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  const memberId: string = (
    await one(
      db,
      "INSERT INTO restaurant_members (user_id, restaurant_id, role) VALUES ($1, $2, 'OWNER') RETURNING id",
      [userId, restaurantId]
    )
  ).id;
  let orderNumber = 0;

  const order = async (): Promise<string> =>
    (
      await one(
        db,
        `INSERT INTO orders (restaurant_id, order_number, subtotal_paise, total_amount_paise, payment_status)
         VALUES ($1, $2, 1000, 1000, 'SUCCESS') RETURNING id`,
        [restaurantId, ++orderNumber]
      )
    ).id;

  // Only a captured Razorpay payment holds its payment id, unless linked says otherwise.
  const payment = async ({
    orderId,
    method = 'UPI',
    amount = 1000,
    status = 'SUCCESS',
    linked = status === 'SUCCESS',
  }: {
    orderId?: string;
    method?: 'UPI' | 'CASH';
    amount?: number;
    status?: 'SUCCESS' | 'PENDING' | 'FAILED';
    linked?: boolean;
  } = {}): Promise<Payment> => {
    const id = randomUUID();
    const p = { id, orderId: orderId ?? (await order()), rzpOrderId: `order_${id}`, rzpPaymentId: `pay_${id}` };
    const razorpay = method !== 'CASH';
    await rows(
      db,
      `INSERT INTO payments (id, idempotency_key, amount_paise, order_id, restaurant_id, method, status,
         razorpay_order_id, razorpay_payment_id)
       VALUES ($1, $2, $3, $4, $5, $6::payment_method, $7::payment_status, $8, $9)`,
      [
        id,
        randomUUID(),
        amount,
        p.orderId,
        restaurantId,
        method,
        status,
        razorpay ? p.rzpOrderId : null,
        razorpay && linked ? p.rzpPaymentId : null,
      ]
    );
    return p;
  };

  return { restaurantId, otherRestaurantId, userId, memberId, order, payment };
}

export type Fixtures = Awaited<ReturnType<typeof seed>>;

export function reserve(
  db: Db,
  fx: Fixtures,
  p: Payment,
  amount: number,
  requestKey: string = randomUUID(),
  restaurantId = fx.restaurantId
) {
  return rpc(db, 'rpc_reserve_razorpay_refund', [
    restaurantId, p.id, requestKey, amount, 'why', fx.userId, fx.memberId, null,
  ]);
}

export function record(
  db: Db,
  restaurantId: string,
  refundId: string,
  status: 'PENDING' | 'PROCESSED' | 'FAILED',
  providerRefundId: string | null,
  failureReason: string | null = null
) {
  return rpc(db, 'rpc_record_razorpay_refund_result', [
    restaurantId, refundId, status, providerRefundId, failureReason, null,
  ]);
}

export interface RefundEvent {
  providerRefundId?: string;
  amount?: number;
  status?: 'PENDING' | 'PROCESSED' | 'FAILED';
  reference?: string | null;
  eventId?: string;
  failureReason?: string | null;
}

/** Delivers a refund.* webhook with the same arguments processRazorpayRefundEvent() passes. */
export function refundWebhook(
  db: Db,
  p: Pick<Payment, 'rzpPaymentId'>,
  {
    providerRefundId = newRefundId(),
    amount = 1000,
    status = 'PROCESSED',
    reference = null,
    eventId = randomUUID(),
    failureReason = null,
  }: RefundEvent = {}
) {
  const entity = {
    id: providerRefundId,
    payment_id: p.rzpPaymentId,
    amount,
    status: status.toLowerCase(),
    receipt: reference,
    // Razorpay sends [] rather than {} when there are no notes.
    notes: reference ? { refund_id: reference } : [],
  };
  return rpc(db, 'rpc_process_razorpay_refund_webhook', [
    eventId, 'refund.x', { payload: { refund: { entity } } }, p.rzpPaymentId, providerRefundId,
    amount, status, reference, failureReason,
  ]);
}

export function capture(db: Db, p: Payment) {
  return rpc(db, 'rpc_capture_razorpay_payment', [p.id, p.rzpPaymentId, 'sig']);
}

export function paymentWebhook(db: Db, p: Payment, eventType: string) {
  return rpc(db, 'rpc_process_razorpay_webhook', [
    randomUUID(), eventType, {}, p.rzpOrderId, p.rzpPaymentId, 'err',
  ]);
}

export function paymentState(db: Db, p: Payment): Promise<{ status: string; refunded: number }> {
  return one(db, 'SELECT status, refunded_amount_paise AS refunded FROM payments WHERE id = $1', [p.id]);
}

export async function orderStatus(db: Db, orderId: string): Promise<string> {
  return (await one(db, 'SELECT payment_status FROM orders WHERE id = $1', [orderId])).payment_status;
}
