import 'server-only';

import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import type { DbRestaurantRow, DbRestaurantMemberRow } from '@/types/database';

type BreakInterval = { startedAt: string; endedAt: string | null };
type AttendanceRow = {
  id: string;
  restaurant_id: string;
  member_id: string;
  user_id: string;
  clock_in_at: string;
  clock_out_at: string | null;
  breaks: BreakInterval[];
  correction_reason: string | null;
  corrected_at: string | null;
  corrected_by: string | null;
  created_at: string;
  updated_at: string;
};

function iso(value: unknown, field: string): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new DomainError(`A valid ${field} timestamp is required.`, 400);
  }
  return new Date(value).toISOString();
}

function mapAttendance(row: AttendanceRow) {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    memberId: row.member_id,
    userId: row.user_id,
    clockInAt: row.clock_in_at,
    clockOutAt: row.clock_out_at,
    breaks: Array.isArray(row.breaks) ? row.breaks : [],
    correctionReason: row.correction_reason,
    correctedAt: row.corrected_at,
    correctedBy: row.corrected_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listAttendance(actor: ActiveMembershipContext) {
  const db = requireSupabaseDb();
  const isManager = actor.role === 'OWNER' || actor.role === 'MANAGER';
  const since = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  let query = db.from('staff_attendance').select('*')
    .eq('restaurant_id', actor.restaurantId)
    .gte('clock_in_at', since)
    .order('clock_in_at', { ascending: false });
  if (!isManager) query = query.eq('member_id', actor.memberId);

  const rows = unwrapList(await query.returns<AttendanceRow[]>(), 'listStaffAttendance');
  const memberIds = Array.from(new Set(rows.map((row) => row.member_id)));
  const members = memberIds.length
    ? unwrapList(await db.from('restaurant_members')
        .select('id, role, department, user_id')
        .eq('restaurant_id', actor.restaurantId)
        .in('id', memberIds)
        .returns<Array<Pick<DbRestaurantMemberRow, 'id' | 'role' | 'department' | 'user_id'>>>(),
      'listAttendanceMembers')
    : [];
  const userIds = Array.from(new Set(members.map((member) => member.user_id)));
  const profiles = userIds.length
    ? unwrapList(await db.from('profiles').select('id, full_name, email')
        .in('id', userIds)
        .returns<Array<{ id: string; full_name: string | null; email: string | null }>>(),
      'listAttendanceProfiles')
    : [];
  const memberMap = new Map(members.map((member) => [member.id, member]));
  const profileMap = new Map(profiles.map((profile) => [profile.id, profile]));
  const restaurant = unwrapMaybe(await db.from('restaurants').select('timezone')
    .eq('id', actor.restaurantId)
    .maybeSingle<Pick<DbRestaurantRow, 'timezone'>>(), 'getAttendanceTimezone');

  return {
    timezone: restaurant?.timezone || 'UTC',
    canReview: isManager,
    records: rows.map((row) => {
      const member = memberMap.get(row.member_id);
      const profile = member ? profileMap.get(member.user_id) : null;
      return {
        ...mapAttendance(row),
        staffName: profile?.full_name || profile?.email || 'Staff member',
        staffRole: member?.role || 'WAITER',
        department: member?.department || null,
      };
    }),
  };
}

export async function recordAttendanceEvent(
  actor: ActiveMembershipContext,
  action: unknown
) {
  if (!['clock-in', 'clock-out', 'break-start', 'break-end'].includes(String(action))) {
    throw new DomainError('Unsupported attendance action.', 400);
  }
  if (!['OWNER', 'MANAGER', 'WAITER', 'KITCHEN'].includes(actor.role)) {
    throw new DomainError('Only active staff members can record attendance.', 403);
  }

  const db = requireSupabaseDb();
  const now = new Date().toISOString();

  if (action === 'clock-in') {
    const row = unwrapData(await db.from('staff_attendance').insert({
      restaurant_id: actor.restaurantId,
      member_id: actor.memberId,
      user_id: actor.userId,
      clock_in_at: now,
      breaks: [],
    }).select('*').single<AttendanceRow>(), 'staffAttendanceClockIn');
    return mapAttendance(row);
  }

  const active = unwrapMaybe(await db.from('staff_attendance').select('*')
    .eq('restaurant_id', actor.restaurantId)
    .eq('member_id', actor.memberId)
    .is('clock_out_at', null)
    .maybeSingle<AttendanceRow>(), 'findActiveAttendance');
  if (!active) throw new DomainError('You do not have an active clock-in.', 409);

  if (action === 'clock-out') {
    if (active.breaks.some((item) => !item.endedAt)) {
      throw new DomainError('End your active break before clocking out.', 409);
    }
    const row = unwrapMaybe(await db.from('staff_attendance').update({
      clock_out_at: now,
      updated_at: now,
    }).eq('id', active.id).eq('restaurant_id', actor.restaurantId)
      .is('clock_out_at', null).select('*').maybeSingle<AttendanceRow>(),
    'staffAttendanceClockOut');
    if (!row) throw new DomainError('This attendance session was already closed.', 409);
    return mapAttendance(row);
  }

  const breaks = Array.isArray(active.breaks) ? [...active.breaks] : [];
  const openIndex = breaks.findIndex((item) => !item.endedAt);
  if (action === 'break-start') {
    if (openIndex !== -1) throw new DomainError('A break is already active.', 409);
    breaks.push({ startedAt: now, endedAt: null });
  } else {
    if (openIndex === -1) throw new DomainError('There is no active break to end.', 409);
    breaks[openIndex] = { ...breaks[openIndex], endedAt: now };
  }

  const row = unwrapData(await db.from('staff_attendance').update({
    breaks,
    updated_at: now,
  }).eq('id', active.id).eq('restaurant_id', actor.restaurantId)
    .is('clock_out_at', null).select('*').single<AttendanceRow>(),
  'staffAttendanceBreak');
  return mapAttendance(row);
}

export async function correctAttendance(
  actor: ActiveMembershipContext,
  attendanceId: string,
  rawInput: unknown
) {
  if (actor.role !== 'OWNER' && actor.role !== 'MANAGER') {
    throw new DomainError('Only owners and managers can correct attendance.', 403);
  }
  if (!rawInput || typeof rawInput !== 'object') throw new DomainError('Correction details are required.', 400);
  const input = rawInput as Record<string, unknown>;
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 5 || reason.length > 500) {
    throw new DomainError('Provide a correction reason (5–500 characters).', 400);
  }
  const db = requireSupabaseDb();
  const before = unwrapMaybe(await db.from('staff_attendance').select('*')
    .eq('id', attendanceId).eq('restaurant_id', actor.restaurantId)
    .maybeSingle<AttendanceRow>(), 'findAttendanceToCorrect');
  if (!before) throw new DomainError('Attendance record not found.', 404);

  const clockInAt = input.clockInAt === undefined ? before.clock_in_at : iso(input.clockInAt, 'clock-in');
  const clockOutAt = input.clockOutAt === undefined || input.clockOutAt === null
    ? null : iso(input.clockOutAt, 'clock-out');
  if (clockOutAt && Date.parse(clockOutAt) < Date.parse(clockInAt)) {
    throw new DomainError('Clock-out must be at or after clock-in.', 400);
  }
  if (clockOutAt && before.breaks.some((item) => !item.endedAt)) {
    throw new DomainError('Close the active break before closing this attendance record.', 409);
  }

  const after = unwrapData(await db.from('staff_attendance').update({
    clock_in_at: clockInAt,
    clock_out_at: clockOutAt,
    correction_reason: reason,
    corrected_at: new Date().toISOString(),
    corrected_by: actor.userId,
    updated_at: new Date().toISOString(),
  }).eq('id', attendanceId).eq('restaurant_id', actor.restaurantId)
    .select('*').single<AttendanceRow>(), 'correctStaffAttendance');

  unwrapData(await db.from('staff_attendance_audit').insert({
    restaurant_id: actor.restaurantId,
    attendance_id: attendanceId,
    actor_user_id: actor.userId,
    actor_member_id: actor.memberId,
    reason,
    before_record: before,
    after_record: after,
  }).select('id').single(), 'auditStaffAttendanceCorrection');

  return mapAttendance(after);
}
