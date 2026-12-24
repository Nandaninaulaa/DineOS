import { describe, expect, it } from 'vitest';
import { getMenuAvailability, isWithinAvailabilitySchedule, validateAvailabilitySchedule } from '../../src/services/menu/availability';
import { availabilityScheduleSchema } from '../../src/lib/validations/schemas';

const monday = { day: 0 as const, start: '09:00', end: '12:00' };
const at = (iso: string) => new Date(iso);
describe('menu service schedule', () => {
  it('treats null as unrestricted and rejects empty/invalid schedules', () => {
    expect(validateAvailabilitySchedule(null)).toEqual({ valid: true, schedule: null });
    expect(validateAvailabilitySchedule([]).valid).toBe(false);
    expect(validateAvailabilitySchedule([{ day: 7, start: '09:00', end: '12:00' }]).valid).toBe(false);
    expect(validateAvailabilitySchedule([{ day: 0, start: '9:00', end: '12:00' }]).valid).toBe(false);
    expect(validateAvailabilitySchedule([{ day: 0, start: '09:00', end: '09:00' }]).valid).toBe(false);
    expect(availabilityScheduleSchema.safeParse([monday]).success).toBe(true);
    expect(availabilityScheduleSchema.safeParse([]).success).toBe(false);
  });
  it('rejects overlap including overnight and Sunday/Monday rollover', () => {
    expect(validateAvailabilitySchedule([monday, { day: 0, start: '11:00', end: '14:00' }]).valid).toBe(false);
    expect(validateAvailabilitySchedule([
      { day: 6, start: '23:00', end: '02:00' },
      { day: 0, start: '01:00', end: '04:00' },
    ]).valid).toBe(false);
    expect(validateAvailabilitySchedule([
      { day: 0, start: '23:00', end: '02:00' },
      { day: 1, start: '02:00', end: '04:00' },
    ]).valid).toBe(true);
  });
  it('resolves local weekday and half-open window boundaries in Asia/Kolkata', () => {
    expect(isWithinAvailabilitySchedule([monday], 'Asia/Kolkata', at('2026-12-21T03:30:00Z'))).toBe(true);
    expect(isWithinAvailabilitySchedule([monday], 'Asia/Kolkata', at('2026-12-21T06:29:00Z'))).toBe(true);
    expect(isWithinAvailabilitySchedule([monday], 'Asia/Kolkata', at('2026-12-21T06:30:00Z'))).toBe(false);
    expect(isWithinAvailabilitySchedule([monday], 'UTC', at('2026-12-21T06:29:00Z'))).toBe(false);
  });
  it('handles overnight windows across days and week rollover', () => {
    const windows = [{ day: 6 as const, start: '22:00', end: '02:00' }];
    expect(isWithinAvailabilitySchedule(windows, 'UTC', at('2026-12-20T23:59:00Z'))).toBe(true);
    expect(isWithinAvailabilitySchedule(windows, 'UTC', at('2026-12-21T01:59:00Z'))).toBe(true);
    expect(isWithinAvailabilitySchedule(windows, 'UTC', at('2026-12-21T02:00:00Z'))).toBe(false);
  });
  it('evaluates repeated or skipped DST local hours from the actual instant', () => {
    const windows = [{ day: 6 as const, start: '01:00', end: '02:00' }];
    // New York falls back on Sunday Nov 1 2026: both 01:30 instants are valid.
    expect(isWithinAvailabilitySchedule(windows, 'America/New_York', at('2026-11-01T05:30:00Z'))).toBe(true);
    expect(isWithinAvailabilitySchedule(windows, 'America/New_York', at('2026-11-01T06:30:00Z'))).toBe(true);
    const spring = [{ day: 6 as const, start: '02:00', end: '03:00' }];
    expect(isWithinAvailabilitySchedule(spring, 'America/New_York', at('2026-03-08T07:30:00Z'))).toBe(false);
  });
  it('applies archived/manual overrides first and fails closed for invalid timezone', () => {
    const base = { isArchived: false, isAvailable: true, schedule: [monday], timeZone: 'UTC', now: at('2026-12-21T10:00:00Z') };
    expect(getMenuAvailability(base).reason).toBe('AVAILABLE');
    expect(getMenuAvailability({ ...base, isArchived: true }).reason).toBe('ARCHIVED');
    expect(getMenuAvailability({ ...base, isAvailable: false }).reason).toBe('MANUALLY_DISABLED');
    expect(getMenuAvailability({ ...base, now: at('2026-12-21T14:00:00Z') }).reason).toBe('OUTSIDE_SCHEDULE');
    expect(getMenuAvailability({ ...base, timeZone: 'Not/AZone' }).available).toBe(false);
    expect(getMenuAvailability({ ...base, schedule: [] }).reason).toBe('INVALID_SCHEDULE');
  });
});
