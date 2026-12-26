import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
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
    const body = await request.json() as { id?: string };
    const schedule = await saveReportSchedule(actor.restaurantId, actor.userId, body, body.id);
    return NextResponse.json({ schedule }, { status: body.id ? 200 : 201 });
  } catch (error) { return jsonError(error); }
}
