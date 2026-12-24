# Menu-item ingredient costs and estimated gross margins

The **Admin → Menu margins** page is an estimate of **current ingredient-level
gross margin**, not full accounting profit or historical realized profitability.

The data comes from the logged-in restaurant's live menu prices, recipes and
current ingredient unit costs. The API (`GET /api/admin/menu-margins`) requires
an active OWNER/MANAGER membership plus INVENTORY_VIEW permission. All database
reads constrain `restaurant_id`, and the pure calculation layer also rejects
cross-restaurant data. No historical orders, receipts or financial snapshots are
read or rewritten.

## Deploy

Apply migrations in sequence before deploying this feature. Another pending
PR introduces migration `00005_order_submission_idempotency.sql`; this feature's
migrations are numbered `00006_recipe_cost_analysis.sql` and
`00007_menu_cost_target.sql` to avoid a version collision. The latter only adds
`restaurants.ingredient_cost_target_percent` with a default of **35.00**.
This is an initial configurable warning target, **not a universal industry
benchmark**. Only restaurant owners with SETTINGS_MANAGE permission can edit
the target via `PATCH /api/admin/menu-margins`. The setting is persisted per
restaurant, so different restaurants may choose different targets.

The dashboard sorts by lowest/highest margin, highest/lowest ingredient cost
and menu name. Filters expose complete estimates, incomplete estimates,
and costs above the restaurant's current target. Incomplete estimates are
excluded from cost-target alerts and average margin statistics.

## Formula and rounding

Each recipe line is costed in **integer paise per inventory unit**, using the
current `ingredients.cost_per_unit_paise`:

```
recipe cost (paise) =
  round(sum(quantity_required_in_inventory_unit * cost_per_unit_paise))

pre-tax selling-price basis =
  menu price - round(menu price * tax rate / (100 + tax rate))
    if pricesIncludeTax is enabled; otherwise menu price

estimated ingredient gross profit (paise) = pre-tax basis - recipe cost
gross margin (%) = round(100 * gross profit / pre-tax basis, 2)
ingredient cost (%) = round(100 * recipe cost / pre-tax basis, 2)
```

Rounding is performed **once after summing all recipe lines**, to the nearest
minor currency unit (one paise for INR), not once per ingredient. Percentages
are rounded to two decimal places. The UI renders using the restaurant's
currency setting; the underlying money columns follow the application's
existing `*_paise` convention (hundredths).

The current menu **base price** is used. Prices of customization/addon
choices and order discounts are excluded. Included taxes are removed from the
selling price if applicable. Additional taxes and service charges are not
counted as revenue. Packaging, labour, rent, payment fees, wastage, and other
operating costs are **not included**. The gross-margin estimate therefore
must not be interpreted as net profit.

## Recipe units

An ingredient's unit cost is denominated in its configured inventory unit.
Existing stored `recipe_ingredients.quantity_required` values are already
in that unit, because the stock deduction RPC requires this.

The **Inventory → Configure recipe** editor lets staff enter equivalent units:
**kg ↔ g**, **l ↔ ml**, and **pcs ↔ pcs**. The recipe API validates all
ingredient IDs under the acting restaurant, checks compatible dimensions,
converts input quantities to the ingredient stock unit, and rejects quantities
that cannot be represented exactly to the existing NUMERIC(12,3) precision.
Only normalized quantities are sent to the unchanged stock deduction RPC.

Unknown units (such as `bunch`) remain supported when the entered unit matches
the stock unit exactly; no guessed conversion is attempted. Cross-dimension
conversions such as grams to millilitres are rejected. For genuinely fractional
unit requirements too small to express in a kg/l stock unit, configure the
ingredient in g/ml before entering the recipe. Conversions do not modify saved
orders or historical deductions.

## Missing or invalid inputs

- No recipe or empty recipe: show **Missing cost data**, not zero expense.
- An absent ingredient, an inactive ingredient or an ingredient with cost 0:
  report the specific issue, withhold cost, profit and percentages.
- Incompatible units, invalid recipe quantity, invalid price or non-finite
  cost: withhold the entire estimate.
- The estimate **never** substitutes an incomplete partial sum for a final
  cost; a seemingly attractive margin must not hide missing records.
- A negative gross profit and gross-margin value is displayed as a loss.

## Tests

Run:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

The regression suite `tests/unit/menu-margins.test.ts` covers unit conversion,
incompatible units, schema validation, missing recipes/ingredients/prices,
ingredient sums, paise rounding, tax-inclusive prices, negative margins,
owner target validation and tenant isolation. Before release, apply the migration
in a staging database and manually verify a recipe edit, 35% threshold update,
manager read-only access and current price updates. Confirm previous order
snapshots and receipts remain unchanged.
