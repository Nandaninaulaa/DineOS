import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildStockMovementsCsv,
  buildStockOverviewCsv,
  filterMovementsByRange,
  inventoryCsvFilename,
  parseMovementExportRange,
} from '@/services/inventory/logic';

/**
 * In-memory Supabase stand-in: records nothing, just applies the same
 * eq/gte/lt/in/order/range filters the export service builds, so tenant
 * scoping and date filtering are exercised against mixed-tenant rows.
 */
type Row = Record<string, unknown>;

const tables = vi.hoisted(() => ({
  ingredients: [] as Row[],
  inventory: [] as Row[],
  stock_movements: [] as Row[],
  profiles: [] as Row[],
  rpc: vi.fn(),
}));

vi.mock('@/lib/db', () => {
  class Query {
    private filters: Array<(row: Row) => boolean> = [];
    private orders: Array<{ col: string; ascending: boolean }> = [];
    private rangeFrom = 0;
    private rangeTo = Number.MAX_SAFE_INTEGER;

    constructor(private rows: Row[]) {}

    select() {
      return this;
    }
    eq(col: string, value: unknown) {
      this.filters.push((row) => row[col] === value);
      return this;
    }
    gte(col: string, value: string) {
      this.filters.push((row) => String(row[col]) >= value);
      return this;
    }
    lt(col: string, value: string) {
      this.filters.push((row) => String(row[col]) < value);
      return this;
    }
    in(col: string, values: unknown[]) {
      this.filters.push((row) => values.includes(row[col]));
      return this;
    }
    order(col: string, opts: { ascending: boolean }) {
      this.orders.push({ col, ascending: opts.ascending });
      return this;
    }
    range(from: number, to: number) {
      this.rangeFrom = from;
      this.rangeTo = to;
      return this;
    }
    returns() {
      return this;
    }
    then(resolve: (v: { data: Row[]; error: null }) => void) {
      let out = this.rows.filter((row) => this.filters.every((f) => f(row)));
      for (const { col, ascending } of [...this.orders].reverse()) {
        out = [...out].sort((a, b) => {
          const cmp = String(a[col] ?? '').localeCompare(String(b[col] ?? ''));
          return ascending ? cmp : -cmp;
        });
      }
      resolve({ data: out.slice(this.rangeFrom, this.rangeTo + 1), error: null });
    }
  }

  return {
    requireSupabaseDb: () => ({
      from: (table: 'ingredients' | 'inventory' | 'stock_movements' | 'profiles') =>
        new Query(tables[table]),
      rpc: tables.rpc,
    }),
    unwrapData: (r: { data: unknown }) => r.data,
    unwrapList: (r: { data: unknown[] | null }) => r.data ?? [],
  };
});

vi.mock('@/services/alerts', () => ({ createOrTouchAlert: vi.fn() }));

import {
  adjustIngredientStock,
  exportInventoryCsv,
  listInventoryWastageReport,
} from '@/services/inventory';

const ingredient = (over: Row): Row => ({
  id: 'ing-1',
  restaurant_id: 'rest-1',
  name: 'Paneer',
  sku: 'PAN-1',
  unit: 'kg',
  cost_per_unit_paise: 32000,
  supplier: 'Fresh Farms',
  is_active: true,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-20T00:00:00.000Z',
  ...over,
});

const movement = (over: Row): Row => ({
  id: 'mv-1',
  restaurant_id: 'rest-1',
  ingredient_id: 'ing-1',
  movement_type: 'RESTOCK',
  quantity_delta: '5.000',
  balance_after: '8.000',
  reference_order_id: null,
  idempotency_key: null,
  notes: 'Delivery',
  performed_by: 'user-1',
  created_at: '2026-12-20T10:00:00.000Z',
  ...over,
});

beforeEach(() => {
  tables.rpc.mockReset();
  tables.ingredients = [
    ingredient({}),
    ingredient({
      id: 'ing-2',
      restaurant_id: 'rest-2',
      name: 'Other Tenant Rice',
      sku: 'RICE-9',
    }),
  ];
  tables.inventory = [
    {
      id: 'inv-1',
      restaurant_id: 'rest-1',
      ingredient_id: 'ing-1',
      current_quantity: '8.000',
      low_stock_threshold: '2.000',
      updated_at: '2026-12-20T10:00:00.000Z',
    },
    {
      id: 'inv-2',
      restaurant_id: 'rest-2',
      ingredient_id: 'ing-2',
      current_quantity: '99.000',
      low_stock_threshold: '1.000',
      updated_at: '2026-12-20T10:00:00.000Z',
    },
  ];
  tables.stock_movements = [
    movement({}),
    movement({
      id: 'mv-2',
      restaurant_id: 'rest-2',
      ingredient_id: 'ing-2',
      notes: 'Other tenant movement',
      created_at: '2026-12-20T11:00:00.000Z',
    }),
    movement({
      id: 'mv-3',
      movement_type: 'WASTAGE',
      wastage_reason: 'SPOILAGE',
      cost_per_unit_paise_snapshot: 32000,
      unit_snapshot: 'kg',
      quantity_delta: '-1.500',
      balance_after: '6.500',
      notes: 'Spoiled, "quoted"\nsecond line',
      created_at: '2026-12-21T23:30:00.000Z',
    }),
    movement({
      id: 'mv-4',
      created_at: '2026-11-30T10:00:00.000Z',
      notes: 'Before range',
    }),
  ];
  tables.profiles = [
    { id: 'user-1', full_name: 'Asha Manager', email: 'asha@example.com' },
  ];
});

describe('exportInventoryCsv tenant scoping', () => {
  it('exports only the active restaurant stock', async () => {
    const { csv, filename, rowCount } = await exportInventoryCsv('rest-1', 'stock');
    expect(rowCount).toBe(1);
    expect(csv).toContain('Paneer,PAN-1,kg,Fresh Farms,8,2,Healthy,320.00');
    expect(csv).not.toContain('Other Tenant Rice');
    expect(filename).toMatch(/^dineos-inventory-stock-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('exports only the active restaurant movements, with actor names', async () => {
    const { csv, rowCount } = await exportInventoryCsv('rest-1', 'movements');
    expect(rowCount).toBe(3);
    expect(csv).toContain('Asha Manager');
    expect(csv).not.toContain('Other tenant movement');
    expect(csv).not.toContain('Other Tenant Rice');
  });

  it('falls back to the user ID, not the email, when a profile has no full name', async () => {
    tables.profiles = [{ id: 'user-1', full_name: null, email: 'asha@example.com' }];
    const { csv } = await exportInventoryCsv('rest-1', 'movements');
    expect(csv).toContain('user-1');
    expect(csv).not.toContain('asha@example.com');
    expect(csv).not.toContain('Asha Manager');
  });

  it('filters movements by inclusive date range', async () => {
    const { csv, filename, rowCount } = await exportInventoryCsv('rest-1', 'movements', {
      from: '2026-12-20',
      to: '2026-12-21',
    });
    expect(rowCount).toBe(2);
    expect(csv).toContain('2026-12-21T23:30:00.000Z');
    expect(csv).not.toContain('Before range');
    expect(filename).toBe('dineos-stock-movements-2026-12-20-to-2026-12-21.csv');
  });

  it('rejects an inverted or invalid date range', async () => {
    await expect(
      exportInventoryCsv('rest-1', 'movements', { from: '2026-12-21', to: '2026-12-20' })
    ).rejects.toThrow('from must be on or before to');
    await expect(
      exportInventoryCsv('rest-1', 'movements', { from: '21-12-2026' })
    ).rejects.toThrow('YYYY-MM-DD');
  });
});

describe('adjustIngredientStock wastage path', () => {
  it('uses the existing atomic stock RPC and returns its updated balance', async () => {
    tables.rpc.mockResolvedValue({
      data: {
        ingredient: ingredient({}),
        inventory: {
          id: 'inv-1',
          restaurant_id: 'rest-1',
          ingredient_id: 'ing-1',
          current_quantity: '6.500',
          low_stock_threshold: '2.000',
          updated_at: '2026-12-21T10:00:00.000Z',
        },
        nextQty: 6.5,
        nextThreshold: 2,
      },
      error: null,
    });

    const actor = {
      memberId: 'member-1',
      restaurantId: 'rest-1',
      restaurantSlug: 'test',
      restaurantName: 'Test Restaurant',
      userId: 'user-1',
      fullName: 'Asha Manager',
      email: null,
      role: 'MANAGER' as const,
      status: 'ACTIVE',
      permissions: [],
      authMethod: 'SUPABASE' as const,
    };
    const result = await adjustIngredientStock(
      actor,
      'ing-1',
      {
        movementType: 'WASTAGE',
        quantityDelta: 1.5,
        wastageReason: 'SPOILAGE',
        notes: 'Spoiled during storage',
      }
    );

    expect(tables.rpc).toHaveBeenCalledWith(
      'rpc_adjust_inventory_stock_with_reason',
      expect.objectContaining({
        p_restaurant_id: 'rest-1',
        p_ingredient_id: 'ing-1',
        p_movement_type: 'WASTAGE',
        p_quantity_delta: 1.5,
        p_wastage_reason: 'SPOILAGE',
        p_notes: 'Spoiled during storage',
      })
    );
    expect(result.nextQty).toBe(6.5);
    expect(result.inventory.currentQuantity).toBe('6.500');
  });
});

describe('listInventoryWastageReport tenant and date scoping', () => {
  it('reports only WASTAGE events for the active restaurant and selected dates', async () => {
    const report = await listInventoryWastageReport('rest-1', {
      from: '2026-12-21',
      to: '2026-12-21',
    });

    expect(report.totals.eventCount).toBe(1);
    expect(report.totals.quantityByUnit).toEqual([{ unit: 'kg', quantity: 1.5 }]);
    expect(report.totals.estimatedCostPaise).toBe(48000);
    expect(report.byReason).toEqual([
      expect.objectContaining({
        key: 'SPOILAGE:kg',
        quantity: 1.5,
        estimatedCostPaise: 48000,
      }),
    ]);
    expect(report.events[0]).toMatchObject({
      id: 'mv-3',
      ingredientName: 'Paneer',
      reason: 'SPOILAGE',
      actor: 'Asha Manager',
      notes: 'Spoiled, "quoted"\nsecond line',
    });
    expect(report.events.some((row) => row.id === 'mv-2')).toBe(false);
  });

  it('uses only historical cost snapshots even after ingredient cost changes', async () => {
    tables.ingredients[0].cost_per_unit_paise = 99000;
    const original = tables.stock_movements.find(row => row.id === 'mv-3')!;
    tables.stock_movements.push(
      { ...original, id: 'unknown-cost', cost_per_unit_paise_snapshot: null },
      { ...original, id: 'zero-cost', cost_per_unit_paise_snapshot: 0 },
    );
    const report = await listInventoryWastageReport('rest-1');
    expect(report.events.find(row => row.id === 'mv-3')?.costPerUnitPaise).toBe(32000);
    expect(report.events.find(row => row.id === 'unknown-cost')?.costPerUnitPaise).toBeNull();
    expect(report.events.find(row => row.id === 'zero-cost')?.costPerUnitPaise).toBeNull();
    expect(report.totals.estimatedCostPaise).toBe(48000);
    expect(report.totals.costedEvents).toBe(1);
    original.cost_per_unit_paise_snapshot = null;
    const unknown = await listInventoryWastageReport('rest-1');
    expect(unknown.totals.estimatedCostPaise).toBeNull();
    expect(unknown.totals.costedEvents).toBe(0);
  });

  it('rejects invalid report date ranges', async () => {
    await expect(
      listInventoryWastageReport('rest-1', { from: '2026-12-22', to: '2026-12-20' })
    ).rejects.toThrow('from must be on or before to');
  });
});

describe('inventory CSV builders', () => {
  it('exports empty datasets as header-only CSV', () => {
    expect(buildStockOverviewCsv([])).toBe(
      'Ingredient,SKU,Unit,Supplier,Current quantity,Low-stock threshold,Status,Cost per unit (INR),Last updated\r\n'
    );
    expect(buildStockMovementsCsv([])).toBe(
      'Timestamp,Ingredient,SKU,Unit,Supplier,Movement type,Quantity delta,Balance after,Notes,Actor\r\n'
    );
  });

  it('escapes commas, quotes and newlines, and guards formula injection', () => {
    const csv = buildStockMovementsCsv([
      {
        timestamp: '2026-12-21T23:30:00.000Z',
        ingredient: '=cmd|calc',
        sku: 'A,B',
        unit: 'kg',
        supplier: '@evil',
        movementType: 'WASTAGE',
        quantityDelta: -1.5,
        balanceAfter: 6.5,
        notes: 'Spoiled, "quoted"\nsecond line',
        actor: '+91-99999',
      },
    ]);
    expect(csv).toContain("'=cmd|calc");
    expect(csv).toContain('"A,B"');
    expect(csv).toContain("'@evil");
    expect(csv).toContain('"Spoiled, ""quoted""\nsecond line"');
    expect(csv).toContain("'+91-99999");
    // Negative quantities stay numeric, not apostrophe-prefixed text.
    expect(csv).toContain(',-1.5,6.5,');
  });

  it('parses whole-day ranges and filters on the bounds', () => {
    const range = parseMovementExportRange('2026-12-20', '2026-12-21');
    expect(range.fromIso).toBe('2026-12-20T00:00:00.000Z');
    expect(range.toExclusiveIso).toBe('2026-12-22T00:00:00.000Z');
    const rows = [
      { timestamp: '2026-12-19T23:59:59.000Z' },
      { timestamp: '2026-12-20T00:00:00.000Z' },
      { timestamp: '2026-12-21T23:59:59.000Z' },
      { timestamp: '2026-12-22T00:00:00.000Z' },
    ];
    expect(filterMovementsByRange(rows, range)).toHaveLength(2);
    expect(() => parseMovementExportRange('2026-02-30', null)).toThrow('valid calendar date');
  });

  it('builds stable descriptive filenames', () => {
    const at = new Date('2026-12-22T06:00:00.000Z');
    expect(inventoryCsvFilename('stock', undefined, at)).toBe(
      'dineos-inventory-stock-2026-12-22.csv'
    );
    expect(inventoryCsvFilename('movements', undefined, at)).toBe(
      'dineos-stock-movements-2026-12-22.csv'
    );
  });
});
