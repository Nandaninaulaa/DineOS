/**
 * Per-dish ingredient-only estimates. All amounts are integer paise except
 * intermediate line calculations; the recipe sum is rounded once to paise.
 * No zero-cost assumption is made for missing or unpriced ingredients.
 */
export type CostUnit = 'kg' | 'g' | 'l' | 'ml' | 'pcs';

const UNIT_SCALE: Record<CostUnit, { family: 'mass' | 'volume' | 'count'; base: number }> = {
  kg: { family: 'mass', base: 1000 },
  g: { family: 'mass', base: 1 },
  l: { family: 'volume', base: 1000 },
  ml: { family: 'volume', base: 1 },
  pcs: { family: 'count', base: 1 },
};

export function convertQuantity(quantity: number, fromUnit: string, toUnit: string): number | null {
  const from = UNIT_SCALE[fromUnit.trim().toLowerCase() as CostUnit];
  const to = UNIT_SCALE[toUnit.trim().toLowerCase() as CostUnit];
  if (!from || !to || from.family !== to.family || !Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }
  return (quantity * from.base) / to.base;
}

/** Recipe stock deductions expect quantities in the ingredient's inventory unit.
 * Convert user-entered values at the API boundary, never only in the report.
 * NUMERIC(12,3) is the existing recipe_ingredients storage precision.
 */
export interface RecipeUnitInput {
  ingredientId: string;
  quantityRequired: number;
  quantityUnit?: string | null;
}

export function compatibleCostUnits(unit: string): string[] {
  const key = unit.trim().toLowerCase() as CostUnit;
  const definition = UNIT_SCALE[key];
  if (!definition) return [unit.trim().toLowerCase()];
  return (Object.keys(UNIT_SCALE) as CostUnit[])
    .filter((other) => UNIT_SCALE[other].family === definition.family);
}

export function normalizeRecipeQuantities(
  restaurantId: string,
  lines: RecipeUnitInput[],
  ingredientRows: MarginIngredient[]
): Array<{ ingredientId: string; quantityRequired: number }> {
  const ingredients = new Map(
    ingredientRows.filter((ing) => ing.restaurantId === restaurantId).map((ing) => [ing.id, ing])
  );
  const seen = new Set<string>();
  return lines.map((line) => {
    if (seen.has(line.ingredientId)) throw new RangeError('Ingredient cannot appear twice in a recipe');
    seen.add(line.ingredientId);
    const ing = ingredients.get(line.ingredientId);
    if (!ing || !ing.isActive) throw new RangeError('Recipe ingredient is missing or inactive');
    if (!Number.isFinite(line.quantityRequired) || line.quantityRequired <= 0) {
      throw new RangeError(`Invalid quantity for ${ing.name}`);
    }
    const fromUnit = line.quantityUnit?.trim() || ing.unit;
    const converted = fromUnit.toLowerCase() === ing.unit.trim().toLowerCase()
      ? line.quantityRequired
      : convertQuantity(line.quantityRequired, fromUnit, ing.unit);
    if (converted === null) throw new RangeError(`Incompatible recipe units: ${fromUnit} and ${ing.unit}`);
    const rounded = Math.round(converted * 1000) / 1000;
    if (!Number.isFinite(rounded) || rounded <= 0 || rounded >= 1_000_000_000 ||
        Math.abs(rounded - converted) > 1e-9) {
      throw new RangeError(`Quantity for ${ing.name} cannot be represented exactly to 0.001 ${ing.unit}`);
    }
    return { ingredientId: ing.id, quantityRequired: rounded };
  });
}

export interface MarginIngredient {
  id: string;
  restaurantId: string;
  name: string;
  unit: string;
  costPerUnitPaise: number | null;
  isActive: boolean;
}
export interface MarginRecipe {
  id: string;
  restaurantId: string;
  menuItemId: string;
}
export interface MarginRecipeLine {
  recipeId: string;
  restaurantId: string;
  ingredientId: string;
  quantityRequired: number;
  /** Optional input display unit; quantityRequired is in this unit when provided. */
  quantityUnit?: string | null;
}
export interface MarginMenuItem {
  id: string;
  restaurantId: string;
  name: string;
  pricePaise: number;
}
export type MarginIssueCode =
  | 'NO_RECIPE'
  | 'EMPTY_RECIPE'
  | 'MISSING_INGREDIENT'
  | 'INACTIVE_INGREDIENT'
  | 'MISSING_COST'
  | 'INVALID_QUANTITY'
  | 'INCOMPATIBLE_UNITS'
  | 'NON_FINITE_LINE_COST'
  | 'NON_FINITE_TOTAL'
  | 'INVALID_PRICE';
export interface MarginIssue {
  code: MarginIssueCode;
  message: string;
  ingredientId?: string;
}
export interface MenuMarginRow {
  menuItemId: string;
  name: string;
  pricePaise: number;
  /** Menu price less included tax, if tax is included; otherwise menu price. */
  netSellingPricePaise: number;
  recipeCostPaise: number | null;
  grossProfitPaise: number | null;
  marginPercent: number | null;
  ingredientCostPercent: number | null;
  complete: boolean;
  issues: MarginIssue[];
}
export interface MarginOverview {
  rows: MenuMarginRow[];
  summary: {
    items: number;
    complete: number;
    incomplete: number;
    aboveTarget: number;
    averageMarginPercent: number | null;
    averageIngredientCostPercent: number | null;
  };
}

function roundedPercentage(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10000) / 100;
}

/**
 * Every collection is filtered by restaurantId BEFORE joining. A mismatched
 * tenant reference is reported as missing rather than used to infer a cost.
 */
export function calculateMenuMargins(input: {
  restaurantId: string;
  items: MarginMenuItem[];
  recipes: MarginRecipe[];
  lines: MarginRecipeLine[];
  ingredients: MarginIngredient[];
  targetCostPercent?: number;
  taxConfig?: { taxRatePercent: number; pricesIncludeTax?: boolean };
}): MarginOverview {
  const { restaurantId } = input;
  const ingredients = new Map(input.ingredients.filter((x) => x.restaurantId === restaurantId).map((x) => [x.id, x]));
  const recipes = new Map(input.recipes.filter((r) => r.restaurantId === restaurantId).map((r) => [r.menuItemId, r]));
  const groupedLines = new Map<string, MarginRecipeLine[]>();
  for (const line of input.lines) {
    if (line.restaurantId !== restaurantId) continue;
    groupedLines.set(line.recipeId, [...(groupedLines.get(line.recipeId) ?? []), line]);
  }
  const rows = input.items.filter((x) => x.restaurantId === restaurantId).map((item): MenuMarginRow => {
    const recipe = recipes.get(item.id);
    const issues: MarginIssue[] = [];
    let rawCostPaise = 0;
    if (!recipe) issues.push({ code: 'NO_RECIPE', message: 'No recipe configured' });
    else {
      const lines = groupedLines.get(recipe.id) ?? [];
      if (lines.length === 0) issues.push({ code: 'EMPTY_RECIPE', message: 'Recipe has no ingredients' });
      for (const line of lines) {
        const ingredient = ingredients.get(line.ingredientId);
        if (!ingredient) {
          issues.push({ code: 'MISSING_INGREDIENT', message: 'Recipe ingredient missing', ingredientId: line.ingredientId });
          continue;
        }
        if (!ingredient.isActive) {
          issues.push({ code: 'INACTIVE_INGREDIENT', message: `${ingredient.name} is inactive`, ingredientId: ingredient.id });
          continue;
        }
        if (!Number.isFinite(line.quantityRequired) || line.quantityRequired <= 0) {
          issues.push({ code: 'INVALID_QUANTITY', message: `${ingredient.name}: invalid recipe quantity`, ingredientId: ingredient.id });
          continue;
        }
        if (ingredient.costPerUnitPaise === null || !Number.isFinite(ingredient.costPerUnitPaise) ||
            ingredient.costPerUnitPaise <= 0) {
          issues.push({ code: 'MISSING_COST', message: `${ingredient.name}: unit cost missing or zero`, ingredientId: ingredient.id });
          continue;
        }
        const quantity = line.quantityUnit
          ? convertQuantity(line.quantityRequired, line.quantityUnit, ingredient.unit)
          : line.quantityRequired;
        if (quantity === null) {
          issues.push({ code: 'INCOMPATIBLE_UNITS', message: `${ingredient.name}: cannot convert ${line.quantityUnit} to ${ingredient.unit}`, ingredientId: ingredient.id });
          continue;
        }
        const lineCostPaise = quantity * ingredient.costPerUnitPaise;
        if (!Number.isFinite(lineCostPaise)) {
          issues.push({
            code: 'NON_FINITE_LINE_COST',
            message: `${ingredient.name}: ingredient line cost exceeds the supported numeric range`,
            ingredientId: ingredient.id,
          });
          continue;
        }
        const nextRawCostPaise = rawCostPaise + lineCostPaise;
        if (!Number.isFinite(nextRawCostPaise)) {
          issues.push({
            code: 'NON_FINITE_TOTAL',
            message: 'Accumulated recipe ingredient cost exceeds the supported numeric range',
          });
          rawCostPaise = Number.POSITIVE_INFINITY;
          break;
        }
        rawCostPaise = nextRawCostPaise;
      }
    }
    const taxRate = Math.max(0, input.taxConfig?.taxRatePercent ?? 0);
    const includedTax = input.taxConfig?.pricesIncludeTax && taxRate > 0
      ? Math.round(item.pricePaise * taxRate / (100 + taxRate))
      : 0;
    const netSellingPricePaise = item.pricePaise - includedTax;
    if (!Number.isSafeInteger(item.pricePaise) || item.pricePaise <= 0 ||
        netSellingPricePaise <= 0) {
      issues.push({ code: 'INVALID_PRICE', message: 'Pre-tax selling price must be positive' });
    }
    const roundedCost = Math.round(rawCostPaise);
    const complete = issues.length === 0 && Number.isSafeInteger(roundedCost) && roundedCost >= 0;
    const recipeCostPaise = complete ? roundedCost : null;
    const grossProfitPaise = recipeCostPaise === null ? null : netSellingPricePaise - recipeCostPaise;
    return {
      menuItemId: item.id, name: item.name, pricePaise: item.pricePaise,
      netSellingPricePaise, recipeCostPaise, grossProfitPaise,
      marginPercent: grossProfitPaise === null ? null : roundedPercentage(grossProfitPaise, netSellingPricePaise),
      ingredientCostPercent: recipeCostPaise === null ? null : roundedPercentage(recipeCostPaise, netSellingPricePaise),
      complete, issues,
    };
  });
  const completeRows = rows.filter((r) => r.complete);
  const target = input.targetCostPercent ?? 35;
  const mean = (values: number[]): number | null => values.length
    ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100
    : null;
  return {
    rows,
    summary: {
      items: rows.length,
      complete: completeRows.length,
      incomplete: rows.length - completeRows.length,
      aboveTarget: completeRows.filter((r) => (r.ingredientCostPercent ?? 0) > target).length,
      averageMarginPercent: mean(completeRows.map((r) => r.marginPercent as number)),
      averageIngredientCostPercent: mean(completeRows.map((r) => r.ingredientCostPercent as number)),
    },
  };
}
