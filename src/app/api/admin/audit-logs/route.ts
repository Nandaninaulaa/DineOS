import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { staffAuditLogQuerySchema } from '@/lib/validations/schemas';
import { listRestaurantAuditLogs } from '@/services/audit';

const QUERY_KEYS = ['from', 'to', 'action', 'actorUserId', 'page', 'pageSize'] as const;

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER']);
    const params = new URL(request.url).searchParams;
    const rawQuery: Record<string, string> = {};

    // Only known filter keys are read; a client-supplied restaurantId is ignored.
    for (const key of QUERY_KEYS) {
      const value = params.get(key);
      if (value !== null && value.trim() !== '') {
        rawQuery[key] = value;
      }
    }

    const parsed = staffAuditLogQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new DomainError(
        parsed.error.issues[0]?.message || 'Invalid audit log query parameters.',
        400
      );
    }

    const data = await listRestaurantAuditLogs(actor.restaurantId, parsed.data);
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return jsonError(err);
  }
}
