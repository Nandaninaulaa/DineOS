import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { mutateReportSchedule } from '@/services/analytics-reports';

const bodySchema = z.object({
  id: z.string().uuid(),
  action: z.enum(['PAUSE', 'RESUME', 'DELETE']),
});

export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.ANALYTICS_VIEW);
    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: 'Invalid schedule action.' }, { status: 400 });
    return NextResponse.json({ result: await mutateReportSchedule(actor.restaurantId, parsed.data.id, parsed.data.action) });
  } catch (error) { return jsonError(error); }
}
