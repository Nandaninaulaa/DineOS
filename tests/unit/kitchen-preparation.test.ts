import { describe, expect, it } from 'vitest';
import { aggregateKitchenPreparation, durationStats, preparationObservation,
  type PreparationEvent } from '@/services/analytics/kitchen-preparation';

const order = { id: 'o1', status: 'COMPLETED', createdAt: '2026-01-01T17:00:00Z' };
const event = (status: string, previousStatus: string, changedAt: string, orderId = 'o1'): PreparationEvent =>
  ({ orderId, status, previousStatus, changedAt });
const start = event('PREPARING', 'ACCEPTED', '2026-01-01T18:20:00Z');
const ready = event('READY', 'PREPARING', '2026-01-01T18:35:00Z');

describe('kitchen preparation analytics', () => {
  it('measures recorded transitions, sorting and deduplicating events', () => {
    expect(preparationObservation(order, [ready, start, start])).toEqual({
      orderId: 'o1', readyAt: '2026-01-01T18:35:00.000Z', durationMs: 900000,
    });
  });
  it('excludes missing, invalid, cancelled and active histories', () => {
    expect(preparationObservation(order, [ready])).toBeNull();
    expect(preparationObservation(order, [{ ...start, changedAt: 'invalid' }, ready])).toBeNull();
    expect(preparationObservation({ ...order, status: 'CANCELLED' }, [start, ready])).toBeNull();
    expect(preparationObservation({ ...order, status: 'PREPARING' }, [start, ready])).toBeNull();
    expect(preparationObservation(order, [start, { ...ready, changedAt: start.changedAt }])).toBeNull();
    expect(preparationObservation(order, [{ ...start, changedAt: '2025-12-31T10:00:00Z' }, ready])).toBeNull();
    expect(preparationObservation(order, [ready, { ...start, changedAt: '2026-01-01T18:40:00Z' }])).toBeNull();
  });
  it('calculates odd and even medians and empty statistics', () => {
    expect(durationStats([60000, 180000, 120000, 240000])).toEqual({ count: 4, averageMinutes: 2.5, medianMinutes: 2.5 });
    expect(durationStats([60000, 120000, 900000]).medianMinutes).toBe(2);
    expect(durationStats([])).toEqual({ count: 0, averageMinutes: null, medianMinutes: null });
  });
  it('groups by restaurant-local ready date and counts each item and category once per order', () => {
    const report = aggregateKitchenPreparation([order], [start, ready], [
      { orderId: 'o1', itemId: 'i1', name: 'Soup', category: 'Starters' },
      { orderId: 'o1', itemId: 'i1', name: 'Soup', category: 'Starters' },
      { orderId: 'o1', itemId: 'i2', name: 'Salad', category: 'Starters' },
    ], { from: new Date('2026-01-01T18:30:00Z'), to: new Date('2026-01-02T18:29:59.999Z') }, 'Asia/Kolkata');
    expect(report).toMatchObject({ count: 1, averageMinutes: 15, medianMinutes: 15 });
    expect(report.byDate[0]).toMatchObject({ date: '2026-01-02', count: 1 });
    expect(report.byItem.map(i => i.count)).toEqual([1, 1]);
    expect(report.byCategory[0]).toMatchObject({ name: 'Starters', count: 1 });
    expect(aggregateKitchenPreparation([order], [start, ready], [], {
      from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-01-01T18:34:59Z'),
    }, 'UTC').count).toBe(0);
  });
});
