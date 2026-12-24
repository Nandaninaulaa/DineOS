-- Optional recipe-line display quantity unit for profit estimation.
-- Keep quantity_required in the ingredient's stock unit for existing
-- stock deduction functions. An explicit source unit is separately entered.
ALTER TABLE public.recipe_ingredients
  ADD COLUMN IF NOT EXISTS quantity_unit text NULL;

COMMENT ON COLUMN public.recipe_ingredients.quantity_unit IS
  'Optional unit for margin calculation. NULL means quantity_required already uses the ingredient unit.';

-- For existing rows NULL is correct and requires no data backfill.
-- No historical order, payment or receipt snapshots are altered.
