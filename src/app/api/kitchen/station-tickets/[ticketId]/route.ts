import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { transitionStationTicket } from '@/services/stations';

export async function PATCH(request:Request,ctx:{params:Promise<{ticketId:string}>}) {
  try {
    const actor=await requireRestaurantAccess(['KITCHEN','MANAGER','OWNER'],PERMISSIONS.ORDERS_KITCHEN_UPDATE);
    const {ticketId}=await ctx.params;
    return NextResponse.json({order:await transitionStationTicket(actor,ticketId,await request.json())});
  }catch(e){return jsonError(e);}
}
