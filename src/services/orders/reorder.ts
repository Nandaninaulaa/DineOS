import { validateCustomizationSelections } from './logic';
import type { CartItem } from '@/contexts/CartContext';
import type { DbOrderItemRow, DbOrderRow } from '@/types/database';
import type { mapMenuItem, mapCustomization } from '@/lib/supabase/mappers';

export function ownsReorder(order: Pick<DbOrderRow,'restaurant_id'|'customer_id'|'guest_session_id'|'status'>, actor: { restaurantId: string; customerId: string | null; guestSessionId: string | null }) {
  return order.restaurant_id === actor.restaurantId && order.status === 'COMPLETED' &&
    (actor.customerId ? order.customer_id === actor.customerId :
      !order.customer_id && !!actor.guestSessionId && order.guest_session_id === actor.guestSessionId);
}

export function rebuildReorder(lines: DbOrderItemRow[], menu: ReturnType<typeof mapMenuItem>[], options: ReturnType<typeof mapCustomization>[], available: (item: ReturnType<typeof mapMenuItem>) => boolean) {
  const items: Omit<CartItem,'id'>[] = [];
  const warnings: string[] = [];
  for (const line of lines) {
    const dish = menu.find(m => m.id === line.menu_item_id);
    const skip = (reason: string) => warnings.push(line.item_name_snapshot + ': ' + reason);
    if (!dish || !available(dish)) { skip('No longer available'); continue; }
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 50 || items.length >= 50) { skip('Quantity or cart limit exceeded'); continue; }
    const choices = options.filter(o => o.menuItemId === dish.id);
    const previous = line.customization_snapshot;
    if (!Array.isArray(previous) || previous.some(c => !c?.customizationId)) { skip('Previous customizations cannot be verified'); continue; }
    const result = validateCustomizationSelections(choices, previous.map(c => c.customizationId));
    if (!result.valid) { skip(result.reason); continue; }
    if (result.snapshots.some(c => !previous.some(p => p.customizationId === c.customizationId && p.name === c.name && p.groupName === c.groupName && p.optionType === c.optionType))) { skip('Customization changed; select it again from the menu'); continue; }
    if (dish.pricePaise !== line.unit_price_snapshot_paise || result.snapshots.some(c => previous.find(p => p.customizationId === c.customizationId)?.priceDeltaPaise !== c.priceDeltaPaise)) skip('Price updated to current menu price');
    items.push({menuItem: dish, quantity: line.quantity, customizations: result.snapshots.map(c => ({...c,id:c.customizationId})), notes: (line.special_instructions ?? '').slice(0,250)});
  }
  return {items,warnings};
}
