import 'server-only';

import { requireSupabaseDb, unwrapList, unwrapMaybe, unwrapData } from '@/lib/db';
import { calculateMenuMargins } from './margins';
import type { DbIngredientRow, DbMenuItemRow, DbRecipeIngredientRow, DbRecipeRow } from '@/types/database';

/** All queries independently scoped to the active restaurant. No order data is read or mutated. */
export async function getRestaurantMenuMargins(restaurantId: string) {
  const db = requireSupabaseDb();
  const [menu, recipes, lines, ingredients, restaurant] = await Promise.all([
    unwrapList(
      await db.from('menu_items').select('id, restaurant_id, name, price_paise')
        .eq('restaurant_id', restaurantId).eq('is_archived', false)
        .order('name', { ascending: true })
        .returns<Array<Pick<DbMenuItemRow, 'id' | 'restaurant_id' | 'name' | 'price_paise'>>>(),
      'marginMenuItems'
    ),
    unwrapList(
      await db.from('recipes').select('id, restaurant_id, menu_item_id')
        .eq('restaurant_id', restaurantId)
        .returns<Array<Pick<DbRecipeRow, 'id' | 'restaurant_id' | 'menu_item_id'>>>(),
      'marginRecipes'
    ),
    unwrapList(
      await db.from('recipe_ingredients').select('recipe_id, restaurant_id, ingredient_id, quantity_required')
        .eq('restaurant_id', restaurantId)
        .returns<Array<Pick<DbRecipeIngredientRow, 'recipe_id' | 'restaurant_id' | 'ingredient_id' | 'quantity_required'>>>(),
      'marginRecipeIngredients'
    ),
    unwrapList(
      await db.from('ingredients').select('id, restaurant_id, name, unit, cost_per_unit_paise, is_active')
        .eq('restaurant_id', restaurantId)
        .returns<Array<Pick<DbIngredientRow, 'id' | 'restaurant_id' | 'name' | 'unit' | 'cost_per_unit_paise' | 'is_active'>>>(),
      'marginIngredients'
    ),
    unwrapMaybe(
      await db.from('restaurants').select('currency, ingredient_cost_target_percent, tax_config')
        .eq('id', restaurantId).maybeSingle<{ currency: string; ingredient_cost_target_percent: number; tax_config: { taxRatePercent: number; pricesIncludeTax?: boolean } }>(),
      'marginRestaurantCurrency'
    ),
  ]);

  const targetCostPercent = Number(restaurant?.ingredient_cost_target_percent ?? 35);
  return {
    restaurantId,
    currency: restaurant?.currency ?? 'INR',
    targetCostPercent,
    pricesIncludeTax: Boolean(restaurant?.tax_config.pricesIncludeTax),
    ...calculateMenuMargins({
      restaurantId, targetCostPercent,
      taxConfig: restaurant?.tax_config,
      items: menu.map((r) => ({
        id: r.id, restaurantId: r.restaurant_id, name: r.name,
        pricePaise: Number(r.price_paise),
      })),
      recipes: recipes.map((r) => ({
        id: r.id, restaurantId: r.restaurant_id, menuItemId: r.menu_item_id,
      })),
      lines: lines.map((r) => ({
        recipeId: r.recipe_id, restaurantId: r.restaurant_id,
        ingredientId: r.ingredient_id, quantityRequired: Number(r.quantity_required),
      })),
      ingredients: ingredients.map((r) => ({
        id: r.id, restaurantId: r.restaurant_id, name: r.name, unit: r.unit,
        isActive: r.is_active, costPerUnitPaise: r.cost_per_unit_paise === null ? null : Number(r.cost_per_unit_paise),
      })),
    }),
  };
}

/** Owner-only mutation is enforced by the API's restaurant auth before calling. */
export async function updateRestaurantMarginTarget(restaurantId: string, targetCostPercent: number) {
  const db = requireSupabaseDb();
  const percent = Math.round(targetCostPercent * 100) / 100;
  const updated = unwrapData<{ ingredient_cost_target_percent: number }>(
    await db.from('restaurants')
      .update({ ingredient_cost_target_percent: percent })
      .eq('id', restaurantId)
      .select('ingredient_cost_target_percent')
      .single<{ ingredient_cost_target_percent: number }>(),
    'updateRestaurantMarginTarget'
  );
  return Number(updated.ingredient_cost_target_percent);
}
