import { adjustStockSchema } from '@/lib/validations/schemas';
import { describe, expect, it } from 'vitest';
import {
  buildWastageReport,
  filterWastageEventsByRange,
  validateWastageQuantity,
  type WastageReportEvent,
} from '@/services/inventory/logic';

const event = (overrides: Partial<WastageReportEvent> = {}): WastageReportEvent => ({
  id: 'waste-1',
  ingredientId: 'ingredient-paneer',
  ingredientName: 'Paneer',
  unit: 'kg',
  reason: 'SPOILAGE',
  quantity: 1.25,
  notes: 'Stored above safe temperature',
  actor: 'Asha Manager',
  createdAt: '2026-12-21T10:00:00.000Z',
  costPerUnitPaise: 32000,
  ...overrides,
});

describe('inventory wastage reporting', () => {
  it('requires a structured reason and positive quantity for wastage', () => {
    expect(
      adjustStockSchema.safeParse({
        movementType: 'WASTAGE',
        quantityDelta: 1.25,
        wastageReason: 'SPOILAGE',
      }).success
    ).toBe(true);
    expect(
      adjustStockSchema.safeParse({
        movementType: 'WASTAGE',
        quantityDelta: 1.25,
      }).success
    ).toBe(false);
    expect(
      adjustStockSchema.safeParse({
        movementType: 'WASTAGE',
        quantityDelta: 0,
        wastageReason: 'EXPIRY',
      }).success
    ).toBe(false);
    expect(
      adjustStockSchema.safeParse({
        movementType: 'RESTOCK',
        quantityDelta: 2,
        wastageReason: 'DAMAGE',
      }).success
    ).toBe(false);
  });

  it('aggregates quantity and estimated cost by ingredient and reason', () => {
    const report = buildWastageReport([
      event(),
      event({ id: 'waste-2', quantity: 0.5, reason: 'SPOILAGE' }),
      event({
        id: 'waste-3',
        ingredientId: 'ingredient-milk',
        ingredientName: 'Milk',
        unit: 'l',
        quantity: 2,
        reason: 'EXPIRY',
        costPerUnitPaise: 6000,
      }),
    ]);

    expect(report.totals.eventCount).toBe(3);
    expect(report.totals.quantityByUnit).toEqual([
      { unit: 'kg', quantity: 1.75 },
      { unit: 'l', quantity: 2 },
    ]);
    expect(report.totals.estimatedCostPaise).toBe(68000);
    expect(report.byIngredient).toHaveLength(2);
    expect(report.byIngredient[0]).toMatchObject({
      key: 'ingredient-milk',
      quantity: 2,
      estimatedCostPaise: 12000,
    });
    expect(report.byReason).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'SPOILAGE:kg',
          label: 'Spoilage (kg)',
          quantity: 1.75,
          estimatedCostPaise: 56000,
        }),
        expect.objectContaining({
          key: 'EXPIRY:l',
          label: 'Expiry (l)',
          quantity: 2,
          estimatedCostPaise: 12000,
        }),
      ])
    );
  });

  it('leaves estimated cost unavailable when no ingredient cost is configured', () => {
    const report = buildWastageReport([event({ costPerUnitPaise: null })]);
    expect(report.totals.estimatedCostPaise).toBeNull();
    expect(report.byIngredient[0].estimatedCostPaise).toBeNull();
    expect(report.events[0].quantity).toBe(1.25);
  });

  it('accepts only positive quantities within the current stock balance', () => {
    expect(validateWastageQuantity(5, 1.25)).toBe(true);
    expect(validateWastageQuantity(5, 5)).toBe(true);
    expect(validateWastageQuantity(5, 5.001)).toBe(false);
    expect(validateWastageQuantity(5, 0)).toBe(false);
    expect(validateWastageQuantity(0, 0.001)).toBe(false);
    expect(validateWastageQuantity(Number.NaN, 1)).toBe(false);
  });

  it('filters wastage events using inclusive calendar-day bounds', () => {
    const rows = [
      event({ id: 'before', createdAt: '2026-12-19T23:59:59.999Z' }),
      event({ id: 'from', createdAt: '2026-12-20T00:00:00.000Z' }),
      event({ id: 'to', createdAt: '2026-12-21T23:59:59.999Z' }),
      event({ id: 'after', createdAt: '2026-12-22T00:00:00.000Z' }),
    ];

    expect(filterWastageEventsByRange(rows, '2026-12-20', '2026-12-21').map((row) => row.id)).toEqual([
      'from',
      'to',
    ]);
  });
});
