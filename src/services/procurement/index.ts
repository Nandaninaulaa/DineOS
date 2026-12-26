import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { supplierSchema, orderSchema, orderActionSchema } from './logic';
import type { z } from 'zod';
import type { PostgrestError } from '@supabase/supabase-js';

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new DomainError(result.error.issues[0]?.message || 'Invalid data.', 400);
  return result.data;
}

async function pages<T>(read: (from: number, to: number) => PromiseLike<{
  data: T[] | null; error: PostgrestError | null;
}>, context: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const page = unwrapList(await read(from, from + 999), context);
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

type ReceiptRow = {
  id: string; purchase_order_id: string; items: Array<{
    lineId: string; quantity: number; lotReference?: string | null; expiresOn?: string | null;
  }>;
};
type BatchReceiptLink = { id:string;purchase_receipt_id:string;purchase_order_line_id:string };

export async function listProcurement(restaurantId: string, search = '') {
  const db = requireSupabaseDb();
  const [suppliers, ingredients, orders, lines, receipts, batchLinks] = await Promise.all([
    pages<{ id: string; name: string }>((from, to) => db.from('suppliers').select('*')
      .eq('restaurant_id', restaurantId).order('name').order('id').range(from, to), 'suppliers'),
    pages((from, to) => db.from('ingredients').select('id, name, unit, cost_per_unit_paise')
      .eq('restaurant_id', restaurantId).eq('is_active', true).order('name').order('id').range(from, to), 'purchaseIngredients'),
    pages<{ id: string }>((from, to) => db.from('purchase_orders').select('*').eq('restaurant_id', restaurantId)
      .order('created_at', { ascending: false }).order('id').range(from, to), 'purchaseOrders'),
    pages<{ purchase_order_id: string }>((from, to) => db.from('purchase_order_lines').select('*')
      .eq('restaurant_id', restaurantId).order('id').range(from, to), 'purchaseLines'),
    pages<ReceiptRow>((from, to) => db.from('purchase_receipts').select('*')
      .eq('restaurant_id', restaurantId).order('received_at', { ascending: false }).order('id').range(from, to), 'purchaseReceipts'),
    pages<BatchReceiptLink>((from,to)=>db.from('inventory_batches')
      .select('id,purchase_receipt_id,purchase_order_line_id')
      .eq('restaurant_id',restaurantId).not('purchase_receipt_id','is',null)
      .order('id').range(from,to),'purchaseReceiptBatches'),
  ]);
  const batchByReceiptLine=new Map(batchLinks.map(b=>[
    `${b.purchase_receipt_id}:${b.purchase_order_line_id}`,b.id
  ]));
  const term = search.trim().toLocaleLowerCase();
  return {
    suppliers: suppliers.filter(s => s.name.toLocaleLowerCase().includes(term)),
    ingredients,
    orders: orders.map(order => ({
      ...order, lines: lines.filter(l => l.purchase_order_id === order.id),
      receipts: receipts.filter(r => r.purchase_order_id === order.id).map(r=>({
        ...r,items:(Array.isArray(r.items)?r.items:[]).map(item=>({
          ...item,batchId:batchByReceiptLine.get(`${r.id}:${item.lineId}`)||null,
        })),
      })),
    })),
  };
}

export async function saveSupplier(actor: ActiveMembershipContext, id: string | null, raw: unknown) {
  const input = parse(supplierSchema, raw);
  const db = requireSupabaseDb();
  const values = {
    name: input.name, contact: input.contact || null, address: input.address || null,
    notes: input.notes || null, is_active: input.isActive, updated_at: new Date().toISOString(),
  };
  const query = id
    ? db.from('suppliers').update(values).eq('restaurant_id', actor.restaurantId).eq('id', id)
    : db.from('suppliers').insert({ ...values, restaurant_id: actor.restaurantId });
  const result = await query.select('*').maybeSingle();
  if (result.error?.code === '23505') throw new DomainError('A supplier with this name already exists.', 409);
  if (result.error) return unwrapData(result, 'saveSupplier');
  if (!result.data) throw new DomainError('Supplier not found.', 404);
  return result.data;
}

export async function changePurchaseOrder(actor: ActiveMembershipContext, id: string | null, action: string, raw: unknown) {
  const data = action === 'CREATE' || action === 'EDIT' ? parse(orderSchema, raw)
    : parse(orderActionSchema, { ...(raw as object), action });
  return unwrapData(await requireSupabaseDb().rpc('rpc_purchase_order', {
    p_restaurant_id: actor.restaurantId, p_actor_user_id: actor.userId, p_actor_member_id: actor.memberId,
    p_order_id: id, p_action: action, p_data: data,
  }), 'rpc_purchase_order');
}
