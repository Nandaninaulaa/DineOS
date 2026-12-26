import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { createStation, getStationConfiguration } from '@/services/stations';

export async function GET() {
  try {
    const actor=await requireRestaurantAccess(['OWNER','MANAGER'],PERMISSIONS.MENU_MANAGE);
    return NextResponse.json(await getStationConfiguration(actor));
  } catch(e){return jsonError(e);}
}
export async function POST(request:Request) {
  try {
    const actor=await requireRestaurantAccess(['OWNER','MANAGER'],PERMISSIONS.MENU_MANAGE);
    return NextResponse.json({station:await createStation(actor,await request.json())},{status:201});
  } catch(e){return jsonError(e);}
}
