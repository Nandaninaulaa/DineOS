import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { getFeedbackFollowUp, updateFeedbackFollowUp } from '@/services/feedback/follow-up';

type RouteContext = { params: Promise<{ feedbackId: string }> };

export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.FEEDBACK_VIEW);
    const { feedbackId } = await params;
    const data = await getFeedbackFollowUp(actor.restaurantId, feedbackId);
    return NextResponse.json({ followUp: data });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.FEEDBACK_VIEW);
    const { feedbackId } = await params;
    const body = await request.json();
    const followUp = await updateFeedbackFollowUp(actor, feedbackId, {
      status: body.status,
      assigneeMemberId: body.assigneeMemberId,
    });
    return NextResponse.json({ followUp });
  } catch (err) {
    return jsonError(err);
  }
}
