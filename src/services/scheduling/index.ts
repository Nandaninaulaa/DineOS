import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { addDays, localDate, weekStart, scheduleActionSchema, availabilitySchema } from './logic';

type Shift = { id: string; member_id: string; starts_at: string; ends_at: string; status: string; shift_role: string; notes: string | null; version: number; series_id: string | null };
type Member = { id: string; user_id: string; role: string; status: string };
type Pref = { member_id: string; rules: unknown; version: number };

export async function getSchedule(restaurantId: string, date?: string, days = 7) {
  const db = requireSupabaseDb();
  const restaurant = unwrapMaybe(await db.from('restaurants').select('timezone').eq('id', restaurantId)
    .maybeSingle<{ timezone: string }>(), 'scheduleZone');
  if (!restaurant) throw new DomainError('Restaurant not found.', 404);
  const today = localDate(new Date(), restaurant.timezone);
  const start = date || (days === 7 ? weekStart(today) : today);
  const end = addDays(start, days);
  const from = addDays(start, -2) + 'T00:00:00Z';
  const until = addDays(end, 2) + 'T00:00:00Z';
  const [members, shifts, prefs] = await Promise.all([
    db.from('restaurant_members').select('id,user_id,role,status').eq('restaurant_id', restaurantId)
      .eq('status', 'ACTIVE').neq('role', 'CUSTOMER').returns<Member[]>(),
    db.from('staff_shifts').select('*').eq('restaurant_id', restaurantId)
      .lt('starts_at', until).gt('ends_at', from).order('starts_at').returns<Shift[]>(),
    db.from('staff_shift_preferences').select('*').eq('restaurant_id', restaurantId).returns<Pref[]>(),
  ]);
  const memberRows = unwrapList(members, 'scheduleMembers');
  const userIds = memberRows.map(m => m.user_id);
  const profiles = userIds.length ? unwrapList(await db.from('profiles').select('id,full_name')
    .in('id', userIds).returns<Array<{ id: string; full_name: string | null }>>(), 'scheduleProfiles') : [];
  const names = new Map(profiles.map(p => [p.id, p.full_name]));
  return {
    timezone: restaurant.timezone, date: start,
    members: memberRows.map(m => ({ id: m.id, role: m.role, name: names.get(m.user_id) || m.role })),
    shifts: unwrapList(shifts, 'scheduleShifts').filter(s =>
      localDate(s.starts_at, restaurant.timezone) < end && localDate(new Date(new Date(s.ends_at).getTime() - 1), restaurant.timezone) >= start),
    preferences: unwrapList(prefs, 'schedulePreferences'),
  };
}

export async function getOwnSchedule(actor: ActiveMembershipContext, date?: string) {
  const db = requireSupabaseDb();
  const restaurant = unwrapMaybe(await db.from('restaurants').select('timezone').eq('id', actor.restaurantId)
    .maybeSingle<{ timezone: string }>(), 'ownScheduleZone');
  if (!restaurant) throw new DomainError('Restaurant not found.', 404);
  const start = weekStart(date || localDate(new Date(), restaurant.timezone));
  const end = addDays(start, 7);
  const shifts = unwrapList(await db.from('staff_shifts').select('*').eq('restaurant_id', actor.restaurantId)
    .eq('member_id', actor.memberId).eq('status', 'PUBLISHED')
    .lt('starts_at', addDays(end, 2) + 'T00:00:00Z').gt('ends_at', addDays(start, -2) + 'T00:00:00Z')
    .order('starts_at').returns<Shift[]>(), 'ownShifts');
  return { timezone: restaurant.timezone, date: start, shifts: shifts.filter(s =>
    localDate(s.starts_at, restaurant.timezone) < end &&
    localDate(new Date(new Date(s.ends_at).getTime() - 1), restaurant.timezone) >= start) };
}

export async function getOwnAvailability(actor: ActiveMembershipContext) {
  const pref = unwrapMaybe(await requireSupabaseDb().from('staff_shift_preferences').select('rules,version')
    .eq('restaurant_id', actor.restaurantId).eq('member_id', actor.memberId)
    .maybeSingle<{ rules: unknown; version: number }>(), 'ownAvailability');
  return pref || { rules: [], version: 0 };
}
export async function saveOwnAvailability(actor: ActiveMembershipContext, raw: unknown) {
  const result = availabilitySchema.safeParse(raw);
  if (!result.success) throw new DomainError('Invalid availability.', 400);
  return runSchedule(actor.restaurantId, actor.memberId, null, 'AVAILABILITY', result.data);
}
async function runSchedule(restaurantId: string, memberId: string, shiftId: string | null, action: string, data: unknown) {
  return unwrapData(await requireSupabaseDb().rpc('rpc_staff_schedule', {
    p_restaurant_id: restaurantId, p_member_id: memberId, p_shift_id: shiftId, p_action: action, p_data: data,
  }), 'rpc_staff_schedule');
}
export async function changeSchedule(actor: ActiveMembershipContext, raw: unknown) {
  const parsed = scheduleActionSchema.safeParse(raw);
  if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message || 'Invalid schedule.', 400);
  const data = parsed.data;
  return runSchedule(actor.restaurantId, data.memberId, 'shiftId' in data ? data.shiftId : null, data.action, data);
}
