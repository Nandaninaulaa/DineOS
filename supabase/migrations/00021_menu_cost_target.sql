-- Current owner-defined cost target; independent from tax, currency, timezone.
-- 35% is only a starting default, not a universal profitability benchmark.
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS ingredient_cost_target_percent NUMERIC(5,2)
  NOT NULL DEFAULT 35.00
  CHECK (ingredient_cost_target_percent >= 0 AND ingredient_cost_target_percent <= 100);

COMMENT ON COLUMN public.restaurants.ingredient_cost_target_percent IS
  'Owner-selected alert threshold for current estimated ingredient cost / selling price. Not full accounting profit.';

-- This feature adds no order/receipt triggers, and leaves historical order snapshots unchanged.
