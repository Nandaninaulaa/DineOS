import 'server-only';
import { z } from 'zod';
import { requireSupabaseDb, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { sendAnalyticsReportEmail } from '@/lib/email/smtp';
import { getRestaurantAnalytics, getRestaurantTimeZone } from '@/services/analytics';
import { resolveAnalyticsRange } from '@/services/analytics/logic';

export const scheduleSchema = z.object({
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  weekday: z.number().int().min(1).max(7).optional(),
  monthDay: z.number().int().min(1).max(28).optional(),
  periodDays: z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90)]),
  reportTypes: z.array(z.enum(['OVERVIEW', 'REVENUE', 'ORDERS', 'POPULAR_ITEMS'])).min(1).max(4),
  recipientMemberId: z.string().uuid(),
}).superRefine((value, ctx) => {
  if (value.frequency === 'WEEKLY' && value.weekday === undefined) ctx.addIssue({ code: 'custom', path: ['weekday'], message: 'Choose a weekday.' });
  if (value.frequency === 'MONTHLY' && value.monthDay === undefined) ctx.addIssue({ code: 'custom', path: ['monthDay'], message: 'Choose a day of the month.' });
});

type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';
type Schedule = {
  id: string; restaurant_id: string; recipient_member_id: string; frequency: Frequency;
  send_time: string; weekday: number | null; month_day: number | null; period_days: number;
  report_types: string[]; timezone: string; is_active: boolean; next_run_at: string;
};

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const part = (name: string) => parts.find((p) => p.type === name)?.value ?? '00';
  return { year: Number(part('year')), month: Number(part('month')), day: Number(part('day')),
    hour: Number(part('hour')), minute: Number(part('minute')), second: Number(part('second')) };
}

function localDateString(date: Date, timeZone: string) {
  const p = localParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function localDateTimeToUtc(date: string, time: string, timeZone: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let candidate = target;
  for (let i = 0; i < 4; i += 1) {
    const p = localParts(new Date(candidate), timeZone);
    const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const delta = target - represented;
    if (delta === 0) return new Date(candidate);
    candidate += delta;
  }
  const final = localParts(new Date(candidate), timeZone);
  if (final.year !== year || final.month !== month || final.day !== day || final.hour !== hour || final.minute !== minute) {
    // A spring-forward transition can skip the configured wall-clock time.
    // Move to the first valid minute later on that same local date.
    let best: { instant: number; minute: number } | null = null;
    const desiredMinute = hour * 60 + minute;
    for (let offset = -180; offset <= 180; offset += 1) {
      const instant = candidate + offset * 60_000;
      const p = localParts(new Date(instant), timeZone);
      const localMinute = p.hour * 60 + p.minute;
      if (p.year !== year || p.month !== month || p.day !== day || localMinute < desiredMinute) continue;
      if (!best || localMinute < best.minute || (localMinute === best.minute && instant < best.instant)) {
        best = { instant, minute: localMinute };
      }
    }
    if (best) return new Date(best.instant);
    throw new DomainError('The selected local time does not exist in this timezone.', 400);
  }
  return new Date(candidate);
}

function addLocalDays(date: string, count: number) {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}

export function nextRunAfter(after: Date, schedule: Pick<Schedule, 'frequency' | 'send_time' | 'weekday' | 'month_day' | 'timezone'>) {
  const p = localParts(after, schedule.timezone);
  let date = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  const time = schedule.send_time.slice(0, 5);
  const sameDayRun = localDateTimeToUtc(date, time, schedule.timezone);

  if (schedule.frequency === 'DAILY') {
    if (sameDayRun <= after) date = addLocalDays(date, 1);
    return localDateTimeToUtc(date, time, schedule.timezone);
  }

  if (schedule.frequency === 'WEEKLY') {
    const currentWeekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
    let delta = ((schedule.weekday ?? 1) - currentWeekday + 7) % 7;
    if (delta === 0 && sameDayRun <= after) delta = 7;
    if (delta > 0) date = addLocalDays(date, delta);
    return localDateTimeToUtc(date, time, schedule.timezone);
  }

  const targetDay = schedule.month_day ?? 1;
  const month = new Date(`${date}T00:00:00Z`);
  month.setUTCDate(1);
  if (p.day > targetDay || (p.day === targetDay && sameDayRun <= after)) {
    month.setUTCMonth(month.getUTCMonth() + 1);
  }
  date = `${month.getUTCFullYear()}-${String(month.getUTCMonth() + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
  return localDateTimeToUtc(date, time, schedule.timezone);
}

function money(value: number, currency: string) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(value / 100);
}

export async function listReportRecipients(restaurantId: string) {
  const db = requireSupabaseDb();
  const members = unwrapList(await db.from('restaurant_members')
    .select('id,user_id,role').eq('restaurant_id', restaurantId).eq('status', 'ACTIVE')
    .neq('role', 'CUSTOMER').returns<Array<{ id: string; user_id: string; role: string }>>(), 'reportRecipients');
  const profiles = members.length ? unwrapList(await db.from('profiles').select('id,full_name,email')
    .in('id', members.map((m) => m.user_id)).returns<Array<{ id: string; full_name: string | null; email: string | null }>>(), 'reportRecipientProfiles') : [];
  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const recipients = await Promise.all(members.map(async (member) => {
    const profile = profileById.get(member.user_id);
    if (!profile?.email) return null;
    const authUser = await db.auth.admin.getUserById(member.user_id);
    if (authUser.error || !authUser.data.user?.email_confirmed_at ||
        authUser.data.user.email?.toLowerCase() !== profile.email.toLowerCase()) return null;
    return { memberId: member.id, name: profile.full_name || profile.email, email: profile.email, role: member.role };
  }));
  return recipients.filter((r): r is NonNullable<typeof r> => r !== null);
}

export async function listReportSchedules(restaurantId: string) {
  const db = requireSupabaseDb();
  const schedules = unwrapList(await db.from('analytics_report_schedules').select('*')
    .eq('restaurant_id', restaurantId).order('created_at', { ascending: false }).returns<Schedule[]>(), 'reportSchedules');
  const recipients = await listReportRecipients(restaurantId);
  const recipientByMember = new Map(recipients.map((r) => [r.memberId, r]));
  return schedules.map((schedule) => ({
    ...schedule,
    recipient: recipientByMember.get(schedule.recipient_member_id) ?? null,
  }));
}

export async function saveReportSchedule(restaurantId: string, actorUserId: string, raw: unknown, id?: string) {
  const parsed = scheduleSchema.safeParse(raw);
  if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message || 'Invalid report schedule.', 400);
  const input = parsed.data;
  if ((input.frequency === 'WEEKLY' && input.weekday === undefined) ||
      (input.frequency === 'MONTHLY' && input.monthDay === undefined)) throw new DomainError('A recurrence day is required.', 400);
  const recipients = await listReportRecipients(restaurantId);
  if (!recipients.some((r) => r.memberId === input.recipientMemberId)) {
    throw new DomainError('Recipient must be an active staff member with a verified email.', 400);
  }
  const timezone = await getRestaurantTimeZone(restaurantId);
  const schedule = {
    restaurant_id: restaurantId,
    created_by: actorUserId,
    recipient_member_id: input.recipientMemberId,
    frequency: input.frequency,
    send_time: input.sendTime,
    weekday: input.frequency === 'WEEKLY' ? input.weekday : null,
    month_day: input.frequency === 'MONTHLY' ? input.monthDay : null,
    period_days: input.periodDays,
    report_types: input.reportTypes,
    timezone,
    next_run_at: nextRunAfter(new Date(), {
      frequency: input.frequency, send_time: input.sendTime,
      weekday: input.weekday ?? null, month_day: input.monthDay ?? null, timezone,
    }).toISOString(),
    updated_at: new Date().toISOString(),
  };
  const db = requireSupabaseDb();
  if (id) {
    const existing = unwrapMaybe(await db.from('analytics_report_schedules').select('id')
      .eq('id', id).eq('restaurant_id', restaurantId).maybeSingle<{ id: string }>(), 'reportScheduleLookup');
    if (!existing) throw new DomainError('Report schedule not found.', 404);
    const result = await db.from('analytics_report_schedules').update(schedule).eq('id', id)
      .eq('restaurant_id', restaurantId).select('*').single();
    if (result.error) throw new DomainError('Unable to update report schedule.', 500);
    return result.data;
  }
  const result = await db.from('analytics_report_schedules').insert({ ...schedule, is_active: true }).select('*').single();
  if (result.error) throw new DomainError('Unable to create report schedule.', 500);
  return result.data;
}

export async function mutateReportSchedule(restaurantId: string, id: string, action: 'PAUSE' | 'RESUME' | 'DELETE') {
  const db = requireSupabaseDb();
  const query = db.from('analytics_report_schedules').select('id').eq('id', id).eq('restaurant_id', restaurantId).maybeSingle<{ id: string }>();
  if (!unwrapMaybe(await query, 'reportScheduleLookup')) throw new DomainError('Report schedule not found.', 404);
  if (action === 'DELETE') {
    const result = await db.from('analytics_report_schedules').delete().eq('id', id).eq('restaurant_id', restaurantId);
    if (result.error) throw new DomainError('Unable to delete report schedule.', 500);
    return { id, deleted: true };
  }
  const result = await db.from('analytics_report_schedules').update({ is_active: action === 'RESUME', updated_at: new Date().toISOString() })
    .eq('id', id).eq('restaurant_id', restaurantId).select('id,is_active,next_run_at').single();
  if (result.error) throw new DomainError('Unable to update report schedule.', 500);
  return result.data;
}

export async function processDueAnalyticsReports(now = new Date()) {
  const db = requireSupabaseDb();
  const due = unwrapList(await db.from('analytics_report_schedules').select('*')
    .eq('is_active', true).lte('next_run_at', now.toISOString()).order('next_run_at').limit(20)
    .returns<Schedule[]>(), 'dueAnalyticsReports');
  let sent = 0;
  let failed = 0;
  for (const schedule of due) {
    const scheduledFor = schedule.next_run_at;
    const inserted = await db.from('analytics_report_deliveries').insert({
      schedule_id: schedule.id, restaurant_id: schedule.restaurant_id,
      scheduled_for: scheduledFor, status: 'PROCESSING', attempt_count: 1,
    }).select('id').maybeSingle<{ id: string }>();
    // Unique occurrence keys prevent duplicate sends. Failed deliveries are
    // reclaimed with compare-and-set and retried no more than three times.
    let deliveryId: string | null = inserted.data?.id ?? null;
    let attemptCount = 1;
    if (inserted.error?.code === '23505') {
      const existing = unwrapMaybe(await db.from('analytics_report_deliveries')
        .select('id,status,attempt_count,attempted_at').eq('schedule_id', schedule.id)
        .eq('scheduled_for', scheduledFor).eq('restaurant_id', schedule.restaurant_id)
        .maybeSingle<{ id: string; status: string; attempt_count: number; attempted_at: string }>(), 'reportDeliveryRetryLookup');
      // PROCESSING is never reclaimed: the original worker may have sent SMTP
      // successfully without recording the result. Only definite pre-send failures retry.
      if (!existing) continue;
      if (existing.status === 'PROCESSING') {
        if (now.getTime() - new Date(existing.attempted_at).getTime() <= 15 * 60 * 1000) continue;
        const uncertain = await db.from('analytics_report_deliveries')
          .update({ status: 'UNKNOWN', failure_code: 'DELIVERY_OUTCOME_UNKNOWN' })
          .eq('id', existing.id).eq('restaurant_id', schedule.restaurant_id)
          .eq('status', 'PROCESSING').eq('attempt_count', existing.attempt_count)
          .select('id').maybeSingle<{ id: string }>();
        if (uncertain.error || !uncertain.data) continue;
      } else if (existing.status === 'FAILED' && existing.attempt_count < 3) {
        // Claim below using compare-and-set.
      } else if (existing.status !== 'SENT' && existing.status !== 'UNKNOWN' && existing.status !== 'FAILED') {
        continue;
      }
      if (existing.status !== 'FAILED' || existing.attempt_count >= 3) {
        await db.from('analytics_report_schedules').update({
          next_run_at: nextRunAfter(new Date(scheduledFor), schedule).toISOString(),
        }).eq('id', schedule.id).eq('restaurant_id', schedule.restaurant_id).eq('next_run_at', scheduledFor);
        continue;
      }
      attemptCount = existing.attempt_count + 1;
      const reclaimed = await db.from('analytics_report_deliveries')
        .update({ status: 'PROCESSING', attempt_count: attemptCount, attempted_at: now.toISOString(), failure_code: null })
        .eq('id', existing.id).eq('restaurant_id', schedule.restaurant_id).eq('status', existing.status).eq('attempted_at', existing.attempted_at).eq('attempt_count', existing.attempt_count)
        .select('id').maybeSingle<{ id: string }>();
      deliveryId = reclaimed.data?.id ?? null;
    } else if (inserted.error) {
      continue;
    }
    if (!deliveryId) continue;
    const nextRun = nextRunAfter(new Date(scheduledFor), schedule);
    let smtpStarted = false;
    try {
      const membership = unwrapMaybe(await db.from('restaurant_members').select('id,user_id,status')
        .eq('id', schedule.recipient_member_id).eq('restaurant_id', schedule.restaurant_id)
        .eq('status', 'ACTIVE').neq('role', 'CUSTOMER').maybeSingle<{ id: string; user_id: string; status: string }>(), 'reportRecipientMembership');
      if (!membership) throw new Error('RECIPIENT_UNAVAILABLE');
      const [profile, authUser, restaurant] = await Promise.all([
        db.from('profiles').select('email').eq('id', membership.user_id).maybeSingle<{ email: string | null }>(),
        db.auth.admin.getUserById(membership.user_id),
        db.from('restaurants').select('name,currency,timezone').eq('id', schedule.restaurant_id)
          .maybeSingle<{ name: string; currency: string; timezone: string }>(),
      ]);
      const email = profile.data?.email;
      if (profile.error || authUser.error || !authUser.data.user?.email_confirmed_at ||
          !email || authUser.data.user.email?.toLowerCase() !== email.toLowerCase()) {
        throw new Error('RECIPIENT_UNVERIFIED');
      }
      if (restaurant.error || !restaurant.data) throw new Error('RESTAURANT_UNAVAILABLE');
      const restaurantInfo = restaurant.data;
      const localRunDate = localDateString(new Date(scheduledFor), schedule.timezone);
      const toDate = addLocalDays(localRunDate, -1);
      const fromDate = addLocalDays(toDate, -(schedule.period_days - 1));
      const resolved = resolveAnalyticsRange({ range: 'custom', from: fromDate, to: toDate }, { timeZone: schedule.timezone });
      if (!resolved.ok) throw new Error('REPORT_RANGE_INVALID');
      const analytics = await getRestaurantAnalytics(schedule.restaurant_id, {
        from: resolved.range.from, to: resolved.range.to, timeZone: schedule.timezone,
      });
      const metrics: Array<{ label: string; value: string }> = [];
      if (schedule.report_types.includes('OVERVIEW') || schedule.report_types.includes('REVENUE')) {
        metrics.push({ label: 'Verified revenue (after refunds)', value: money(analytics.verifiedRevenuePaise, restaurantInfo.currency || 'INR') });
      }
      if (schedule.report_types.includes('OVERVIEW') || schedule.report_types.includes('ORDERS')) {
        metrics.push({ label: 'Orders', value: String(analytics.totalOrders) });
        metrics.push({ label: 'Completed orders', value: String(analytics.completedOrders) });
        metrics.push({ label: 'Cancelled orders', value: String(analytics.cancelledOrders) });
        metrics.push({ label: 'Average order value', value: money(analytics.averageOrderValuePaise, restaurantInfo.currency || 'INR') });
      }
      if (schedule.report_types.includes('OVERVIEW')) {
        metrics.push({ label: 'Low-stock ingredients', value: String(analytics.lowStockCount) });
        metrics.push({ label: 'Average customer rating', value: analytics.averageRating === null ? 'No ratings' : String(analytics.averageRating) });
      }
      if (schedule.report_types.includes('POPULAR_ITEMS')) {
        analytics.popularMenuItems.slice(0, 5).forEach((item, index) =>
          metrics.push({ label: `Popular item ${index + 1}: ${item.name}`, value: `${item.quantity} sold · ${money(item.revenuePaise, restaurantInfo.currency || 'INR')}` }));
      }
      smtpStarted = true;
      const result = await sendAnalyticsReportEmail({
        to: email, restaurantName: restaurantInfo.name,
        periodLabel: `${fromDate} to ${toDate} (${schedule.timezone})`,
        reportTitle: 'Scheduled analytics report', metrics,
      });
      if (!result.sent) {
        if (result.reason === 'SMTP_NOT_CONFIGURED') smtpStarted = false;
        throw new Error(result.reason || 'SMTP_SEND_FAILED');
      }
      const finalized = await db.from('analytics_report_deliveries').update({ status: 'SENT', sent_at: new Date().toISOString(), failure_code: null })
        .eq('id', deliveryId).eq('restaurant_id', schedule.restaurant_id).eq('attempt_count', attemptCount)
        .in('status', ['PROCESSING', 'UNKNOWN']).select('id').maybeSingle();
      if (finalized.error || !finalized.data) throw new Error('DELIVERY_OUTCOME_UNKNOWN');
      await db.from('analytics_report_schedules').update({ last_sent_at: new Date().toISOString(), next_run_at: nextRun.toISOString() })
        .eq('id', schedule.id).eq('restaurant_id', schedule.restaurant_id).eq('next_run_at', scheduledFor);
      sent += 1;
    } catch (error) {
      const code = error instanceof Error && ['RECIPIENT_UNAVAILABLE','RECIPIENT_UNVERIFIED','RESTAURANT_UNAVAILABLE','REPORT_RANGE_INVALID','SMTP_NOT_CONFIGURED','SMTP_SEND_FAILED'].includes(error.message)
        ? error.message : 'REPORT_DELIVERY_FAILED';
      await db.from('analytics_report_deliveries').update({ status: smtpStarted ? 'UNKNOWN' : 'FAILED', failure_code: smtpStarted ? 'DELIVERY_OUTCOME_UNKNOWN' : code })
        .eq('id', deliveryId).eq('restaurant_id', schedule.restaurant_id).eq('status', 'PROCESSING').eq('attempt_count', attemptCount);
      await db.from('analytics_report_schedules').update({
        next_run_at: !smtpStarted && attemptCount < 3 ? scheduledFor : nextRun.toISOString(),
      }).eq('id', schedule.id).eq('restaurant_id', schedule.restaurant_id).eq('next_run_at', scheduledFor);
      failed += 1;
    }
  }
  return { processed: due.length, sent, failed };
}
