import { describe, expect, it } from 'vitest';
import { ownsReorder, rebuildReorder } from '../../src/services/orders/reorder';
import type { DbOrderItemRow } from '../../src/types/database';

describe('customer reorder', () => {
  const order = {restaurant_id:'r',customer_id:'u',guest_session_id:null,status:'COMPLETED' as const};
  const actor = {restaurantId:'r',customerId:'u',guestSessionId:null};
  it('requires the owner and matching restaurant', () => {
    expect(ownsReorder(order,actor)).toBe(true);
    expect(ownsReorder(order,{...actor,customerId:'other'})).toBe(false);
    expect(ownsReorder(order,{...actor,restaurantId:'other'})).toBe(false);
    expect(ownsReorder(order,{...actor,customerId:null,guestSessionId:'g'})).toBe(false);
    expect(ownsReorder({...order,customer_id:null,guest_session_id:'g'},{...actor,customerId:null,guestSessionId:'g'})).toBe(true);
  });
  const dish = {id:'dish',name:'Rice',pricePaise:200, dietaryType:'VEG' as const,prepTimeMinutes:10} as Parameters<typeof rebuildReorder>[1][number];
  const line: DbOrderItemRow = {id:'line', restaurant_id:'r', order_id:'order', menu_item_id:'dish', item_name_snapshot:'Rice', quantity:2, unit_price_snapshot_paise:100, customization_snapshot:[], special_instructions:null, total_price_paise:200, created_at:'2026-01-01T00:00:00Z'};
  it('uses current prices and skips missing items without losing valid lines', () => {
    const result = rebuildReorder([line,{...line,menu_item_id:'missing'}],[dish],[],()=>true);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].menuItem.pricePaise).toBe(200);
    expect(result.warnings).toHaveLength(2);
  });
  it('rejects unavailable items and invalid quantities', () => {
    expect(rebuildReorder([line],[dish],[],()=>false).items).toEqual([]);
    expect(rebuildReorder([{...line,quantity:51}],[dish],[],()=>true).items).toEqual([]);
  });
  it('rejects removed customizations', () => {
    const changed = {...line,customization_snapshot:[{customizationId:'removed',groupName:'Size',name:'Large',optionType:'VARIANT' as const,priceDeltaPaise:50}]};
    expect(rebuildReorder([changed],[dish],[],()=>true).items).toEqual([]);
  });
});
