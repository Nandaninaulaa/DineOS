import { describe, expect, it } from 'vitest';
import { buildReconciliationRows, buildReconciliationCsv, filterReconciliationRows, groupReconciliation, observationFromEvent,
  type ReconciliationPayment } from '@/services/payments/reconciliation';

const payment: ReconciliationPayment = {
  id: 'txn-1', orderId: 'order-1', orderNumber: 42, method: 'UPI', status: 'PARTIALLY_REFUNDED',
  amountPaise: 10000, refundedAmountPaise: 2500, providerOrderReference: 'order_ext',
  providerPaymentReference: 'pay_ext', createdAt: '2026-01-01T10:00:00Z',
  confirmedAt: '2026-01-01T10:01:00Z', updatedAt: '2026-01-02T10:00:00Z',
};

describe('payment reconciliation', () => {
  it('deducts partial refunds and groups amounts by status and method', () => {
    const rows = buildReconciliationRows([payment, { ...payment, id: 'txn-2', method: 'CASH', status: 'PENDING',
      refundedAmountPaise: 0, providerPaymentReference: null }], []);
    expect(rows[0]).toMatchObject({ netAmountPaise: 7500, missingReference: false, providerState: null });
    expect(rows[1]).toMatchObject({ netAmountPaise: 0, provider: 'CASH', missingReference: false });
    expect(groupReconciliation(rows)).toHaveLength(2);
    expect(groupReconciliation(rows)[0]).toMatchObject({ count: 1, netAmountPaise: 7500 });
  });
  it('reports missing online references and observed status differences', () => {
    const rows = buildReconciliationRows([payment, { ...payment, id: 'txn-2', providerPaymentReference: null }],
      [{ paymentId: 'pay_ext', state: 'FAILED', at: '2026-01-02T10:00:00Z' }]);
    expect(rows[0].disagreement).toBe(true);
    expect(rows[1].missingReference).toBe(true);
  });
  it('uses the latest provider observation and groups pending refunds', () => {
    const observation = observationFromEvent({ payload: { refund: { entity: { payment_id: 'pay_ext', status: 'pending' } } } }, '2026-01-02T10:00:00Z');
    expect(observation?.state).toBe('REFUND_PENDING');
    const rows = buildReconciliationRows([payment], [
      { paymentId: 'pay_ext', state: 'CAPTURED', at: '2026-01-01T10:00:00Z' }, observation!,
    ]);
    expect(rows[0]).toMatchObject({ group: 'REFUND_PENDING', disagreement: false });
  });
  it('filters by method and the displayed status group', () => {
    const rows = buildReconciliationRows([payment, { ...payment, id: 'cash', method: 'CASH' }],
      [{ paymentId: 'pay_ext', state: 'REFUND_PENDING', at: '2026-01-02T10:00:00Z' }]);
    expect(filterReconciliationRows(rows, { method: 'UPI', status: 'REFUND_PENDING' }).map(r => r.id)).toEqual(['txn-1']);
    expect(filterReconciliationRows(rows, { method: 'CASH', status: 'REFUND_PENDING' })).toHaveLength(0);
  });
  it('exports transaction details with quoted CSV fields', () => {
    const csv = buildReconciliationCsv(buildReconciliationRows([{ ...payment, orderId: 'order, "one"' }], []));
    expect(csv).toContain('"order, ""one"""');
    expect(csv).toContain('75.00');
    expect(csv).toContain('Provider payment reference');
  });
});
