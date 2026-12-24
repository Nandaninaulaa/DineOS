import 'server-only';
import { requireSupabaseDb, unwrapList, throwSupabaseError } from '@/lib/db';
import type { DbOrderStatusHistoryRow, DbOrderItemRow, DbMenuItemRow, DbMenuCategoryRow } from '@/types/database';
import { aggregateKitchenPreparation, type PreparationItem } from './kitchen-preparation';

export async function getKitchenPreparation(restaurantId: string, range: { from: Date; to: Date }, timeZone: string) {
  const db = requireSupabaseDb();
  const readyIds = new Set<string>();
  for (let offset = 0; ; offset += 1000) {
    const page = unwrapList(await db.from('order_status_history').select('order_id')
      .eq('restaurant_id', restaurantId).eq('new_status', 'READY')
      .gte('changed_at', range.from.toISOString()).lte('changed_at', range.to.toISOString())
      .order('id').range(offset, offset + 999).returns<Array<{ order_id: string }>>(), 'prepReadyHistory');
    for (const row of page) readyIds.add(row.order_id);
    if (page.length < 1000) break;
  }
  const ids = [...readyIds];
  const orders: Array<{ id: string; status: string; createdAt: string }> = [];
  const history: DbOrderStatusHistoryRow[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const batchOrders = unwrapList(await db.from('orders').select('id, status, created_at')
      .eq('restaurant_id', restaurantId).in('id', batch)
      .returns<Array<{ id: string; status: string; created_at: string }>>(), 'prepOrders');
    orders.push(...batchOrders.map(o => ({ id: o.id, status: o.status, createdAt: o.created_at })));
    for (let offset = 0; ; offset += 1000) {
      const page = unwrapList(await db.from('order_status_history').select('*')
        .eq('restaurant_id', restaurantId).in('order_id', batch)
        .order('id').range(offset, offset + 999).returns<DbOrderStatusHistoryRow[]>(), 'prepHistory');
      history.push(...page);
      if (page.length < 1000) break;
    }
  }
  const itemRows: DbOrderItemRow[] = [];
  const eligibleIds = orders.filter(o => o.status !== 'CANCELLED').map(o => o.id);
  for (let i = 0; i < eligibleIds.length; i += 100) {
    for (let offset = 0; ; offset += 1000) {
      const page = unwrapList(await db.from('order_items').select('*')
        .eq('restaurant_id', restaurantId).in('order_id', eligibleIds.slice(i, i + 100))
        .order('id').range(offset, offset + 999).returns<DbOrderItemRow[]>(), 'prepItems');
      itemRows.push(...page);
      if (page.length < 1000) break;
    }
  }
  const menuIds = [...new Set(itemRows.map(i => i.menu_item_id).filter((id): id is string => Boolean(id)))];
  const menuRows: Array<Pick<DbMenuItemRow, 'id' | 'category_id'>> = [];
  for (let i = 0; i < menuIds.length; i += 100) {
    menuRows.push(...unwrapList(await db.from('menu_items').select('id, category_id')
      .eq('restaurant_id', restaurantId).in('id', menuIds.slice(i, i + 100))
      .returns<Array<Pick<DbMenuItemRow, 'id' | 'category_id'>>>(), 'prepMenu'));
  }
  const categoryIds = [...new Set(menuRows.map(m => m.category_id))];
  const categories: Array<Pick<DbMenuCategoryRow, 'id' | 'name'>> = [];
  for (let i = 0; i < categoryIds.length; i += 100) {
    categories.push(...unwrapList(await db.from('menu_categories').select('id, name')
      .eq('restaurant_id', restaurantId).in('id', categoryIds.slice(i, i + 100))
      .returns<Array<Pick<DbMenuCategoryRow, 'id' | 'name'>>>(), 'prepCategories'));
  }
  const categoryNames = new Map(categories.map(c => [c.id, c.name]));
  const menuCategories = new Map(menuRows.map(m => [m.id, categoryNames.get(m.category_id) ?? null]));
  const items: PreparationItem[] = itemRows.map(i => ({
    orderId: i.order_id, itemId: i.menu_item_id, name: i.item_name_snapshot,
    category: i.menu_item_id ? menuCategories.get(i.menu_item_id) ?? null : null,
  }));
  const active = await Promise.all(['PLACED', 'ACCEPTED', 'PREPARING'].map(async status => {
    const result = await db.from('orders').select('id', { count: 'exact', head: true })
      .eq('restaurant_id', restaurantId).eq('status', status);
    if (result.error) throwSupabaseError(result.error, 'prepActiveOrders');
    return { status, count: result.count ?? 0 };
  }));
  return {
    ...aggregateKitchenPreparation(orders, history.map(h => ({
      orderId: h.order_id, previousStatus: h.previous_status, status: h.new_status, changedAt: h.changed_at,
    })), items, range, timeZone),
    active,
  };
}

