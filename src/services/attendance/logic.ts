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

export function filterAttendanceForMember<T extends { memberId: string }>(records: T[], memberId: string): T[] {
  return records.filter((record) => record.memberId === memberId);
}

export function canReviewAttendance(role: string): boolean {
  return role === 'OWNER' || role === 'MANAGER';
}

export function canAccessAttendance(
  role: string,
  actorRestaurantId: string,
  actorMemberId: string,
  record: { restaurant_id: string; member_id: string }
): boolean {
  if (record.restaurant_id !== actorRestaurantId) return false;
  return canReviewAttendance(role) || record.member_id === actorMemberId;
}

export function canClockOut(breaks: AttendanceBreak[]): boolean {
  return !breaks.some((item) => item.endedAt === null);
}

export function validateCorrectionTimes(clockInAt: string, clockOutAt: string | null): boolean {
  const start = Date.parse(clockInAt);
  const end = clockOutAt === null ? null : Date.parse(clockOutAt);
  return Number.isFinite(start) && (end === null || (Number.isFinite(end) && end >= start));
}

export function restaurantDateKey(value: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((item) => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function utcAtLocalMidnight(dayKey: string, timezone: string): number {
  const target = Date.parse(`${dayKey}T00:00:00.000Z`);
  let guess = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(guess));
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
    const wallTime = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    guess = target - (wallTime - guess);
  }
  return guess;
}

function nextDateKey(dayKey: string): string {
  const date = new Date(`${dayKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function calculateDailyWorkedMinutes(
  clockInAt: string,
  clockOutAt: string | null,
  breaks: AttendanceBreak[],
  timezone: string,
  asOfMs = Date.now()
): Map<string, number> {
  const start = Date.parse(clockInAt);
  const end = clockOutAt ? Date.parse(clockOutAt) : asOfMs;
  const result = new Map<string, number>();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return result;

  let cursor = start;
  while (cursor < end) {
    const dayKey = restaurantDateKey(new Date(cursor).toISOString(), timezone);
    const nextMidnight = utcAtLocalMidnight(nextDateKey(dayKey), timezone);
    const segmentEnd = Math.min(end, nextMidnight > cursor ? nextMidnight : cursor + 60_000);
    let breakMs = 0;
    for (const item of breaks) {
      const breakStart = Date.parse(item.startedAt);
      const breakEnd = item.endedAt ? Date.parse(item.endedAt) : asOfMs;
      if (Number.isFinite(breakStart) && Number.isFinite(breakEnd)) {
        breakMs += Math.max(0, Math.min(segmentEnd, breakEnd) - Math.max(cursor, breakStart));
      }
    }
    result.set(dayKey, (result.get(dayKey) || 0) + Math.max(0, segmentEnd - cursor - breakMs));
    cursor = segmentEnd;
  }

  for (const [dayKey, milliseconds] of result) {
    result.set(dayKey, Math.floor(milliseconds / 60_000));
  }
  return result;
}
