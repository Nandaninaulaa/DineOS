import type { MemberRole } from '@/lib/permissions/rbac';
import type { OrderCustomizationSnapshot, TaxConfig } from '@/types/database';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'SERVED'
  | 'COMPLETED'
  | 'CANCELLED';

export type PaymentStatus =
  | 'PENDING'
  | 'SUCCESS'
  | 'FAILED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export const ORDER_STATUS_STEPS: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'SERVED',
  'COMPLETED',
];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  READY: 'Ready to Serve',
  SERVED: 'Served',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};

// A READY ticket is still waiting to be served, so it belongs to the active
// KDS view only. History starts once the order leaves the pass (SERVED) or
// is cancelled; keeping READY out of history stops the same ticket showing
// in both views at once.
export const KITCHEN_ACTIVE_STATUSES: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
];

export const KITCHEN_HISTORY_STATUSES: readonly OrderStatus[] = [
  'SERVED',
  'COMPLETED',
  'CANCELLED',
];

export const ALLOWED_ORDER_TRANSITIONS: Record<
  OrderStatus,
  Partial<Record<OrderStatus, readonly MemberRole[]>>
> = {
  PLACED: {
    ACCEPTED: ['KITCHEN', 'MANAGER', 'OWNER'],
    CANCELLED: ['MANAGER', 'OWNER'],
  },
  ACCEPTED: {
    PREPARING: ['KITCHEN', 'MANAGER', 'OWNER'],
    CANCELLED: ['MANAGER', 'OWNER'],
  },
  PREPARING: {
    READY: ['KITCHEN', 'MANAGER', 'OWNER'],
    CANCELLED: ['MANAGER', 'OWNER'],
  },
  READY: {
    SERVED: ['WAITER', 'MANAGER', 'OWNER'],
  },
  SERVED: {
    COMPLETED: ['WAITER', 'MANAGER', 'OWNER'],
  },
  COMPLETED: {},
  CANCELLED: {},
};

export function canTransitionOrderStatus(
  fromStatus: OrderStatus,
  toStatus: OrderStatus,
  role: MemberRole,
  paymentStatus?: PaymentStatus
): { allowed: boolean; reason?: string } {
  if (fromStatus === toStatus) {
    return { allowed: false, reason: `Order is already ${fromStatus}.` };
  }
  const roleMap = ALLOWED_ORDER_TRANSITIONS[fromStatus];
  const allowedRoles = roleMap?.[toStatus];
  if (!allowedRoles) {
    return {
      allowed: false,
      reason: `Cannot transition order from ${fromStatus} to ${toStatus}.`,
    };
  }
  if (!allowedRoles.includes(role)) {
    return {
      allowed: false,
      reason: `Role ${role} is not permitted to move order from ${fromStatus} to ${toStatus}.`,
    };
  }
  if (toStatus === 'COMPLETED' && paymentStatus !== 'SUCCESS') {
    return {
      allowed: false,
      reason: 'Order payment must be settled (SUCCESS) before marking it COMPLETED.',
    };
  }
  return { allowed: true };
}

export interface CustomizationOptionInput {
  id: string;
  groupName: string;
  optionType: 'VARIANT' | 'ADDON';
  name: string;
  priceDeltaPaise: number;
  isRequired: boolean;
  maxSelections: number;
  isAvailable: boolean;
}

export function validateCustomizationSelections(
  availableCustomizations: CustomizationOptionInput[],
  selectedIds: string[]
): { valid: true; snapshots: OrderCustomizationSnapshot[] } | { valid: false; reason: string } {
  const uniqueIds = Array.from(new Set(selectedIds));
  const optionById = new Map(availableCustomizations.map((opt) => [opt.id, opt]));

  for (const id of uniqueIds) {
    const opt = optionById.get(id);
    if (!opt) {
      return { valid: false, reason: 'One or more selected customizations do not belong to this dish.' };
    }
    if (!opt.isAvailable) {
      return { valid: false, reason: `Customization "${opt.name}" is currently unavailable.` };
    }
  }

  // Group available options by groupName to enforce required & maxSelections rules
  const groups = new Map<
    string,
    {
      isRequired: boolean;
      maxSelections: number;
      optionType: 'VARIANT' | 'ADDON';
      selected: CustomizationOptionInput[];
    }
  >();

  for (const opt of availableCustomizations) {
    const existing = groups.get(opt.groupName) ?? {
      isRequired: opt.isRequired,
      maxSelections: opt.optionType === 'VARIANT' ? 1 : Math.max(1, opt.maxSelections),
      optionType: opt.optionType,
      selected: [],
    };
    existing.isRequired = existing.isRequired || opt.isRequired;
    if (opt.optionType === 'VARIANT') {
      existing.maxSelections = 1;
    } else {
      existing.maxSelections = Math.max(existing.maxSelections, opt.maxSelections);
    }
    groups.set(opt.groupName, existing);
  }

  for (const id of uniqueIds) {
    const opt = optionById.get(id)!;
    groups.get(opt.groupName)?.selected.push(opt);
  }

  for (const [groupName, group] of groups.entries()) {
    if (group.isRequired && group.selected.length === 0) {
      return { valid: false, reason: `Please select a required option for "${groupName}".` };
    }
    if (group.selected.length > group.maxSelections) {
      return {
        valid: false,
        reason: `You can select at most ${group.maxSelections} option(s) for "${groupName}".`,
      };
    }
  }

  const snapshots: OrderCustomizationSnapshot[] = uniqueIds.map((id) => {
    const opt = optionById.get(id)!;
    return {
      customizationId: opt.id,
      groupName: opt.groupName,
      optionType: opt.optionType,
      name: opt.name,
      priceDeltaPaise: opt.priceDeltaPaise,
    };
  });

  return { valid: true, snapshots };
}

export interface PricedOrderLineInput {
  basePricePaise: number;
  customizations: Pick<OrderCustomizationSnapshot, 'priceDeltaPaise'>[];
  quantity: number;
}

export interface OrderPricingBreakdown {
  subtotalPaise: number;
  discountAmountPaise: number;
  taxAmountPaise: number;
  serviceChargePaise: number;
  totalAmountPaise: number;
}

export function calculateOrderPricing(
  lines: PricedOrderLineInput[],
  taxConfig: Pick<TaxConfig, 'taxRatePercent' | 'serviceChargePercent' | 'pricesIncludeTax'>,
  discountPaise = 0
): OrderPricingBreakdown {
  const subtotalPaise = lines.reduce((sum, line) => {
    const customDelta = line.customizations.reduce((cSum, c) => cSum + c.priceDeltaPaise, 0);
    const unitPrice = Math.max(0, line.basePricePaise + customDelta);
    return sum + unitPrice * line.quantity;
  }, 0);

  const clampedDiscount = Math.max(0, Math.min(subtotalPaise, Math.round(discountPaise)));
  const taxableBase = Math.max(0, subtotalPaise - clampedDiscount);

  const taxRate = Math.max(0, taxConfig.taxRatePercent || 0);
  const serviceRate = Math.max(0, taxConfig.serviceChargePercent || 0);

  let taxAmountPaise = 0;
  let serviceChargePaise = 0;
  let totalAmountPaise = taxableBase;

  if (taxConfig.pricesIncludeTax) {
    // Extract included tax from gross taxable base; service charge still computed cleanly if configured
    taxAmountPaise = taxRate > 0 ? Math.round((taxableBase * taxRate) / (100 + taxRate)) : 0;
    serviceChargePaise = Math.round((taxableBase * serviceRate) / 100);
    totalAmountPaise = taxableBase + serviceChargePaise;
  } else {
    taxAmountPaise = Math.round((taxableBase * taxRate) / 100);
    serviceChargePaise = Math.round((taxableBase * serviceRate) / 100);
    totalAmountPaise = taxableBase + taxAmountPaise + serviceChargePaise;
  }

  return {
    subtotalPaise,
    discountAmountPaise: clampedDiscount,
    taxAmountPaise,
    serviceChargePaise,
    totalAmountPaise,
  };
}

export interface KitchenOrderSource {
  id: string;
  orderNumber: number;
  tableNumber: string;
  tableSection: string | null;
  status: OrderStatus;
  specialInstructions: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  items: Array<{
    id: string;
    itemNameSnapshot: string;
    quantity: number;
    customizationSnapshot: OrderCustomizationSnapshot[];
    specialInstructions: string | null;
  }>;
  // Optional financial fields that must NEVER pass through to kitchen projection
  subtotalPaise?: number;
  taxAmountPaise?: number;
  serviceChargePaise?: number;
  discountAmountPaise?: number;
  totalAmountPaise?: number;
  paymentStatus?: string;
  preferredPaymentMethod?: string | null;
}

export interface KitchenProjectedTicket {
  id: string;
  orderNumber: number;
  tableNumber: string;
  tableSection: string | null;
  status: OrderStatus;
  specialInstructions: string | null;
  createdAt: string;
  updatedAt: string;
  isOverdue: boolean;
  stationTicketId?: string;
  stationId?: string;
  stationName?: string;
  orderId?: string;
  orderStatus?: OrderStatus;
  items: Array<{
    id: string;
    itemNameSnapshot: string;
    quantity: number;
    customizationSnapshot: OrderCustomizationSnapshot[];
    specialInstructions: string | null;
  }>;
}

export function projectOrderForKitchen(
  order: KitchenOrderSource,
  overdueThresholdMinutes = 15,
  nowMs = Date.now()
): KitchenProjectedTicket {
  const createdMs = new Date(order.createdAt).getTime();
  const isActiveKitchenTicket = ['PLACED', 'ACCEPTED', 'PREPARING'].includes(order.status);
  const elapsedMinutes = Math.max(0, (nowMs - createdMs) / 60000);

  return {
    id: order.id,
    orderNumber: order.orderNumber,
    tableNumber: order.tableNumber,
    tableSection: order.tableSection,
    status: order.status,
    specialInstructions: order.specialInstructions,
    createdAt: new Date(order.createdAt).toISOString(),
    updatedAt: new Date(order.updatedAt).toISOString(),
    isOverdue: isActiveKitchenTicket && elapsedMinutes >= overdueThresholdMinutes,
    items: order.items.map((item) => ({
      id: item.id,
      itemNameSnapshot: item.itemNameSnapshot,
      quantity: item.quantity,
      customizationSnapshot: item.customizationSnapshot,
      specialInstructions: item.specialInstructions,
    })),
  };
}


export type KitchenTicketSortMode = 'oldest' | 'newest' | 'longest-waiting';

/**
 * Display-only ordering for kitchen tickets. Never mutates the input or any
 * stored order data, and ties always break the same way (order number, then
 * id) so tickets don't jump around between realtime refreshes.
 * - oldest: purely chronological, whatever the status
 * - newest: reverse chronological
 * - longest-waiting: overdue tickets first, then longest waiting
 */
export function sortKitchenTickets<T extends Pick<KitchenProjectedTicket, 'id' | 'orderNumber' | 'createdAt' | 'isOverdue'>>(
  tickets: readonly T[],
  mode: KitchenTicketSortMode
): T[] {
  const createdMs = (t: T) => {
    const ms = new Date(t.createdAt).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  };
  const tieBreak = (a: T, b: T) =>
    a.orderNumber - b.orderNumber || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return [...tickets].sort((a, b) => {
    if (mode === 'longest-waiting' && a.isOverdue !== b.isOverdue) {
      return a.isOverdue ? -1 : 1;
    }
    const byTime = mode === 'newest' ? createdMs(b) - createdMs(a) : createdMs(a) - createdMs(b);
    return byTime || tieBreak(a, b);
  });
}

export function validateCashConfirmationEligibility(
  order: { status: OrderStatus; paymentStatus: PaymentStatus; totalAmountPaise: number },
  existingSuccessPaise: number,
  collectedAmountPaise?: number
): { eligible: true; amountToConfirmPaise: number } | { eligible: false; reason: string } {
  if (order.status === 'CANCELLED') {
    return { eligible: false, reason: 'Cannot confirm cash collection for a cancelled order.' };
  }
  if (order.paymentStatus === 'SUCCESS') {
    return { eligible: false, reason: 'This order payment is already settled.' };
  }
  const remainingPaise = Math.max(0, order.totalAmountPaise - existingSuccessPaise);
  if (remainingPaise <= 0) {
    return { eligible: false, reason: 'No unpaid balance remains on this order.' };
  }
  const amount = collectedAmountPaise ?? remainingPaise;
  if (amount <= 0) {
    return { eligible: false, reason: 'Collected cash amount must be greater than zero.' };
  }
  if (amount > remainingPaise) {
    return {
      eligible: false,
      reason: `Collected amount exceeds remaining balance (${remainingPaise} paise).`,
    };
  }
  return { eligible: true, amountToConfirmPaise: amount };
}

export type FloorAlertType =
  | 'NEW_ORDER'
  | 'ORDER_READY'
  | 'CALL_WAITER'
  | 'BILL_REQUEST'
  | 'LOW_STOCK'
  | 'PAYMENT_FAILED'
  | 'ORDER_DELAYED'
  | 'CUSTOMER_FEEDBACK';

export function buildAlertDedupeKey(type: FloorAlertType, entityId: string): string {
  return `${type.toLowerCase()}:${entityId}`;
}

export const ORDER_IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const ORDER_IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9:_-]{8,128}$/;

export interface CanonicalOrderItemInput {
  menuItemId: string;
  quantity: number;
  customizationIds?: readonly string[];
  specialInstructions?: string | null;
}

export interface CanonicalOrderPayloadInput {
  items: readonly CanonicalOrderItemInput[];
  specialInstructions?: string | null;
  paymentMethod: 'CASH' | 'UPI';
}

export function buildOrderActorKey(
  customerId: string | null | undefined,
  guestSessionId: string | null | undefined,
  tableSessionId: string
): string {
  if (customerId && customerId.trim()) {
    return `customer:${customerId.trim()}`;
  }
  if (guestSessionId && guestSessionId.trim()) {
    return `guest:${guestSessionId.trim()}`;
  }
  return `session:${tableSessionId}`;
}

export function serializeCanonicalOrderPayload(input: CanonicalOrderPayloadInput): string {
  const normalizedItems = input.items
    .map((item) => ({
      menuItemId: item.menuItemId,
      quantity: item.quantity,
      customizationIds: Array.from(new Set(item.customizationIds ?? [])).sort(),
      specialInstructions: (item.specialInstructions ?? '').trim(),
    }))
    .sort((a, b) => {
      return (
        a.menuItemId.localeCompare(b.menuItemId) ||
        a.customizationIds.join(',').localeCompare(b.customizationIds.join(',')) ||
        a.specialInstructions.localeCompare(b.specialInstructions) ||
        a.quantity - b.quantity
      );
    });

  return JSON.stringify({
    items: normalizedItems,
    specialInstructions: (input.specialInstructions ?? '').trim(),
    paymentMethod: input.paymentMethod,
  });
}

export function isOrderIdempotencyExpired(expiresAtIso: string, now: Date = new Date()): boolean {
  const expiresMs = new Date(expiresAtIso).getTime();
  if (Number.isNaN(expiresMs)) return true;
  return expiresMs <= now.getTime();
}

export function resolveOrderIdempotencyKey(params: {
  headerKey?: string | null;
  bodyKey?: string | null;
}): { ok: true; key: string | null } | { ok: false; message: string } {
  const headerTrimmed = params.headerKey?.trim() || null;
  const bodyTrimmed = params.bodyKey?.trim() || null;

  if (headerTrimmed && !IDEMPOTENCY_KEY_RE.test(headerTrimmed)) {
    return {
      ok: false,
      message:
        'Idempotency-Key header must be 8-128 characters using letters, numbers, colons, hyphens, or underscores.',
    };
  }
  if (bodyTrimmed && !IDEMPOTENCY_KEY_RE.test(bodyTrimmed)) {
    return {
      ok: false,
      message:
        'idempotencyKey must be 8-128 characters using letters, numbers, colons, hyphens, or underscores.',
    };
  }
  if (headerTrimmed && bodyTrimmed && headerTrimmed !== bodyTrimmed) {
    return {
      ok: false,
      message: 'Conflicting Idempotency-Key header and body idempotencyKey values.',
    };
  }

  return { ok: true, key: headerTrimmed ?? bodyTrimmed };
}

export function getAlertPriority(
  type: FloorAlertType
): 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT' {
  switch (type) {
    case 'PAYMENT_FAILED':
    case 'ORDER_DELAYED':
      return 'URGENT';
    case 'ORDER_READY':
    case 'BILL_REQUEST':
    case 'CALL_WAITER':
      return 'HIGH';
    case 'LOW_STOCK':
    case 'NEW_ORDER':
      return 'MEDIUM';
    default:
      return 'LOW';
  }
}
