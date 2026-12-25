import 'server-only';
import { z } from 'zod';
import { requireSupabaseDb, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';

export const favouriteInputSchema = z.object({
  restaurantId: z.uuid(),
  menuItemId: z.uuid(),
}).strict();

export const favouriteRestaurantSchema = z.uuid();

export async function listCustomerFavourites(customerId: string, restaurantId: string) {
  const db = requireSupabaseDb();
  const rows = unwrapList(
    await db.from('customer_menu_favourites')
      .select('menu_item_id')
      .eq('restaurant_id', restaurantId)
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false })
      .returns<Array<{ menu_item_id: string }>>(),
    'listCustomerFavourites',
  );
  return rows.map(row => row.menu_item_id);
}

export async function saveCustomerFavourite(customerId: string, restaurantId: string, menuItemId: string) {
  const db = requireSupabaseDb();
  // A client cannot add an arbitrary ID or use a dish belonging to another tenant.
  const item = unwrapMaybe(
    await db.from('menu_items')
      .select('id')
      .eq('restaurant_id', restaurantId)
      .eq('id', menuItemId)
      .eq('is_archived', false)
      .maybeSingle<{ id: string }>(),
    'findFavouriteMenuItem',
  );
  if (!item) throw new DomainError('Menu item not found or no longer available to save.', 404);

  // A dish may be temporarily out of stock or outside its serving window
  // and can still be saved; ordering remains subject to the live menu rules.
  unwrapVoid(
    await db.from('customer_menu_favourites').upsert(
      { restaurant_id: restaurantId, customer_id: customerId, menu_item_id: item.id },
      { onConflict: 'restaurant_id,customer_id,menu_item_id', ignoreDuplicates: true },
    ),
    'saveCustomerFavourite',
  );
}

export async function removeCustomerFavourite(customerId: string, restaurantId: string, menuItemId: string) {
  const db = requireSupabaseDb();
  // Idempotent, including for an archived dish; never remove other users' rows.
  unwrapVoid(
    await db.from('customer_menu_favourites').delete()
      .eq('restaurant_id', restaurantId)
      .eq('customer_id', customerId)
      .eq('menu_item_id', menuItemId),
    'removeCustomerFavourite',
  );
}
