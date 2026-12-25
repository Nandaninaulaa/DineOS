import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { calculateConfigurableOrderPricing, type DiscountRule } from '@/services/orders/pricing-rules';

const lines = [{ basePricePaise: 10000, customizations: [], quantity: 1, menuItemId: '00000000-0000-4000-8000-000000000001', categoryId: '00000000-0000-4000-8000-000000000002' }];
const base = {
  lines,
  taxConfig: { taxRatePercent: 5, serviceChargePercent: 10, pricesIncludeTax: false, serviceChargeApplyAfterDiscount: true },
  now: new Date('2026-12-24T12:00:00.000Z'),
};

function rule(overrides: Partial<DiscountRule> = {}): DiscountRule {
  return { id: 'promo-1', label: 'Lunch offer', enabled: true, type: 'PERCENTAGE', value: 10, priority: 1, ...overrides };
}

describe('calculateConfigurableOrderPricing', () => {
  it('applies a percentage discount before tax and service charge', () => {
    const result = calculateConfigurableOrderPricing({ ...base, taxConfig: { ...base.taxConfig, discountRules: [rule()] } });
    expect(result.subtotalPaise).toBe(10000);
    expect(result.discountAmountPaise).toBe(1000);
    expect(result.taxAmountPaise).toBe(450);
    expect(result.serviceChargePaise).toBe(900);
    expect(result.totalAmountPaise).toBe(10350);
    expect(result.pricingSnapshot.discount?.id).toBe('promo-1');
  });

  it('uses highest priority and never stacks eligible discounts', () => {
    const result = calculateConfigurableOrderPricing({ ...base, taxConfig: { ...base.taxConfig, discountRules: [rule({ id: 'low', value: 20, priority: 1 }), rule({ id: 'high', value: 5, priority: 9 })] } });
    expect(result.discountAmountPaise).toBe(500);
    expect(result.pricingSnapshot.discount?.id).toBe('high');
  });

  it('breaks equal priorities deterministically by rule ID', () => {
    const result = calculateConfigurableOrderPricing({ ...base, taxConfig: { ...base.taxConfig, discountRules: [rule({ id: 'z', value: 20 }), rule({ id: 'a', value: 5 })] } });
    expect(result.pricingSnapshot.discount?.id).toBe('a');
  });

  it('rejects rules outside their date window and at the minimum subtotal boundary correctly', () => {
    const rules = [
      rule({ id: 'future', startsAt: '2026-12-25T00:00:00.000Z', priority: 30 }),
      rule({ id: 'minimum', minimumSubtotalPaise: 10001, priority: 20 }),
      rule({ id: 'active', startsAt: '2026-12-24T12:00:00.000Z', endsAt: '2026-12-24T12:00:00.000Z', priority: 10 }),
    ];
    const result = calculateConfigurableOrderPricing({ ...base, taxConfig: { ...base.taxConfig, discountRules: rules } });
    expect(result.pricingSnapshot.discount?.id).toBe('active');
  });

  it('limits targeted discounts to matching lines only', () => {
    const mixedLines = [
      ...lines,
      { basePricePaise: 5000, customizations: [], quantity: 1, menuItemId: '00000000-0000-4000-8000-000000000003', categoryId: '00000000-0000-4000-8000-000000000004' },
    ];
    const result = calculateConfigurableOrderPricing({
      ...base,
      lines: mixedLines,
      taxConfig: { ...base.taxConfig, serviceChargePercent: 0, discountRules: [rule({ menuItemIds: [lines[0].menuItemId!] })] },
    });
    expect(result.subtotalPaise).toBe(15000);
    expect(result.discountAmountPaise).toBe(1000);
  });

  it('supports item/category and signed-in customer eligibility', () => {
    const itemRule = rule({ menuItemIds: ['other-item'] });
    const categoryRule = rule({ id: 'category', categoryIds: [lines[0].categoryId!] });
    const customerRule = rule({ id: 'customer', requiresCustomer: true, priority: 10 });
    const withoutCustomer = calculateConfigurableOrderPricing({ ...base, taxConfig: { ...base.taxConfig, discountRules: [itemRule, categoryRule, customerRule] } });
    expect(withoutCustomer.pricingSnapshot.discount?.id).toBe('category');
    const withCustomer = calculateConfigurableOrderPricing({ ...base, customerId: 'customer-id', taxConfig: { ...base.taxConfig, discountRules: [categoryRule, customerRule] } });
    expect(withCustomer.pricingSnapshot.discount?.id).toBe('customer');
  });

  it('clamps fixed discounts to subtotal and rounds percentages to nearest paise', () => {
    const fixed = calculateConfigurableOrderPricing({ ...base, taxConfig: { ...base.taxConfig, discountRules: [rule({ type: 'FIXED', value: 20000 })] } });
    expect(fixed.discountAmountPaise).toBe(10000);
    const rounded = calculateConfigurableOrderPricing({ ...base, lines: [{ ...lines[0], basePricePaise: 101 }], taxConfig: { ...base.taxConfig, serviceChargePercent: 0, discountRules: [rule({ value: 12.5 })] } });
    expect(rounded.discountAmountPaise).toBe(13);
  });

  it('supports service charge before discounts and keeps explicit rounding policy', () => {
    const result = calculateConfigurableOrderPricing({ ...base, taxConfig: { ...base.taxConfig, serviceChargeApplyAfterDiscount: false, discountRules: [rule()] } });
    expect(result.serviceChargePaise).toBe(1000);
    expect(result.pricingSnapshot.serviceCharge.appliesAfterDiscount).toBe(false);
    expect(result.pricingSnapshot.rounding).toBe('NEAREST_PAISE');
  });

  it('does not apply disabled rules or trust invalid values', () => {
    const result = calculateConfigurableOrderPricing({ ...base, taxConfig: { ...base.taxConfig, discountRules: [rule({ enabled: false }), rule({ id: 'invalid', value: 150 })] } });
    expect(result.discountAmountPaise).toBe(0);
    expect(result.pricingSnapshot.discount).toBeNull();
  });
});


describe('configurable pricing migration compatibility', () => {
  it('forwards order idempotency arguments and preserves snapshots on replay', () => {
    const migration = readFileSync(
      'supabase/migrations/00016_configurable_pricing_rules.sql',
      'utf8'
    );
    expect(migration).toContain('p_idempotency_key TEXT DEFAULT NULL');
    expect(migration).toContain('p_payload_hash TEXT DEFAULT NULL');
    expect(migration).toContain('p_ttl_seconds INT DEFAULT 86400');
    expect(migration).toContain('p_idempotency_key,');
    expect(migration).toContain('p_payload_hash,');
    expect(migration).toContain('p_ttl_seconds');
    expect(migration).toContain(
      "IF COALESCE((v_result->>'idempotentReplay')::boolean, false) THEN"
    );
  });
});
