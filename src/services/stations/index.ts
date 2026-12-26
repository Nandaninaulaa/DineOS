import 'server-only';

import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { PERMISSIONS, hasPermission } from '@/lib/permissions/rbac';
import { buildAlertDedupeKey } from '@/services/orders/logic';
import { createOrTouchAlert } from '@/services/alerts';
import { canAdvanceStationTicket, type StationStatus } from './logic';

type StationRow = {
  id: string; restaurant_id: string; name: string; display_order: number;
  is_active: boolean; is_default: boolean;
};

function requireManager(actor: ActiveMembershipContext) {
  if (!['OWNER', 'MANAGER'].includes(actor.role) ||
      !hasPermission(actor.role, actor.permissions, PERMISSIONS.MENU_MANAGE)) {
    throw new DomainError('Only authorized managers can configure preparation stations.', 403);
  }
}

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function ids(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > 50 ||
      !input.every((id) => typeof id === 'string' && idPattern.test(id))) {
    throw new DomainError('Station IDs must be a list of valid UUIDs (maximum 50).', 400);
  }
  return Array.from(new Set(input));
}
function name(input: unknown): string {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > 80) {
    throw new DomainError('Station name must be 1–80 characters.', 400);
  }
  return input.trim();
}
function order(input: unknown): number {
  if (!Number.isInteger(input) || Number(input) < 0 || Number(input) > 10000) {
    throw new DomainError('Station display order must be an integer from 0 to 10000.', 400);
  }
  return Number(input);
}
export async function getStationConfiguration(actor: ActiveMembershipContext) {
  requireManager(actor);
  const db = requireSupabaseDb();
  const restaurantId = actor.restaurantId;
  const [stations, menuItems, kitchenMembers, menuMappings, staffMappings] = await Promise.all([
    db.from('preparation_stations').select('*').eq('restaurant_id', restaurantId)
      .order('display_order').order('name').returns<StationRow[]>(),
    db.from('menu_items').select('id,name').eq('restaurant_id', restaurantId)
      .eq('is_archived', false).order('name').returns<Array<{id:string;name:string}>>(),
    db.from('restaurant_members').select('id,user_id,role').eq('restaurant_id',restaurantId)
      .eq('status','ACTIVE').eq('role','KITCHEN').returns<Array<{id:string;user_id:string;role:string}>>(),
    db.from('preparation_station_menu_items').select('menu_item_id,station_id')
      .eq('restaurant_id',restaurantId).returns<Array<{menu_item_id:string;station_id:string}>>(),
    db.from('preparation_station_members').select('member_id,station_id')
      .eq('restaurant_id',restaurantId).returns<Array<{member_id:string;station_id:string}>>(),
  ]);
  return {
    stations: unwrapList(stations,'stationList').map(s=>({
      id:s.id,name:s.name,displayOrder:s.display_order,isActive:s.is_active,isDefault:s.is_default,
    })),
    menuItems: unwrapList(menuItems,'stationMenuItems'),
    kitchenMembers: unwrapList(kitchenMembers,'stationKitchenMembers'),
    menuMappings: unwrapList(menuMappings,'stationMenuMapping').map(r=>({menuItemId:r.menu_item_id,stationId:r.station_id})),
    staffMappings: unwrapList(staffMappings,'stationStaffMapping').map(r=>({memberId:r.member_id,stationId:r.station_id})),
  };
}

export async function createStation(actor: ActiveMembershipContext, raw: unknown) {
  requireManager(actor);
  if (!raw || typeof raw !== 'object') throw new DomainError('Station details required.',400);
  const body=raw as Record<string,unknown>;
  const db=requireSupabaseDb();
  const existing=unwrapList(await db.from('preparation_stations').select('id')
    .eq('restaurant_id',actor.restaurantId).returns<Array<{id:string}>>(),'stationCount');
  if(existing.length >= 30) throw new DomainError('A restaurant supports up to 30 stations.',409);
  const row=unwrapData(await db.from('preparation_stations').insert({
    restaurant_id:actor.restaurantId,
    name:name(body.name),
    display_order:body.displayOrder===undefined? existing.length : order(body.displayOrder),
  }).select('*').single<StationRow>(),'createStation');
  return {id:row.id,name:row.name,displayOrder:row.display_order,isActive:row.is_active};
}

export async function updateStation(actor: ActiveMembershipContext, stationId: string, raw: unknown) {
  requireManager(actor);
  if(!idPattern.test(stationId) || !raw || typeof raw!=='object') throw new DomainError('Invalid station update.',400);
  const body=raw as Record<string,unknown>;
  if (body.isActive!==undefined && typeof body.isActive!=='boolean') throw new DomainError('isActive must be boolean.',400);
  const updates:Record<string,unknown>={updated_at:new Date().toISOString()};
  if(body.name!==undefined)updates.name=name(body.name);
  if(body.displayOrder!==undefined)updates.display_order=order(body.displayOrder);
  if(body.isActive!==undefined)updates.is_active=body.isActive;
  const db=requireSupabaseDb();
  const row=unwrapMaybe(await db.from('preparation_stations').update(updates)
    .eq('id',stationId).eq('restaurant_id',actor.restaurantId)
    .select('*').maybeSingle<StationRow>(),'updateStation');
  if(!row) throw new DomainError('Station not found.',404);
  return {id:row.id,name:row.name,displayOrder:row.display_order,isActive:row.is_active};
}

export async function setMenuStationMapping(actor: ActiveMembershipContext, raw: unknown) {
  requireManager(actor);
  if(!raw || typeof raw!=='object')throw new DomainError('Mapping is required.',400);
  const body=raw as Record<string,unknown>;
  if(typeof body.menuItemId!=='string'||!idPattern.test(body.menuItemId))throw new DomainError('Invalid menu item.',400);
  const stationIds=ids(body.stationIds);
  unwrapVoid(await requireSupabaseDb().rpc('rpc_set_station_menu_mapping',{
    p_restaurant_id:actor.restaurantId,p_menu_item_id:body.menuItemId,p_station_ids:stationIds,
  }),'setStationMenuMapping');
  return {menuItemId:body.menuItemId,stationIds};
}

export async function setStaffStationMapping(actor: ActiveMembershipContext, raw: unknown) {
  requireManager(actor);
  if(!raw || typeof raw!=='object')throw new DomainError('Mapping is required.',400);
  const body=raw as Record<string,unknown>;
  if(typeof body.memberId!=='string'||!idPattern.test(body.memberId))throw new DomainError('Invalid kitchen member.',400);
  const stationIds=ids(body.stationIds);
  unwrapVoid(await requireSupabaseDb().rpc('rpc_set_station_staff_mapping',{
    p_restaurant_id:actor.restaurantId,p_member_id:body.memberId,p_station_ids:stationIds,
  }),'setStationStaffMapping');
  return {memberId:body.memberId,stationIds};
}

export async function transitionStationTicket(
  actor:ActiveMembershipContext,ticketId:string,raw:unknown
) {
  if(!hasPermission(actor.role,actor.permissions,PERMISSIONS.ORDERS_KITCHEN_UPDATE) ||
    !['OWNER','MANAGER','KITCHEN'].includes(actor.role)) {
    throw new DomainError('Kitchen preparation permission required.',403);
  }
  if(!idPattern.test(ticketId) || !raw || typeof raw!=='object') throw new DomainError('Invalid station update.',400);
  const body=raw as Record<string,unknown>;
  const current=body.expectedStatus;
  const next=body.status;
  if(typeof current!=='string' || typeof next!=='string' ||
     !canAdvanceStationTicket(current as StationStatus,next as StationStatus)) {
    throw new DomainError('Invalid station transition.',400);
  }
  const result=unwrapData<{
    ticket:{id:string;status:string};order:{id:string;order_number:number;status:string};
    orderBecameReady:boolean;
    lowStockTriggered:Array<{ingredientId:string;name:string;unit:string;newQty:number;threshold:number}>;
  }>(await requireSupabaseDb().rpc('rpc_transition_station_ticket',{
    p_restaurant_id:actor.restaurantId,p_ticket_id:ticketId,
    p_actor_user_id:actor.userId,p_actor_member_id:actor.memberId,
    p_expected_status:current,p_next_status:next,
  }),'transitionStationTicket');
  for(const low of result.lowStockTriggered ?? []){
    try{
      await createOrTouchAlert({
        restaurantId:actor.restaurantId,type:'LOW_STOCK',
        title:`Low stock: ${low.name}`,
        description:`${low.name} is at ${Number(low.newQty).toFixed(3)} ${low.unit} (threshold ${Number(low.threshold).toFixed(3)} ${low.unit})`,
        relatedEntityType:'ingredient',relatedEntityId:low.ingredientId,
        dedupeKey:buildAlertDedupeKey('LOW_STOCK',low.ingredientId),
      });
    }catch(e){console.error('[Station low-stock alert]',e);}
  }
  if(result.orderBecameReady){
    try{
      await createOrTouchAlert({
        restaurantId:actor.restaurantId,type:'ORDER_READY',
        title:`Food ready · Order #${result.order.order_number}`,
        description:'All preparation stations have finished this order.',
        relatedEntityType:'order',relatedEntityId:result.order.id,
        dedupeKey:buildAlertDedupeKey('ORDER_READY',result.order.id),
      });
    }catch(e){console.error('[Station ready alert]',e);}
  }
  return {id:result.order.id,orderNumber:result.order.order_number,status:result.order.status,
    stationTicketId:result.ticket.id,stationStatus:result.ticket.status};
}
