import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { addFeedbackFollowUpNote } from '@/services/feedback/follow-up';

type RouteContext = { params: Promise<{ feedbackId: string }> };

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.FEEDBACK_VIEW);
    const { feedbackId } = await params;
    const body = await request.json();
    const followUp = await addFeedbackFollowUpNote(actor, feedbackId, body.note);
    return NextResponse.json({ followUp }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
