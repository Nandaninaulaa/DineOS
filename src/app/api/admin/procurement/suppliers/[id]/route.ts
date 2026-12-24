import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { DomainError } from '@/lib/errors';
import { saveSupplier } from '@/services/procurement';
import { idSchema } from '@/services/procurement/logic';

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_MANAGE);
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) throw new DomainError('Invalid supplier ID.', 400);
    return NextResponse.json({ supplier: await saveSupplier(actor, id, await request.json()) });
  } catch (err) { return jsonError(err); }
}
