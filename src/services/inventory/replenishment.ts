export interface ReplenishmentIngredient {
  id: string;
  name: string;
  unit: string;
  supplier: string | null;
  costPerUnitPaise: number;
}

export interface ReplenishmentInventory {
  ingredientId: string;
  currentQuantity: number | string;
  lowStockThreshold: number | string | null;
  expiredQuantity?: number | string;
}

export interface ReplenishmentSupplier {
  id: string;
  name: string;
}

export interface ReplenishmentOpenOrderLine {
  ingredientId: string;
  unit: string;
  quantity: number | string;
  receivedQuantity: number | string;
  status: string;
}

export interface ReplenishmentUsage {
  ingredientId: string;
  orderId: string;
  quantity: number;
}

export interface ReplenishmentSuggestion {
  ingredientId: string;
  ingredientName: string;
  unit: string;
  supplierName: string | null;
  supplierId: string | null;
  supplierMatchAmbiguous: boolean;
  currentQuantity: number;
  reorderThreshold: number;
  targetQuantity: number;
  openOrderQuantity: number;
  suggestedQuantity: number;
  recentAverageDailyUsage: number | null;
  usageOrderCount: number;
  usageHistorySufficient: boolean;
  incompatibleOpenOrderUnits: string[];
  costPerUnitPaise: number;
}

const roundQuantity = (value: number) => Number(value.toFixed(3));
const normalizedUnit = (value: string) => value.trim().toLocaleLowerCase();

/**
 * Produces review-only suggestions. A missing/non-positive threshold is not
 * treated as zero: without a configured threshold the ingredient is omitted.
 */
export function buildReplenishmentSuggestions(input: {
  ingredients: ReplenishmentIngredient[];
  inventory: ReplenishmentInventory[];
  suppliers: ReplenishmentSupplier[];
  openOrderLines: ReplenishmentOpenOrderLine[];
  usage: ReplenishmentUsage[];
  historyDays?: number;
  minimumUsageOrders?: number;
}): ReplenishmentSuggestion[] {
  const historyDays = input.historyDays ?? 30;
  const minimumUsageOrders = input.minimumUsageOrders ?? 3;
  const inventoryByIngredient = new Map(input.inventory.map((row) => [row.ingredientId, row]));
  const supplierByName = new Map<string, ReplenishmentSupplier[]>();
  for (const supplier of input.suppliers) {
    const name = supplier.name.trim().toLocaleLowerCase();
    if (!name) continue;
    const matches = supplierByName.get(name) ?? [];
    matches.push(supplier);
    supplierByName.set(name, matches);
  }

  return input.ingredients.flatMap((ingredient) => {
    const stock = inventoryByIngredient.get(ingredient.id);
    if (!stock || stock.lowStockThreshold === null) return [];
    // Expired batch stock is included in the inventory balance but cannot be reordered against as usable stock.
    const currentQuantity = Math.max(0, Number(stock.currentQuantity) - Number(stock.expiredQuantity ?? 0));
    const reorderThreshold = Number(stock.lowStockThreshold);
    if (
      !Number.isFinite(currentQuantity) ||
      !Number.isFinite(reorderThreshold) ||
      reorderThreshold <= 0 ||
      currentQuantity > reorderThreshold
    ) return [];

    let openOrderQuantity = 0;
    const incompatibleOpenOrderUnits = new Set<string>();
    for (const line of input.openOrderLines) {
      if (
        line.ingredientId !== ingredient.id ||
        !['SUBMITTED', 'PARTIALLY_RECEIVED'].includes(line.status)
      ) continue;
      if (normalizedUnit(line.unit) !== normalizedUnit(ingredient.unit)) {
        incompatibleOpenOrderUnits.add(line.unit);
        continue;
      }
      openOrderQuantity += Math.max(0, Number(line.quantity) - Number(line.receivedQuantity));
    }

    const ingredientUsage = input.usage.filter((event) =>
      event.ingredientId === ingredient.id && Number.isFinite(event.quantity) && event.quantity > 0
    );
    const usageOrderCount = new Set(ingredientUsage.map((event) => event.orderId)).size;
    const usageHistorySufficient = usageOrderCount >= minimumUsageOrders;
    const totalUsage = ingredientUsage.reduce((sum, event) => sum + event.quantity, 0);
    const recentAverageDailyUsage = usageHistorySufficient
      ? roundQuantity(totalUsage / historyDays)
      : null;

    // The initial target is twice the configured minimum. Managers can edit
    // this value before creating a draft PO; usage remains contextual only.
    const targetQuantity = roundQuantity(reorderThreshold * 2);
    const suggestedQuantity = roundQuantity(
      Math.max(0, targetQuantity - currentQuantity - openOrderQuantity)
    );
    const matches = supplierByName.get(ingredient.supplier?.trim().toLocaleLowerCase() ?? '') ?? [];
    const supplier = matches.length === 1 ? matches[0] : undefined;

    return [{
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      unit: ingredient.unit,
      supplierName: supplier?.name ?? ingredient.supplier,
      supplierId: supplier?.id ?? null,
      supplierMatchAmbiguous: matches.length > 1,
      currentQuantity: roundQuantity(currentQuantity),
      reorderThreshold: roundQuantity(reorderThreshold),
      targetQuantity,
      openOrderQuantity: roundQuantity(openOrderQuantity),
      suggestedQuantity,
      recentAverageDailyUsage,
      usageOrderCount,
      usageHistorySufficient,
      incompatibleOpenOrderUnits: [...incompatibleOpenOrderUnits].sort(),
      costPerUnitPaise: ingredient.costPerUnitPaise,
    }];
  }).sort((a, b) => a.ingredientName.localeCompare(b.ingredientName));
}

/** Recalculate the editable suggestion without changing the source data. */
export function calculateReplenishmentQuantity(
  targetQuantity: number,
  currentQuantity: number,
  openOrderQuantity: number
): number {
  if (![targetQuantity, currentQuantity, openOrderQuantity].every(Number.isFinite)) return 0;
  return roundQuantity(Math.max(0, targetQuantity - currentQuantity - openOrderQuantity));
}

/** Report each confirmed group immediately, so a partial failure leaves only pending groups. */
export async function createReplenishmentDrafts<T>(
  groups: ReadonlyMap<string, T[]>,
  create: (supplierId: string, items: T[]) => Promise<void>,
  onCreated: (supplierId: string, items: T[]) => void
): Promise<void> {
  for (const [supplierId, items] of groups) {
    await create(supplierId, items);
    onCreated(supplierId, items);
  }
}
