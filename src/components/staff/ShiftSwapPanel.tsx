'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';

type SwapRequest = {
  id: string; requester_member_id: string; invited_member_id: string;
  requester_shift_id: string; invited_shift_id: string; status: string;
  expires_at: string; requested_at: string; reason: string | null;
};
type Shift = {
  id: string; member_id: string; shift_role: string; starts_at: string; ends_at: string;
};
type Staff = { id: string; name: string; role: string };
type Event = { id: string; request_id: string; status: string; created_at: string; note: string | null };
type Workspace = {
  manager: boolean; memberId: string; requests: SwapRequest[]; shifts: Shift[];
  staff: Staff[]; events: Event[];
};

export function ShiftSwapPanel({
  managerView = false, onChanged,
}: { managerView?: boolean; onChanged?: () => void }) {
  const { toast } = useToast();
  const [data, setData] = useState<Workspace | null>(null);
  const [myShift, setMyShift] = useState('');
  const [theirShift, setTheirShift] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/schedule/swaps', { cache: 'no-store' });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || 'Could not load shift swaps.');
      setData(result); setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load shift swaps.');
    }
  }, []);
  useEffect(() => {
    const timeout = setTimeout(() => void load(), 0);
    return () => clearTimeout(timeout);
  }, [load]);

  async function submit(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await fetch('/api/schedule/swaps', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || 'Could not update swap.');
      toast({ title: 'Shift swap updated', kind: 'success' });
      setMyShift(''); setTheirShift('');
      await load();
      onChanged?.();
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : 'Unable to update swap.', kind: 'error' });
    } finally { setBusy(false); }
  }

  const own = data?.shifts.filter(s => s.member_id === data.memberId) ?? [];
  const selected = own.find(s => s.id === myShift);
  const alternatives = data?.shifts.filter(s =>
    s.member_id !== data.memberId && s.shift_role === selected?.shift_role
  ) ?? [];
  const staffName = (id: string) => data?.staff.find(s => s.id === id)?.name || 'Former staff';
  const shiftLabel = (s: Shift) =>
    `${new Date(s.starts_at).toLocaleString()} · ${s.shift_role} (${staffName(s.member_id)})`;

  return <Card className="space-y-3 p-4">
    <div className="flex items-center justify-between gap-2">
      <div>
        <h2 className="font-semibold">Shift swap requests</h2>
        <p className="text-sm text-neutral-600">
          Colleague acceptance and independent manager approval are required before a schedule changes.
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={() => void load()}>Refresh</Button>
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {!managerView && data && <div className="space-y-2 rounded-lg border p-3">
      <h3 className="text-sm font-semibold">Request an exchange</h3>
      <Select label="Your published shift" value={myShift} onChange={e => {
        setMyShift(e.target.value); setTheirShift('');
      }}>
        <option value="">Select your shift</option>
        {own.map(s => <option key={s.id} value={s.id}>{shiftLabel(s)}</option>)}
      </Select>
      <Select label="Colleague's published shift" value={theirShift}
        disabled={!selected} onChange={e => setTheirShift(e.target.value)}>
        <option value="">Select an eligible colleague and shift</option>
        {alternatives.map(s => <option key={s.id} value={s.id}>{shiftLabel(s)}</option>)}
      </Select>
      <Button disabled={busy || !selected || !theirShift} onClick={() => {
        const partner = alternatives.find(s => s.id === theirShift);
        if (partner) void submit({
          action: 'CREATE', requesterShiftId: myShift, invitedShiftId: theirShift,
          invitedMemberId: partner.member_id,
        });
      }}>Send request</Button>
    </div>}
    {!data && !error && <p className="text-sm">Loading requests…</p>}
    {data?.requests.length === 0 && <p className="text-sm text-neutral-600">No requests yet.</p>}
    {data?.requests.map(r => {
      const isInvite = r.invited_member_id === data.memberId;
      const isRequester = r.requester_member_id === data.memberId;
      const canApprove = data.manager && !isInvite && !isRequester && r.status === 'PENDING_APPROVAL';
      const history = data.events.filter(e => e.request_id === r.id);
      return <div key={r.id} className="space-y-2 rounded-lg border p-3">
        <p className="text-sm font-medium">
          {staffName(r.requester_member_id)} ↔ {staffName(r.invited_member_id)}
        </p>
        <p className="text-xs text-neutral-600">
          {r.status.replaceAll('_', ' ')} · Expires {new Date(r.expires_at).toLocaleString()}
        </p>
        <div className="flex flex-wrap gap-2">
          {isInvite && r.status === 'PENDING_ACCEPTANCE' && <>
            <Button size="sm" disabled={busy}
              onClick={() => void submit({ action: 'ACCEPT', requestId: r.id })}>Accept</Button>
            <Button size="sm" variant="outline" disabled={busy}
              onClick={() => void submit({ action: 'DECLINE', requestId: r.id })}>Decline</Button>
          </>}
          {isRequester && ['PENDING_ACCEPTANCE', 'PENDING_APPROVAL'].includes(r.status) &&
            <Button size="sm" variant="outline" disabled={busy}
              onClick={() => void submit({ action: 'CANCEL', requestId: r.id })}>Cancel request</Button>}
          {canApprove && <>
            <Button size="sm" disabled={busy}
              onClick={() => void submit({ action: 'APPROVE', requestId: r.id })}>Approve</Button>
            <Button size="sm" variant="outline" disabled={busy}
              onClick={() => void submit({ action: 'REJECT', requestId: r.id })}>Reject</Button>
          </>}
        </div>
        <details className="text-xs">
          <summary className="cursor-pointer">Request history ({history.length})</summary>
          <ul className="mt-2 space-y-1">{history.map(e =>
            <li key={e.id}>
              {new Date(e.created_at).toLocaleString()} — {e.status.replaceAll('_', ' ')}
              {e.note ? `: ${e.note}` : ''}
            </li>
          )}</ul>
        </details>
      </div>;
    })}
  </Card>;
}
