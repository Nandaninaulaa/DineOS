import 'server-only';
import { requireSupabaseDb, unwrapList } from '@/lib/db';
import { dateOnlyInTimeZone, resolveAnalyticsRange } from '@/services/analytics/logic';
import { DomainError } from '@/lib/errors';
import type { DbPaymentRow, PaymentMethod, PaymentStatus } from '@/types/database';
import { buildReconciliationRows, filterReconciliationRows, groupReconciliation, observationFromEvent, REPORT_METHODS, REPORT_STATUSES,
  type ProviderObservation, type ReconciliationPayment } from './reconciliation';
import { getRestaurantTimeZone } from '@/services/analytics';

export async function getPaymentReconciliation(restaurantId: string, params: URLSearchParams) {
  const timeZone = await getRestaurantTimeZone(restaurantId);
  const today = dateOnlyInTimeZone(new Date(), timeZone);
  const earlier = new Date(today + 'T00:00:00Z');
  earlier.setUTCDate(earlier.getUTCDate() - 6);
  const from = params.get('from') || earlier.toISOString().slice(0, 10);
  const to = params.get('to') || today;
  const resolved = resolveAnalyticsRange({ range: 'custom', from, to }, { timeZone });
  if (!resolved.ok) throw new DomainError(resolved.error, 400);
  const method = params.get('method');
  const status = params.get('status');
  if (method && !REPORT_METHODS.includes(method as PaymentMethod)) throw new DomainError('Invalid payment method.', 400);
  if (status && ![...REPORT_STATUSES, 'REFUND_PENDING'].includes(status as PaymentStatus)) throw new DomainError('Invalid payment status.', 400);
  const db = requireSupabaseDb();
  const payments: DbPaymentRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    let query = db.from('payments').select('*').eq('restaurant_id', restaurantId)
      .gte('created_at', resolved.range.from.toISOString()).lte('created_at', resolved.range.to.toISOString());
    if (method) query = query.eq('method', method);
    if (status && status !== 'REFUND_PENDING') query = query.eq('status', status);
    const page = unwrapList(await query.order('created_at', { ascending: false }).order('id')
      .range(offset, offset + 999).returns<DbPaymentRow[]>(), 'reconciliationPayments');
    payments.push(...page);
    if (page.length < 1000) break;
  }
  const orderNumbers = new Map<string, number>();
  const orderIds = [...new Set(payments.map(p => p.order_id))];
  for (let i = 0; i < orderIds.length; i += 100) {
    const orders = unwrapList(await db.from('orders').select('id, order_number')
      .eq('restaurant_id', restaurantId).in('id', orderIds.slice(i, i + 100))
      .returns<Array<{ id: string; order_number: number }>>(), 'reconciliationOrders');
    for (const order of orders) orderNumbers.set(order.id, order.order_number);
  }
  const references = [...new Set(payments.map(p => p.razorpay_payment_id).filter((id): id is string => Boolean(id)))];
  const observations: ProviderObservation[] = [];
  for (let i = 0; i < references.length; i += 50) {
    const ids = references.slice(i, i + 50).join(',');
    for (let offset = 0; ; offset += 1000) {
      const events = unwrapList(await db.from('payment_webhook_events').select('payload, processed_at')
        .eq('restaurant_id', restaurantId).eq('provider', 'RAZORPAY')
        .or(`payload->payload->payment->entity->>id.in.(${ids}),payload->payload->refund->entity->>payment_id.in.(${ids})`)
        .order('processed_at', { ascending: false }).order('id').range(offset, offset + 999)
        .returns<Array<{ payload: Parameters<typeof observationFromEvent>[0]; processed_at: string }>>(), 'reconciliationEvents');
      for (const event of events) {
        const observation = observationFromEvent(event.payload, event.processed_at);
        if (observation) observations.push(observation);
      }
      if (events.length < 1000) break;
    }
  }
  const allRows = buildReconciliationRows(payments.map((p): ReconciliationPayment => ({
    id: p.id, orderId: p.order_id, orderNumber: orderNumbers.get(p.order_id) ?? null,
    method: p.method, status: p.status, amountPaise: Number(p.amount_paise),
    refundedAmountPaise: Number(p.refunded_amount_paise), providerOrderReference: p.razorpay_order_id,
    providerPaymentReference: p.razorpay_payment_id, createdAt: p.created_at,
    confirmedAt: p.confirmed_at, updatedAt: p.updated_at,
  })), observations);
  const rows = filterReconciliationRows(allRows, { method, status });
  return { from, to, timeZone, rows, groups: groupReconciliation(rows) };
}

