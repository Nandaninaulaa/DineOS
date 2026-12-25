import { describe, expect, it } from 'vitest';
import { aggregateRestaurantAnalytics, aggregateWeekdayDemand } from '@/services/analytics/logic';

const order = (createdAt: string, status = 'COMPLETED', totalAmountPaise = 100) => ({
  id: createdAt, createdAt, status, totalAmountPaise, paymentStatus: 'SUCCESS',
});
const range = (from: string, to: string) => ({ from: new Date(from), to: new Date(to) });

describe('weekday demand', () => {
  it('groups by restaurant-local weekday across UTC midnight and excludes cancelled and out-of-range orders', () => {
    const r = range('2026-01-04T18:30:00Z', '2026-01-06T18:29:59.999Z');
    const result = aggregateWeekdayDemand([
      order('2026-01-04T18:29:59Z'),
      order('2026-01-04T19:00:00Z', 'PLACED', 250),
      order('2026-01-05T19:00:00Z', 'COMPLETED', 300),
      order('2026-01-05T20:00:00Z', 'CANCELLED', 900),
      order('2026-01-06T18:30:00Z'),
    ], r, 'Asia/Kolkata');
    expect(result.days[0]).toMatchObject({ name: 'Monday', orders: 1, orderValuePaise: 250, dayEquivalents: 1 });
    expect(result.days[1]).toMatchObject({ name: 'Tuesday', orders: 1, orderValuePaise: 300 });
    expect(result.days.reduce((sum, d) => sum + d.orders, 0)).toBe(2);
  });

  it('normalizes unequal weekday samples and partial days', () => {
    const r = range('2026-01-05T12:00:00Z', '2026-01-13T11:59:59.999Z');
    const result = aggregateWeekdayDemand([
      order('2026-01-05T13:00:00Z'), order('2026-01-12T01:00:00Z'),
      order('2026-01-06T01:00:00Z'), order('2026-01-13T01:00:00Z'),
    ], r, 'UTC');
    expect(result.days[0]).toMatchObject({ calendarDays: 2, dayEquivalents: 1.5, orders: 2 });
    expect(result.days[0].ordersPerDay).toBeCloseTo(2 / 1.5);
    expect(result.days[1]).toMatchObject({ calendarDays: 2, dayEquivalents: 1.5, orders: 2 });
    expect(result.days[2]).toMatchObject({ calendarDays: 1, dayEquivalents: 1, ordersPerDay: 0 });
  });

  it('treats a DST-shortened full local day as one sample day', () => {
    const result = aggregateWeekdayDemand([], range('2026-03-08T05:00:00Z', '2026-03-09T03:59:59.999Z'), 'America/New_York');
    expect(result.days[6]).toMatchObject({ name: 'Sunday', dayEquivalents: 1 });
    expect(result.days[0].dayEquivalents).toBe(0);
  });

  it('returns all seven weekdays for empty orders and an inverted range', () => {
    const result = aggregateWeekdayDemand([], range('2026-01-06T00:00:00Z', '2026-01-05T23:59:59Z'), 'UTC');
    expect(result.days).toHaveLength(7);
    expect(result.days.every(d => d.orders === 0 && d.dayEquivalents === 0)).toBe(true);
  });

  it('includes demand in the analytics report using the selected range', () => {
    const r = range('2026-01-05T00:00:00Z', '2026-01-05T23:59:59.999Z');
    const report = aggregateRestaurantAnalytics({
      orders: [order('2026-01-05T09:00:00Z'), order('2026-01-05T10:00:00Z', 'CANCELLED')],
      orderItems: [], payments: [], lowStockCount: 0, feedbackRatings: [], timeZone: 'UTC', range: r,
    });
    expect(report.weekdayDemand?.days[0].orders).toBe(report.validOrdersCount);
  });
});
