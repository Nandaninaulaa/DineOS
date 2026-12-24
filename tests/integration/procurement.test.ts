import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { orderSchema, orderActionSchema } from '@/services/procurement/logic';

const db = new PGlite();
const restaurant = '11111111-1111-4111-8111-111111111111';
const user = '22222222-2222-4222-8222-222222222222';
const supplier = '33333333-3333-4333-8333-333333333333';
const ingredient = '44444444-4444-4444-8444-444444444444';
const request = '55555555-5555-4555-8555-555555555555';
const draft = { supplierId: supplier, expectedDate: '2035-06-01', notes: '',
  lines: [{ ingredientId: ingredient, quantity: 10, unitCostPaise: 2500 }] };
async function call(id: string | null, action: string, data: unknown) {
  const result = await db.query<{ result: { id: string; status: string } }>(
    'SELECT rpc_purchase_order($1,$2,$2,$3,$4,$5::jsonb) AS result',
    [restaurant, user, id, action, JSON.stringify(data)]
  );
  return result.rows[0].result;
}
async function stock() {
  const result = await db.query<{ quantity: number }>('SELECT current_quantity AS quantity FROM inventory');
  return Number(result.rows[0].quantity);
}
beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TYPE stock_movement_type AS ENUM ('RESTOCK','ADJUSTMENT','WASTAGE');
    CREATE TABLE restaurants(id uuid PRIMARY KEY, ordering_preferences jsonb DEFAULT '{}');
    CREATE TABLE profiles(id uuid PRIMARY KEY);
    CREATE TABLE ingredients(id uuid PRIMARY KEY, restaurant_id uuid, name text, unit text, is_active boolean);
    CREATE TABLE inventory(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid, ingredient_id uuid,
      current_quantity numeric(12,3), low_stock_threshold numeric(12,3), updated_at timestamptz);
    CREATE TABLE stock_movements(restaurant_id uuid, ingredient_id uuid, movement_type stock_movement_type,
      quantity_delta numeric, balance_after numeric, notes text, performed_by uuid);
    CREATE TABLE staff_audit_logs(restaurant_id uuid, actor_user_id uuid, actor_member_id uuid, action text,
      entity_type text, entity_id text, metadata jsonb, ip_address text);
    CREATE FUNCTION internal_sync_inventory_alerts(uuid,uuid,numeric,numeric,boolean)
      RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END; $$;
  `);
  const functions = await readFile('supabase/migrations/00003_supabase_rpc_functions.sql', 'utf8');
  const start = functions.indexOf('CREATE OR REPLACE FUNCTION public.rpc_adjust_inventory_stock(');
  const end = functions.indexOf('$$;', start) + 3;
  await db.exec(functions.slice(start, end));
  await db.exec(await readFile('supabase/migrations/00009_supplier_purchase_orders.sql', 'utf8'));
  await db.query('INSERT INTO restaurants(id) VALUES ($1)', [restaurant]);
  await db.query('INSERT INTO profiles VALUES ($1)', [user]);
  await db.query("INSERT INTO ingredients VALUES ($1,$2,'Flour','kg',true)", [ingredient, restaurant]);
  await db.query('INSERT INTO inventory(restaurant_id,ingredient_id,current_quantity,low_stock_threshold) VALUES ($1,$2,5,1)', [restaurant, ingredient]);
  await db.query("INSERT INTO suppliers(id,restaurant_id,name) VALUES ($1,$2,'Mill')", [supplier, restaurant]);
}, 30000);
afterAll(async () => { await db.close(); });

describe('purchase orders', () => {
  it('only updates stock on receipt, supports partial receipts and replays safely', async () => {
    const order = await call(null, 'CREATE', draft);
    expect(order.status).toBe('DRAFT');
    await expect(call(order.id, 'RECEIVE', {})).rejects.toThrow('not open');
    expect((await call(order.id, 'SUBMIT', {})).status).toBe('SUBMITTED');
    expect(await stock()).toBe(5);
    const lines = await db.query<{ id: string }>('SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1', [order.id]);
    const receipt = { requestId: request, items: [{ lineId: lines.rows[0].id, quantity: 4 }], notes: '' };
    expect((await call(order.id, 'RECEIVE', receipt)).status).toBe('PARTIALLY_RECEIVED');
    expect(await stock()).toBe(9);
    await call(order.id, 'RECEIVE', receipt);
    expect(await stock()).toBe(9);
    await expect(call(order.id, 'RECEIVE', { ...receipt, items: [{ lineId: lines.rows[0].id, quantity: 5 }] })).rejects.toThrow('already used');
    await expect(call(order.id, 'RECEIVE', { ...receipt, requestId: user, items: [{ lineId: lines.rows[0].id, quantity: 7 }] })).rejects.toThrow('exceeds');
    expect(await stock()).toBe(9);
    expect((await call(order.id, 'RECEIVE', { requestId: user, items: [{ lineId: lines.rows[0].id, quantity: 6 }] })).status).toBe('RECEIVED');
    expect(await stock()).toBe(15);
    const history = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM stock_movements');
    expect(history.rows[0].count).toBe(2);
    await expect(call(order.id, 'CANCEL', {})).rejects.toThrow('cannot be cancelled');
  });
  it('allows draft edits and cancellation without stock changes', async () => {
    const order = await call(null, 'CREATE', draft);
    await call(order.id, 'EDIT', { ...draft, lines: [{ ...draft.lines[0], quantity: 12 }] });
    expect((await call(order.id, 'CANCEL', {})).status).toBe('CANCELLED');
    await expect(call(order.id, 'SUBMIT', {})).rejects.toThrow('Only drafts');
    expect(await stock()).toBe(15);
  });
  it('validates quantities, duplicate lines and receipt inputs', () => {
    expect(orderSchema.safeParse(draft).success).toBe(true);
    expect(orderSchema.safeParse({ ...draft, lines: [draft.lines[0], draft.lines[0]] }).success).toBe(false);
    expect(orderSchema.safeParse({ ...draft, lines: [{ ...draft.lines[0], quantity: 0.0001 }] }).success).toBe(false);
    expect(orderActionSchema.safeParse({ action: 'RECEIVE', requestId: request, items: [] }).success).toBe(false);
  });
});
