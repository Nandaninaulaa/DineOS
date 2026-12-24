import type { OrderStatus } from '@/services/orders/logic';

/** Customer-visible estimates only. These are not guarantees or kitchen scheduling data. */
export const FALLBACK_PREP_MINUTES = 15;
export const MAX_PREP_MINUTES = 240;
export const MAX_ESTIMATE_AGE_MS = 2 * 60 * 1000;

export interface PreparationEstimate {
  kind: 'preparing' | 'waiting' | 'delayed' | 'ready' | 'served' | 'cancelled' | 'complete' | 'unavailable';
  estimatedPrepMinutes: number | null;
  estimatedReadyAt: string | null;
  remainingMinutes: number | null;
  isEstimate: true;
  isStale: boolean;
}

export interface PreparationEstimateInput {
  status: OrderStatus;
  createdAt: string;
  updatedAt: string;
  /** Old status history entries must never silently override the current status. */
  history: Array<{ newStatus: OrderStatus; changedAt: string }>;
  itemPrepMinutes: Array<number | null | undefined>;
  /** Server timestamp or date supplied by caller. */
  asOfMs: number;
  /** When an API response was generated; null for server calculations. */
  observedAt?: string | null;
}

/** Invalid and missing dish configurations use a bounded 15-minute fallback. */
export function estimatedPrepMinutes(items: ReadonlyArray<number | null | undefined>): number {
  if (items.length === 0) return FALLBACK_PREP_MINUTES;
  return Math.max(...items.map((minutes) =>
    typeof minutes === 'number' && Number.isInteger(minutes) &&
    minutes > 0 && minutes <= MAX_PREP_MINUTES ? minutes : FALLBACK_PREP_MINUTES
  ));
}

export function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Timestamps are ISO instants rather than local clock strings: comparisons
 * remain correct across midnight, DST and restaurant timezone changes.
 */
export function estimateOrderPreparation(input: PreparationEstimateInput): PreparationEstimate {
  const { status, asOfMs } = input;
  const prep = estimatedPrepMinutes(input.itemPrepMinutes);
  const created = parseTime(input.createdAt);
  const updated = parseTime(input.updatedAt);
  const observed = input.observedAt ? parseTime(input.observedAt) : null;
  const isStale = Boolean(
    observed !== null && Number.isFinite(asOfMs) &&
    (asOfMs < observed || asOfMs - observed > MAX_ESTIMATE_AGE_MS)
  );
  const base = (kind: PreparationEstimate['kind']): PreparationEstimate => ({
    kind, estimatedPrepMinutes: prep, estimatedReadyAt: null, remainingMinutes: null,
    isEstimate: true, isStale,
  });
  if (status === 'CANCELLED') return base('cancelled');
  if (status === 'COMPLETED') return base('complete');
  if (status === 'SERVED') return base('served');
  if (status === 'READY') return base('ready');
  if (!Number.isFinite(asOfMs) || created === null || updated === null ||
      created > asOfMs + 60_000 || updated > asOfMs + 60_000 || updated < created ||
      isStale) return base('unavailable');

  // Only the latest matching PREPARING transition is a trustworthy start;
  // an old or conflicting event cannot be treated as current progress.
  const validEvents = input.history
    .map((h) => ({ status: h.newStatus, at: parseTime(h.changedAt) }))
    .filter((h): h is { status: OrderStatus; at: number } =>
      h.at !== null && h.at >= created && h.at <= updated + 60_000)
    .sort((a, b) => a.at - b.at);
  const last = validEvents[validEvents.length - 1];

  if (last && last.status !== status) return base('unavailable');
  let start = created;
  if (status === 'PREPARING') {
    const event = validEvents.filter((h) => h.status === 'PREPARING').at(-1);
    if (!event) return base('unavailable');
    start = event.at;
  }
  // ACCEPTED / PLACED have no confirmed kitchen start; estimate from order age.
  // A manual PREPARING transition updates the start instead of reusing placedAt.
  const etaMs = start + prep * 60_000;
  const left = Math.ceil((etaMs - asOfMs) / 60_000);
  if (left <= 0) return base('delayed');

  return {
    kind: status === 'PREPARING' ? 'preparing' : 'waiting',
    estimatedPrepMinutes: prep,
    estimatedReadyAt: new Date(etaMs).toISOString(),
    remainingMinutes: left,
    isEstimate: true,
    isStale: false,
  };
}

/** Ignore out-of-order API refreshes without erasing a confirmed newer status. */
export function shouldApplyOrderUpdate(
  current: { id: string; updatedAt: string; status: OrderStatus } | null,
  incoming: { id: string; updatedAt: string; status: OrderStatus }
): boolean {
  if (!current || current.id !== incoming.id) return true;
  const oldMs = parseTime(current.updatedAt);
  const newMs = parseTime(incoming.updatedAt);
  if (newMs === null) return false;
  if (oldMs === null) return true;
  if (newMs < oldMs) return false;
  // Equal-timestamp contradictory refreshes cannot overwrite the current status.
  return newMs !== oldMs || current.status === incoming.status;
}
