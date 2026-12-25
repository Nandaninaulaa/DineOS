import { describe, expect, it } from 'vitest';
import { estimateOrderPreparation, estimatedPrepMinutes, shouldApplyOrderUpdate, MAX_ESTIMATE_AGE_MS } from '../../src/services/orders/preparation-estimate';
import type { OrderStatus } from '../../src/services/orders/logic';

const origin = Date.parse('2026-12-23T23:50:00.000Z');
const ts = (m: number) => new Date(origin + m * 60_000).toISOString();
function sample(
  status: OrderStatus = 'ACCEPTED',
  nowMinutes = 5,
  extra: Partial<Parameters<typeof estimateOrderPreparation>[0]> = {}
) {
  return estimateOrderPreparation({
    status,
    createdAt: ts(0),
    updatedAt: ts(2),
    history: [{ newStatus: 'ACCEPTED', changedAt: ts(2) }],
    itemPrepMinutes: [10, 20],
    asOfMs: origin + nowMinutes * 60_000,
    ...extra,
  });
}

describe('customer preparation estimates', () => {
  it('selects the slowest dish and uses 15-minute fallback for absent/invalid settings', () => {
    expect(estimatedPrepMinutes([8, 25, 15])).toBe(25);
    expect(estimatedPrepMinutes([])).toBe(15);
    expect(estimatedPrepMinutes([null, 0])).toBe(15);
    expect(estimatedPrepMinutes([300, 12])).toBe(15);
    expect(estimatedPrepMinutes([NaN, 3])).toBe(15);
    expect(estimatedPrepMinutes([240])).toBe(240);
  });
  it('estimates accepted/placed orders without promising a precise ready time', () => {
    expect(sample()).toMatchObject({
      kind: 'waiting', estimatedPrepMinutes: 20, remainingMinutes: 15,
      estimatedReadyAt: ts(20), isEstimate: true, isStale: false,
    });
    expect(sample('PLACED', 4, { history: [], updatedAt: ts(0) })).toMatchObject({
      kind: 'waiting', remainingMinutes: 16,
    });
  });
  it('starts prep countdown from the most recent confirmed PREPARING event', () => {
    expect(sample('PREPARING', 12, {
      updatedAt: ts(10),
      history: [{ newStatus: 'ACCEPTED', changedAt: ts(2) }, { newStatus: 'PREPARING', changedAt: ts(10) }],
    })).toMatchObject({ kind: 'preparing', remainingMinutes: 18, estimatedReadyAt: ts(30) });
    expect(sample('PREPARING', 12, { updatedAt: ts(10) })).toMatchObject({
      kind: 'unavailable', remainingMinutes: null,
    });
  });
  it('does not show countdowns for cancelled, served, ready, completed or overdue orders', () => {
    for (const [status,kind] of [
      ['CANCELLED','cancelled'],['READY','ready'],['SERVED','served'],['COMPLETED','complete']
    ] as const) {
      const e = sample(status, 30);
      expect(e.kind).toBe(kind);
      expect(e.remainingMinutes).toBeNull();
      expect(e.estimatedReadyAt).toBeNull();
    }
    const late = sample('ACCEPTED', 30);
    expect(late).toMatchObject({ kind: 'delayed', remainingMinutes: null, estimatedReadyAt: null });
  });
  it('treats stale, contradictory, future or invalid timestamps as unavailable', () => {
    expect(sample('ACCEPTED', 5, { observedAt: ts(0), asOfMs: origin + MAX_ESTIMATE_AGE_MS + 1 }))
      .toMatchObject({ kind: 'unavailable', isStale: true });
    expect(sample('ACCEPTED', 5, { createdAt: 'invalid' }).kind).toBe('unavailable');
    expect(sample('ACCEPTED', 5, { updatedAt: ts(-10) }).kind).toBe('unavailable');
    expect(sample('ACCEPTED', 5, { createdAt: ts(120) }).kind).toBe('unavailable');
    expect(sample('PREPARING', 5, {
      history: [{ newStatus: 'CANCELLED', changedAt: ts(2) }],
    }).kind).toBe('unavailable');
  });
  it('uses UTC instants across midnight rather than local calendar arithmetic', () => {
    const result = sample('PREPARING', 14, {
      updatedAt: ts(9),
      history: [{ newStatus: 'PREPARING', changedAt: ts(9) }],
      itemPrepMinutes: [30],
    });
    expect(result.estimatedReadyAt).toBe(ts(39));
    expect(result.remainingMinutes).toBe(25);
  });
  it('ignores out-of-order refreshes and ambiguous contradictory equal timestamps', () => {
    const current = { id: 'order-A', updatedAt: ts(15), status: 'PREPARING' as const };
    expect(shouldApplyOrderUpdate(current, { ...current, updatedAt: ts(14), status: 'ACCEPTED' })).toBe(false);
    expect(shouldApplyOrderUpdate(current, { ...current, status: 'READY' })).toBe(false);
    expect(shouldApplyOrderUpdate(current, { ...current, updatedAt: 'invalid' })).toBe(false);
    expect(shouldApplyOrderUpdate(current, { ...current, updatedAt: ts(20), status: 'READY' })).toBe(true);
    expect(shouldApplyOrderUpdate(current, current)).toBe(true);
    expect(shouldApplyOrderUpdate(null, current)).toBe(true);
  });
});
