import 'server-only';
import { requireSupabaseDb, unwrapList } from '@/lib/db';
import { mapOrder, mapPayment } from '@/lib/supabase/mappers';
import type { DbOrderRow, DbPaymentRow } from '@/types/database';
import { resolveFinancialPeriod, summarizeFinancials, type SummaryPeriod } from './financial-summary';

export async function getFinancialSummary(
  restaurantId: string, period: SummaryPeriod, anchor: string | null, timeZone: string
) {
  const window = resolveFinancialPeriod(period, anchor, timeZone);
  const db = requireSupabaseDb();
  const from = window.from.toISOString();
  const to = window.to.toISOString();
  // Supabase limits result sizes. Stable ID ordering and explicit pages avoid truncated totals.
  const orders: DbOrderRow[] = [];
  const payments: DbPaymentRow[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const rows = unwrapList(await db.from('orders').select('*')
      .eq('restaurant_id', restaurantId).gte('created_at', from).lt('created_at', to)
      .order('id').range(offset, offset + pageSize - 1).returns<DbOrderRow[]>(), 'financialOrders');
    orders.push(...rows);
    if (rows.length < pageSize) break;
  }
  for (let offset = 0; ; offset += pageSize) {
    const rows = unwrapList(await db.from('payments').select('*')
      .eq('restaurant_id', restaurantId)
      .in('status', ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'])
      .or(`and(confirmed_at.gte.${from},confirmed_at.lt.${to}),and(confirmed_at.is.null,created_at.gte.${from},created_at.lt.${to})`)
      .order('id').range(offset, offset + pageSize - 1).returns<DbPaymentRow[]>(), 'financialPayments');
    payments.push(...rows);
    if (rows.length < pageSize) break;
  }
  return {
    ...window, from, to,
    summary: summarizeFinancials(orders.map(mapOrder), payments.map(mapPayment), window.from, window.to),
  };
}

