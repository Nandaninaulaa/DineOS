import { describe, expect, it } from 'vitest';
import { calculateWorkedMinutes, updateBreakIntervals } from '../../src/services/attendance/logic';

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
    expect(minutes).toBe(150);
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
