import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { jsonError } from '@/lib/http/responses';
import { listIngredientBatches, setExpiryWarningDays, changeInventoryBatch } from '@/services/inventory/batches';

export async function GET(){
  try{
    const actor=await requireRestaurantAccess(
      ['OWNER','MANAGER','KITCHEN'],PERMISSIONS.INVENTORY_VIEW
    );
    const report=await listIngredientBatches(actor.restaurantId);
    return NextResponse.json(report,{headers:{'Cache-Control':'private, no-store'}});
  }catch(error){return jsonError(error);}
}
export async function PATCH(request:Request){
  try{
    const actor=await requireRestaurantAccess(
      ['OWNER','MANAGER'],PERMISSIONS.INVENTORY_MANAGE
    );
    return NextResponse.json(await setExpiryWarningDays(actor,await request.json()));
  }catch(error){return jsonError(error);}
}
export async function POST(request:Request){
  try{
    const actor=await requireRestaurantAccess(
      ['OWNER','MANAGER'],PERMISSIONS.INVENTORY_MANAGE
    );
    return NextResponse.json({result:await changeInventoryBatch(actor,await request.json())});
  }catch(error){return jsonError(error);}
}
