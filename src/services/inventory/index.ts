import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import {
  mapIngredient,
  mapInventory,
  mapRecipe,
  mapStockMovement,
} from '@/lib/supabase/mappers';
import {
  adjustStockSchema,
  createIngredientSchema,
  upsertRecipeSchema,
} from '@/lib/validations/schemas';
import { createOrTouchAlert } from '@/services/alerts';
import {
  buildStockMovementsCsv,
  buildStockOverviewCsv,
  buildWastageReport,
  inventoryCsvFilename,
  isLowStock,
  parseMovementExportRange,
  type MovementExportRange,
  type StockExportRow,
  type StockMovementExportRow,
  type WastageReason,
  type WastageReportEvent,
} from '@/services/inventory/logic';
import { buildAlertDedupeKey } from '@/services/orders/logic';
import { normalizeRecipeQuantities } from '@/services/inventory/margins';
import type {
  DbIngredientRow,
  DbInventoryRow,
  DbMenuItemRow,
  DbProfileRow,
  DbRecipeIngredientRow,
  DbRecipeRow,
  DbStockMovementRow,
} from '@/types/database';

export async function listInventoryOverview(restaurantId: string) {
  const db = requireSupabaseDb();

  const [ingRows, invRows, recipeRows, recipeIngRows, movementRows, dishRows] = await Promise.all([
    unwrapList(
      await db
        .from('ingredients')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('is_active', true)
        .order('name', { ascending: true })
        .returns<DbIngredientRow[]>(),
      'listIngredients'
    ),
    unwrapList(
      await db
        .from('inventory')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .returns<DbInventoryRow[]>(),
      'listInventoryRows'
    ),
    unwrapList(
      await db
        .from('recipes')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .returns<DbRecipeRow[]>(),
      'listRecipes'
    ),
    unwrapList(
      await db
        .from('recipe_ingredients')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .returns<DbRecipeIngredientRow[]>(),
      'listRecipeIngredients'
    ),
    unwrapList(
      await db
        .from('stock_movements')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .order('created_at', { ascending: false })
        .limit(60)
        .returns<DbStockMovementRow[]>(),
      'listStockMovements'
    ),
    unwrapList(
      await db
        .from('menu_items')
        .select('id, name')
        .eq('restaurant_id', restaurantId)
        .eq('is_archived', false)
        .order('name', { ascending: true })
        .returns<Array<Pick<DbMenuItemRow, 'id' | 'name'>>>(),
      'listInventoryMenuItems'
    ),
  ]);

  const invByIng = new Map(invRows.map((inv) => [inv.ingredient_id, mapInventory(inv)]));
  const ingById = new Map(ingRows.map((i) => [i.id, mapIngredient(i)]));
  const dishNameById = new Map(dishRows.map((d) => [d.id, d.name]));

  const missingRecipeDishIds = Array.from(
    new Set(recipeRows.map((r) => r.menu_item_id).filter((id) => !dishNameById.has(id)))
  );
  if (missingRecipeDishIds.length > 0) {
    const extraDishes = unwrapList(
      await db
        .from('menu_items')
        .select('id, name')
        .in('id', missingRecipeDishIds)
        .returns<Array<Pick<DbMenuItemRow, 'id' | 'name'>>>(),
      'extraRecipeMenuItems'
    );
    extraDishes.forEach((d) => dishNameById.set(d.id, d.name));
  }

  const byRecipe = new Map<
    string,
    Array<{
      id: string;
      recipeId: string;
      ingredientId: string;
      ingredientName: string;
      unit: string;
      quantityRequired: string;
    }>
  >();

  for (const ri of recipeIngRows) {
    const ing = ingById.get(ri.ingredient_id);
    if (!ing) continue;
    const arr = byRecipe.get(ri.recipe_id) ?? [];
    arr.push({
      id: ri.id,
      recipeId: ri.recipe_id,
      ingredientId: ri.ingredient_id,
      ingredientName: ing.name,
      unit: ing.unit,
      quantityRequired: String(ri.quantity_required),
    });
    byRecipe.set(ri.recipe_id, arr);
  }

  return {
    ingredients: ingRows.map((row) => {
      const ing = mapIngredient(row);
      const inv = invByIng.get(ing.id);
      const currentQuantity = Number(inv?.currentQuantity ?? 0);
      const lowStockThreshold = Number(inv?.lowStockThreshold ?? 0);
      return {
        id: ing.id,
        name: ing.name,
        sku: ing.sku,
        unit: ing.unit,
        costPerUnitPaise: ing.costPerUnitPaise,
        supplier: ing.supplier,
        isActive: ing.isActive,
        currentQuantity,
        lowStockThreshold,
        updatedAt: inv?.updatedAt ?? ing.updatedAt,
        isLowStock: isLowStock(currentQuantity, lowStockThreshold),
      };
    }),
    recipes: recipeRows.map((r) => ({
      id: r.id,
      menuItemId: r.menu_item_id,
      menuItemName: dishNameById.get(r.menu_item_id) ?? 'Unknown item',
      instructions: r.instructions,
      ingredients: byRecipe.get(r.id) ?? [],
    })),
    movements: movementRows
      .map((mvRow) => {
        const mv = mapStockMovement(mvRow);
        const ing = ingById.get(mv.ingredientId);
        return {
          id: mv.id,
          ingredientId: mv.ingredientId,
          ingredientName: ing?.name ?? 'Ingredient',
          unit: mvRow.unit_snapshot ?? ing?.unit ?? '',
          movementType: mv.movementType,
          wastageReason: mvRow.wastage_reason ?? null,
          quantityDelta: mv.quantityDelta,
          balanceAfter: mv.balanceAfter,
          notes: mv.notes,
          createdAt: mv.createdAt,
        };
      }),
    menuItems: dishRows,
  };
}

export async function createIngredient(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = createIngredientSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid ingredient data', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const createdRow = unwrapData<DbIngredientRow>(
    await db.rpc('rpc_create_ingredient', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_name: input.name,
      p_sku: input.sku || null,
      p_unit: input.unit,
      p_cost_per_unit_paise: input.costPerUnitPaise,
      p_supplier: input.supplier || null,
      p_initial_quantity: input.initialQuantity,
      p_low_stock_threshold: input.lowStockThreshold,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_create_ingredient'
  );

  const created = mapIngredient(createdRow);

  if (isLowStock(input.initialQuantity, input.lowStockThreshold)) {
    await createOrTouchAlert({
      restaurantId: actor.restaurantId,
      type: 'LOW_STOCK',
      title: `Low stock: ${input.name}`,
      description: `${input.name} is at ${input.initialQuantity} ${input.unit} (threshold ${input.lowStockThreshold} ${input.unit})`,
      relatedEntityType: 'ingredient',
      relatedEntityId: created.id,
      dedupeKey: buildAlertDedupeKey('LOW_STOCK', created.id),
    });
  }

  return created;
}

export async function adjustIngredientStock(
  actor: ActiveMembershipContext,
  ingredientId: string,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = adjustStockSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid stock adjustment', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const rpcArgs = {
    p_restaurant_id: actor.restaurantId,
    p_ingredient_id: ingredientId,
    p_actor_user_id: actor.userId,
    p_actor_member_id: actor.memberId,
    p_movement_type: input.movementType,
    p_quantity_delta: input.quantityDelta,
    p_low_stock_threshold: input.lowStockThreshold ?? null,
    p_notes: input.notes || null,
    p_ip_address: ipAddress ?? null,
  };
  const rpcResult =
    input.movementType === 'WASTAGE'
      ? await db.rpc('rpc_adjust_inventory_stock_with_reason', {
          ...rpcArgs,
          p_wastage_reason: input.wastageReason,
        })
      : await db.rpc('rpc_adjust_inventory_stock', rpcArgs);
  const rpcRes = unwrapData<{
    ingredient: DbIngredientRow;
    inventory: DbInventoryRow;
    nextQty: number;
    nextThreshold: number;
  }>(rpcResult, 'rpc_adjust_inventory_stock');


  const ingredient = mapIngredient(rpcRes.ingredient);
  const inventory = mapInventory(rpcRes.inventory);

  if (isLowStock(rpcRes.nextQty, rpcRes.nextThreshold)) {
    await createOrTouchAlert({
      restaurantId: actor.restaurantId,
      type: 'LOW_STOCK',
      title: `Low stock: ${ingredient.name}`,
      description: `${ingredient.name} is at ${Number(rpcRes.nextQty).toFixed(3)} ${ingredient.unit} (threshold ${Number(rpcRes.nextThreshold).toFixed(3)} ${ingredient.unit})`,
      relatedEntityType: 'ingredient',
      relatedEntityId: ingredient.id,
      dedupeKey: buildAlertDedupeKey('LOW_STOCK', ingredient.id),
    });
  }

  return {
    ingredient,
    inventory,
    nextQty: Number(rpcRes.nextQty),
    nextThreshold: Number(rpcRes.nextThreshold),
  };
}

export async function upsertRecipe(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = upsertRecipeSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid recipe payload', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();
  const ingredientIds = [...new Set(input.ingredients.map((entry) => entry.ingredientId))];
  const ingredients = ingredientIds.length === 0 ? [] : unwrapList(
    await db.from('ingredients').select('id, restaurant_id, name, unit, cost_per_unit_paise, is_active')
      .eq('restaurant_id', actor.restaurantId)
      .in('id', ingredientIds)
      .returns<Array<Pick<DbIngredientRow, 'id' | 'restaurant_id' | 'name' | 'unit' | 'cost_per_unit_paise' | 'is_active'>>>(),
    'recipeInputIngredients'
  );
  let normalized: Array<{ ingredientId: string; quantityRequired: number }>;
  try {
    normalized = normalizeRecipeQuantities(
      actor.restaurantId, input.ingredients,
      ingredients.map((ing) => ({
        id: ing.id, restaurantId: ing.restaurant_id, name: ing.name,
        unit: ing.unit, costPerUnitPaise: ing.cost_per_unit_paise,
        isActive: ing.is_active,
      }))
    );
  } catch (error) {
    throw new DomainError(error instanceof Error ? error.message : 'Invalid ingredient units', 400);
  }

  const recipeRow = unwrapData<DbRecipeRow>(
    await db.rpc('rpc_upsert_recipe', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_menu_item_id: input.menuItemId,
      p_instructions: input.instructions || null,
      p_ingredients: normalized,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_upsert_recipe'
  );

  return mapRecipe(recipeRow);
}

const EXPORT_PAGE_SIZE = 1000;

/**
 * Read every page of a query instead of a single capped select, so large
 * histories are exported in full rather than silently truncated at the
 * PostgREST row limit. `buildPage` must apply a stable ordering.
 */
async function fetchAllPages<T>(
  buildPage: (from: number, to: number) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>,
  context: string
): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += EXPORT_PAGE_SIZE) {
    const page = unwrapList(
      (await buildPage(offset, offset + EXPORT_PAGE_SIZE - 1)) as {
        data: T[] | null;
        error: never;
      },
      context
    );
    rows.push(...page);
    if (page.length < EXPORT_PAGE_SIZE) return rows;
  }
}

/**
 * Returns immutable WASTAGE movements for one active restaurant, enriched
 * with ingredient cost and actor display names. The caller supplies the
 * restaurant ID from the authenticated membership context.
 */
export async function listInventoryWastageReport(
  restaurantId: string,
  rangeInput?: { from?: string | null; to?: string | null }
) {
  let range: MovementExportRange;
  try {
    range = parseMovementExportRange(rangeInput?.from, rangeInput?.to);
  } catch (err) {
    throw new DomainError(err instanceof Error ? err.message : 'Invalid date range', 400);
  }

  const db = requireSupabaseDb();
  const [movementRows, ingredientRows] = await Promise.all([
    fetchAllPages<DbStockMovementRow>((from, to) => {
      let query = db
        .from('stock_movements')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('movement_type', 'WASTAGE');
      if (range.fromIso) query = query.gte('created_at', range.fromIso);
      if (range.toExclusiveIso) query = query.lt('created_at', range.toExclusiveIso);
      return query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
        .returns<DbStockMovementRow[]>();
    }, 'listInventoryWastageMovements'),
    fetchAllPages<DbIngredientRow>(
      (from, to) =>
        db
          .from('ingredients')
          .select('*')
          .eq('restaurant_id', restaurantId)
          .order('id', { ascending: true })
          .range(from, to)
          .returns<DbIngredientRow[]>(),
      'listWastageIngredients'
    ),
  ]);

  const ingredients = new Map(ingredientRows.map((row) => [row.id, mapIngredient(row)]));
  const actorIds = Array.from(
    new Set(movementRows.map((row) => row.performed_by).filter((id): id is string => Boolean(id)))
  );
  const actorNames = new Map<string, string>();
  if (actorIds.length > 0) {
    const profiles = unwrapList(
      await db
        .from('profiles')
        .select('id, full_name')
        .in('id', actorIds)
        .returns<Array<Pick<DbProfileRow, 'id' | 'full_name'>>>(),
      'listWastageActors'
    );
    for (const profile of profiles) {
      actorNames.set(profile.id, profile.full_name?.trim() || profile.id);
    }
  }

  const events: WastageReportEvent[] = movementRows.map((row) => {
    const ingredient = ingredients.get(row.ingredient_id);
    const reason = (row.wastage_reason ?? 'OTHER') as WastageReason;
    return {
      id: row.id,
      ingredientId: row.ingredient_id,
      ingredientName: ingredient?.name ?? 'Ingredient',
      unit: row.unit_snapshot ?? ingredient?.unit ?? '',
      reason,
      quantity: Math.abs(Number(row.quantity_delta)),
      notes: row.notes,
      actor: row.performed_by ? (actorNames.get(row.performed_by) ?? row.performed_by) : null,
      createdAt: row.created_at,
      costPerUnitPaise:
        (row.cost_per_unit_paise_snapshot ?? 0) > 0
          ? (row.cost_per_unit_paise_snapshot ?? 0)
          : null,
    };
  });

  return buildWastageReport(events);
}

export interface InventoryCsvExport {
  filename: string;
  csv: string;
  rowCount: number;
}

/**
 * CSV export for the active restaurant only. Callers must already have
 * checked the inventory permission; every query here is additionally
 * scoped by restaurant_id so another tenant's rows can never leak in.
 */
export async function exportInventoryCsv(
  restaurantId: string,
  kind: 'stock' | 'movements',
  rangeInput?: { from?: string | null; to?: string | null }
): Promise<InventoryCsvExport> {
  const db = requireSupabaseDb();

  if (kind === 'stock') {
    const [ingRows, invRows] = await Promise.all([
      fetchAllPages<DbIngredientRow>(
        (from, to) =>
          db
            .from('ingredients')
            .select('*')
            .eq('restaurant_id', restaurantId)
            .eq('is_active', true)
            .order('name', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to)
            .returns<DbIngredientRow[]>(),
        'exportStockIngredients'
      ),
      fetchAllPages<DbInventoryRow>(
        (from, to) =>
          db
            .from('inventory')
            .select('*')
            .eq('restaurant_id', restaurantId)
            .order('ingredient_id', { ascending: true })
            .range(from, to)
            .returns<DbInventoryRow[]>(),
        'exportStockInventory'
      ),
    ]);

    const invByIng = new Map(invRows.map((inv) => [inv.ingredient_id, mapInventory(inv)]));
    const rows: StockExportRow[] = ingRows.map((row) => {
      const ing = mapIngredient(row);
      const inv = invByIng.get(ing.id);
      const currentQuantity = Number(inv?.currentQuantity ?? 0);
      const lowStockThreshold = Number(inv?.lowStockThreshold ?? 0);
      return {
        ingredient: ing.name,
        sku: ing.sku,
        unit: ing.unit,
        supplier: ing.supplier,
        currentQuantity,
        lowStockThreshold,
        isLowStock: isLowStock(currentQuantity, lowStockThreshold),
        costPerUnitPaise: ing.costPerUnitPaise,
        updatedAt: inv?.updatedAt ?? ing.updatedAt,
      };
    });

    return {
      filename: inventoryCsvFilename('stock'),
      csv: buildStockOverviewCsv(rows),
      rowCount: rows.length,
    };
  }

  let range: MovementExportRange;
  try {
    range = parseMovementExportRange(rangeInput?.from, rangeInput?.to);
  } catch (err) {
    throw new DomainError(err instanceof Error ? err.message : 'Invalid date range', 400);
  }

  const [movementRows, ingRows] = await Promise.all([
    fetchAllPages<DbStockMovementRow>((from, to) => {
      let query = db
        .from('stock_movements')
        .select('*')
        .eq('restaurant_id', restaurantId);
      if (range.fromIso) query = query.gte('created_at', range.fromIso);
      if (range.toExclusiveIso) query = query.lt('created_at', range.toExclusiveIso);
      return query
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)
        .returns<DbStockMovementRow[]>();
    }, 'exportStockMovements'),
    // No is_active filter: history can reference since-deactivated items,
    // and their name/SKU/unit should still show in the export.
    fetchAllPages<DbIngredientRow>(
      (from, to) =>
        db
          .from('ingredients')
          .select('*')
          .eq('restaurant_id', restaurantId)
          .order('id', { ascending: true })
          .range(from, to)
          .returns<DbIngredientRow[]>(),
      'exportMovementIngredients'
    ),
  ]);

  const ingById = new Map(ingRows.map((row) => [row.id, mapIngredient(row)]));

  const actorIds = Array.from(
    new Set(
      movementRows
        .map((row) => row.performed_by)
        .filter((id): id is string => Boolean(id))
    )
  );
  const actorNameById = new Map<string, string>();
  if (actorIds.length > 0) {
    const profiles = unwrapList(
      await db
        .from('profiles')
        .select('id, full_name')
        .in('id', actorIds)
        .returns<Array<Pick<DbProfileRow, 'id' | 'full_name'>>>(),
      'exportMovementActors'
    );
    for (const profile of profiles) {
      // Fall back to the user ID, never the profile email.
      actorNameById.set(profile.id, profile.full_name?.trim() || profile.id);
    }
  }

  const rows: StockMovementExportRow[] = movementRows.map((row) => {
    const mv = mapStockMovement(row);
    const ing = ingById.get(mv.ingredientId);
    return {
      timestamp: mv.createdAt,
      ingredient: ing?.name ?? 'Ingredient',
      sku: ing?.sku ?? null,
      unit: row.unit_snapshot ?? ing?.unit ?? '',
      supplier: ing?.supplier ?? null,
      movementType: mv.movementType,
      quantityDelta: Number(mv.quantityDelta),
      balanceAfter: Number(mv.balanceAfter),
      notes: mv.notes,
      actor: mv.performedBy ? (actorNameById.get(mv.performedBy) ?? mv.performedBy) : null,
    };
  });

  return {
    filename: inventoryCsvFilename('movements', range),
    csv: buildStockMovementsCsv(rows),
    rowCount: rows.length,
  };
}
