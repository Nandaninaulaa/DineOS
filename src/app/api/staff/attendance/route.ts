import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { listAttendance, recordAttendanceEvent } from '@/services/attendance';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER', 'WAITER', 'KITCHEN']);
    const requestedScope = new URL(request.url).searchParams.get('scope');
    const scope: 'self' | 'restaurant' = requestedScope === 'restaurant' ? 'restaurant' : 'self';
    return NextResponse.json(await listAttendance(actor, scope));
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER', 'WAITER', 'KITCHEN']);
    const body = await request.json();
    return NextResponse.json({ record: await recordAttendanceEvent(actor, body.action) });
  } catch (error) {
    return jsonError(error);
  }
}
