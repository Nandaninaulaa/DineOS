import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { DomainError } from '@/lib/errors';
import { changePurchaseOrder } from '@/services/procurement';
import { idSchema, orderActionSchema } from '@/services/procurement/logic';

type Context = { params: Promise<{ id: string }> };
async function access(context: Context) {
  const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_MANAGE);
  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) throw new DomainError('Invalid order ID.', 400);
  return { actor, id };
}
export async function PATCH(request: Request, context: Context) {
  try {
    const { actor, id } = await access(context);
    return NextResponse.json({ order: await changePurchaseOrder(actor, id, 'EDIT', await request.json()) });
  } catch (err) { return jsonError(err); }
}
export async function POST(request: Request, context: Context) {
  try {
    const { actor, id } = await access(context);
    const body = await request.json();
    const parsed = orderActionSchema.safeParse(body);
    if (!parsed.success) throw new DomainError('Invalid purchase order action.', 400);
    return NextResponse.json({ order: await changePurchaseOrder(actor, id, parsed.data.action, parsed.data) });
  } catch (err) { return jsonError(err); }
}
