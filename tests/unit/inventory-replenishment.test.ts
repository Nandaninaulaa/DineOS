import { describe, expect, it } from 'vitest';
import {
  buildReplenishmentSuggestions,
  calculateReplenishmentQuantity,
  createReplenishmentDrafts,
} from '@/services/inventory/replenishment';

const ingredient = {
  id: 'ingredient-a',
  name: 'Paneer',
  unit: 'kg',
  supplier: 'Dairy House',
  costPerUnitPaise: 32000,
};

const stock = {
  ingredientId: 'ingredient-a',
  currentQuantity: 2,
  lowStockThreshold: 5,
};

const suppliers = [{ id: 'supplier-a', name: 'Dairy House' }];

describe('replenishment suggestions', () => {
  it('subtracts outstanding quantities from submitted and partially received purchase orders', () => {
    const suggestions = buildReplenishmentSuggestions({
      ingredients: [ingredient],
      inventory: [stock],
      suppliers,
      openOrderLines: [
        { ingredientId: 'ingredient-a', unit: 'kg', quantity: 8, receivedQuantity: 3, status: 'PARTIALLY_RECEIVED' },
        { ingredientId: 'ingredient-a', unit: 'kg', quantity: 2, receivedQuantity: 0, status: 'SUBMITTED' },
        { ingredientId: 'ingredient-a', unit: 'kg', quantity: 20, receivedQuantity: 0, status: 'DRAFT' },
        { ingredientId: 'ingredient-a', unit: 'kg', quantity: 50, receivedQuantity: 0, status: 'CANCELLED' },
      ],
      usage: [],
    });

    expect(suggestions[0]).toMatchObject({
      openOrderQuantity: 7,
      targetQuantity: 10,
      suggestedQuantity: 1,
    });
  });

  it('uses current usable stock after excluding expired batch quantities', () => {
    const [suggestion] = buildReplenishmentSuggestions({
      ingredients: [ingredient],
      inventory: [{ ...stock, currentQuantity: 6, expiredQuantity: 2 }],
      suppliers,
      openOrderLines: [],
      usage: [],
    });

    expect(suggestion.currentQuantity).toBe(4);
    expect(suggestion.suggestedQuantity).toBe(6);
  });

  it('does not subtract an open PO line with an incompatible unit', () => {
    const [suggestion] = buildReplenishmentSuggestions({
      ingredients: [ingredient],
      inventory: [stock],
      suppliers,
      openOrderLines: [
        { ingredientId: 'ingredient-a', unit: 'g', quantity: 5000, receivedQuantity: 0, status: 'SUBMITTED' },
      ],
      usage: [],
    });

    expect(suggestion.openOrderQuantity).toBe(0);
    expect(suggestion.incompatibleOpenOrderUnits).toEqual(['g']);
    expect(suggestion.suggestedQuantity).toBe(8);
  });

  it('omits ingredients without a configured positive reorder threshold', () => {
    const suggestions = buildReplenishmentSuggestions({
      ingredients: [
        ingredient,
        { ...ingredient, id: 'missing-threshold', name: 'Oil' },
        { ...ingredient, id: 'zero-threshold', name: 'Salt' },
      ],
      inventory: [
        stock,
        { ingredientId: 'missing-threshold', currentQuantity: 0, lowStockThreshold: null },
        { ingredientId: 'zero-threshold', currentQuantity: 0, lowStockThreshold: 0 },
      ],
      suppliers,
      openOrderLines: [],
      usage: [],
    });

    expect(suggestions.map((row) => row.ingredientId)).toEqual(['ingredient-a']);
  });

  it('marks usage history insufficient until three distinct fulfilled orders exist', () => {
    const [insufficient] = buildReplenishmentSuggestions({
      ingredients: [ingredient],
      inventory: [stock],
      suppliers,
      openOrderLines: [],
      usage: [
        { ingredientId: 'ingredient-a', orderId: 'order-1', quantity: 0.5 },
        { ingredientId: 'ingredient-a', orderId: 'order-1', quantity: 0.25 },
        { ingredientId: 'ingredient-a', orderId: 'order-2', quantity: 0.75 },
      ],
    });
    expect(insufficient.usageHistorySufficient).toBe(false);
    expect(insufficient.recentAverageDailyUsage).toBeNull();

    const [sufficient] = buildReplenishmentSuggestions({
      ingredients: [ingredient],
      inventory: [stock],
      suppliers,
      openOrderLines: [],
      usage: [
        { ingredientId: 'ingredient-a', orderId: 'order-1', quantity: 0.5 },
        { ingredientId: 'ingredient-a', orderId: 'order-2', quantity: 0.75 },
        { ingredientId: 'ingredient-a', orderId: 'order-3', quantity: 1.25 },
      ],
    });
    expect(sufficient.usageHistorySufficient).toBe(true);
    expect(sufficient.recentAverageDailyUsage).toBe(0.083);
  });

  it('only resolves an explicitly recorded supplier name and never guesses a supplier', () => {
    const suggestions = buildReplenishmentSuggestions({
      ingredients: [
        ingredient,
        { ...ingredient, id: 'ingredient-b', name: 'Butter', supplier: null },
      ],
      inventory: [stock, { ingredientId: 'ingredient-b', currentQuantity: 1, lowStockThreshold: 2 }],
      suppliers,
      openOrderLines: [],
      usage: [],
    });

    const matched = suggestions.find((row) => row.ingredientId === 'ingredient-a');
    const unmatched = suggestions.find((row) => row.ingredientId === 'ingredient-b');

    expect(matched?.supplierId).toBe('supplier-a');
    expect(unmatched?.supplierId).toBeNull();
  });

  it('keeps results tenant-scoped to the ingredient rows supplied by the tenant query', () => {
    const tenantAIngredients = [ingredient];
    const suggestions = buildReplenishmentSuggestions({
      ingredients: tenantAIngredients,
      inventory: [
        stock,
        { ingredientId: 'tenant-b-secret', currentQuantity: 0, lowStockThreshold: 10 },
      ],
      suppliers,
      openOrderLines: [],
      usage: [{ ingredientId: 'tenant-b-secret', orderId: 'other-tenant-order', quantity: 999 }],
    });

    expect(suggestions.map((row) => row.ingredientId)).toEqual(['ingredient-a']);
    expect(suggestions[0].recentAverageDailyUsage).toBeNull();
  });

  it('recalculates edited targets with three-decimal precision', () => {
    expect(calculateReplenishmentQuantity(12.5, 2.125, 3.25)).toBe(7.125);
    expect(calculateReplenishmentQuantity(4, 2, 3)).toBe(0);
  });
});

it('rejects ambiguous normalized supplier names regardless of input order', () => {
  const duplicate = { id: 'supplier-b', name: ' dairy HOUSE ' };
  for (const candidates of [[...suppliers, duplicate], [duplicate, ...suppliers]]) {
    const [suggestion] = buildReplenishmentSuggestions({
      ingredients: [ingredient], inventory: [stock], suppliers: candidates,
      openOrderLines: [], usage: [],
    });
    expect(suggestion.supplierId).toBeNull();
    expect(suggestion.supplierMatchAmbiguous).toBe(true);
  }
});

it('retries only unconfirmed supplier groups after a partial failure', async () => {
  const pending = new Map([['a', ['ingredient-a']], ['b', ['ingredient-b']], ['c', ['ingredient-c']]]);
  const attempts: string[] = [];
  const confirmed: string[] = [];
  let fail = true;
  const create = async (supplierId: string) => {
    attempts.push(supplierId);
    if (supplierId === 'b' && fail) throw new Error('Draft rejected');
  };
  const onCreated = (supplierId: string) => {
    confirmed.push(supplierId);
    pending.delete(supplierId);
  };
  await expect(createReplenishmentDrafts(new Map(pending), create, onCreated)).rejects.toThrow('Draft rejected');
  expect(confirmed).toEqual(['a']);
  expect([...pending.keys()]).toEqual(['b', 'c']);
  fail = false;
  await createReplenishmentDrafts(new Map(pending), create, onCreated);
  expect(attempts).toEqual(['a', 'b', 'b', 'c']);
  expect(confirmed).toEqual(['a', 'b', 'c']);
  expect(pending.size).toBe(0);
});
