import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { DomainError } from '@/lib/errors';
import { dateSchema } from '@/services/scheduling/logic';
import { getOwnSchedule } from '@/services/scheduling';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER','MANAGER','WAITER','KITCHEN']);
    const date = new URL(request.url).searchParams.get('date') || undefined;
    if (date && !dateSchema.safeParse(date).success) throw new DomainError('Invalid date.', 400);
    return NextResponse.json(await getOwnSchedule(actor, date), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) { return jsonError(err); }
}
