'use client';

import { useState } from 'react';
import { Button, Select } from '@/components/ui/primitives';
import type { AvailabilityRule } from '@/services/scheduling/logic';

const days = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
function timeLabel(minute: number) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}
function options(current: number, end: boolean) {
  const values = new Set(Array.from({ length: end ? 96 : 96 }, (_, i) => (i + (end ? 1 : 0)) * 15));
  values.add(current);
  return [...values].sort((a,b) => a-b).map(v => <option key={v} value={v}>{timeLabel(v)}</option>);
}
export function AvailabilityEditor({ initial, onSave, busy }: {
  initial: AvailabilityRule[]; onSave: (rules: AvailabilityRule[]) => void; busy: boolean;
}) {
  const [rules, setRules] = useState(initial);
  const [error, setError] = useState('');
  const update = (i: number, patch: Partial<AvailabilityRule>) => setRules(rules.map((r, n) => n === i ? { ...r, ...patch } : r));
  return <form className="space-y-3" onSubmit={e => {
    e.preventDefault();
    if (rules.some(r => r.endMinute <= r.startMinute)) { setError('Each window must end after it starts.'); return; }
    setError(''); onSave(rules);
  }}>
    <p className="text-sm text-neutral-600">Weekly local-time windows. If any available windows exist, shifts must fit within them. Unavailable windows always block shifts. Split overnight windows at midnight.</p>
    {rules.map((rule, i) => <div key={i} className="grid gap-2 rounded border p-3 sm:grid-cols-2">
      <Select label="Day" value={rule.day} onChange={e => update(i, { day: Number(e.target.value) })}>
        {days.map((day, n) => <option key={day} value={n+1}>{day}</option>)}
      </Select>
      <Select label="Type" value={rule.kind} onChange={e => update(i, { kind: e.target.value as AvailabilityRule['kind'] })}>
        <option value="AVAILABLE">Available</option><option value="UNAVAILABLE">Unavailable</option>
      </Select>
      <Select label="From" value={rule.startMinute} onChange={e => update(i, { startMinute: Number(e.target.value) })}>{options(rule.startMinute, false)}</Select>
      <Select label="Until" value={rule.endMinute} onChange={e => update(i, { endMinute: Number(e.target.value) })}>{options(rule.endMinute, true)}</Select>
      <Button type="button" size="sm" variant="outline" onClick={() => setRules(rules.filter((_, n) => n !== i))}>Remove</Button>
    </div>)}
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-2">
      <Button type="button" variant="outline" disabled={rules.length >= 100} onClick={() => setRules([...rules, { kind: 'AVAILABLE', day: 1, startMinute: 540, endMinute: 1020 }])}>Add window</Button>
      <Button type="submit" loading={busy}>Save availability</Button>
    </div>
  </form>;
}
