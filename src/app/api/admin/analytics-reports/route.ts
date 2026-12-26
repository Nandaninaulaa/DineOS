import { NextResponse } from 'next/server';
import { requireAuth, requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { listReportRecipients, listReportSchedules, saveReportSchedule } from '@/services/analytics-reports';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.ANALYTICS_VIEW);
    const [schedules, recipients] = await Promise.all([
      listReportSchedules(actor.restaurantId),
      listReportRecipients(actor.restaurantId),
    ]);
    return NextResponse.json({ schedules, recipients }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return jsonError(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.ANALYTICS_VIEW);
    const user = await requireAuth();
    if (actor.authMethod !== 'SUPABASE' || user.id !== actor.userId || !user.emailConfirmedAt) throw new DomainError('Sign in with the verified account that owns this restaurant membership to manage scheduled reports.', 403);
    const body = await request.json() as { id?: string };
    const schedule = await saveReportSchedule(actor.restaurantId, actor.userId, body, body.id);
    return NextResponse.json({ schedule }, { status: body.id ? 200 : 201 });
  } catch (error) { return jsonError(error); }
}
