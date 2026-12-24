import type { TaxConfig } from '@/types/database';

export type DiscountRule = {
  id: string;
  label: string;
  enabled: boolean;
  type: 'PERCENTAGE' | 'FIXED';
  value: number;
  priority: number;
  startsAt?: string | null;
  endsAt?: string | null;
  minimumSubtotalPaise?: number;
  menuItemIds?: string[];
  categoryIds?: string[];
  requiresCustomer?: boolean;
};

export type PricingRuleSnapshot = {
  serviceCharge: {
    ratePercent: number;
    appliesAfterDiscount: boolean;
    amountPaise: number;
  };
  discount: null | {
    id: string;
    label: string;
    type: 'PERCENTAGE' | 'FIXED';
    value: number;
    amountPaise: number;
  };
  rounding: 'NEAREST_PAISE';
};

export type PricingLine = {
  basePricePaise: number;
  customizations: Array<{ priceDeltaPaise: number }>;
  quantity: number;
  menuItemId?: string;
  categoryId?: string | null;
};

export type ConfigurablePricingInput = {
  lines: PricingLine[];
  taxConfig: Pick<TaxConfig, 'taxRatePercent' | 'pricesIncludeTax'> & {
    serviceChargePercent: number;
    serviceChargeApplyAfterDiscount?: boolean;
    discountRules?: DiscountRule[];
  };
  customerId?: string | null;
  now?: Date;
};

export type ConfigurablePricingResult = {
  subtotalPaise: number;
  discountAmountPaise: number;
  taxAmountPaise: number;
  serviceChargePaise: number;
  totalAmountPaise: number;
  pricingSnapshot: PricingRuleSnapshot;
};

function roundPaise(value: number): number {
  return Math.round(value);
}

function isRuleEligible(rule: DiscountRule, input: ConfigurablePricingInput, subtotal: number): boolean {
  if (!rule.enabled || !rule.id.trim() || !rule.label.trim()) return false;
  if (!Number.isFinite(rule.value) || rule.value <= 0) return false;
  if (rule.type === 'PERCENTAGE' && rule.value > 100) return false;
  if (rule.type === 'FIXED' && !Number.isInteger(rule.value)) return false;
  if (rule.minimumSubtotalPaise != null && subtotal < rule.minimumSubtotalPaise) return false;
  const now = (input.now ?? new Date()).getTime();
  if (rule.startsAt && now < new Date(rule.startsAt).getTime()) return false;
  if (rule.endsAt && now > new Date(rule.endsAt).getTime()) return false;
  if (rule.requiresCustomer && !input.customerId) return false;
  const itemIds = rule.menuItemIds ?? [];
  const categoryIds = rule.categoryIds ?? [];
  if (itemIds.length || categoryIds.length) {
    const matches = input.lines.some(line =>
      (line.menuItemId && itemIds.includes(line.menuItemId)) ||
      (line.categoryId && categoryIds.includes(line.categoryId))
    );
    if (!matches) return false;
  }
  return true;
}

/**
 * Applies at most one eligible discount (highest priority, stable ID tie-break).
 * All amounts are integer paise and rounded once using Math.round.
 * Tax is calculated on the post-discount base. Service charge can be calculated
 * on either the original subtotal or the discounted base, as configured.
 */
export function calculateConfigurableOrderPricing(input: ConfigurablePricingInput): ConfigurablePricingResult {
  const subtotalPaise = input.lines.reduce((sum, line) => {
    const customDelta = line.customizations.reduce((value, option) => value + option.priceDeltaPaise, 0);
    return sum + Math.max(0, line.basePricePaise + customDelta) * line.quantity;
  }, 0);

  const eligible = (input.taxConfig.discountRules ?? [])
    .filter(rule => isRuleEligible(rule, input, subtotalPaise))
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const selected = eligible[0] ?? null;
  const selectedLines = selected && ((selected.menuItemIds?.length ?? 0) > 0 || (selected.categoryIds?.length ?? 0) > 0)
    ? input.lines.filter(line =>
        (line.menuItemId && selected.menuItemIds?.includes(line.menuItemId)) ||
        (line.categoryId && selected.categoryIds?.includes(line.categoryId))
      )
    : input.lines;
  const eligibleSubtotalPaise = selectedLines.reduce((sum, line) => {
    const customDelta = line.customizations.reduce((value, option) => value + option.priceDeltaPaise, 0);
    return sum + Math.max(0, line.basePricePaise + customDelta) * line.quantity;
  }, 0);
  const rawDiscount = selected
    ? selected.type === 'PERCENTAGE'
      ? roundPaise(eligibleSubtotalPaise * selected.value / 100)
      : selected.value
    : 0;
  const discountAmountPaise = Math.min(eligibleSubtotalPaise, Math.max(0, rawDiscount));
  const discountedBase = subtotalPaise - discountAmountPaise;
  const appliesAfterDiscount = input.taxConfig.serviceChargeApplyAfterDiscount ?? true;
  const serviceBase = appliesAfterDiscount ? discountedBase : subtotalPaise;
  const serviceRate = Math.max(0, input.taxConfig.serviceChargePercent || 0);
  const serviceChargePaise = roundPaise(serviceBase * serviceRate / 100);
  const taxRate = Math.max(0, input.taxConfig.taxRatePercent || 0);
  const taxAmountPaise = input.taxConfig.pricesIncludeTax
    ? (taxRate > 0 ? roundPaise(discountedBase * taxRate / (100 + taxRate)) : 0)
    : roundPaise(discountedBase * taxRate / 100);
  const totalAmountPaise = input.taxConfig.pricesIncludeTax
    ? discountedBase + serviceChargePaise
    : discountedBase + taxAmountPaise + serviceChargePaise;

  return {
    subtotalPaise,
    discountAmountPaise,
    taxAmountPaise,
    serviceChargePaise,
    totalAmountPaise,
    pricingSnapshot: {
      serviceCharge: { ratePercent: serviceRate, appliesAfterDiscount, amountPaise: serviceChargePaise },
      discount: selected ? {
        id: selected.id,
        label: selected.label,
        type: selected.type,
        value: selected.value,
        amountPaise: discountAmountPaise,
      } : null,
      rounding: 'NEAREST_PAISE',
    },
  };
}
