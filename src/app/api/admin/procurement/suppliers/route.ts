import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { saveSupplier } from '@/services/procurement';

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_MANAGE);
    return NextResponse.json({ supplier: await saveSupplier(actor, null, await request.json()) }, { status: 201 });
  } catch (err) { return jsonError(err); }
}
