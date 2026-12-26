import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { setMenuStationMapping, setStaffStationMapping } from '@/services/stations';

export async function PUT(request:Request) {
  try {
    const actor=await requireRestaurantAccess(['OWNER','MANAGER'],PERMISSIONS.MENU_MANAGE);
    const body=await request.json();
    if(body?.type==='menu')return NextResponse.json(await setMenuStationMapping(actor,body));
    if(body?.type==='staff')return NextResponse.json(await setStaffStationMapping(actor,body));
    return NextResponse.json({error:'Mapping type must be menu or staff.'},{status:400});
  }catch(e){return jsonError(e);}
}
