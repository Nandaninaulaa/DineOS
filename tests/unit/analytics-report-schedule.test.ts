import { describe, expect, it } from 'vitest';
import { nextRunAfter, scheduleSchema } from '@/services/analytics-reports';

describe('recurring analytics report schedule validation', () => {
  const base = {
    frequency: 'WEEKLY',
    sendTime: '09:30',
    weekday: 1,
    periodDays: 7,
    reportTypes: ['OVERVIEW'],
    recipientMemberId: 'a8f25d0a-6c86-4b25-a9e8-19f6b6a1c7a1',
  };

  it('accepts a valid weekly schedule', () => {
    expect(scheduleSchema.safeParse(base).success).toBe(true);
  });

  it('requires a weekday or month day for the selected recurrence', () => {
    expect(scheduleSchema.safeParse({ ...base, weekday: undefined }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, frequency: 'MONTHLY', weekday: undefined }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, frequency: 'DAILY', weekday: undefined }).success).toBe(true);
  });

  it('rejects arbitrary report sections and unsupported periods', () => {
    expect(scheduleSchema.safeParse({ ...base, reportTypes: ['CUSTOM_SQL'] }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, periodDays: 14 }).success).toBe(false);
  });
});

describe('nextRunAfter', () => {
  it('calculates daily sends in the restaurant timezone', () => {
    const next = nextRunAfter(new Date('2026-12-26T00:00:00.000Z'), {
      frequency: 'DAILY', send_time: '09:00:00', weekday: null, month_day: null, timezone: 'Asia/Kolkata',
    });
    expect(next.toISOString()).toBe('2026-12-26T03:30:00.000Z');
  });

  it('selects the next requested weekday using local calendar days', () => {
    const next = nextRunAfter(new Date('2026-12-26T00:00:00.000Z'), {
      frequency: 'WEEKLY', send_time: '09:00:00', weekday: 1, month_day: null, timezone: 'Asia/Kolkata',
    });
    expect(next.toISOString()).toBe('2026-12-28T03:30:00.000Z');
  });

  it('keeps a monthly schedule in the current month when its day is still ahead', () => {
    const next = nextRunAfter(new Date('2026-12-10T02:30:00.000Z'), {
      frequency: 'MONTHLY', send_time: '09:00:00', weekday: null, month_day: 15, timezone: 'Asia/Kolkata',
    });
    expect(next.toISOString()).toBe('2026-12-15T03:30:00.000Z');
  });

  it('moves a monthly schedule to the next month after its send time has passed', () => {
    const next = nextRunAfter(new Date('2026-12-15T04:00:00.000Z'), {
      frequency: 'MONTHLY', send_time: '09:00:00', weekday: null, month_day: 15, timezone: 'Asia/Kolkata',
    });
    expect(next.toISOString()).toBe('2027-01-15T03:30:00.000Z');
  });

  it('moves monthly schedules to the next month when the configured day has passed', () => {
    const next = nextRunAfter(new Date('2026-12-26T00:00:00.000Z'), {
      frequency: 'MONTHLY', send_time: '09:00:00', weekday: null, month_day: 15, timezone: 'Asia/Kolkata',
    });
    expect(next.toISOString()).toBe('2027-01-15T03:30:00.000Z');
  });

  it('moves a nonexistent spring-forward wall time to the first valid local minute', () => {
    const next = nextRunAfter(new Date('2026-03-07T08:00:00.000Z'), {
      frequency: 'DAILY', send_time: '02:30:00', weekday: null, month_day: null, timezone: 'America/New_York',
    });
    expect(next.toISOString()).toBe('2026-03-08T07:00:00.000Z');
  });

  it('uses the correct UTC offset after a daylight-saving transition', () => {
    const next = nextRunAfter(new Date('2026-03-07T16:00:00.000Z'), {
      frequency: 'DAILY', send_time: '09:00:00', weekday: null, month_day: null, timezone: 'America/New_York',
    });
    expect(next.toISOString()).toBe('2026-03-08T13:00:00.000Z');
  });
});
