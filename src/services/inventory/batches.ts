import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { addDays, localDate } from '@/services/scheduling/logic';
import { z } from 'zod';
import type { PostgrestError } from '@supabase/supabase-js';
import { createOrTouchAlert } from '@/services/alerts';
import { buildAlertDedupeKey } from '@/services/orders/logic';

const uuid = z.string().uuid();
const quantity = z.number().positive().max(999999999.999)
  .refine(value => Math.abs(value * 1000 - Math.round(value * 1000)) < 0.0001,
    'Use at most three decimal places.');
const legacyAssignment = z.object({
  action: z.literal('ASSIGN_LEGACY'), ingredientId: uuid, requestId: uuid,
  quantity, lotReference: z.string().trim().max(120).nullable().optional(),
  receivedAt: z.iso.datetime({ offset: true }), expiresOn: z.iso.date().nullable().optional(),
  unitCostPaise: z.number().int().min(0).max(2147483647),
});
const batchWastage = z.object({
  action: z.literal('WASTE'), ingredientId: uuid, batchId: uuid,
  quantity, reason: z.enum(['SPOILAGE','EXPIRY','DAMAGE','PREPARATION_ERROR','OTHER']),
  notes: z.string().trim().max(1000).optional(),
});
const commandSchema = z.discriminatedUnion('action',[legacyAssignment,batchWastage]);
const warningSchema = z.object({ warningDays: z.number().int().min(1).max(365) });
type Ingredient = { id:string; name:string; unit:string; is_active:boolean };
type Inventory = { ingredient_id:string; current_quantity:number|string };
type Batch = {
  id:string; restaurant_id:string; ingredient_id:string; lot_reference:string|null;
  received_quantity:number|string; remaining_quantity:number|string;
  received_at:string|null; expires_on:string|null;
  unit_cost_paise_snapshot:number|null; source:'LEGACY'|'MANUAL'|'RECEIPT';
  purchase_receipt_id:string|null; purchase_order_line_id:string|null;
};
async function pages<T>(read:(from:number,to:number)=>PromiseLike<{
  data:T[]|null;error:PostgrestError|null;
}>,context:string):Promise<T[]>{
  const rows:T[]=[];
  for(let from=0;;from+=1000){
    const page=unwrapList(await read(from,from+999),context);
    rows.push(...page);
    if(page.length<1000)return rows;
  }
}
export async function listIngredientBatches(restaurantId:string) {
  const db=requireSupabaseDb();
  const [restaurant,ingredients,inventory,batches]=await Promise.all([
    unwrapMaybe(await db.from('restaurants').select('timezone,batch_expiry_warning_days')
      .eq('id',restaurantId).maybeSingle<{
        timezone:string;batch_expiry_warning_days:number
      }>(),'batchRestaurant'),
    pages<Ingredient>((from,to)=>db.from('ingredients')
      .select('id,name,unit,is_active').eq('restaurant_id',restaurantId)
      .order('name').order('id').range(from,to).returns<Ingredient[]>(),'batchIngredients'),
    pages<Inventory>((from,to)=>db.from('inventory')
      .select('ingredient_id,current_quantity').eq('restaurant_id',restaurantId)
      .order('ingredient_id').range(from,to).returns<Inventory[]>(),'batchInventory'),
    pages<Batch>((from,to)=>db.from('inventory_batches').select('*')
      .eq('restaurant_id',restaurantId).order('ingredient_id').order('id')
      .range(from,to).returns<Batch[]>(),'inventoryBatches'),
  ]);
  if(!restaurant)throw new DomainError('Restaurant not found.',404);
  const today=localDate(new Date(),restaurant.timezone||'UTC');
  const warningDays=restaurant.batch_expiry_warning_days;
  const deadline=addDays(today,warningDays);
  const inventoryById=new Map(inventory.map(i=>[i.ingredient_id,Number(i.current_quantity)]));
  const batchesByIngredient=new Map<string,typeof resultBatches>();
  const resultBatches=batches.map(batch=>{
    const remaining=Number(batch.remaining_quantity);
    const status=remaining<=0?'DEPLETED':batch.expires_on&&batch.expires_on<today?'EXPIRED':
      batch.expires_on&&batch.expires_on<=deadline?'SOON':
      batch.expires_on?'FRESH':'UNDATED';
    return {...batch,remainingQuantity:remaining,receivedQuantity:Number(batch.received_quantity),status};
  });
  for(const batch of resultBatches){
    const group=batchesByIngredient.get(batch.ingredient_id)||[];
    group.push(batch);batchesByIngredient.set(batch.ingredient_id,group);
  }
  const groups=ingredients.map(ingredient=>{
    const lots=batchesByIngredient.get(ingredient.id)||[];
    const sum=(predicate:(b:(typeof resultBatches)[number])=>boolean)=>
      Number(lots.filter(predicate).reduce((total,b)=>total+b.remainingQuantity,0).toFixed(3));
    const totalOnHand=inventoryById.get(ingredient.id)||0;
    return {
      ingredientId:ingredient.id,ingredientName:ingredient.name,unit:ingredient.unit,
      isActive:ingredient.is_active,totalOnHand,
      expiredQuantity:sum(b=>b.status==='EXPIRED'),
      soonQuantity:sum(b=>b.status==='SOON'),
      legacyQuantity:sum(b=>b.source==='LEGACY'),
      usableQuantity:sum(b=>b.remainingQuantity>0&&b.status!=='EXPIRED'),
      batches:lots.sort((a,b)=>{
        const ae=a.expires_on||'9999-12-31';const be=b.expires_on||'9999-12-31';
        return ae.localeCompare(be)||a.id.localeCompare(b.id);
      }),
    };
  });
  return {today,warningDays,deadline,groups};
}

export async function setExpiryWarningDays(actor:ActiveMembershipContext,raw:unknown){
  const parsed=warningSchema.safeParse(raw);
  if(!parsed.success)throw new DomainError('Choose a warning window of 1 to 365 days.',400);
  const row=unwrapMaybe(await requireSupabaseDb().from('restaurants')
    .update({batch_expiry_warning_days:parsed.data.warningDays})
    .eq('id',actor.restaurantId).select('batch_expiry_warning_days')
    .maybeSingle<{batch_expiry_warning_days:number}>(),'setExpiryWarningDays');
  if(!row)throw new DomainError('Restaurant not found.',404);
  return {warningDays:row.batch_expiry_warning_days};
}

export async function changeInventoryBatch(actor:ActiveMembershipContext,raw:unknown){
  const parsed=commandSchema.safeParse(raw);
  if(!parsed.success)throw new DomainError(parsed.error.issues[0]?.message||'Invalid batch operation.',400);
  const input=parsed.data,db=requireSupabaseDb();
  if(input.action==='ASSIGN_LEGACY'){
    return unwrapData(await db.rpc('rpc_assign_legacy_inventory_batch',{
      p_restaurant:actor.restaurantId,p_ingredient:input.ingredientId,
      p_actor_user:actor.userId,p_actor_member:actor.memberId,
      p_request_id:input.requestId,p_qty:input.quantity,
      p_lot:input.lotReference||null,p_received_at:input.receivedAt,
      p_expires_on:input.expiresOn||null,p_cost:input.unitCostPaise,
    }),'assignLegacyBatch');
  }
  const result=unwrapData<{ nextQty:number; nextThreshold:number; ingredient:{id:string;name:string;unit:string} }>(
    await db.rpc('rpc_waste_inventory_batch',{
      p_restaurant:actor.restaurantId,p_ingredient:input.ingredientId,
      p_batch:input.batchId,p_actor_user:actor.userId,
      p_actor_member:actor.memberId,p_qty:input.quantity,
      p_reason:input.reason,p_notes:input.notes||null,
    }),'wasteInventoryBatch');
  if(result.nextQty<=result.nextThreshold){
    await createOrTouchAlert({
      restaurantId:actor.restaurantId,type:'LOW_STOCK',
      title:`Low stock: ${result.ingredient.name}`,
      description:`${result.ingredient.name} is at ${Number(result.nextQty).toFixed(3)} ${result.ingredient.unit} after batch wastage.`,
      relatedEntityType:'ingredient',relatedEntityId:result.ingredient.id,
      dedupeKey:buildAlertDedupeKey('LOW_STOCK',result.ingredient.id),
    });
  }
  return result;
}
