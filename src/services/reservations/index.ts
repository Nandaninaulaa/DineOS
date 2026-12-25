import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { bookingInputSchema, dateQueryBounds, restaurantDate, type BookingKind, type BookingStatus } from './logic';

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
}

function mapBooking(row: BookingRow) {
  return {
    id: row.id, kind: row.kind, status: row.status, guestName: row.guest_name,
    contact: row.contact, notes: row.notes, partySize: row.party_size,
    tableId: row.table_id, startsAt: row.starts_at, durationMinutes: row.duration_minutes,
    tableSessionId: row.table_session_id,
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
  const row = unwrapData<BookingRow>(await requireSupabaseDb().rpc('rpc_floor_booking', {
    p_restaurant_id: actor.restaurantId, p_id: id, p_action: action, p_data: data,
  }), 'rpc_floor_booking');
  return mapBooking(row);
}
