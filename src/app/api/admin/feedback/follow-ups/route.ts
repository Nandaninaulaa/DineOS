import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { listFeedbackFollowUps } from '@/services/feedback/follow-up';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.FEEDBACK_VIEW);
    const url = new URL(request.url);
    const followUps = await listFeedbackFollowUps(actor.restaurantId, {
      status: url.searchParams.get('status'),
      assigneeMemberId: url.searchParams.get('assigneeMemberId'),
    });
    return NextResponse.json({ followUps });
  } catch (err) {
    return jsonError(err);
  }
}
