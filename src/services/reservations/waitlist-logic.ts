/**
 * Advisory kitchen/floor guidance only. It neither reserves tables nor invokes
 * the authoritative SEAT transaction.
 */
export interface WaitingParty {
  id: string;
  startsAt: string;
  createdAt: string;
  partySize: number;
}

export interface SeatingDurationSample {
  tableId: string;
  durationMinutes: number;
}

export interface SeatingTable {
  id: string;
  capacity: number;
  isActive: boolean;
}

export type WaitEstimate =
  | { status: 'ESTIMATED'; minMinutes: number; maxMinutes: number; sampleSize: number }
  | { status: 'INSUFFICIENT_HISTORY' | 'NO_COMPATIBLE_TABLE'; sampleSize: number };

export const MIN_RELIABLE_SAMPLES = 8;
const MAX_PLAUSIBLE_SEATING_MINUTES = 240;
const MIN_PLAUSIBLE_SEATING_MINUTES = 15;

export function sortWaitlist<T extends WaitingParty>(items: readonly T[]): T[] {
  return [...items].sort((a, b) =>
    new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
    || new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    || a.id.localeCompare(b.id)
  );
}

function percentile(sorted: number[], p: number): number {
  const at = (sorted.length - 1) * p;
  const left = Math.floor(at);
  const weight = at - left;
  return sorted[left] + (sorted[Math.ceil(at)] - sorted[left]) * weight;
}

/**
 * Capacity-aware, conservative seat turnover estimate. History samples come
 * solely from closed, completed dining sessions in this restaurant, within the
 * recent lookback window. Active sessions have no known end time.
 *
 * A free compatible table only affects the lower bound. It is never booked
 * on behalf of the waiting party. Queue-wide position includes larger parties,
 * so estimates are approximate rather than an allocation promise.
 */
export function estimateWaitRange(input: {
  position: number;
  partySize: number;
  tables: readonly SeatingTable[];
  occupiedTableIds: ReadonlySet<string>;
  historicalSessions: readonly SeatingDurationSample[];
}): WaitEstimate {
  const suitable = input.tables.filter(t => t.isActive && t.capacity >= input.partySize);
  if (!suitable.length) return { status: 'NO_COMPATIBLE_TABLE', sampleSize: 0 };
  const suitableIds = new Set(suitable.map(t => t.id));
  const durations = input.historicalSessions
    .filter(s => suitableIds.has(s.tableId) && Number.isFinite(s.durationMinutes)
      && s.durationMinutes >= MIN_PLAUSIBLE_SEATING_MINUTES
      && s.durationMinutes <= MAX_PLAUSIBLE_SEATING_MINUTES)
    .map(s => s.durationMinutes).sort((a, b) => a - b);
  if (durations.length < MIN_RELIABLE_SAMPLES) {
    return { status: 'INSUFFICIENT_HISTORY', sampleSize: durations.length };
  }
  const free = suitable.filter(t => !input.occupiedTableIds.has(t.id)).length;
  // Front parties may be seated now if there is a free table, but this is
  // not guaranteed because of future reservations and staff decisions.
  const lowerCycles = Math.ceil(Math.max(0, input.position - free) / suitable.length);
  const upperCycles = Math.max(1, Math.ceil(input.position / suitable.length));
  const minMinutes = Math.floor(Math.max(0, lowerCycles * percentile(durations, 0.25)) / 5) * 5;
  const maxMinutes = Math.ceil(Math.max(minMinutes + 10, upperCycles * percentile(durations, 0.75)) / 5) * 5;
  return { status: 'ESTIMATED', minMinutes, maxMinutes, sampleSize: durations.length };
}

export function waitingMinutes(start: string, nowMs: number): number {
  const startMs = new Date(start).getTime();
  return Number.isFinite(startMs) ? Math.max(0, Math.floor((nowMs - startMs) / 60000)) : 0;
}
