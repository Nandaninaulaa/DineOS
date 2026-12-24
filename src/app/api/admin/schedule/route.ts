import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { DomainError } from '@/lib/errors';
import { getSchedule, changeSchedule } from '@/services/scheduling';
import { dateSchema, weekStart } from '@/services/scheduling/logic';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER','MANAGER'], PERMISSIONS.STAFF_MANAGE_FLOOR);
    const params = new URL(request.url).searchParams;
    const date = params.get('date') || undefined;
    const days = params.get('view') === 'day' ? 1 : 7;
    if (date && !dateSchema.safeParse(date).success) throw new DomainError('Invalid date.', 400);
    return NextResponse.json(await getSchedule(actor.restaurantId, date && days === 7 ? weekStart(date) : date, days),
      { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) { return jsonError(err); }
}
export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER','MANAGER'], PERMISSIONS.STAFF_MANAGE_FLOOR);
    return NextResponse.json({ result: await changeSchedule(actor, await request.json()) });
  } catch (err) { return jsonError(err); }
}
