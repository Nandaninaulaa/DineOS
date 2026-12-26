'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Card, Input, Modal, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { AvailabilityEditor } from '@/components/staff/AvailabilityEditor';
import { ShiftSwapPanel } from '@/components/staff/ShiftSwapPanel';
import { addDays, localDate, localInput, weekStart, type AvailabilityRule } from '@/services/scheduling/logic';

type Member = { id: string; name: string; role: string };
type Shift = { id: string; member_id: string; shift_role: string; starts_at: string; ends_at: string; status: string; notes: string | null; version: number; series_id: string | null };
type Pref = { member_id: string; rules: AvailabilityRule[]; version: number };
type Schedule = { timezone: string; date: string; members: Member[]; shifts: Shift[]; preferences: Pref[] };
type Form = { memberId: string; localStart: string; localEnd: string; notes: string; weeks: string; shiftId?: string; version?: number };

export function ScheduleWorkspace() {
  const { toast } = useToast();
  const [date, setDate] = useState('');
  const [view, setView] = useState<'day'|'week'>('week');
  const [data, setData] = useState<Schedule | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [availability, setAvailability] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ view });
      if (date) params.set('date', date);
      const res = await fetch('/api/admin/schedule?' + params, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not load schedule.');
      setData(json); setError('');
      if (!date) setDate(json.date);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not load schedule.'); }
  }, [date, view]);
  useEffect(() => { const timer = setTimeout(() => void load(), 0); return () => clearTimeout(timer); }, [load]);
  async function send(body: unknown) {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/schedule', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not save schedule.');
      setForm(null); setAvailability(null); toast({ title: 'Schedule updated', kind: 'success' }); await load();
    } catch (err) { toast({ title: err instanceof Error ? err.message : 'Could not save schedule.', kind: 'error' }); }
    finally { setBusy(false); }
  }
  const start = date && view === 'week' ? weekStart(date) : date;
  const days = start ? Array.from({ length: view === 'week' ? 7 : 1 }, (_, i) => addDays(start, i)) : [];
  function create(day?: string) {
    const d = day || date;
    setForm({ memberId: '', localStart: d + 'T09:00', localEnd: d + 'T17:00', notes: '', weeks: '1' });
  }
  function edit(s: Shift) {
    if (!data) return;
    setForm({ memberId: s.member_id, localStart: localInput(s.starts_at, data.timezone), localEnd: localInput(s.ends_at, data.timezone),
      notes: s.notes || '', weeks: '1', shiftId: s.id, version: s.version });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    if (form.localEnd <= form.localStart) { toast({ title: 'End must follow start.', kind: 'error' }); return; }
    void send({ ...form, action: form.shiftId ? 'EDIT' : 'CREATE', weeks: Number(form.weeks) });
  }
  const memberName = (id: string) => data?.members.find(m => m.id === id)?.name || 'Inactive staff';
  const pref = data?.preferences.find(p => p.member_id === availability);
  return <div className="space-y-5">
    <div className="flex flex-wrap justify-between gap-2">
      <div><h1 className="text-2xl font-semibold">Staff scheduling</h1>
        <p className="text-sm text-neutral-600">Coverage planning · {data?.timezone || 'Loading timezone'}</p></div>
      <Button disabled={!data || !date} onClick={() => create()}>Create shift</Button>
    </div>
    <Card className="flex flex-wrap items-end gap-3 p-4">
      <Button variant="outline" disabled={!date} onClick={() => setDate(addDays(date, view === 'week' ? -7 : -1))}>Previous</Button>
      <Input label="Schedule date" type="date" value={date} onChange={e => setDate(e.target.value)} />
      <Button variant="outline" disabled={!date} onClick={() => setDate(addDays(date, view === 'week' ? 7 : 1))}>Next</Button>
      <Select label="View" value={view} onChange={e => setView(e.target.value as 'day'|'week')}>
        <option value="day">Daily</option><option value="week">Weekly</option>
      </Select>
    </Card>
    {error && <p role="alert">{error} <Button onClick={() => void load()}>Retry</Button></p>}
    {!data && !error && <p>Loading schedule…</p>}
    {data && days.map(day => {
      const shifts = data.shifts.filter(s => s.status !== 'CANCELLED' &&
        localDate(s.starts_at, data.timezone) <= day &&
        localDate(new Date(new Date(s.ends_at).getTime() - 1), data.timezone) >= day);
      return <Card key={day} className="space-y-3 p-4">
        <div className="flex flex-wrap justify-between gap-2">
          <h2 className="font-semibold">{day}</h2>
          <p className="text-sm text-neutral-600">{new Set(shifts.filter(s => s.status === 'PUBLISHED').map(s => s.member_id)).size} published staff · {shifts.filter(s => s.status === 'DRAFT').length} drafts</p>
        </div>
        {shifts.length === 0 && <p className="text-sm">No shifts planned.</p>}
        {shifts.map(s => <div key={s.id} className="space-y-2 rounded border p-3">
          <p className="font-medium">{memberName(s.member_id)} · {s.shift_role} · {s.status}</p>
          <p className="text-sm">{localInput(s.starts_at, data.timezone).replace('T',' ')} – {localInput(s.ends_at, data.timezone).replace('T',' ')}</p>
          {s.notes && <p className="text-sm">{s.notes}</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => edit(s)}>Edit</Button>
            {s.status === 'DRAFT' && <Button size="sm" disabled={busy} onClick={() => void send({ action: 'PUBLISH', memberId: s.member_id, shiftId: s.id, version: s.version })}>Publish</Button>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => {
              if (window.confirm('Cancel this shift?')) void send({ action: 'CANCEL', memberId: s.member_id, shiftId: s.id, version: s.version });
            }}>Cancel</Button>
          </div>
        </div>)}
        <Button size="sm" variant="outline" onClick={() => create(day)}>Add shift</Button>
      </Card>;
    })}
    {data && <Card className="space-y-3 p-4">
      <h2 className="font-semibold">Staff availability</h2>
      {data.members.map(m => <div key={m.id} className="flex items-center justify-between gap-2">
        <span>{m.name} · {m.role}</span><Button size="sm" variant="outline" onClick={() => setAvailability(m.id)}>Edit windows</Button>
      </div>)}
    </Card>}
    <ShiftSwapPanel managerView onChanged={() => void load()} />
    <Modal isOpen={!!form} onClose={() => setForm(null)} title={form?.shiftId ? 'Edit shift' : 'Create shift'}>
      {form && data && <form className="space-y-3" onSubmit={submit}>
        <Select label="Staff member and role" required disabled={!!form.shiftId} value={form.memberId}
          onChange={e => setForm({ ...form, memberId: e.target.value })}>
          <option value="">Select active staff</option>
          {data.members.map(m => <option key={m.id} value={m.id}>{m.name} · {m.role}</option>)}
        </Select>
        {(['localStart','localEnd'] as const).map(key => <Input key={key} type="datetime-local" required label={key === 'localStart' ? 'Start' : 'End'}
          value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })} />)}
        {!form.shiftId && <Input label="Weekly occurrences" type="number" min={1} max={12} required value={form.weeks}
          onChange={e => setForm({ ...form, weeks: e.target.value })} />}
        <Input label="Notes" maxLength={1000} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
        <Button type="submit" loading={busy}>Save shift</Button>
      </form>}
    </Modal>
    <Modal isOpen={!!availability} onClose={() => setAvailability(null)} title={'Availability · ' + (availability ? memberName(availability) : '')}>
      {availability && <AvailabilityEditor key={availability} initial={pref?.rules || []} busy={busy}
        onSave={rules => void send({ action: 'AVAILABILITY', memberId: availability, rules, version: pref?.version || 0 })} />}
    </Modal>
  </div>;
}
