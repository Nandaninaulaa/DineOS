'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Card, Input, Modal, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import {
  bookingStatuses, restaurantLocalInput, type BookingKind, type BookingStatus,
} from '@/services/reservations/logic';
import { waitingMinutes, type WaitEstimate } from '@/services/reservations/waitlist-logic';

type Booking = {
  id: string; kind: BookingKind; status: BookingStatus; guestName: string;
  contact: string | null; notes: string | null; partySize: number; tableId: string | null;
  startsAt: string; durationMinutes: number;
};
type WaitlistEntry = Booking & {
  position: number;
  notifiedAt: string | null;
  currentWaitMinutes: number;
  estimatedWait: WaitEstimate;
};
type Table = { id: string; tableNumber: string; capacity: number; isActive: boolean };
type Form = {
  kind: BookingKind; guestName: string; contact: string; notes: string; partySize: string;
  durationMinutes: string; tableId: string; localStart: string;
};
const emptyForm = (): Form => ({
  kind: 'RESERVATION', guestName: '', contact: '', notes: '', partySize: '2',
  durationMinutes: '90', tableId: '', localStart: '',
});

export function ReservationsWorkspace() {
  const { toast } = useToast();
  const [date, setDate] = useState('');
  const [status, setStatus] = useState('');
  const [zone, setZone] = useState('UTC');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [queue, setQueue] = useState<WaitlistEntry[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [tables, setTables] = useState<Table[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [seating, setSeating] = useState<Booking | null>(null);
  const [seatTable, setSeatTable] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (date) params.set('date', date);
      if (status) params.set('status', status);
      const [report, floor, waitlist] = await Promise.all([
        fetch('/api/staff/bookings?' + params, { cache: 'no-store' }),
        fetch('/api/tables', { cache: 'no-store' }),
        fetch('/api/staff/waitlist', { cache: 'no-store' }),
      ]);
      const data = await report.json();
      const tableData = await floor.json();
      const waitlistData = await waitlist.json();
      if (!report.ok || !floor.ok || !waitlist.ok) {
        throw new Error(data.error || tableData.error || waitlistData.error || 'Unable to load schedule.');
      }
      setZone(data.timezone);
      setBookings(data.bookings);
      setQueue(waitlistData.queue ?? []);
      setNowMs(Date.now());
      setTables(tableData.tables);
      if (!date) setDate(data.date);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load schedule.');
    } finally {
      setLoading(false);
    }
  }, [date, status]);

  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(timer);
  }, [load]);
  // Queue counts stay current when another staff member seats or cancels a
  // party; elapsed minutes refresh on the client between server fetches.
  useEffect(() => {
    const interval = setInterval(() => {
      setNowMs(Date.now());
      void load();
    }, 30000);
    return () => clearInterval(interval);
  }, [load]);

  async function send(url: string, method: string, body: unknown) {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update booking.');
      toast({ title: 'Booking updated', kind: 'success' });
      setForm(null);
      setSeating(null);
      await load();
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : 'Could not update booking.', kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  function edit(b: Booking) {
    setEditing(b.id);
    setForm({
      kind: b.kind, guestName: b.guestName, contact: b.contact || '', notes: b.notes || '',
      partySize: String(b.partySize), durationMinutes: String(b.durationMinutes),
      tableId: b.tableId || '', localStart: restaurantLocalInput(b.startsAt, zone),
    });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const common = {
      guestName: form.guestName, contact: form.contact, notes: form.notes,
      partySize: Number(form.partySize), durationMinutes: Number(form.durationMinutes),
    };
    const body = form.kind === 'RESERVATION'
      ? { ...common, kind: form.kind, tableId: form.tableId, localStart: form.localStart }
      : { ...common, kind: form.kind };
    void send(editing ? '/api/staff/bookings/' + editing : '/api/staff/bookings', editing ? 'PATCH' : 'POST', body);
  }
  function action(b: Booking, value: string) {
    void send('/api/staff/bookings/' + b.id, 'POST', { action: value });
  }
  const tableName = (id: string | null) => tables.find(t => t.id === id)?.tableNumber || 'Unassigned';
  const available = tables.filter(t => t.isActive && t.capacity >= Number(form?.partySize || 1));
  const scheduledBookings = bookings.filter(b => !(b.kind === 'WAITLIST' && b.status === 'WAITING'));
  const describeEstimate = (estimate: WaitEstimate) => {
    if (estimate.status === 'NO_COMPATIBLE_TABLE') return 'No suitable active table — estimate unavailable';
    if (estimate.status === 'INSUFFICIENT_HISTORY') {
      return 'Insufficient reliable seating history — estimate unavailable';
    }
    return `Approximately ${estimate.minMinutes}–${estimate.maxMinutes} min · advisory only`;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Reservations and waitlist</h1>
          <p className="text-sm text-neutral-600">Restaurant schedule · {zone}</p>
        </div>
        <Button onClick={() => { setEditing(null); setForm(emptyForm()); }}>Add booking</Button>
      </div>
      <Card className="flex flex-wrap items-end gap-4 p-4">
        <Input label="Schedule date" type="date" value={date} onChange={e => setDate(e.target.value)} />
        <Select label="Status" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {bookingStatuses.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </Select>
      </Card>
      <section aria-label="Live waitlist" className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">Live walk-in queue ({queue.length})</h2>
          <p className="text-xs text-neutral-600">
            Arrival order · ${zone} · Positions and wait ranges are guidance, not table reservations.
          </p>
        </div>
        {!loadError && !loading && queue.length === 0 &&
          <Card className="p-4 text-sm text-neutral-600">No parties currently waiting.</Card>}
        {!loadError && queue.map(entry => (
          <Card key={entry.id} className="space-y-2 border-l-4 border-l-amber-500 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-base font-semibold">#{entry.position} · {entry.guestName} · {entry.partySize} guests</p>
                <p className="text-sm text-neutral-700">
                  Arrived {restaurantLocalInput(entry.startsAt, zone).replace('T', ' ')}
                  {' · '}Waiting {waitingMinutes(entry.startsAt, nowMs)} min
                </p>
                <p className="text-sm font-medium text-amber-900" aria-label="Estimated seating wait">
                  {describeEstimate(entry.estimatedWait)}
                </p>
                {entry.notifiedAt && <p className="text-xs text-emerald-700">
                  Notified {restaurantLocalInput(entry.notifiedAt, zone).replace('T',' ')}
                </p>}
              </div>
              <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">WAITING</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {!entry.notifiedAt && <Button size="sm" disabled={busy}
                onClick={() => action(entry, 'NOTIFY')}>Mark notified</Button>}
              <Button size="sm" variant="outline" disabled={busy}
                onClick={() => { setSeating(entry); setSeatTable(''); }}>Seat</Button>
              <Button size="sm" variant="outline" disabled={busy}
                onClick={() => edit(entry)}>Edit</Button>
              <Button size="sm" variant="outline" disabled={busy}
                onClick={() => action(entry, 'NO_SHOW')}>No-show</Button>
              <Button size="sm" variant="outline" disabled={busy}
                onClick={() => action(entry, 'CANCEL')}>Cancel</Button>
            </div>
          </Card>
        ))}
      </section>
      {loadError ? <p role="alert">{loadError} <Button variant="outline" onClick={() => void load()}>Retry</Button></p>
        : loading ? <p>Loading schedule…</p>
        : scheduledBookings.length === 0 ? <p className="text-neutral-600">No other bookings for this date and status.</p>
        : scheduledBookings.map(b => (
          <Card key={b.id} className="space-y-3 p-4">
            <div className="flex flex-wrap justify-between gap-2">
              <div>
                <h2 className="font-semibold">{b.guestName} · {b.partySize} guests</h2>
                <p className="text-sm text-neutral-600">
                  {restaurantLocalInput(b.startsAt, zone).replace('T', ' ')} · {b.durationMinutes} min · {b.kind === 'WAITLIST' ? 'Waitlist' : 'Reservation'} · Table {tableName(b.tableId)}
                </p>
              </div>
              <span className="text-sm font-medium">{b.status.replace('_', ' ')}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {['PENDING', 'CONFIRMED', 'WAITING'].includes(b.status) && <>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => edit(b)}>Edit</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => action(b, 'CANCEL')}>Cancel</Button>
              </>}
              {b.status === 'PENDING' && <Button size="sm" disabled={busy} onClick={() => action(b, 'CONFIRM')}>Confirm</Button>}
              {['CONFIRMED', 'WAITING'].includes(b.status) && <>
                <Button size="sm" disabled={busy} onClick={() => { setSeating(b); setSeatTable(b.tableId || ''); }}>Seat</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => action(b, 'NO_SHOW')}>No-show</Button>
              </>}
            </div>
          </Card>
        ))}
      <Modal isOpen={!!form} onClose={() => setForm(null)} title={editing ? 'Edit booking' : 'Add booking'}>
        {form && <form className="space-y-3" onSubmit={submit}>
          <Select label="Type" value={form.kind} disabled={!!editing} onChange={e => setForm({ ...form, kind: e.target.value as BookingKind })}>
            <option value="RESERVATION">Reservation</option><option value="WAITLIST">Waitlist</option>
          </Select>
          <Input label="Guest name" required maxLength={120} value={form.guestName} onChange={e => setForm({ ...form, guestName: e.target.value })} />
          <Input label="Contact (optional)" maxLength={200} value={form.contact} onChange={e => setForm({ ...form, contact: e.target.value })} />
          <Input label="Party size" type="number" min={1} max={40} required value={form.partySize} onChange={e => setForm({ ...form, partySize: e.target.value })} />
          <Input label="Duration in minutes" type="number" min={15} max={720} required value={form.durationMinutes} onChange={e => setForm({ ...form, durationMinutes: e.target.value })} />
          {form.kind === 'RESERVATION' && <>
            <Input label={'Requested time (' + zone + ')'} type="datetime-local" required value={form.localStart} onChange={e => setForm({ ...form, localStart: e.target.value })} />
            <Select label="Table" required value={form.tableId} onChange={e => setForm({ ...form, tableId: e.target.value })}>
              <option value="">Select a table</option>
              {available.map(t => <option key={t.id} value={t.id}>Table {t.tableNumber} ({t.capacity} seats)</option>)}
            </Select>
          </>}
          <Input label="Notes (optional)" maxLength={1000} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
          <Button type="submit" loading={busy}>Save booking</Button>
        </form>}
      </Modal>
      <Modal isOpen={!!seating} onClose={() => setSeating(null)} title="Seat party">
        {seating && <form className="space-y-3" onSubmit={e => {
          e.preventDefault();
          void send('/api/staff/bookings/' + seating.id, 'POST', { action: 'SEAT', tableId: seatTable });
        }}>
          <p>{seating.guestName} · {seating.partySize} guests</p>
          {seating.kind === 'WAITLIST' ? <Select label="Table" required value={seatTable} onChange={e => setSeatTable(e.target.value)}>
            <option value="">Select a table</option>
            {tables.filter(t => t.isActive && t.capacity >= seating.partySize).map(t =>
              <option key={t.id} value={t.id}>Table {t.tableNumber} ({t.capacity} seats)</option>)}
          </Select> : <p>Table {tableName(seating.tableId)}</p>}
          <Button type="submit" loading={busy}>Open dining session</Button>
        </form>}
      </Modal>
    </div>
  );
}
