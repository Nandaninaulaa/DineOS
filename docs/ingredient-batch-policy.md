# Ingredient batch accounting and expiry policy (#99)

## Migration and historical balances

Migration `00025_ingredient_batch_expiry.sql` adds a batch ledger and **does not rewrite historical stock movements**. For each existing nonzero ingredient balance, it creates one `LEGACY` batch with that remaining opening quantity. The batch has **no inferred receipt time, expiry date, or historical unit-cost snapshot**. This opening-balance row is not evidence of a physical delivery. New ingredients created with initial stock use the same legacy classification.

Historical movement records are kept immutable. Older purchases and sales cannot be allocated to a specific lot without records establishing that relationship. New purchase-order receipt lines record one batch per receipt line, with a foreign-key link to the receipt and purchase-order line; quantities, lot references, unit costs and expiry dates are captured in the original transaction.

## Policy: first-expiring, first-out (FEFO)

- **Order acceptance:** consume only batches with an unknown expiry or an expiry date **on or after today's calendar date in the restaurant timezone**. Known earlier expiries are never consumed automatically.
- Of eligible stock, allocate by earliest expiry first. Ties use received time and stable batch ID. Undated `MANUAL` and `LEGACY` stock follows dated batches.
- **Legacy opening stock remains usable**, because no factual expiry is known. This is an explicit compatibility decision, not a guarantee of food safety. Managers should verify physical stock and assign a known batch or record wastage as appropriate.
- If the required quantity exceeds eligible stock, the order acceptance transaction fails with conflict (409). It does **not** silently consume expired stock or clamp the deduction to zero.
- **Order cancellation** restores into the same batches deducted by the original order. If the original deduction predates the migration and has no batch allocation, its restoration creates undated legacy stock. A restored batch that is now expired remains ineligible for automatic consumption.
- **Manual restock/positive correction:** creates a new undated manual batch, with the current ingredient unit-cost snapshot. Purchase-order receipts create dedicated batches with the purchase-line cost snapshot.
- **Explicit wastage:** owner/manager with inventory-management permission can remove a quantity from a selected batch, including expired stock. Existing generic wastage uses batch-aware allocation and prioritizes expired batches for reason `EXPIRY`. No order-consumption override exists.

Expiry date is inclusive until the end of the restaurant's local calendar day. Expired stock remains included in **total on-hand quantity** until it is explicitly removed, but the dashboard reports expired, soon-to-expire, legacy and usable quantities separately *per ingredient and unit*. Warning windows are configurable from 1–365 days per restaurant (default 7).

## Auditing, idempotency and consistency

For each new aggregate stock movement, `stock_batch_allocations` records signed per-batch changes that must sum to that movement's signed aggregate quantity. The batch balance is checked against the ingredient aggregate balance by deferred constraints at commit. Stock movements and both allocations are committed or rolled back together; inventory and purchase-order row locks serialize concurrent changes.

Purchase receipts retain their existing `(purchase_order_id, request_id)` idempotency guarantee. A retry with the same payload returns the original receipt without creating another batch; replaying the request ID with changed quantities or lot metadata fails with conflict.

Managers can reclassify verified legacy stock using a known received date/time, optional expiry date, lot reference, quantity and unit cost. The transfer creates two signed batch allocations around a zero-net aggregate adjustment, records an audit log, and is idempotent by `(restaurant_id, request_id)`. It does not alter on-hand quantity.

## Operations and verification

1. Apply migrations in repository order, including the existing procurement and wastage migrations, then `00025`.
2. On a staging database, compare each ingredient aggregate with the sum of batch balances; differences fail subsequent transactions rather than being silently normalized.
3. Verify a partial PO receipt, exact retry, near-expiry receipt, expired batch, two-batch FEFO deduction, order cancellation restoration and manager batch wastage.
4. Validate restaurant-scoped API access and manager-only write permissions.
5. Run `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, and the isolated Supabase migration/RLS CI workflow.

Migration adds no inferred dates and does not automatically discard expired inventory. For production migration of large stock tables, first validate the backfill and locking duration in a copy of the live database.
