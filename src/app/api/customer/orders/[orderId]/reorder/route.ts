import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapMaybe, unwrapList } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { mapMenuItem, mapCustomization, mapRestaurant } from '@/lib/supabase/mappers';
import { getValidatedDiningContext } from '@/services/tables';
import { getMenuAvailability } from '@/services/menu/availability';
import { ownsReorder, rebuildReorder } from '@/services/orders/reorder';
import type { DbOrderRow, DbOrderItemRow, DbMenuItemRow, DbMenuItemCustomizationRow, DbRestaurantRow } from '@/types/database';

export async function POST(_request: Request, context: {params: Promise<{orderId:string}>}) {
  try {
    const {orderId} = await context.params;
    const [user,dining] = await Promise.all([getAuthenticatedUser(),getValidatedDiningContext()]);
    if (!dining || (!user && !dining.guestSessionId)) throw new DomainError('Scan an active table QR code first.',401);
    if (!user && !dining.restaurant.orderingPreferences.allowGuestOrders) throw new DomainError('Sign in to reorder.',401);
    const db = requireSupabaseDb();
    const restaurantId = dining.restaurant.id;
    const order = unwrapMaybe(await db.from('orders').select('*').eq('id',orderId).eq('restaurant_id',restaurantId).maybeSingle<DbOrderRow>(),'reorderOrder');
    if (!order || !ownsReorder(order,{restaurantId,customerId:user?.id ?? null,guestSessionId:user ? null : dining.guestSessionId})) throw new DomainError('Eligible order not found.',404);
    const lines = unwrapList(await db.from('order_items').select('*').eq('order_id',order.id).eq('restaurant_id',restaurantId).returns<DbOrderItemRow[]>(),'reorderLines');
    const ids = [...new Set(lines.flatMap(l => l.menu_item_id ? [l.menu_item_id] : []))];
    const restaurant = unwrapMaybe(await db.from('restaurants').select('*').eq('id',restaurantId).maybeSingle<DbRestaurantRow>(), 'reorderRestaurant');
    if (!restaurant) throw new DomainError('Restaurant unavailable.',404);
    const [menu,options] = ids.length ? await Promise.all([
      db.from('menu_items').select('*').eq('restaurant_id',restaurantId).in('id',ids).returns<DbMenuItemRow[]>().then(r=>unwrapList(r,'reorderMenu')),
      db.from('menu_item_customizations').select('*').eq('restaurant_id',restaurantId).in('menu_item_id',ids).returns<DbMenuItemCustomizationRow[]>().then(r=>unwrapList(r,'reorderOptions'))
    ]) : [[],[]];
    const result = rebuildReorder(lines,menu.map(mapMenuItem),options.map(mapCustomization),dish=>getMenuAvailability({isArchived:dish.isArchived,isAvailable:dish.isAvailable,schedule:dish.availabilityWindows,timeZone:mapRestaurant(restaurant).timezone}).available);
    return NextResponse.json({...result,sessionId:dining.session.id},{headers:{'Cache-Control':'no-store'}});
  } catch(err) { return jsonError(err); }
}
