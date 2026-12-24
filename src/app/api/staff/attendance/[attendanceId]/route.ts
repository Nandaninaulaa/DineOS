import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { correctAttendance } from '@/services/attendance';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ attendanceId: string }> }
) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER']);
    const { attendanceId } = await context.params;
    const body = await request.json();
    return NextResponse.json({
      record: await correctAttendance(actor, attendanceId, body),
    });
  } catch (error) {
    return jsonError(error);
  }
}
