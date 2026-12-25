import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { getOwnAvailability, saveOwnAvailability } from '@/services/scheduling';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(['OWNER','MANAGER','WAITER','KITCHEN']);
    return NextResponse.json(await getOwnAvailability(actor), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) { return jsonError(err); }
}
export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER','MANAGER','WAITER','KITCHEN']);
    return NextResponse.json({ result: await saveOwnAvailability(actor, await request.json()) });
  } catch (err) { return jsonError(err); }
}
