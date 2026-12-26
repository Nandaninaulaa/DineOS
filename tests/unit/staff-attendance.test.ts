import { describe, expect, it } from 'vitest';
import { calculateWorkedMinutes, updateBreakIntervals, canAccessAttendance, canClockOut, canReviewAttendance, validateCorrectionTimes, restaurantDateKey, calculateDailyWorkedMinutes, filterAttendanceForMember } from '../../src/services/attendance/logic';

describe('staff attendance rules', () => {
  it('rejects duplicate active breaks and ending a missing break', () => {
    expect(() => updateBreakIntervals([], 'break-end', '2026-12-24T10:00:00.000Z'))
      .toThrow('There is no active break to end.');
    const open = updateBreakIntervals([], 'break-start', '2026-12-24T10:00:00.000Z');
    expect(() => updateBreakIntervals(open, 'break-start', '2026-12-24T10:05:00.000Z'))
      .toThrow('A break is already active.');
  });

  it('closes the most recent open break without changing earlier intervals', () => {
    const first = { startedAt: '2026-12-24T09:00:00.000Z', endedAt: '2026-12-24T09:10:00.000Z' };
    const open = updateBreakIntervals([first], 'break-start', '2026-12-24T10:00:00.000Z');
    expect(updateBreakIntervals(open, 'break-end', '2026-12-24T10:15:00.000Z')).toEqual([
      first,
      { startedAt: '2026-12-24T10:00:00.000Z', endedAt: '2026-12-24T10:15:00.000Z' },
    ]);
  });

  it('subtracts completed and ongoing breaks from elapsed time', () => {
    const minutes = calculateWorkedMinutes(
      '2026-12-24T09:00:00.000Z',
      '2026-12-24T12:00:00.000Z',
      [
        { startedAt: '2026-12-24T09:30:00.000Z', endedAt: '2026-12-24T09:45:00.000Z' },
        { startedAt: '2026-12-24T11:00:00.000Z', endedAt: null },
      ],
      Date.parse('2026-12-24T12:00:00.000Z')
    );
    expect(minutes).toBe(105);
  });

  it('uses UTC instants and safely handles invalid or reversed intervals', () => {
    expect(calculateWorkedMinutes('invalid', null, [], Date.parse('2026-12-24T12:00:00.000Z'))).toBe(0);
    expect(calculateWorkedMinutes(
      '2026-12-24T12:00:00.000Z',
      '2026-12-24T11:00:00.000Z',
      [],
    )).toBe(0);
  });
});

describe('attendance permissions, corrections and timezone boundaries', () => {
  const record = { restaurant_id: 'restaurant-a', member_id: 'member-a' };

  it('limits staff to their own tenant record while managers can review their restaurant', () => {
    expect(canAccessAttendance('WAITER', 'restaurant-a', 'member-a', record)).toBe(true);
    expect(canAccessAttendance('WAITER', 'restaurant-a', 'member-b', record)).toBe(false);
    expect(canAccessAttendance('MANAGER', 'restaurant-a', 'member-b', record)).toBe(true);
    expect(canAccessAttendance('OWNER', 'restaurant-b', 'member-a', record)).toBe(false);
    expect(canReviewAttendance('KITCHEN')).toBe(false);
  });

  it('blocks clock-out while a break remains open', () => {
    expect(canClockOut([{ startedAt: '2026-12-24T10:00:00Z', endedAt: null }])).toBe(false);
    expect(canClockOut([{ startedAt: '2026-12-24T10:00:00Z', endedAt: '2026-12-24T10:15:00Z' }])).toBe(true);
  });

  it('validates correction timestamps and prevents negative work intervals', () => {
    expect(validateCorrectionTimes('2026-12-24T09:00:00Z', '2026-12-24T17:00:00Z')).toBe(true);
    expect(validateCorrectionTimes('2026-12-24T17:00:00Z', '2026-12-24T09:00:00Z')).toBe(false);
    expect(validateCorrectionTimes('invalid', null)).toBe(false);
  });

  it('groups timestamps by the configured restaurant timezone across UTC midnight', () => {
    expect(restaurantDateKey('2026-12-24T20:00:00.000Z', 'Asia/Kolkata')).toBe('2026-12-25');
    expect(restaurantDateKey('2026-12-24T20:00:00.000Z', 'America/Los_Angeles')).toBe('2026-12-24');
  });
});

it('splits an overnight shift at the restaurant-local midnight boundary', () => {
  const daily = calculateDailyWorkedMinutes(
    '2026-12-24T18:00:00.000Z',
    '2026-12-24T19:00:00.000Z',
    [],
    'Asia/Kolkata'
  );
  expect(daily.get('2026-12-24')).toBe(30);
  expect(daily.get('2026-12-25')).toBe(30);
});


describe('attendance self-service record scope', () => {
  it('shows a manager only their own records on self-service while another staff member is clocked in', () => {
    const managerRecord = { id: 'manager-shift', memberId: 'manager-member', clockOutAt: '2026-12-26T12:00:00.000Z' };
    const staffActiveRecord = { id: 'staff-shift', memberId: 'staff-member', clockOutAt: null };
    const restaurantRecords = [staffActiveRecord, managerRecord];

    const selfServiceRecords = filterAttendanceForMember(restaurantRecords, 'manager-member');
    expect(selfServiceRecords).toEqual([managerRecord]);
    expect(selfServiceRecords.find((record) => record.clockOutAt === null)).toBeUndefined();
    // The admin review route continues to receive the unfiltered restaurant list.
    expect(restaurantRecords).toHaveLength(2);
    expect(restaurantRecords.find((record) => record.clockOutAt === null)).toBe(staffActiveRecord);
  });
});
