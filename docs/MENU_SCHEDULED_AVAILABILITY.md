# Menu item recurring availability (#37)

Restaurant staff with MENU_MANAGE permission can choose weekly service windows in
**Admin → Menu → Add/Edit dish**. A schedule consists of one or more entries
`{day:0..6,start:"HH:mm",end:"HH:mm"}` (Monday=0, Sunday=6). Times
use the restaurant's saved IANA timezone.

- **No schedule** (`null`, the default): the existing manual availability
  flag controls the dish as before.
- **Scheduled**: dish is available only within a matching local weekly window.
  Start is inclusive and end exclusive.
- **Overnight**: `{day:4,start:"21:00",end:"02:00"}` means Friday 21:00
  through Saturday 02:00. Sunday-to-Monday carry-over also works.
- **Invalid/empty/overlapping schedules** are rejected; overlapping windows
  are checked across week boundaries and midnight. An empty array is never
  interpreted as always available.
- Archived item > manual unavailable > schedule > stock/inventory rules.
  A schedule never overrides a manual disable or archiving. Inventory stock
  deduction and other availability checks remain in place.

For the customer menu, the server reads the restaurant timezone and computes a
current availability state, labeling out-of-window dishes "Outside serving
hours" and disabling Add to Cart. The menu refreshes at 60-second intervals.
The **order service** checks at submission, and database
`order_items` insertion is protected by an additional transaction-time trigger.
This closes the browser/cart-staleness and simultaneous kitchen update gap:
out-of-window orders are rejected even when an item was in the cart earlier.
A rejection rolls back order inserts and payment/stock changes in the same
transaction.

## Database deployment

Apply `supabase/migrations/00017_scheduled_menu_availability.sql` before
deploying the application. The migration adds a nullable JSONB
`menu_items.availability_windows` column with SQL validation, and an order-item
insert guard that evaluates windows using `AT TIME ZONE restaurants.timezone`.
**Important:** Order placement RPCs remain unchanged; the transaction trigger
applies to their order-item inserts. Test the full flow against staging before
release.

The database and JS implementations use instants rather than adding 24 hours
to local times. At DST fall-back both occurrences of an eligible local wall
minute are included. At DST spring-forward nonexistent local minutes cannot
match. No user/browser time setting is used for authoritative availability.

## Verification

Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.
Run `tests/unit/menu-availability.test.ts` to cover empty/invalid/overlap,
half-open boundaries, overnight/week rollover, manual overrides and DST.

Staging manual checks: create dinner-only and weekday-only dishes; test menu
visibility before/after the window; put an item in the cart before the window
closes, then submit after it closes and verify HTTP 409 with no order/payment.
Confirm manual disable, archiving, low-stock behavior, mobile form usability,
and another restaurant's timezone and menu unaffected. Real Postgres migration
and transaction-trigger verification are required before production.
