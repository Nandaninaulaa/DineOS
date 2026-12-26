export type StationStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'READY' | 'CANCELLED';

export function stationRollup(statuses: readonly StationStatus[]): StationStatus {
  const live = statuses.filter((status) => status !== 'CANCELLED');
  if (!live.length) return 'CANCELLED';
  if (live.every((status) => status === 'READY')) return 'READY';
  if (live.some((status) => status === 'PREPARING' || status === 'READY')) return 'PREPARING';
  if (live.some((status) => status === 'ACCEPTED')) return 'ACCEPTED';
  return 'PLACED';
}

export function canAdvanceStationTicket(current: StationStatus, next: StationStatus): boolean {
  return (current === 'PLACED' && next === 'ACCEPTED') ||
    (current === 'ACCEPTED' && next === 'PREPARING') ||
    (current === 'PREPARING' && next === 'READY');
}

/** Station configuration is a snapshot: changing the menu never rewrites placed tickets. */
export function routedStationIds(
  activeStations: readonly { id: string; displayOrder: number; isDefault?: boolean }[],
  mappedIds: readonly string[]
): string[] {
  const ordered = [...activeStations].sort((a, b) =>
    Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)) ||
    a.displayOrder - b.displayOrder || a.id.localeCompare(b.id)
  );
  const active = new Set(ordered.map((station) => station.id));
  const mapped = Array.from(new Set(mappedIds.filter((id) => active.has(id))));
  return mapped.length ? mapped : ordered.length ? [ordered[0].id] : [];
}
