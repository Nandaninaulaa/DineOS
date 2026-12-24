import { dateOnlyInTimeZone } from '@/services/analytics/logic';

export interface PreparationEvent {
  orderId: string;
  previousStatus: string | null;
  status: string;
  changedAt: string;
}
export interface PreparationOrder { id: string; status: string; createdAt?: string }
export interface PreparationItem {
  orderId: string;
  itemId: string | null;
  name: string;
  category: string | null;
}
export interface PreparationObservation {
  orderId: string;
  readyAt: string;
  durationMs: number;
}

/** One completed PREPARING → READY observation per order. */
export function preparationObservation(order: PreparationOrder, events: PreparationEvent[]): PreparationObservation | null {
  if (!['READY', 'SERVED', 'COMPLETED'].includes(order.status)) return null;
  const sorted = events.filter(e => e.orderId === order.id)
    .map(e => ({ ...e, at: Date.parse(e.changedAt) }))
    .filter(e => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
  const rank: Record<string, number> = { PLACED: 0, ACCEPTED: 1, PREPARING: 2, READY: 3, SERVED: 4, COMPLETED: 5 };
  for (let i = 1; i < sorted.length; i++) {
    const before = sorted[i - 1], after = sorted[i];
    if ((before.at === after.at && before.status !== after.status) ||
        (rank[after.status] ?? -1) < (rank[before.status] ?? -1)) return null;
  }
  const created = order.createdAt ? Date.parse(order.createdAt) : null;
  if (created !== null && (!Number.isFinite(created) || sorted.some(e => e.at < created))) return null;
  let start: number | null = null;
  let previous: typeof sorted[number] | undefined;
  for (const event of sorted) {
    if (previous && event.at === previous.at && event.status !== previous.status) return null;
    if (previous && event.status === previous.status) continue;
    if (event.status === 'PREPARING' && event.previousStatus === 'ACCEPTED') {
      start = event.at;
    } else if (event.status === 'READY' && event.previousStatus === 'PREPARING' && start !== null && event.at > start) {
      return { orderId: order.id, readyAt: new Date(event.at).toISOString(), durationMs: event.at - start };
    } else if (event.status !== 'PREPARING') {
      start = null;
    }
    previous = event;
  }
  return null;
}

export function durationStats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    count: n,
    averageMinutes: n ? sorted.reduce((sum, value) => sum + value, 0) / n / 60_000 : null,
    medianMinutes: n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 / 60_000 : null,
  };
}

export function aggregateKitchenPreparation(
  orders: PreparationOrder[], events: PreparationEvent[], items: PreparationItem[],
  range: { from: Date; to: Date }, timeZone: string
) {
  const byOrder = new Map<string, PreparationEvent[]>();
  for (const event of events) {
    const list = byOrder.get(event.orderId) ?? [];
    list.push(event);
    byOrder.set(event.orderId, list);
  }
  const observations = orders.map(order => preparationObservation(order, byOrder.get(order.id) ?? []))
    .filter((o): o is PreparationObservation => Boolean(o))
    .filter(o => Date.parse(o.readyAt) >= range.from.getTime() && Date.parse(o.readyAt) <= range.to.getTime());
  const dates = new Map<string, number[]>();
  const itemGroups = new Map<string, { name: string; durations: number[] }>();
  const categoryGroups = new Map<string, number[]>();
  const itemsByOrder = new Map<string, PreparationItem[]>();
  for (const item of items) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push(item);
    itemsByOrder.set(item.orderId, list);
  }
  for (const observation of observations) {
    const date = dateOnlyInTimeZone(new Date(observation.readyAt), timeZone);
    const day = dates.get(date) ?? [];
    day.push(observation.durationMs);
    dates.set(date, day);
    const seenItems = new Set<string>();
    const seenCategories = new Set<string>();
    for (const item of itemsByOrder.get(observation.orderId) ?? []) {
      const key = item.itemId ?? item.name;
      if (!seenItems.has(key)) {
        const group = itemGroups.get(key) ?? { name: item.name, durations: [] };
        group.durations.push(observation.durationMs);
        itemGroups.set(key, group);
        seenItems.add(key);
      }
      const category = item.category ?? 'Uncategorized';
      if (!seenCategories.has(category)) {
        const group = categoryGroups.get(category) ?? [];
        group.push(observation.durationMs);
        categoryGroups.set(category, group);
        seenCategories.add(category);
      }
    }
  }
  return {
    ...durationStats(observations.map(o => o.durationMs)),
    byDate: [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, values]) => ({ date, ...durationStats(values) })),
    byItem: [...itemGroups].map(([id, group]) => ({ id, name: group.name, ...durationStats(group.durations) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    byCategory: [...categoryGroups].map(([name, values]) => ({ name, ...durationStats(values) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    from: range.from.toISOString(), to: range.to.toISOString(), timeZone,
  };
}

