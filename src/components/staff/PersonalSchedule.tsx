'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Input } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { addDays, localInput, weekStart, type AvailabilityRule } from '@/services/scheduling/logic';
import { AvailabilityEditor } from './AvailabilityEditor';
import { ShiftSwapPanel } from './ShiftSwapPanel';

type Shift = { id: string; starts_at: string; ends_at: string; shift_role: string; notes: string | null };
export function PersonalSchedule() {
  const { toast } = useToast();
  const [date, setDate] = useState('');
  const [zone, setZone] = useState('UTC');
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [pref, setPref] = useState<{ rules: AvailabilityRule[]; version: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const [a,b] = await Promise.all([fetch('/api/schedule/me' + (date ? '?date=' + date : ''), { cache: 'no-store' }),
        fetch('/api/schedule/availability', { cache: 'no-store' })]);
      const schedule = await a.json(); const availability = await b.json();
      if (!a.ok || !b.ok) throw new Error(schedule.error || availability.error || 'Unable to load schedule.');
      setZone(schedule.timezone); setShifts(schedule.shifts); setPref(availability);
      if (!date) setDate(schedule.date);
      setError('');
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to load schedule.'); }
  }, [date]);
  useEffect(() => { const timer = setTimeout(() => void load(), 0); return () => clearTimeout(timer); }, [load]);
  async function save(rules: AvailabilityRule[]) {
    if (!pref) return;
    setBusy(true);
    try {
      const res = await fetch('/api/schedule/availability', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules, version: pref.version }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Unable to save.');
      setEditing(false); toast({ title: 'Availability saved', kind: 'success' }); await load();
    } catch (err) { toast({ title: err instanceof Error ? err.message : 'Unable to save.', kind: 'error' }); }
    finally { setBusy(false); }
  }
  return <div className="space-y-4 rounded-xl bg-neutral-50 p-4 text-neutral-900">
    <h1 className="text-2xl font-semibold">My schedule</h1>
    <p className="text-sm">Published shifts · {zone}</p>
    <div className="flex flex-wrap items-end gap-2">
      <Button variant="outline" disabled={!date} onClick={() => setDate(addDays(date, -7))}>Previous week</Button>
      <Input label="Week of" type="date" value={date} onChange={e => e.target.value && setDate(weekStart(e.target.value))} />
      <Button variant="outline" disabled={!date} onClick={() => setDate(addDays(date, 7))}>Next week</Button>
    </div>
    {error && <p role="alert">{error} <Button onClick={() => void load()}>Retry</Button></p>}
    {shifts.length === 0 && <p>No published shifts this week.</p>}
    {shifts.map(s => <Card key={s.id} className="p-4">
      <p>{localInput(s.starts_at, zone).replace('T',' ')} – {localInput(s.ends_at, zone).replace('T',' ')}</p>
      <p>{s.shift_role} · {s.notes}</p>
    </Card>)}
    <ShiftSwapPanel onChanged={() => void load()} />
    <Card className="space-y-3 p-4">
      <h2 className="font-semibold">Weekly availability</h2>
      {!editing && <><p>{pref?.rules.length || 0} saved windows</p><Button variant="outline" disabled={!pref} onClick={() => setEditing(true)}>Edit availability</Button></>}
      {editing && pref && <AvailabilityEditor initial={pref.rules} busy={busy} onSave={rules => void save(rules)} />}
    </Card>
  </div>;
}
