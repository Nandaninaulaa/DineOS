import 'server-only';
import { requireSupabaseDb, unwrapList } from '@/lib/db';
import { listIngredientBatches } from '@/services/inventory/batches';
import {
  buildReplenishmentSuggestions,
  type ReplenishmentOpenOrderLine,
} from '@/services/inventory/replenishment';

const HISTORY_DAYS = 30;

export async function listReplenishmentSuggestions(restaurantId: string) {
  const db = requireSupabaseDb();
  const since = new Date(Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000).toISOString();\n  const batchSummary = await listIngredientBatches(restaurantId);\n  const expiredByIngredient = new Map(batchSummary.groups.map((group) => [group.ingredientId, group.expiredQuantity]));

  const [ingredients, inventory, suppliers, openOrders, orderLines, recipes, recipeIngredients, recentOrders] =
    await Promise.all([
      db.from('ingredients').select('id,name,unit,supplier,cost_per_unit_paise')
        .eq('restaurant_id', restaurantId).eq('is_active', true).order('name').limit(10000)
        .returns<Array<{ id: string; name: string; unit: string; supplier: string | null; cost_per_unit_paise: number }>>(),
      db.from('inventory').select('ingredient_id,current_quantity,low_stock_threshold')
        .eq('restaurant_id', restaurantId).limit(10000)
        .returns<Array<{ ingredient_id: string; current_quantity: number | string; low_stock_threshold: number | string | null }>>(),
      db.from('suppliers').select('id,name')
        .eq('restaurant_id', restaurantId).eq('is_active', true).limit(10000)
        .returns<Array<{ id: string; name: string }>>(),
      db.from('purchase_orders').select('id,status')
        .eq('restaurant_id', restaurantId).in('status', ['SUBMITTED', 'PARTIALLY_RECEIVED']).limit(10000)
        .returns<Array<{ id: string; status: string }>>(),
      db.from('purchase_order_lines').select('purchase_order_id,ingredient_id,unit,quantity,received_quantity')
        .eq('restaurant_id', restaurantId).limit(10000)
        .returns<Array<{ purchase_order_id: string; ingredient_id: string; unit: string; quantity: number | string; received_quantity: number | string }>>(),
      db.from('recipes').select('id,menu_item_id')
        .eq('restaurant_id', restaurantId).limit(10000)
        .returns<Array<{ id: string; menu_item_id: string }>>(),
      db.from('recipe_ingredients').select('recipe_id,ingredient_id,quantity_required')
        .eq('restaurant_id', restaurantId).limit(10000)
        .returns<Array<{ recipe_id: string; ingredient_id: string; quantity_required: number | string }>>(),
      db.from('orders').select('id,created_at')
        .eq('restaurant_id', restaurantId).in('status', ['SERVED', 'COMPLETED'])
        .gte('created_at', since).limit(10000)
        .returns<Array<{ id: string; created_at: string }>>(),
    ]);

  const ingredientRows = unwrapList(ingredients, 'replenishmentIngredients');
  const inventoryRows = unwrapList(inventory, 'replenishmentInventory');
  const supplierRows = unwrapList(suppliers, 'replenishmentSuppliers');
  const openOrderRows = unwrapList(openOrders, 'replenishmentOpenOrders');
  const purchaseLines = unwrapList(orderLines, 'replenishmentPurchaseLines');
  const recipeRows = unwrapList(recipes, 'replenishmentRecipes');
  const recipeIngredientRows = unwrapList(recipeIngredients, 'replenishmentRecipeIngredients');
  const recentOrderRows = unwrapList(recentOrders, 'replenishmentRecentOrders');

  const openOrderStatus = new Map(openOrderRows.map((order) => [order.id, order.status]));
  const openOrderLines: ReplenishmentOpenOrderLine[] = purchaseLines.flatMap((line) => {
    const status = openOrderStatus.get(line.purchase_order_id);
    return status ? [{
      ingredientId: line.ingredient_id,
      unit: line.unit,
      quantity: line.quantity,
      receivedQuantity: line.received_quantity,
      status,
    }] : [];
  });

  const orderIds = recentOrderRows.map((order) => order.id);
  const orderItems = orderIds.length
    ? unwrapList(await db.from('order_items').select('order_id,menu_item_id,quantity')
        .eq('restaurant_id', restaurantId).in('order_id', orderIds).not('menu_item_id', 'is', null)
        .limit(50000)
        .returns<Array<{ order_id: string; menu_item_id: string | null; quantity: number }>>(),
      'replenishmentOrderItems')
    : [];

  const recipeIdByMenuItem = new Map(recipeRows.map((recipe) => [recipe.menu_item_id, recipe.id]));
  const requirementsByRecipe = new Map<string, Array<{ ingredientId: string; quantity: number }>>();
  for (const row of recipeIngredientRows) {
    const list = requirementsByRecipe.get(row.recipe_id) ?? [];
    list.push({ ingredientId: row.ingredient_id, quantity: Number(row.quantity_required) });
    requirementsByRecipe.set(row.recipe_id, list);
  }

  const usage = orderItems.flatMap((item) => {
    if (!item.menu_item_id) return [];
    const recipeId = recipeIdByMenuItem.get(item.menu_item_id);
    if (!recipeId) return [];
    return (requirementsByRecipe.get(recipeId) ?? []).map((requirement) => ({
      ingredientId: requirement.ingredientId,
      orderId: item.order_id,
      quantity: requirement.quantity * item.quantity,
    }));
  });

  return buildReplenishmentSuggestions({
    ingredients: ingredientRows.map((ingredient) => ({
      id: ingredient.id,
      name: ingredient.name,
      unit: ingredient.unit,
      supplier: ingredient.supplier,
      costPerUnitPaise: ingredient.cost_per_unit_paise,
    })),
    inventory: inventoryRows.map((row) => ({
      ingredientId: row.ingredient_id,
      currentQuantity: row.current_quantity,
      lowStockThreshold: row.low_stock_threshold,
      expiredQuantity: expiredByIngredient.get(row.ingredient_id) ?? 0,
    })),
    suppliers: supplierRows,
    openOrderLines,
    usage,
    historyDays: HISTORY_DAYS,
    minimumUsageOrders: 3,
  });
}
