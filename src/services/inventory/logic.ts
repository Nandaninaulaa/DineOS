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


export type WastageReason =
  | 'SPOILAGE'
  | 'EXPIRY'
  | 'DAMAGE'
  | 'PREPARATION_ERROR'
  | 'OTHER';

export interface WastageReportEvent {
  id: string;
  ingredientId: string;
  ingredientName: string;
  unit: string;
  reason: WastageReason;
  quantity: number;
  notes: string | null;
  actor: string | null;
  createdAt: string;
  costPerUnitPaise: number | null;
}

export interface WastageReportGroup {
  key: string;
  label: string;
  unit: string | null;
  eventCount: number;
  quantity: number;
  estimatedCostPaise: number | null;
  costedEvents: number;
}

export function buildWastageReport(events: WastageReportEvent[]) {
  const group = (
    keyOf: (event: WastageReportEvent) => string,
    labelOf: (event: WastageReportEvent) => string,
    unitOf: (event: WastageReportEvent) => string | null
  ): WastageReportGroup[] => {
    const groups = new Map<string, WastageReportGroup>();
    for (const event of events) {
      const key = keyOf(event);
      const current = groups.get(key) ?? {
        key,
        label: labelOf(event),
        unit: unitOf(event),
        eventCount: 0,
        quantity: 0,
        estimatedCostPaise: null,
        costedEvents: 0,
      };
      current.eventCount += 1;
      current.quantity = Number((current.quantity + event.quantity).toFixed(3));
      if (event.costPerUnitPaise !== null && event.costPerUnitPaise > 0) {
        current.estimatedCostPaise =
          (current.estimatedCostPaise ?? 0) +
          Math.round(event.quantity * event.costPerUnitPaise);
        current.costedEvents += 1;
      }
      groups.set(key, current);
    }
    return [...groups.values()].sort(
      (a, b) => b.quantity - a.quantity || a.label.localeCompare(b.label)
    );
  };

  const costedEvents = events.filter(
    (event) => event.costPerUnitPaise !== null && event.costPerUnitPaise > 0
  );
  const quantityByUnit = new Map<string, number>();
  for (const event of events) {
    quantityByUnit.set(
      event.unit,
      Number(((quantityByUnit.get(event.unit) ?? 0) + event.quantity).toFixed(3))
    );
  }

  return {
    totals: {
      eventCount: events.length,
      quantityByUnit: [...quantityByUnit.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([unit, quantity]) => ({ unit, quantity })),
      estimatedCostPaise:
        costedEvents.length === 0
          ? null
          : costedEvents.reduce(
              (sum, event) => sum + Math.round(event.quantity * (event.costPerUnitPaise ?? 0)),
              0
            ),
      costedEvents: costedEvents.length,
    },
    byIngredient: group(
      (event) => event.ingredientId,
      (event) => event.ingredientName,
      (event) => event.unit
    ),
    byReason: group(
      (event) => `${event.reason}:${event.unit}`,
      (event) =>
        `${event.reason.replaceAll('_', ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())} (${event.unit})`,
      (event) => event.unit
    ),
    events,
  };
}

export function validateWastageQuantity(currentStock: number, quantity: number): boolean {
  return (
    Number.isFinite(currentStock) &&
    Number.isFinite(quantity) &&
    currentStock >= 0 &&
    quantity > 0 &&
    Number(quantity.toFixed(3)) <= Number(currentStock.toFixed(3))
  );
}

export function filterWastageEventsByRange<T extends { createdAt: string }>(
  events: T[],
  from?: string | null,
  to?: string | null
): T[] {
  const start = from ? new Date(`${from}T00:00:00.000Z`).getTime() : Number.NEGATIVE_INFINITY;
  const end = to
    ? new Date(`${to}T23:59:59.999Z`).getTime()
    : Number.POSITIVE_INFINITY;
  return events.filter((event) => {
    const timestamp = new Date(event.createdAt).getTime();
    return Number.isFinite(timestamp) && timestamp >= start && timestamp <= end;
  });
}
