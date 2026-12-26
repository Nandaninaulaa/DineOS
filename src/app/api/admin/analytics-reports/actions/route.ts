import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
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
    const user = await requireAuth();
    if (actor.authMethod !== 'SUPABASE' || user.id !== actor.userId || !user.emailConfirmedAt) throw new DomainError('Sign in with the verified account that owns this restaurant membership to manage scheduled reports.', 403);
    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: 'Invalid schedule action.' }, { status: 400 });
    return NextResponse.json({ result: await mutateReportSchedule(actor.restaurantId, parsed.data.id, parsed.data.action) });
  } catch (error) { return jsonError(error); }
}
