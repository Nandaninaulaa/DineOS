import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { updateStation } from '@/services/stations';

export async function PATCH(request:Request,ctx:{params:Promise<{stationId:string}>}) {
  try {
    const actor=await requireRestaurantAccess(['OWNER','MANAGER'],PERMISSIONS.MENU_MANAGE);
    const {stationId}=await ctx.params;
    return NextResponse.json({station:await updateStation(actor,stationId,await request.json())});
  } catch(e){return jsonError(e);}
}
