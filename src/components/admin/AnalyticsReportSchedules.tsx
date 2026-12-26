'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';

type Recipient = { memberId: string; name: string; email: string; role: string };
type Schedule = {
  id: string; frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'; send_time: string;
  weekday: number | null; month_day: number | null; period_days: number;
  report_types: string[]; is_active: boolean; next_run_at: string;
  recipient: Recipient | null;
};

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function AnalyticsReportSchedules() {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [frequency, setFrequency] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY'>('WEEKLY');
  const [sendTime, setSendTime] = useState('09:00');
  const [weekday, setWeekday] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [periodDays, setPeriodDays] = useState(7);
  const [recipientMemberId, setRecipientMemberId] = useState('');
  const [reportTypes, setReportTypes] = useState<string[]>(['OVERVIEW']);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const response = await fetch('/api/admin/analytics-reports', { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Unable to load report schedules.');
    setSchedules(body.schedules || []);
    setRecipients(body.recipients || []);
    if (!recipientMemberId && body.recipients?.[0]) setRecipientMemberId(body.recipients[0].memberId);
  }, [recipientMemberId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load().catch((e: unknown) => setError(e instanceof Error ? e.message : 'Unable to load schedules.'));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const toggleType = (type: string) => setReportTypes((current) =>
    current.includes(type) ? current.filter((item) => item !== type) : [...current, type]);

  const createSchedule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/admin/analytics-reports', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingId || undefined, frequency, sendTime, weekday: frequency === 'WEEKLY' ? weekday : undefined,
          monthDay: frequency === 'MONTHLY' ? monthDay : undefined,
          periodDays, recipientMemberId, reportTypes,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to save schedule.');
      setEditingId(null);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to save schedule.'); }
    finally { setBusy(false); }
  };

  const act = async (id: string, action: 'PAUSE' | 'RESUME' | 'DELETE') => {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/admin/analytics-reports/actions', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, action }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to update schedule.');
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to update schedule.'); }
    finally { setBusy(false); }
  };

  return <div className="space-y-6">
    <section className="rounded-xl border border-[#e5e5e5] bg-white p-5">
      <h2 className="text-lg font-medium text-[#171717]">{editingId ? 'Edit report schedule' : 'Create a report schedule'}</h2>
      <p className="mt-1 text-sm text-[#737373]">Reports use the restaurant timezone and only verified email addresses from active restaurant staff.</p>
      {recipients.length === 0 ? <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">No eligible recipients with verified email addresses are available.</p> :
      <form onSubmit={createSchedule} className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="grid gap-1 text-sm">Send to
          <select required value={recipientMemberId} onChange={(e) => setRecipientMemberId(e.target.value)} className="rounded-lg border p-2">
            {recipients.map((r) => <option key={r.memberId} value={r.memberId}>{r.name} · {r.email}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">Frequency
          <select value={frequency} onChange={(e) => setFrequency(e.target.value as typeof frequency)} className="rounded-lg border p-2">
            <option value="DAILY">Daily</option><option value="WEEKLY">Weekly</option><option value="MONTHLY">Monthly</option>
          </select>
        </label>
        {frequency === 'WEEKLY' && <label className="grid gap-1 text-sm">Day of week
          <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))} className="rounded-lg border p-2">
            {days.map((day, i) => <option key={day} value={i + 1}>{day}</option>)}
          </select>
        </label>}
        {frequency === 'MONTHLY' && <label className="grid gap-1 text-sm">Day of month
          <select value={monthDay} onChange={(e) => setMonthDay(Number(e.target.value))} className="rounded-lg border p-2">
            {Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
          </select>
        </label>}
        <label className="grid gap-1 text-sm">Local send time
          <input type="time" required value={sendTime} onChange={(e) => setSendTime(e.target.value)} className="rounded-lg border p-2" />
        </label>
        <label className="grid gap-1 text-sm">Report period
          <select value={periodDays} onChange={(e) => setPeriodDays(Number(e.target.value))} className="rounded-lg border p-2">
            <option value={1}>Previous day</option><option value={7}>Previous 7 days</option>
            <option value={30}>Previous 30 days</option><option value={90}>Previous 90 days</option>
          </select>
        </label>
        <fieldset className="md:col-span-2">
          <legend className="mb-2 text-sm font-medium">Include report sections</legend>
          <div className="flex flex-wrap gap-4 text-sm">
            {[
              ['OVERVIEW', 'Overview'], ['REVENUE', 'Revenue'], ['ORDERS', 'Orders'], ['POPULAR_ITEMS', 'Popular items'],
            ].map(([value, label]) => <label key={value} className="flex items-center gap-2">
              <input type="checkbox" checked={reportTypes.includes(value)} onChange={() => toggleType(value)} />{label}
            </label>)}
          </div>
        </fieldset>
        <div className="md:col-span-2">
          <button disabled={busy || !recipientMemberId || reportTypes.length === 0} className="rounded-lg bg-[#171717] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
            {busy ? 'Saving…' : editingId ? 'Save changes' : 'Create schedule'}
          </button>
        </div>
      </form>}
    </section>
    <section className="space-y-3">
      <h2 className="text-lg font-medium">Your scheduled reports</h2>
      {schedules.length === 0 ? <p className="rounded-xl border border-dashed p-6 text-sm text-[#737373]">No recurring reports configured yet.</p> :
        schedules.map((schedule) => <article key={schedule.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5e5e5] bg-white p-4">
          <div>
            <p className="font-medium">{schedule.frequency.charAt(0) + schedule.frequency.slice(1).toLowerCase()} · {schedule.send_time.slice(0, 5)} · {schedule.period_days} day report</p>
            <p className="mt-1 text-sm text-[#737373]">{schedule.recipient?.name || 'Recipient unavailable'} · {schedule.recipient?.email || 'Email not verified'}</p>
            <p className="text-xs text-[#737373]">Next run: {new Date(schedule.next_run_at).toLocaleString()} · {schedule.is_active ? 'Active' : 'Paused'}</p>
          </div>
          <div className="flex gap-2">
            <button disabled={busy} onClick={() => { setEditingId(schedule.id); setFrequency(schedule.frequency); setSendTime(schedule.send_time.slice(0, 5)); setWeekday(schedule.weekday || 1); setMonthDay(schedule.month_day || 1); setPeriodDays(schedule.period_days); setReportTypes(schedule.report_types); setRecipientMemberId(schedule.recipient?.memberId || ''); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className="rounded-lg border px-3 py-2 text-sm">Edit</button>
            <button disabled={busy} onClick={() => void act(schedule.id, schedule.is_active ? 'PAUSE' : 'RESUME')} className="rounded-lg border px-3 py-2 text-sm">{schedule.is_active ? 'Pause' : 'Resume'}</button>
            <button disabled={busy} onClick={() => { if (window.confirm('Delete this report schedule?')) void act(schedule.id, 'DELETE'); }} className="rounded-lg border border-red-200 px-3 py-2 text-sm text-red-700">Delete</button>
          </div>
        </article>)}
    </section>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </div>;
}
