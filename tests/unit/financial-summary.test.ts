import { describe, expect, it } from 'vitest';
import { resolveFinancialPeriod, summarizeFinancials } from '@/services/analytics/financial-summary';
import { aggregateRestaurantAnalytics } from '@/services/analytics/logic';

describe('financial periods', () => {
  it('uses local calendar days and handles DST', () => {
    const p = resolveFinancialPeriod('daily', '2026-03-08', 'America/New_York');
    expect(p.from.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(p.to.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });
  it('starts weeks on Monday across year boundaries', () => {
    const p = resolveFinancialPeriod('weekly', '2026-01-01', 'Asia/Kolkata');
    expect([p.start, p.end]).toEqual(['2025-12-29', '2026-01-05']);
    expect(p.from.toISOString()).toBe('2025-12-28T18:30:00.000Z');
  });
  it('uses calendar months, including leap February', () => {
    const p = resolveFinancialPeriod('monthly', '2028-02-29', 'UTC');
    expect([p.start, p.end]).toEqual(['2028-02-01', '2028-03-01']);
  });
  it('defaults to the restaurant-local date and rejects invalid dates', () => {
    expect(resolveFinancialPeriod('daily', null, 'Asia/Kolkata', new Date('2026-01-01T20:00:00Z')).anchor)
      .toBe('2026-01-02');
    expect(() => resolveFinancialPeriod('daily', '2026-02-30', 'UTC')).toThrow();
  });
});

describe('financial reconciliation', () => {
  const from = new Date('2026-01-01T00:00:00Z');
  const to = new Date('2026-01-02T00:00:00Z');
  const payment = (id: string, status: string, amount: number, refund: number, method: string,
    confirmedAt: string | null, createdAt = '2025-12-31T23:00:00Z') => ({
    id, orderId: id, status, amountPaise: amount, refundedAmountPaise: refund, method, confirmedAt, createdAt,
  });
  const orders = [
    { id: 'a', status: 'COMPLETED', totalAmountPaise: 1000, paymentStatus: 'SUCCESS', createdAt: from },
    { id: 'b', status: 'PLACED', totalAmountPaise: 500, paymentStatus: 'PENDING', createdAt: from },
    { id: 'c', status: 'CANCELLED', totalAmountPaise: 900, paymentStatus: 'SUCCESS', createdAt: from },
    { id: 'd', status: 'COMPLETED', totalAmountPaise: 300, paymentStatus: 'SUCCESS', createdAt: to },
  ];
  const payments = [
    payment('a', 'SUCCESS', 1000, 0, 'CASH', from.toISOString()),
    payment('b', 'PARTIALLY_REFUNDED', 800, 200, 'UPI', '2026-01-01T10:00:00Z'),
    payment('c', 'REFUNDED', 300, 300, 'CARD', '2026-01-01T12:00:00Z'),
    payment('d', 'PENDING', 900, 0, 'CASH', null, from.toISOString()),
    payment('e', 'FAILED', 900, 0, 'CASH', null, from.toISOString()),
    payment('f', 'SUCCESS', 700, 0, 'CASH', to.toISOString()),
    payment('g', 'SUCCESS', 100, 0, 'NETBANKING', null, from.toISOString()),
  ];
  it('counts captures once, deducts refunds, and excludes uncollected payments', () => {
    const s = summarizeFinancials(orders, payments, from, to);
    expect(s).toEqual({
      grossCapturedPaise: 2200, refundsPaise: 500, netCollectedPaise: 1700,
      cashNetPaise: 1000, onlineNetPaise: 700, orderCount: 2,
      cancelledOrderCount: 1, orderValuePaise: 1500, averageOrderValuePaise: 750,
    });
    expect(s.netCollectedPaise).toBe(s.grossCapturedPaise - s.refundsPaise);
    expect(s.netCollectedPaise).toBe(s.cashNetPaise + s.onlineNetPaise);
    const inPeriod = payments.filter(p => p.status !== 'SUCCESS' ||
      (new Date(p.confirmedAt ?? p.createdAt) >= from && new Date(p.confirmedAt ?? p.createdAt) < to));
    const analytics = aggregateRestaurantAnalytics({ orders, payments: inPeriod, orderItems: [],
      lowStockCount: 0, feedbackRatings: [], timeZone: 'UTC' });
    expect(analytics.verifiedRevenuePaise).toBe(s.netCollectedPaise);
  });
  it('attributes captures to confirmation rather than order or payment creation', () => {
    const first = summarizeFinancials(orders, payments, from, to);
    const next = summarizeFinancials(orders, payments, to, new Date('2026-01-03T00:00:00Z'));
    expect(first.netCollectedPaise).toBe(1700);
    expect(next.netCollectedPaise).toBe(700);
    expect(summarizeFinancials([], [], from, to).averageOrderValuePaise).toBeNull();
  });
});
