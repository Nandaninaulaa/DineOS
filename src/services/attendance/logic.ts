export type AttendanceBreak = { startedAt: string; endedAt: string | null };
export type BreakAction = 'break-start' | 'break-end';

export function updateBreakIntervals(
  current: AttendanceBreak[],
  action: BreakAction,
  timestamp: string
): AttendanceBreak[] {
  const openIndex = current.findIndex((item) => item.endedAt === null);
  if (action === 'break-start') {
    if (openIndex !== -1) throw new Error('A break is already active.');
    return [...current, { startedAt: timestamp, endedAt: null }];
  }
  if (openIndex === -1) throw new Error('There is no active break to end.');
  return current.map((item, index) => index === openIndex ? { ...item, endedAt: timestamp } : item);
}

export function calculateWorkedMinutes(
  clockInAt: string,
  clockOutAt: string | null,
  breaks: AttendanceBreak[],
  asOfMs = Date.now()
): number {
  const start = Date.parse(clockInAt);
  const end = clockOutAt ? Date.parse(clockOutAt) : asOfMs;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  const breakMs = breaks.reduce((total, item) => {
    const breakStart = Date.parse(item.startedAt);
    const breakEnd = item.endedAt ? Date.parse(item.endedAt) : asOfMs;
    if (!Number.isFinite(breakStart) || !Number.isFinite(breakEnd)) return total;
    return total + Math.max(0, Math.min(end, breakEnd) - Math.max(start, breakStart));
  }, 0);
  return Math.max(0, Math.floor((end - start - breakMs) / 60_000));
}
