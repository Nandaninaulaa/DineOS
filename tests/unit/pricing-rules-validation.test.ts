import { describe, expect, it } from 'vitest';
import { hasPermission, PERMISSIONS } from '@/lib/permissions/rbac';
import { placeOrderSchema, pricingRulesUpdateSchema } from '@/lib/validations/schemas';

describe('pricing configuration validation and access', () => {
  it('allows managers with the pricing permission and denies floor staff', () => {
    expect(hasPermission('MANAGER', [], PERMISSIONS.PRICING_MANAGE)).toBe(true);
    expect(hasPermission('WAITER', [], PERMISSIONS.PRICING_MANAGE)).toBe(false);
    expect(hasPermission('OWNER', [], PERMISSIONS.PRICING_MANAGE)).toBe(true);
  });

  it('rejects percentage discounts above 100 and fractional fixed paise', () => {
    const common = { serviceChargePercent: 5, serviceChargeApplyAfterDiscount: true };
    const percentage = pricingRulesUpdateSchema.safeParse({
      ...common,
      discountRules: [{ id: 'percent', label: 'Too much', enabled: true, type: 'PERCENTAGE', value: 101, priority: 1 }],
    });
    const fixed = pricingRulesUpdateSchema.safeParse({
      ...common,
      discountRules: [{ id: 'fixed', label: 'Fractional paise', enabled: true, type: 'FIXED', value: 10.5, priority: 1 }],
    });
    expect(percentage.success).toBe(false);
    expect(fixed.success).toBe(false);
  });

  it('rejects invalid date windows and malformed menu/category IDs', () => {
    const result = pricingRulesUpdateSchema.safeParse({
      serviceChargePercent: 5,
      serviceChargeApplyAfterDiscount: true,
      discountRules: [{
        id: 'bad-window', label: 'Bad window', enabled: true, type: 'PERCENTAGE', value: 10, priority: 1,
        startsAt: '2026-12-25T00:00:00.000Z', endsAt: '2026-12-24T00:00:00.000Z',
        menuItemIds: ['not-a-uuid'],
      }],
    });
    expect(result.success).toBe(false);
  });

  it('strips client-submitted totals from the order input contract', () => {
    const result = placeOrderSchema.safeParse({
      items: [{ menuItemId: '00000000-0000-4000-8000-000000000001', quantity: 1, customizationIds: [] }],
      paymentMethod: 'CASH',
      subtotalPaise: 1,
      discountAmountPaise: 999999,
      totalAmountPaise: 1,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect('subtotalPaise' in result.data).toBe(false);
      expect('discountAmountPaise' in result.data).toBe(false);
      expect('totalAmountPaise' in result.data).toBe(false);
    }
  });
});
