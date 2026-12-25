# DineOS Architecture

This guide explains how DineOS is put together so a new contributor can find the
right place for a change without duplicating business logic. It describes the
codebase as it exists today; if you change a boundary described here, update this
file in the same pull request.

DineOS is a multi-tenant restaurant operating system: one Next.js (App Router,
TypeScript strict) application serves every portal, Supabase provides
PostgreSQL, Auth, Realtime and Storage, and Razorpay handles online payments.
There is no separate backend service and no direct PostgreSQL connection from
the app — all data access goes through the Supabase Data API and RPC functions.

## The four portals

Each portal is a route segment under `src/app/`, with matching components under
`src/components/`. Portals are views over the same data, not separate apps:
an order placed by a customer is the same row the kitchen advances and the
waiter serves.

| Portal | Routes | Who | What it does |
|---|---|---|---|
| Owner & Manager Console | `src/app/admin/` (`/admin`) | `OWNER`, `MANAGER` | Revenue ledger, menu/categories, tables & permanent QR codes, staff invitations and PINs, inventory & recipes, payments & refunds, receipts, feedback, alerts, analytics, GST/Razorpay settings (core settings and audit logs are owner-only) |
| Kitchen Display System | `src/app/kitchen/` (`/kitchen`) | `KITCHEN` | High-contrast ticket board with elapsed timers, overdue and low-stock indicators, sound alerts. Advances orders `PLACED → ACCEPTED → PREPARING → READY`. No financial data is exposed here |
| Waiter / Floor Staff | `src/app/staff/` (`/staff`) | `WAITER` | Live table grid, `CALL WAITER` / `BILL REQUEST` / `FOOD READY` / `PAYMENT ISSUE` alerts, `SERVED` confirmation, cash collection, table transfer, guarded session closure |
| Customer QR Dining | `src/app/r/[restaurantSlug]/table/[qrToken]/`, `src/app/customer/` (`/customer/*`) | `CUSTOMER` and guests | Permanent table-QR entry into a shared group dining session, menu browsing with customizations, cart & checkout, live order tracking, Razorpay UPI payment, equal/item/custom bill splitting, PDF receipts, feedback, table mini-games |

Supporting routes: `src/app/login`, `register`, `forgot-password`,
`reset-password`, `select-restaurant` (staff who belong to more than one
restaurant pick a tenant here), `invite` (staff invitation acceptance),
`auth` (Supabase auth callback), and `games`.

## Request flow

```text
Browser (portal page, src/app/**, src/components/**)
  │  fetch / form posts
  ▼
API route handler        src/app/api/**/route.ts
  │  authenticate, resolve tenant/session, parse input, delegate
  ▼
Service                  src/services/<domain>/index.ts
  │  business rules, tenant scoping, orchestration
  │  pure rules live in src/services/<domain>/logic.ts where present
  ▼
Supabase client          src/lib/supabase/{client,server,mappers}.ts
  │  Data API queries (.eq('restaurant_id', …)) or RPC calls
  ▼
PostgreSQL (Supabase)    tables + RLS policies + SECURITY DEFINER RPCs
```

The important rule: **route handlers stay thin**. A handler under
`src/app/api/` authenticates the caller (`src/lib/auth/session.ts`), resolves
the dining or staff context, reads the request body, calls one service
function, and serialises the result or error (`src/lib/http/responses.ts`,
`src/lib/errors.ts`). Business rules — order state transitions, split maths,
refund eligibility, inventory deduction — belong in `src/services/`, never in
a route handler or a component. If two portals need the same rule, it is
already in a service; call it from both.

## API routes

See the [API reference](./API.md) for methods, inputs, responses and access requirements.

Routes are grouped by caller, mirroring the portals:

- `src/app/api/admin/**` — owner/manager operations (menu, categories,
  inventory, recipes, orders, payments/refunds, analytics, feedback), plus
  owner-only audit log reads at `GET /api/admin/audit-logs`.
- `src/app/api/kitchen/**`, `src/app/api/staff/**` — kitchen ticket updates;
  floor view, alerts, cash confirmation, staff and PIN management.
- `src/app/api/customer/**` — menu, orders, requests (call waiter etc.),
  profile, feedback, games, plus the QR join endpoint
  `src/app/api/r/[restaurantSlug]/table/[qrToken]/join`.
- `src/app/api/orders/[orderId]/**`, `src/app/api/table-sessions/**`,
  `src/app/api/tables/**`, `src/app/api/split-participants/**` — shared
  order/session operations used by more than one portal.
- `src/app/api/payments/razorpay/**` — `create-order`, `verify`, and the
  `webhook` receiver (see Payments below).
- `src/app/api/auth/**`, `src/app/api/invitations/**`,
  `src/app/api/restaurants/settings`, `src/app/api/receipts/**`,
  `src/app/api/notifications`, `src/app/api/health`.

Input shapes are validated with the Zod schemas in
`src/lib/validations/schemas.ts`; add new request schemas there rather than
hand-rolling checks in a handler.

## Service layer

`src/services/` is split by domain, one folder per concern:

`alerts`, `analytics`, `audit`, `auth`, `feedback`, `games`, `inventory`, `menu`,
`notifications`, `orders`, `payments`, `receipts`, `restaurants`, `staff`,
`tables`.

The `audit` domain is the owner-facing read model over `staff_audit_logs`: it
scopes every query to the active restaurant, filters/paginates server-side and
reduces metadata to an explicit operational allowlist (never IP addresses,
secrets or contact details).

Each domain exposes its API from `index.ts`. Where a domain has rules that can
be tested without a database (sorting, splitting, CSV shaping, state
machines), those pure functions live in `logic.ts` next to it — for example
`src/services/orders/logic.ts` and `src/services/analytics/logic.ts`. Prefer
adding a pure function to `logic.ts` plus a unit test over burying the rule in
a database call.

Shared cross-cutting helpers live in `src/lib/`:

- `src/lib/auth/session.ts` — authenticated user, dining-context cookie.
- `src/lib/permissions/rbac.ts` — roles and the permission matrix (below).
- `src/lib/supabase/` — browser client, server client, row mappers.
- `src/lib/db/` — Supabase DB access helpers used by services.
- `src/lib/security/` — crypto helpers, rate limiting.
- `src/lib/http/` — JSON responses/errors, origin checks.
- `src/lib/qr/`, `src/lib/receipts/pdf.ts`, `src/lib/email/smtp.ts` — QR
  generation, receipt PDFs, transactional email.
- `src/types/` — shared TypeScript types; `src/contexts/` and `src/hooks/`
  hold React context and hooks (including realtime, below).

## Data: Supabase, migrations, RLS

Schema lives in `supabase/migrations/`, applied in filename order (see the
README for the exact setup steps):

1. `00002_restroos_production_schema_and_rls.sql` — all multi-tenant tables,
   enums, indexes, Row Level Security policies, Realtime publications, and
   the `receipts` / `menu-images` Storage buckets.
2. `00003_supabase_rpc_functions.sql` — `SECURITY DEFINER` RPC functions for
   operations that must be atomic across tables: order numbering, inventory
   deduction/restoration, table-session concurrency, cash confirmation, bill
   splitting, Razorpay webhook reconciliation.
3. `00004_validate_split_participant_reconcile.sql` — a follow-up hardening
   of the split-participant reconciliation RPC.
4. `00006_razorpay_refund_confirmation.sql` — the `payment_refunds` table and
   the RPCs that reserve, record and reconcile refunds.
5. `00014_atomic_pin_login_failure.sql` — adds `rpc_record_pin_login_failure()`,
   which records failed staff PIN attempts and the lockout atomically, and
   makes successful PIN completion re-check the lockout under a row lock.

`supabase/seed.sql` (or `npm run db:seed`) loads the demo restaurant.

Boundaries to respect:

- **Tenant scoping is explicit.** Almost every table carries `restaurant_id`,
  and service queries filter on it. A query without a tenant filter is a bug
  until proven otherwise.
- **RLS is the second line of defence, not the only one.** Policies restrict
  what the anon/authenticated keys can reach, but the server also checks role
  and tenant before querying. The service-role key bypasses RLS, so it is used
  only in server code (`src/lib/supabase/server.ts`) and must never reach the
  browser or a `NEXT_PUBLIC_*` variable.
- **Multi-table writes go through RPCs.** If an operation must succeed or
  fail as a unit (place order + deduct inventory, settle a split participant),
  it belongs in a `SECURITY DEFINER` function locked to `service_role`, called
  from the service layer — not in a sequence of client-side inserts.
- Schema changes are new migration files, never edits to a migration that has
  already been applied elsewhere.

## Authentication and tenant scoping

- Staff and owners sign in with Supabase Auth. `src/proxy.ts` refreshes the
  session and guards the staff portal prefixes (`/admin`, `/kitchen`,
  `/staff`, `/select-restaurant`); unauthenticated visitors are redirected to
  login.
- Floor/kitchen staff can also sign in with a per-member PIN
  (`src/app/api/auth/pin-login`), managed from the admin console.
- Customers may be signed in or guests. Scanning a table QR code creates a
  dining context (restaurant + table + table session + guest identity) stored
  in a signed cookie; `getValidatedDiningContext()` in
  `src/services/tables` re-validates it server-side on every customer request,
  so the restaurant/table an order belongs to comes from the validated
  session, never from client-supplied ids.
- Roles are `OWNER`, `MANAGER`, `WAITER`, `KITCHEN`, `CUSTOMER`.
  `src/lib/permissions/rbac.ts` maps each role to its default permissions
  (e.g. only `OWNER` gets `SETTINGS_MANAGE`; `KITCHEN` gets order viewing and
  kitchen updates but no payment permissions). Check permissions through this
  module instead of comparing role strings inline.

## Payments and webhooks

Online payment is Razorpay (UPI-first):

1. `POST /api/payments/razorpay/create-order` creates a Razorpay order for a
   bill or a bill-split participant.
2. The customer pays in Razorpay checkout; `POST /api/payments/razorpay/verify`
   checks the checkout signature for the immediate UI result.
3. `POST /api/payments/razorpay/webhook` is the source of truth for settlement.
   It reads the **raw** request body, verifies the `x-razorpay-signature`
   header, and hands off to `processRazorpayWebhook` in
   `src/services/payments`, which reconciles idempotently through the RPC
   layer — a split participant can only be settled against the order and
   restaurant its parent bill split belongs to.

Cash is a first-class path too: waiters confirm cash collection
(`src/app/api/staff/orders/[orderId]/confirm-cash`,
`src/app/api/split-participants/[participantId]/confirm-cash`), and refunds
are issued from the admin console.

Refunds of Razorpay payments are reserved in `payment_refunds`, sent to
Razorpay with the refund id as the idempotency key, and count as refunded only
once Razorpay reports them processed. Unknown outcomes (timeouts, 5xx) stay
pending. The admin retry looks the refund up and, if Razorpay does not list it,
resends the identical request with the same key. The key does not cover refunds
made in the Razorpay dashboard, so do not refund there while one is pending. A
refund is marked failed only when Razorpay rejects it or reports it failed. The
`refund.created`, `refund.processed` and `refund.failed` webhooks, which the
Razorpay webhook must subscribe to, resolve pending refunds too.

A refund event that cannot be applied yet, because its payment is not recorded
as captured or the amount exceeds the remaining balance, stays `PENDING` in
`payment_webhook_events` instead of being consumed. Capturing the payment
replays its pending events in the same transaction, and delivering the same
event again retries it. An event over the balance of an already captured payment
stays `PENDING` for manual review.

Never mark a payment settled from client-reported success alone; settlement
flows through signature verification plus webhook reconciliation.

Customer order creation (`POST /api/customer/orders`) uses the same database-backed
idempotency pattern via `order_idempotency_keys` and `rpc_place_customer_order`;
see [Order Idempotency](./ORDER_IDEMPOTENCY.md) for key lifecycle, TTL, and concurrency guarantees.

## Realtime updates

Portals stay live through Supabase Realtime. `src/hooks/useRestaurantRealtime.ts`
subscribes to `postgres_changes` on the tables a portal cares about (scoped by
restaurant filter), debounces bursts, and keeps a polling fallback for when the socket drops
(connection mode is reported as `LIVE`, `RECONNECTING` or `POLLING`), so the
kitchen and floor views keep updating on flaky restaurant Wi-Fi. Reuse this hook instead
of opening ad-hoc channels in components.

## Tests

Tests use Vitest (`vitest.config.ts`) and live under `tests/`:

- `tests/unit/` — pure logic: kitchen ticket sorting/views, split maths,
  analytics CSV export, Supabase mappers, origin handling.
- `tests/integration/` — API route behaviour with mocked Supabase
  (`tests/mocks/`).
- `tests/sql/` — the real migrations and refund RPCs on in-process PGlite, plus
  a locking suite that needs a real PostgreSQL server.
- `tests/phase*/` — broader scenario suites grouped by delivery phase.

Run them with:

```bash
npm test            # vitest run
npm run typecheck   # tsc --noEmit (strict)
npm run lint        # eslint
npm run build       # production build
```

PGlite has a single connection, so blocking between transactions is tested
separately. That suite is skipped unless `TEST_DATABASE_URL` points at a
disposable PostgreSQL server. It creates and drops its own database, but leaves
the `anon`, `authenticated` and `service_role` roles on the server. For example:

```bash
docker run --rm -d --name dineos-test-pg -e POSTGRES_PASSWORD=postgres -p 54329:5432 postgres:17
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:54329/postgres npx vitest run tests/sql
docker stop dineos-test-pg
```

Pull requests are checked for lint, types, tests and build. New business
rules should land with a unit test against the `logic.ts` function; new route
behaviour with an integration test.

## Where does my change belong?

- **A screen or interaction** → `src/app/<portal>/` + `src/components/<portal>/`
  (shared primitives in `src/components/ui/`).
- **A new endpoint** → thin handler in `src/app/api/**`, real work in a service.
- **A business rule** → `src/services/<domain>/` (`logic.ts` if pure).
- **A permission change** → `src/lib/permissions/rbac.ts`.
- **A schema change** → a new file in `supabase/migrations/`, plus RLS for any
  new table, plus an RPC if the write must be atomic.
- **A cross-cutting helper** (auth, crypto, HTTP, QR, email) → `src/lib/`.

For setup and deployment see the [README](../README.md) and
[DEPLOYMENT.md](../DEPLOYMENT.md); for contribution process see
[CONTRIBUTING.md](../CONTRIBUTING.md).
