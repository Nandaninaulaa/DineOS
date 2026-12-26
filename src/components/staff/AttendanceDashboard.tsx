'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useToast } from '@/components/ui/Toast';
import { Button, Card, Spinner } from '@/components/ui/primitives';
import { calculateDailyWorkedMinutes, calculateWorkedMinutes, filterAttendanceForMember, restaurantDateKey } from '@/services/attendance/logic';

type BreakInterval = { startedAt: string; endedAt: string | null };
type AttendanceRecord = {
  id: string;
  memberId: string;
  clockInAt: string;
  clockOutAt: string | null;
  breaks: BreakInterval[];
  correctionReason: string | null;
  correctedAt: string | null;
  staffName: string;
  staffRole: string;
  department: string | null;
};

function workedMinutes(record: AttendanceRecord) {
  return calculateWorkedMinutes(record.clockInAt, record.clockOutAt, record.breaks);
}

function durationLabel(minutes: number) {
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function AttendanceDashboard({ canReview, memberId }: { canReview: boolean; memberId: string }) {
  const { toast } = useToast();
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [timezone, setTimezone] = useState('UTC');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [fromDate, setFromDate] = useState(() => {
    const date = new Date();
    date.setDate(date.getDate() - 13);
    return date.toISOString().slice(0, 10);
  });
  const [toDate, setToDate] = useState(() => new Date().toISOString().slice(0, 10));

  const refresh = useCallback(async () => {
    const response = await fetch(`/api/staff/attendance?scope=${canReview ? 'restaurant' : 'self'}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Unable to load attendance.');
    setRecords(body.records || []);
    const restaurantTimezone = body.timezone || 'UTC';
    setTimezone(restaurantTimezone);
    const today = restaurantDateKey(new Date().toISOString(), restaurantTimezone);
    const start = new Date(`${today}T12:00:00.000Z`);
    start.setUTCDate(start.getUTCDate() - 13);
    setToDate(today);
    setFromDate(start.toISOString().slice(0, 10));
  }, [canReview]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      refresh().catch((error) => toast({ title: error.message, kind: 'error' }))
        .finally(() => setLoading(false));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh, toast]);

  // Managers can review every restaurant record on the admin page, but the staff
  // self-service page must only use the authenticated member's records.
  const scopedRecords = canReview ? records : filterAttendanceForMember(records, memberId);
  const ownActive = scopedRecords.find((record) => record.clockOutAt === null);
  const dailyMap = useMemo(() => {
    const grouped = new Map<string, number>();
    scopedRecords.forEach((record) => {
      calculateDailyWorkedMinutes(record.clockInAt, record.clockOutAt, record.breaks, timezone)
        .forEach((minutes, day) => grouped.set(day, (grouped.get(day) || 0) + minutes));
    });
    return grouped;
  }, [scopedRecords, timezone]);
  const daily = Array.from(dailyMap.entries())
    .filter(([day]) => day >= fromDate && day <= toDate)
    .sort(([a], [b]) => b.localeCompare(a));
  const periodMinutes = daily.reduce((sum, [, minutes]) => sum + minutes, 0);
  const visibleRecords = scopedRecords.filter((record) =>
    Array.from(calculateDailyWorkedMinutes(record.clockInAt, record.clockOutAt, record.breaks, timezone).keys())
      .some((day) => day >= fromDate && day <= toDate)
  );

  const submitAction = async (action: 'clock-in' | 'clock-out' | 'break-start' | 'break-end') => {
    setBusy(true);
    try {
      const response = await fetch('/api/staff/attendance', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Attendance action failed.');
      toast({ title: action.replace('-', ' ') + ' recorded', kind: 'success' });
      await refresh();
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Attendance action failed.', kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const correct = async (record: AttendanceRecord) => {
    const reason = window.prompt('Reason for this attendance correction (required):');
    if (!reason || reason.trim().length < 5) return;
    const clockInAt = window.prompt('Correct clock-in timestamp (ISO 8601), or leave unchanged:', record.clockInAt);
    if (clockInAt === null) return;
    const clockOutAt = window.prompt('Correct clock-out timestamp (ISO 8601). Leave blank for an open record:', record.clockOutAt || '');
    if (clockOutAt === null) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/staff/attendance/${record.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, clockInAt, clockOutAt: clockOutAt || null }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Correction failed.');
      toast({ title: 'Attendance corrected and audited', kind: 'success' });
      await refresh();
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Correction failed.', kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="flex justify-center p-12"><Spinner /></div>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Staff attendance</h1>
        <p className="mt-1 text-sm text-slate-500">Recorded working time · displayed in {timezone}</p>
      </div>

      {!canReview && (
        <Card className="space-y-3 p-5">
          <div>
            <h2 className="font-semibold text-slate-900">Your attendance</h2>
            <p className="text-sm text-slate-500">{ownActive ? 'You are currently clocked in.' : 'You are not clocked in.'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {!ownActive ? (
              <Button disabled={busy} onClick={() => submitAction('clock-in')}>Clock in</Button>
            ) : (
              <>
                <Button disabled={busy} onClick={() => submitAction(ownActive.breaks.some((item) => !item.endedAt) ? 'break-end' : 'break-start')}>
                  {ownActive.breaks.some((item) => !item.endedAt) ? 'End break' : 'Start break'}
                </Button>
                <Button disabled={busy || ownActive.breaks.some((item) => !item.endedAt)} onClick={() => submitAction('clock-out')}>Clock out</Button>
              </>
            )}
          </div>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Card className="p-5">
          <p className="text-sm text-slate-500">Recorded time in selected period</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900">{durationLabel(periodMinutes)}</p>
          <p className="mt-1 text-xs text-slate-500">Not a payroll calculation</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm text-slate-500">Attendance records</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900">{visibleRecords.length}</p>
          <p className="mt-1 text-xs text-slate-500">Last 45 days are available</p>
        </Card>
      </div>

      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm text-slate-600">From
            <input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} className="mt-1 block rounded-lg border border-slate-300 px-3 py-2" />
          </label>
          <label className="text-sm text-slate-600">To
            <input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} className="mt-1 block rounded-lg border border-slate-300 px-3 py-2" />
          </label>
        </div>
        <div>
          <h2 className="font-semibold text-slate-900">Daily recorded hours</h2>
          {daily.length ? (
            <div className="mt-2 divide-y divide-slate-100">
              {daily.map(([day, minutes]) => (
                <div key={day} className="flex justify-between py-2 text-sm">
                  <span className="text-slate-600">{day}</span><strong className="text-slate-900">{durationLabel(minutes)}</strong>
                </div>
              ))}
            </div>
          ) : <p className="py-4 text-sm text-slate-500">No attendance records in this date range.</p>}
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-slate-100 p-5"><h2 className="font-semibold text-slate-900">{canReview ? 'Restaurant attendance' : 'Your attendance history'}</h2></div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr><th className="px-4 py-3">Staff</th><th className="px-4 py-3">Clock in</th><th className="px-4 py-3">Clock out</th><th className="px-4 py-3">Breaks</th><th className="px-4 py-3">Worked</th>{canReview && <th className="px-4 py-3">Review</th>}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRecords.map((record) => (
                <tr key={record.id}>
                  <td className="px-4 py-3"><div className="font-medium text-slate-900">{record.staffName}</div><div className="text-xs text-slate-500">{record.staffRole}{record.department ? ` · ${record.department}` : ''}</div></td>
                  <td className="whitespace-nowrap px-4 py-3">{new Intl.DateTimeFormat(undefined, { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(record.clockInAt))}</td>
                  <td className="whitespace-nowrap px-4 py-3">{record.clockOutAt ? new Intl.DateTimeFormat(undefined, { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(record.clockOutAt)) : 'Active'}</td>
                  <td className="px-4 py-3">{record.breaks.length}</td>
                  <td className="whitespace-nowrap px-4 py-3 font-medium">{durationLabel(workedMinutes(record))}</td>
                  {canReview && <td className="px-4 py-3"><button disabled={busy} onClick={() => correct(record)} className="text-indigo-600 hover:underline disabled:opacity-50">Correct</button>{record.correctionReason && <p className="mt-1 max-w-40 text-xs text-slate-500" title={record.correctionReason}>Reason: {record.correctionReason}</p>}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
