import { describe, expect, it } from 'vitest';
import {
  calculateMenuMargins,
  compatibleCostUnits,
  convertQuantity,
  normalizeRecipeQuantities,
  type MarginIngredient,
  type MarginRecipe,
  type MarginRecipeLine,
  type MarginMenuItem,
} from '../../src/services/inventory/margins';
import { marginTargetSchema, upsertRecipeSchema } from '../../src/lib/validations/schemas';

const a = 'restaurant-A';
const b = 'restaurant-B';
const items: MarginMenuItem[] = [{ id: 'dish', restaurantId: a, name: 'Paneer wrap', pricePaise: 20000 }];
const recipes: MarginRecipe[] = [{ id: 'recipe', restaurantId: a, menuItemId: 'dish' }];
const ingredients: MarginIngredient[] = [
  { id: 'paneer', restaurantId: a, name: 'Paneer', unit: 'kg', costPerUnitPaise: 20000, isActive: true },
  { id: 'sauce', restaurantId: a, name: 'Sauce', unit: 'l', costPerUnitPaise: 5000, isActive: true },
];
const lines: MarginRecipeLine[] = [
  { recipeId: 'recipe', restaurantId: a, ingredientId: 'paneer', quantityRequired: 0.15 },
  { recipeId: 'recipe', restaurantId: a, ingredientId: 'sauce', quantityRequired: 0.2 },
];

describe('menu-item ingredient margin calculations', () => {
  it('converts supported unit families and rejects mixed dimensions', () => {
    expect(convertQuantity(150, 'g', 'kg')).toBeCloseTo(0.15);
    expect(convertQuantity(0.5, 'kg', 'g')).toBe(500);
    expect(convertQuantity(250, 'ml', 'l')).toBeCloseTo(0.25);
    expect(convertQuantity(2, 'l', 'ml')).toBe(2000);
    expect(convertQuantity(2, 'pcs', 'pcs')).toBe(2);
    expect(convertQuantity(1, 'g', 'ml')).toBeNull();
    expect(convertQuantity(1, 'kg', 'pcs')).toBeNull();
    expect(convertQuantity(1, 'g', 'gallon')).toBeNull();
    expect(compatibleCostUnits('kg')).toEqual(['kg', 'g']);
    expect(compatibleCostUnits('l')).toEqual(['l', 'ml']);
    expect(compatibleCostUnits('pcs')).toEqual(['pcs']);
    expect(compatibleCostUnits('bunch')).toEqual(['bunch']);
    expect(compatibleCostUnits('BUNCH')).toEqual(['bunch']);
    expect(convertQuantity(150, 'G', 'KG')).toBeCloseTo(0.15);
  });

  it('normalizes input before the stock deduction RPC and checks tenant access', () => {
    const input = [{ ingredientId: 'paneer', quantityRequired: 150, quantityUnit: 'g' }];
    expect(normalizeRecipeQuantities(a, input, ingredients)).toEqual([
      { ingredientId: 'paneer', quantityRequired: 0.15 },
    ]);
    expect(normalizeRecipeQuantities(a, [{ ingredientId: 'paneer', quantityRequired: 0.2 }], ingredients))
      .toEqual([{ ingredientId: 'paneer', quantityRequired: 0.2 }]);
    expect(() => normalizeRecipeQuantities(a,
      [{ ingredientId: 'paneer', quantityRequired: 50, quantityUnit: 'ml' }], ingredients))
      .toThrow('Incompatible recipe units');
    expect(() => normalizeRecipeQuantities(b, input, ingredients)).toThrow('missing or inactive');
    expect(() => normalizeRecipeQuantities(a, [
      { ingredientId: 'paneer', quantityRequired: 10 },
      { ingredientId: 'paneer', quantityRequired: 20 },
    ], ingredients)).toThrow('cannot appear twice');
    expect(() => normalizeRecipeQuantities(a, [
      { ingredientId: 'paneer', quantityRequired: 0.5, quantityUnit: 'g' },
    ], ingredients)).toThrow('cannot be represented exactly');
    expect(() => normalizeRecipeQuantities(a, [
      { ingredientId: 'sauce', quantityRequired: 0 },
    ], ingredients)).toThrow('Invalid quantity');
  });

  it('calculates exact recipe totals in paise and positive margin/cost percentages', () => {
    const result = calculateMenuMargins({ restaurantId: a, items, recipes, ingredients, lines });
    expect(result.rows[0]).toMatchObject({
      complete: true,
      pricePaise: 20000,
      netSellingPricePaise: 20000,
      recipeCostPaise: 4000,
      grossProfitPaise: 16000,
      marginPercent: 80,
      ingredientCostPercent: 20,
      issues: [],
    });
    expect(result.summary).toMatchObject({ items: 1, complete: 1, incomplete: 0, aboveTarget: 0 });
  });

  it('rounds only once on the final ingredient sum, even for fractional paise', () => {
    const result = calculateMenuMargins({
      restaurantId: a, items, recipes,
      ingredients: [
        { ...ingredients[0], costPerUnitPaise: 1 },
        { ...ingredients[1], costPerUnitPaise: 1 },
      ],
      lines: [
        { recipeId: 'recipe', restaurantId: a, ingredientId: 'paneer', quantityRequired: 0.333 },
        { recipeId: 'recipe', restaurantId: a, ingredientId: 'sauce', quantityRequired: 0.333 },
      ],
    });
    expect(result.rows[0].recipeCostPaise).toBe(1);
    expect(result.rows[0].grossProfitPaise).toBe(19999);
    expect(result.rows[0].marginPercent).toBe(100);
  });

  it('removes included tax from the price basis and does not add service charges', () => {
    const result = calculateMenuMargins({
      restaurantId: a,
      items: [{ ...items[0], pricePaise: 11800 }],
      recipes, ingredients, lines: [lines[0]],
      taxConfig: { taxRatePercent: 18, pricesIncludeTax: true },
      targetCostPercent: 25,
    });
    expect(result.rows[0]).toMatchObject({
      pricePaise: 11800,
      netSellingPricePaise: 10000,
      recipeCostPaise: 3000,
      grossProfitPaise: 7000,
      ingredientCostPercent: 30,
      marginPercent: 70,
    });
    expect(result.summary.aboveTarget).toBe(1);
  });

  it('supports losses rather than clamping negative gross profit/margins', () => {
    const result = calculateMenuMargins({
      restaurantId: a,
      items: [{ ...items[0], pricePaise: 1000 }],
      recipes, ingredients, lines,
    });
    expect(result.rows[0]).toMatchObject({
      recipeCostPaise: 4000, grossProfitPaise: -3000,
      marginPercent: -300, ingredientCostPercent: 400,
    });
  });

  it('does not show misleading profit for missing recipes or incomplete ingredient costs', () => {
    const noRecipe = calculateMenuMargins({ restaurantId: a, items, recipes: [], ingredients, lines: [] });
    expect(noRecipe.rows[0]).toMatchObject({
      complete: false, recipeCostPaise: null, grossProfitPaise: null,
      marginPercent: null, ingredientCostPercent: null,
    });
    expect(noRecipe.rows[0].issues.map((x) => x.code)).toContain('NO_RECIPE');
    const emptyRecipe = calculateMenuMargins({ restaurantId: a, items, recipes, ingredients, lines: [] });
    expect(emptyRecipe.rows[0].issues.map((x) => x.code)).toContain('EMPTY_RECIPE');
    const unpriced = calculateMenuMargins({
      restaurantId: a, items, recipes, lines,
      ingredients: [{ ...ingredients[0], costPerUnitPaise: 0 }, ingredients[1]],
    });
    expect(unpriced.rows[0].issues.map((x) => x.code)).toContain('MISSING_COST');
    expect(unpriced.rows[0].recipeCostPaise).toBeNull();
    expect(unpriced.summary.complete).toBe(0);
    expect(unpriced.summary.aboveTarget).toBe(0);
  });

  it('reports non-finite ingredient line costs and accumulated recipe totals', () => {
    const lineOverflow = calculateMenuMargins({
      restaurantId: a,
      items, recipes,
      ingredients: [{ ...ingredients[0], costPerUnitPaise: 1e200 }],
      lines: [{
        recipeId: 'recipe', restaurantId: a, ingredientId: 'paneer', quantityRequired: 1e200,
      }],
    });
    expect(lineOverflow.rows[0]).toMatchObject({
      complete: false,
      recipeCostPaise: null,
      grossProfitPaise: null,
      marginPercent: null,
    });
    expect(lineOverflow.rows[0].issues.map((issue) => issue.code)).toContain('NON_FINITE_LINE_COST');

    const totalOverflow = calculateMenuMargins({
      restaurantId: a,
      items, recipes,
      ingredients: [
        { ...ingredients[0], costPerUnitPaise: 1e308 },
        { ...ingredients[1], costPerUnitPaise: 1e308 },
      ],
      lines: [
        { recipeId: 'recipe', restaurantId: a, ingredientId: 'paneer', quantityRequired: 1 },
        { recipeId: 'recipe', restaurantId: a, ingredientId: 'sauce', quantityRequired: 1 },
      ],
    });
    expect(totalOverflow.rows[0]).toMatchObject({
      complete: false,
      recipeCostPaise: null,
      grossProfitPaise: null,
      marginPercent: null,
    });
    expect(totalOverflow.rows[0].issues.map((issue) => issue.code)).toContain('NON_FINITE_TOTAL');
  });

  it('reports absent, inactive, incompatible and invalid ingredient rows', () => {
    const absent = calculateMenuMargins({
      restaurantId: a, items, recipes, ingredients: [ingredients[0]], lines,
    });
    expect(absent.rows[0].issues.map((x) => x.code)).toContain('MISSING_INGREDIENT');
    const inactive = calculateMenuMargins({
      restaurantId: a, items, recipes, ingredients: [{ ...ingredients[0], isActive: false }, ingredients[1]], lines,
    });
    expect(inactive.rows[0].issues.map((x) => x.code)).toContain('INACTIVE_INGREDIENT');
    const mismatch = calculateMenuMargins({
      restaurantId: a, items, recipes, ingredients, lines: [{
        recipeId: 'recipe', restaurantId: a, ingredientId: 'paneer', quantityRequired: 5, quantityUnit: 'ml',
      }],
    });
    expect(mismatch.rows[0].issues.map((x) => x.code)).toContain('INCOMPATIBLE_UNITS');
    const invalid = calculateMenuMargins({
      restaurantId: a, items: [{ ...items[0], pricePaise: 0 }], recipes, ingredients, lines,
    });
    expect(invalid.rows[0].issues.map((x) => x.code)).toContain('INVALID_PRICE');
    expect(invalid.rows[0].marginPercent).toBeNull();
  });

  it('isolates data from other restaurants even when IDs collide', () => {
    const result = calculateMenuMargins({
      restaurantId: a,
      items: [...items, { ...items[0], restaurantId: b, name: 'Foreign dish' }],
      recipes: [...recipes, { id: 'foreignRecipe', restaurantId: b, menuItemId: 'dish' }],
      ingredients: [...ingredients, { ...ingredients[0], restaurantId: b, costPerUnitPaise: 1 }],
      lines: [...lines, { recipeId: 'recipe', restaurantId: b, ingredientId: 'sauce', quantityRequired: 1000 }],
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].name).toBe('Paneer wrap');
    expect(result.rows[0].recipeCostPaise).toBe(4000);
  });

  it('validates the configurable owner target and optional recipe units', () => {
    expect(marginTargetSchema.safeParse({ targetCostPercent: 32.5 }).success).toBe(true);
    expect(marginTargetSchema.safeParse({ targetCostPercent: -1 }).success).toBe(false);
    expect(marginTargetSchema.safeParse({ targetCostPercent: 110 }).success).toBe(false);
    expect(marginTargetSchema.safeParse({ targetCostPercent: '35' }).success).toBe(false);
    expect(upsertRecipeSchema.safeParse({
      menuItemId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ingredients: [{
        ingredientId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        quantityRequired: 150, quantityUnit: 'g',
      }],
    }).success).toBe(true);
  });
});
