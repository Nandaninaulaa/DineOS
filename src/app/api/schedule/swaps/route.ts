import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { listSwapWorkspace, changeShiftSwap } from '@/services/scheduling/swaps';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(['OWNER','MANAGER','WAITER','KITCHEN']);
    return NextResponse.json(await listSwapWorkspace(actor), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return jsonError(error); }
}
export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER','MANAGER','WAITER','KITCHEN']);
    return NextResponse.json({ result: await changeShiftSwap(actor, await request.json()) });
  } catch (error) { return jsonError(error); }
}
