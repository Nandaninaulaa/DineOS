/** Weekly windows use restaurant-local wall clock times. Monday=0 through Sunday=6.
 * End minute is exclusive; overnight windows carry into the next day.
 */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export interface AvailabilityWindow {
  day: Weekday;
  start: string; // HH:mm
  end: string; // HH:mm
}
export type AvailabilitySchedule = AvailabilityWindow[] | null;
export type MenuAvailabilityReason = 'AVAILABLE' | 'ARCHIVED' | 'MANUALLY_DISABLED' | 'OUTSIDE_SCHEDULE' | 'INVALID_SCHEDULE';

export function timeToMinutes(value: string): number | null {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

/** Validate the whole recurring week, including carry-over and Sunday-to-Monday overlaps. */
export function validateAvailabilitySchedule(value: unknown):
  { valid: true; schedule: AvailabilitySchedule } | { valid: false; error: string } {
  if (value === null) return { valid: true, schedule: null };
  if (!Array.isArray(value) || value.length === 0 || value.length > 56) {
    return { valid: false, error: 'Select one or more weekly windows, or disable scheduling.' };
  }
  const segments: Array<{ start: number; end: number }> = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { valid: false, error: 'Invalid weekly window.' };
    const row = entry as Record<string, unknown>;
    if (!Number.isInteger(row.day) || Number(row.day) < 0 || Number(row.day) > 6 ||
        typeof row.start !== 'string' || typeof row.end !== 'string') {
      return { valid: false, error: 'A weekly window needs a valid weekday and times.' };
    }
    const start = timeToMinutes(row.start), end = timeToMinutes(row.end);
    if (start === null || end === null || start === end ||
        Object.keys(row).some((key) => !['day', 'start', 'end'].includes(key))) {
      return { valid: false, error: 'Times must be HH:mm and start and end must differ.' };
    }
    const startMinute = Number(row.day) * 1440 + start;
    const endMinute = Number(row.day) * 1440 + end + (end < start ? 1440 : 0);
    // Expand to previous and next week so overlap across Sunday is detected.
    for (const offset of [-10080, 0, 10080]) {
      segments.push({ start: startMinute + offset, end: endMinute + offset });
    }
  }
  segments.sort((a, b) => a.start - b.start);
  for (let i = 1; i < segments.length; i++) {
    if (segments[i].start < segments[i - 1].end)
      return { valid: false, error: 'Weekly windows may not overlap, including overnight carry-over.' };
  }
  return { valid: true, schedule: value as AvailabilityWindow[] };
}

function localWeekdayAndMinute(date: Date, timeZone: string): { weekday: Weekday; minute: number } | null {
  if (!Number.isFinite(date.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value;
    const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday') ?? '');
    const hour = Number(get('hour')), minute = Number(get('minute'));
    if (day < 0 || !Number.isInteger(hour) || !Number.isInteger(minute)) return null;
    return { weekday: day as Weekday, minute: hour * 60 + minute };
  } catch { return null; }
}

export function isWithinAvailabilitySchedule(
  schedule: AvailabilitySchedule | unknown,
  timeZone: string,
  now: Date = new Date()
): boolean {
  if (schedule === null) return true;
  const parsed = validateAvailabilitySchedule(schedule);
  if (!parsed.valid || !parsed.schedule) return false;
  const local = localWeekdayAndMinute(now, timeZone);
  if (!local) return false; // fail closed for unknown IANA zone or invalid clock
  return parsed.schedule.some((window) => {
    const start = timeToMinutes(window.start)!;
    const end = timeToMinutes(window.end)!;
    const previousDay = ((window.day + 1) % 7) as Weekday;
    if (end > start) return window.day === local.weekday &&
      local.minute >= start && local.minute < end;
    return (window.day === local.weekday && local.minute >= start) ||
      (previousDay === local.weekday && local.minute < end);
  });
}

export function getMenuAvailability(input: {
  isArchived: boolean;
  isAvailable: boolean;
  schedule: unknown;
  timeZone: string;
  now?: Date;
}): { available: boolean; reason: MenuAvailabilityReason } {
  if (input.isArchived) return { available: false, reason: 'ARCHIVED' };
  if (!input.isAvailable) return { available: false, reason: 'MANUALLY_DISABLED' };
  const parsed = validateAvailabilitySchedule(input.schedule);
  if (!parsed.valid) return { available: false, reason: 'INVALID_SCHEDULE' };
  if (!isWithinAvailabilitySchedule(parsed.schedule, input.timeZone, input.now))
    return { available: false, reason: 'OUTSIDE_SCHEDULE' };
  return { available: true, reason: 'AVAILABLE' };
}
