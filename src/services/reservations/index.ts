import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { bookingInputSchema, dateQueryBounds, restaurantDate, type BookingKind, type BookingStatus } from './logic';
import { estimateWaitRange, sortWaitlist, waitingMinutes } from './waitlist-logic';

interface BookingRow {
  id: string;
  kind: BookingKind;
  status: BookingStatus;
  guest_name: string;
  contact: string | null;
  notes: string | null;
  party_size: number;
  table_id: string | null;
  starts_at: string;
  duration_minutes: number;
  table_session_id: string | null;
  notified_at?: string | null;
  created_at?: string;
}

function mapBooking(row: BookingRow) {
  return {
    id: row.id, kind: row.kind, status: row.status, guestName: row.guest_name,
    contact: row.contact, notes: row.notes, partySize: row.party_size,
    tableId: row.table_id, startsAt: row.starts_at, durationMinutes: row.duration_minutes,
    tableSessionId: row.table_session_id, notifiedAt: row.notified_at ?? null,
  };
}

export async function listBookings(restaurantId: string, filter: { date?: string; status?: string }) {
  const db = requireSupabaseDb();
  const restaurant = unwrapMaybe(await db.from('restaurants').select('timezone')
    .eq('id', restaurantId).maybeSingle<{ timezone: string }>(), 'bookingTimezone');
  if (!restaurant) throw new DomainError('Restaurant not found.', 404);
  const date = filter.date ?? restaurantDate(new Date(), restaurant.timezone);
  let query = db.from('floor_bookings').select('*').eq('restaurant_id', restaurantId)
    .order('starts_at', { ascending: true });
  if (filter.status) query = query.eq('status', filter.status);
  {
    const bounds = dateQueryBounds(date);
    query = query.gte('starts_at', bounds.from).lt('starts_at', bounds.until);
  }
  const rows = unwrapList(await query.returns<BookingRow[]>(), 'listBookings');
  return {
    timezone: restaurant.timezone,
    date,
    bookings: rows.filter(row => restaurantDate(row.starts_at, restaurant.timezone) === date)
      .map(mapBooking),
  };
}

export async function changeBooking(actor: ActiveMembershipContext, id: string | null, action: string, raw: unknown) {
  let data: unknown = raw;
  if (action === 'CREATE' || action === 'EDIT') {
    const parsed = bookingInputSchema.safeParse(raw);
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message || 'Invalid booking.', 400);
    data = parsed.data;
  }
  if (action === 'NOTIFY') {
    if (!id) throw new DomainError('Booking is required.', 400);
    const row = unwrapData<BookingRow>(
      await requireSupabaseDb().rpc('rpc_mark_waitlist_notified', {
        p_restaurant_id: actor.restaurantId, p_id: id,
      }), 'rpc_mark_waitlist_notified'
    );
    return mapBooking(row);
  }
  const row = unwrapData<BookingRow>(await requireSupabaseDb().rpc('rpc_floor_booking', {
    p_restaurant_id: actor.restaurantId, p_id: id, p_action: action, p_data: data,
  }), 'rpc_floor_booking');
  return mapBooking(row);
}


export async function listWaitlistGuidance(restaurantId: string, now = new Date()) {
  const db = requireSupabaseDb();
  const restaurant = unwrapMaybe(
    await db.from('restaurants').select('timezone').eq('id', restaurantId)
      .maybeSingle<{ timezone: string }>(), 'waitlistTimezone'
  );
  if (!restaurant) throw new DomainError('Restaurant not found.', 404);

  type QueueRow = BookingRow & { created_at: string; notified_at: string | null };
  const queueRows: QueueRow[] = [];
  // A truncated queue would show incorrect positions: fail rather than invent.
  for (let offset = 0; offset < 2000; offset += 250) {
    const page = unwrapList(
      await db.from('floor_bookings')
        .select('id,kind,status,guest_name,contact,notes,party_size,table_id,starts_at,duration_minutes,table_session_id,created_at,notified_at')
        .eq('restaurant_id', restaurantId).eq('kind', 'WAITLIST').eq('status', 'WAITING')
        .order('starts_at').order('created_at').order('id')
        .range(offset, offset + 249).returns<QueueRow[]>(),
      'listActiveWaitlist'
    );
    queueRows.push(...page);
    if (page.length < 250) break;
    if (offset === 1750) throw new DomainError('Waitlist exceeds the supported queue size.', 503);
  }
  const [tableRows, activeSessions, recentSessions] = await Promise.all([
    db.from('restaurant_tables').select('id,capacity,is_active').eq('restaurant_id', restaurantId)
      .returns<Array<{ id: string; capacity: number; is_active: boolean }>>(),
    db.from('table_sessions').select('table_id').eq('restaurant_id', restaurantId)
      .eq('status', 'ACTIVE').returns<Array<{ table_id: string }>>(),
    db.from('table_sessions').select('table_id,opened_at,closed_at')
      .eq('restaurant_id', restaurantId).eq('status', 'CLOSED')
      .not('closed_at', 'is', null)
      .gte('closed_at', new Date(now.getTime() - 30 * 86400000).toISOString())
      .order('closed_at', { ascending: false }).limit(200)
      .returns<Array<{ table_id: string; opened_at: string; closed_at: string }>>(),
  ]);
  const tables = unwrapList(tableRows, 'waitlistTables').map(t => ({
    id: t.id, capacity: t.capacity, isActive: t.is_active,
  }));
  const occupiedTableIds = new Set(unwrapList(activeSessions, 'waitlistOccupiedTables').map(s => s.table_id));
  const historicalSessions = unwrapList(recentSessions, 'waitlistHistory').map(s => ({
    tableId: s.table_id,
    durationMinutes: (new Date(s.closed_at).getTime() - new Date(s.opened_at).getTime()) / 60000,
  }));
  const generatedAt = now.toISOString();
  const queue = sortWaitlist(queueRows.map(row => ({
    ...mapBooking(row), id: row.id, startsAt: row.starts_at, createdAt: row.created_at,
    partySize: row.party_size,
  }))).map((entry, index) => {
    const position = index + 1;
    return {
      ...entry,
      position,
      currentWaitMinutes: waitingMinutes(entry.startsAt, now.getTime()),
      estimatedWait: estimateWaitRange({
        position, partySize: entry.partySize, tables, occupiedTableIds, historicalSessions,
      }),
    };
  });
  return {
    timezone: restaurant.timezone,
    generatedAt,
    queue,
    guidance: 'Estimates are advisory only. Queue position does not reserve a table; seating requires staff confirmation and availability checks.',
  };
}
