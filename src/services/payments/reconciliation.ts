import { csvRow } from '@/services/analytics/logic';
import type { PaymentMethod, PaymentStatus } from '@/types/database';

export const REPORT_METHODS = ['CASH', 'UPI', 'CARD', 'NETBANKING'] as const;
export const REPORT_STATUSES = ['SUCCESS', 'PENDING', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as const;
export type ProviderState = 'CAPTURED' | 'PENDING' | 'FAILED' | 'REFUND_PENDING' | 'REFUND_PROCESSED' | 'REFUNDED' | 'PARTIALLY_REFUNDED';
export interface ProviderObservation {
  paymentId: string;
  state: ProviderState;
  at: string;
}
export interface ReconciliationPayment {
  id: string;
  orderId: string;
  orderNumber: number | null;
  method: PaymentMethod;
  status: PaymentStatus;
  amountPaise: number;
  refundedAmountPaise: number;
  providerOrderReference: string | null;
  providerPaymentReference: string | null;
  createdAt: string;
  confirmedAt: string | null;
  updatedAt: string;
}

export function buildReconciliationRows(payments: ReconciliationPayment[], observations: ProviderObservation[]) {
  const latest = new Map<string, ProviderObservation>();
  for (const observation of observations) {
    const previous = latest.get(observation.paymentId);
    if (!previous || Date.parse(observation.at) > Date.parse(previous.at)) latest.set(observation.paymentId, observation);
  }
  return payments.map((payment) => {
    const provider = payment.method === 'CASH' ? 'CASH' : 'RAZORPAY';
    const observation = provider !== 'CASH' && payment.providerPaymentReference ? latest.get(payment.providerPaymentReference) : undefined;
    const expected: ProviderState = payment.status === 'SUCCESS' ? 'CAPTURED'
      : payment.status === 'REFUNDED' ? 'REFUNDED'
      : payment.status === 'PARTIALLY_REFUNDED' ? 'PARTIALLY_REFUNDED'
      : payment.status === 'FAILED' ? 'FAILED' : 'PENDING';
    const refund = Math.min(payment.amountPaise, Math.max(0, payment.refundedAmountPaise));
    const missingReference = provider !== 'CASH' && !payment.providerPaymentReference;
    // A pending refund can coexist with an internally captured payment.
    const disagreement = Boolean(observation && observation.state !== expected &&
      !(observation.state === 'REFUND_PENDING' && ['CAPTURED', 'PARTIALLY_REFUNDED'].includes(expected)) &&
      !(observation.state === 'REFUND_PROCESSED' && refund > 0));
    return {
      ...payment, provider, refundedAmountPaise: refund,
      netAmountPaise: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(payment.status)
        ? Math.max(0, payment.amountPaise - refund) : 0,
      providerState: observation?.state ?? null, providerObservedAt: observation?.at ?? null,
      missingReference, disagreement,
      group: observation?.state === 'REFUND_PENDING' ? 'REFUND_PENDING' : payment.status,
    };
  });
}

export type ReconciliationRow = ReturnType<typeof buildReconciliationRows>[number];
export function filterReconciliationRows(
  rows: ReconciliationRow[], filters: { method?: string | null; status?: string | null }
) {
  return rows.filter(row => (!filters.method || row.method === filters.method) &&
    (!filters.status || row.group === filters.status));
}

export function groupReconciliation(rows: ReconciliationRow[]) {
  const groups = new Map<string, { status: string; method: string; provider: string; count: number; amountPaise: number; refundedAmountPaise: number; netAmountPaise: number }>();
  for (const row of rows) {
    const key = [row.group, row.method, row.provider].join(':');
    const group = groups.get(key) ?? { status: row.group, method: row.method, provider: row.provider, count: 0, amountPaise: 0, refundedAmountPaise: 0, netAmountPaise: 0 };
    group.count++;
    group.amountPaise += row.amountPaise;
    group.refundedAmountPaise += row.refundedAmountPaise;
    group.netAmountPaise += row.netAmountPaise;
    groups.set(key, group);
  }
  return [...groups.values()];
}

type EventPayload = {
  payload?: {
    payment?: { entity?: { id?: string; status?: string } };
    refund?: { entity?: { payment_id?: string; status?: string } };
  };
};
export function observationFromEvent(payload: EventPayload, at: string): ProviderObservation | null {
  const payment = payload?.payload?.payment?.entity;
  const refund = payload?.payload?.refund?.entity;
  if (refund?.payment_id) {
    const state = refund.status === 'processed' ? 'REFUND_PROCESSED' : refund.status === 'pending' || refund.status === 'created' ? 'REFUND_PENDING' : null;
    return state ? { paymentId: refund.payment_id, state, at } : null;
  }
  if (!payment?.id) return null;
  const states: Record<string, ProviderState> = { captured: 'CAPTURED', authorized: 'PENDING', created: 'PENDING', failed: 'FAILED', refunded: 'REFUNDED' };
  const state = payment.status ? states[payment.status] : undefined;
  return state ? { paymentId: payment.id, state, at } : null;
}


export function buildReconciliationCsv(rows: ReconciliationRow[]): string {
  return [
    csvRow(['Transaction reference', 'Order reference', 'Order number', 'Method', 'Provider',
      'Internal status', 'Report group', 'Amount INR', 'Refunded INR', 'Net INR',
      'Created at', 'Confirmed at', 'Updated at', 'Provider order reference', 'Provider payment reference',
      'Observed provider status', 'Provider observed at', 'Missing reference', 'Status disagreement']),
    ...rows.map(row => csvRow([
      row.id, row.orderId, row.orderNumber, row.method, row.provider, row.status, row.group,
      (row.amountPaise / 100).toFixed(2), (row.refundedAmountPaise / 100).toFixed(2),
      (row.netAmountPaise / 100).toFixed(2), row.createdAt, row.confirmedAt, row.updatedAt,
      row.providerOrderReference, row.providerPaymentReference, row.providerState, row.providerObservedAt,
      row.missingReference ? 'Yes' : 'No', row.disagreement ? 'Yes' : 'No',
    ])),
  ].join('\r\n');
}
