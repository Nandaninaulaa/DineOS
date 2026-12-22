export interface RecipeIngredientRequirement {
  ingredientId: string;
  quantityRequired: number;
}

export interface OrderItemRecipeInput {
  menuItemId: string | null;
  quantity: number;
}

export function computeRecipeRequirements(
  items: OrderItemRecipeInput[],
  recipeByMenuItemId: Map<string, RecipeIngredientRequirement[]>
): Map<string, number> {
  const totals = new Map<string, number>();

  for (const item of items) {
    if (!item.menuItemId || item.quantity <= 0) continue;
    const reqs = recipeByMenuItemId.get(item.menuItemId);
    if (!reqs || reqs.length === 0) continue;

    for (const r of reqs) {
      const next = (totals.get(r.ingredientId) ?? 0) + r.quantityRequired * item.quantity;
      totals.set(r.ingredientId, Number(next.toFixed(3)));
    }
  }

  return totals;
}

export function buildStockMovementIdempotencyKey(
  type: 'ORDER_DEDUCTION' | 'ORDER_CANCEL_RESTORE',
  orderId: string,
  ingredientId: string
): string {
  return `${type.toLowerCase()}:${orderId}:${ingredientId}`;
}

export function isLowStock(
  currentQuantity: number | string,
  lowStockThreshold: number | string
): boolean {
  return Number(currentQuantity) <= Number(lowStockThreshold);
}

export interface StockExportRow {
  ingredient: string;
  sku: string | null;
  unit: string;
  supplier: string | null;
  currentQuantity: number;
  lowStockThreshold: number;
  isLowStock: boolean;
  costPerUnitPaise: number;
  updatedAt: string;
}

export interface StockMovementExportRow {
  timestamp: string;
  ingredient: string;
  sku: string | null;
  unit: string;
  supplier: string | null;
  movementType: string;
  quantityDelta: number;
  balanceAfter: number;
  notes: string | null;
  actor: string | null;
}

// Numbers stay plain so spreadsheets can sum them (a negative delta is a
// value, not a formula). Text is quoted when needed and a leading
// =/+/-/@ is neutralised so an ingredient, supplier or note can't turn
// into a spreadsheet formula when the file is opened.
function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = value;
  if (/^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const csvRow = (cells: Array<string | number | null | undefined>) => cells.map(csvCell).join(',');

/**
 * Current-stock CSV. Empty inventory still emits the header row instead of
 * erroring, so the download always opens as a valid sheet.
 */
export function buildStockOverviewCsv(rows: StockExportRow[]): string {
  const lines = [
    csvRow([
      'Ingredient',
      'SKU',
      'Unit',
      'Supplier',
      'Current quantity',
      'Low-stock threshold',
      'Status',
      'Cost per unit (INR)',
      'Last updated',
    ]),
    ...rows.map((r) =>
      csvRow([
        r.ingredient,
        r.sku,
        r.unit,
        r.supplier,
        r.currentQuantity,
        r.lowStockThreshold,
        r.isLowStock ? 'Low stock' : 'Healthy',
        (r.costPerUnitPaise / 100).toFixed(2),
        r.updatedAt,
      ])
    ),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

/** Stock-movement history CSV, oldest first so balances read top-down. */
export function buildStockMovementsCsv(rows: StockMovementExportRow[]): string {
  const lines = [
    csvRow([
      'Timestamp',
      'Ingredient',
      'SKU',
      'Unit',
      'Supplier',
      'Movement type',
      'Quantity delta',
      'Balance after',
      'Notes',
      'Actor',
    ]),
    ...rows.map((r) =>
      csvRow([
        r.timestamp,
        r.ingredient,
        r.sku,
        r.unit,
        r.supplier,
        r.movementType,
        r.quantityDelta,
        r.balanceAfter,
        r.notes,
        r.actor,
      ])
    ),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

export interface MovementExportRange {
  /** Inclusive lower bound (ISO), or null for no lower bound. */
  fromIso: string | null;
  /** Exclusive upper bound (ISO, start of the day after `to`), or null. */
  toExclusiveIso: string | null;
  fromLabel: string | null;
  toLabel: string | null;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseDateOnly(value: string, label: string): Date {
  if (!DATE_ONLY.test(value)) {
    throw new RangeError(`${label} must be a date in YYYY-MM-DD format`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new RangeError(`${label} is not a valid calendar date`);
  }
  return date;
}

/**
 * Validate the optional movement-export date range. Bounds are whole UTC
 * days: `from` is inclusive, `to` covers its full day via an exclusive
 * next-day bound, so a movement late on the `to` date is still included.
 */
export function parseMovementExportRange(
  from: string | null | undefined,
  to: string | null | undefined
): MovementExportRange {
  const fromLabel = from?.trim() ? from.trim() : null;
  const toLabel = to?.trim() ? to.trim() : null;
  const fromDate = fromLabel ? parseDateOnly(fromLabel, 'from') : null;
  const toDate = toLabel ? parseDateOnly(toLabel, 'to') : null;
  if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
    throw new RangeError('from must be on or before to');
  }
  return {
    fromIso: fromDate ? fromDate.toISOString() : null,
    toExclusiveIso: toDate
      ? new Date(toDate.getTime() + 24 * 60 * 60 * 1000).toISOString()
      : null,
    fromLabel,
    toLabel,
  };
}

/** Keep only movements inside the range; used to prove the bounds in tests. */
export function filterMovementsByRange<T extends { timestamp: string }>(
  rows: T[],
  range: MovementExportRange
): T[] {
  return rows.filter((r) => {
    const t = new Date(r.timestamp).getTime();
    if (Number.isNaN(t)) return false;
    if (range.fromIso && t < new Date(range.fromIso).getTime()) return false;
    if (range.toExclusiveIso && t >= new Date(range.toExclusiveIso).getTime()) return false;
    return true;
  });
}

export function inventoryCsvFilename(
  kind: 'stock' | 'movements',
  range?: MovementExportRange,
  exportedAt = new Date()
): string {
  const day = Number.isNaN(exportedAt.getTime())
    ? 'export'
    : exportedAt.toISOString().slice(0, 10);
  if (kind === 'stock') return `dineos-inventory-stock-${day}.csv`;
  if (range?.fromLabel || range?.toLabel) {
    return `dineos-stock-movements-${range.fromLabel ?? 'start'}-to-${range.toLabel ?? day}.csv`;
  }
  return `dineos-stock-movements-${day}.csv`;
}
