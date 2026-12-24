import 'server-only';

import { requireSupabaseDb, unwrapList, unwrapMaybe } from '@/lib/db';
import { calculateMenuMargins } from './margins';
import type { DbIngredientRow, DbMenuItemRow, DbRecipeIngredientRow, DbRecipeRow } from '@/types/database';

/** All queries independently scoped to the active restaurant. No order data is read or mutated. */
export async function getRestaurantMenuMargins(restaurantId: string, targetCostPercent = 35) {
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
      await db.from('recipe_ingredients').select('recipe_id, restaurant_id, ingredient_id, quantity_required, quantity_unit')
        .eq('restaurant_id', restaurantId)
        .returns<Array<Pick<DbRecipeIngredientRow, 'recipe_id' | 'restaurant_id' | 'ingredient_id' | 'quantity_required' | 'quantity_unit'>>>(),
      'marginRecipeIngredients'
    ),
    unwrapList(
      await db.from('ingredients').select('id, restaurant_id, name, unit, cost_per_unit_paise, is_active')
        .eq('restaurant_id', restaurantId)
        .returns<Array<Pick<DbIngredientRow, 'id' | 'restaurant_id' | 'name' | 'unit' | 'cost_per_unit_paise' | 'is_active'>>>(),
      'marginIngredients'
    ),
    unwrapMaybe(
      await db.from('restaurants').select('currency')
        .eq('id', restaurantId).maybeSingle<{ currency: string }>(),
      'marginRestaurantCurrency'
    ),
  ]);

  return {
    currency: restaurant?.currency ?? 'INR',
    targetCostPercent,
    ...calculateMenuMargins({
      restaurantId, targetCostPercent,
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
        quantityUnit: r.quantity_unit,
      })),
      ingredients: ingredients.map((r) => ({
        id: r.id, restaurantId: r.restaurant_id, name: r.name, unit: r.unit,
        isActive: r.is_active, costPerUnitPaise: r.cost_per_unit_paise === null ? null : Number(r.cost_per_unit_paise),
      })),
    }),
  };
}
