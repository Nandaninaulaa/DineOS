# Kitchen preparation stations (#102)

## Deployment

Apply `supabase/migrations/00022_preparation_station_routing.sql` **after** all earlier migrations. Coordinate migration numbering with upstream before merging. Deploy the matching app/API code only after the migration. Existing financial order tables and payment flows are unchanged.

## Routing and backwards compatibility

Managers configure stations at `/admin/preparation-stations`. Station names, activation and integer display ordering can change. Map a dish to one or more active stations; set staff access explicitly using kitchen member IDs. Unassigned dishes (or dishes mapped only to inactive stations) route to the active default station, or the first active station in display order. If **no** active stations exist, ordinary KDS order tickets remain unchanged. Previously placed orders are not backfilled: original pre-configuration tickets continue to use the legacy queue.

An `AFTER INSERT` trigger on `order_items` creates a persistent, deduplicated ticket per `(order_id,station_id)` and associates each original `order_item` with its destination ticket. The underlying item remains in **one** financial order; neither quantities nor prices are duplicated. Station mappings are snapshotted when items are added. Disabling, renaming or remapping a station does not orphan tickets already placed.

## Permissions and progress

Owners/managers may configure stations and view/update any station ticket. Kitchen members see and update only stations assigned in the management page. Membership and tenant are checked both at API entry and inside the service-role-only database transition RPC. Direct authenticated table reads fail closed for a user with multiple active restaurant memberships, since the signed selected-restaurant cookie cannot be validated by SQL alone. Other roles cannot update station tickets. The KDS uses both realtime updates and a polling fallback; no tickets are created by polling.

Station ticket progression is `PLACED → ACCEPTED → PREPARING → READY`. Updates require the current expected status. PostgreSQL locks the order row before the station ticket, protecting simultaneous station workers and order transitions. The aggregate order progresses monotonically:

- `ACCEPTED` once any station accepts.
- `PREPARING` once any station starts preparing or becomes ready.
- `READY` **only** once all non-cancelled station tickets are ready.
- Whole-order cancellation propagates to every station ticket atomically.

The existing `rpc_transition_order_status` performs order status updates so inventory deduction, cancellation restoration, order history and audit effects are maintained. The original order-level accept/prepare/ready endpoint refuses station-managed orders; floor-service transitions `READY → SERVED → COMPLETED` are unchanged.

Individual dish cancellation requires an adjustment to customer billing/refunds and is intentionally not exposed as a preparation-only operation. Removing an original order-item row automatically cascades its ticket-item link, but cancellation of charged lines must follow the restaurant's established financial workflow.

## Verification

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`. The new `tests/unit/preparation-station-routing.test.ts` checks default routing, multi-station mapping, partial readiness, cancellation roll-up, and duplicate/out-of-order transitions. `tests/integration/preparation-station-routing.test.ts` applies the real migration in PGlite to verify routing, RLS, charges, historical orders, and cancellation. The required `station-concurrency` CI job runs three concurrent PostgreSQL 16 RPC tests against a newly initialized disposable `dineos_station_test` database, refuses skipped tests, and publishes JSON evidence. An independent 15-second KDS refresh handles JWT RLS limitations for multi-restaurant staff even while realtime is connected. Verify tenant and staff isolation in staging before enabling live station routing.
