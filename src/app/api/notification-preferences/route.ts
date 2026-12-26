import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { DomainError } from '@/lib/errors';
import { getNotificationSettings, saveNotificationSettings } from '@/services/notifications/preferences-data';
import type { Workflow } from '@/services/notifications/preferences';

function workflowOf(value: unknown): Workflow {
  if (value !== 'KITCHEN' && value !== 'FLOOR') throw new DomainError('Invalid workflow.', 400);
  return value;
}
export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['KITCHEN', 'WAITER', 'MANAGER', 'OWNER']);
    return NextResponse.json(await getNotificationSettings(actor, workflowOf(new URL(request.url).searchParams.get('workflow'))));
  } catch (err) { return jsonError(err); }
}
export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['KITCHEN', 'WAITER', 'MANAGER', 'OWNER']);
    const body = await request.json() as { workflow?: unknown; scope?: unknown; preferences?: unknown };
    if (body.scope !== 'personal' && body.scope !== 'defaults') throw new DomainError('Invalid preference scope.', 400);
    return NextResponse.json(await saveNotificationSettings(actor, workflowOf(body.workflow), body.scope, body.preferences));
  } catch (err) { return jsonError(err); }
}
