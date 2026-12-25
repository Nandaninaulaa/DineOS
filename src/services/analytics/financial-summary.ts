import {
  dateOnlyInTimeZone,
  isValidDateOnly,
  isValidTimeZone,
  startOfDayInTimeZone,
  type AnalyticsOrderRow,
  type AnalyticsPaymentRow,
} from './logic';

export const SUMMARY_PERIODS = ['daily', 'weekly', 'monthly'] as const;
export type SummaryPeriod = (typeof SUMMARY_PERIODS)[number];

function shiftDay(day: string, amount: number): string {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function resolveFinancialPeriod(
  period: SummaryPeriod,
  anchor: string | null,
  zone: string,
  now = new Date()
) {
  const timeZone = isValidTimeZone(zone) ? zone : 'Asia/Kolkata';
  const day = anchor ?? dateOnlyInTimeZone(now, timeZone);
  if (!isValidDateOnly(day) || !SUMMARY_PERIODS.includes(period)) {
    throw new Error('Choose a valid period and calendar date.');
  }
  let start = day;
  let end = shiftDay(day, 1);
  if (period === 'weekly') {
    const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
    start = shiftDay(day, -((weekday + 6) % 7));
    end = shiftDay(start, 7);
  } else if (period === 'monthly') {
    start = day.slice(0, 7) + '-01';
    const next = new Date(start + 'T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + 1);
    end = next.toISOString().slice(0, 10);
  }
  return {
    period, anchor: day, timeZone, start, end,
    from: startOfDayInTimeZone(start, timeZone),
    to: startOfDayInTimeZone(end, timeZone),
  };
}

export function isCapturedPayment(status: string): boolean {
  return ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(status);
}

export function summarizeFinancials(
  orders: AnalyticsOrderRow[],
  payments: AnalyticsPaymentRow[],
  from: Date,
  to: Date
) {
  const contains = (date: Date | string) => {
    const time = new Date(date).getTime();
    return time >= from.getTime() && time < to.getTime();
  };
  const summary = {
    grossCapturedPaise: 0, refundsPaise: 0, netCollectedPaise: 0,
    cashNetPaise: 0, onlineNetPaise: 0, orderCount: 0,
    cancelledOrderCount: 0, orderValuePaise: 0, averageOrderValuePaise: null as number | null,
  };
  for (const order of orders) {
    if (!contains(order.createdAt)) continue;
    if (order.status === 'CANCELLED') {
      summary.cancelledOrderCount++;
      continue;
    }
    summary.orderCount++;
    summary.orderValuePaise += order.totalAmountPaise;
  }
  for (const payment of payments) {
    if (!isCapturedPayment(payment.status) || !contains(payment.confirmedAt ?? payment.createdAt)) continue;
    const gross = Math.max(0, payment.amountPaise);
    const refund = Math.min(gross, Math.max(0, payment.refundedAmountPaise || 0));
    const net = gross - refund;
    summary.grossCapturedPaise += gross;
    summary.refundsPaise += refund;
    summary.netCollectedPaise += net;
    if (payment.method === 'CASH') summary.cashNetPaise += net;
    else summary.onlineNetPaise += net;
  }
  if (summary.orderCount) {
    summary.averageOrderValuePaise = Math.round(summary.orderValuePaise / summary.orderCount);
  }
  return summary;
}

