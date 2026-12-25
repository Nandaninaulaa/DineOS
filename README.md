# DineOS — Multi-Tenant Restaurant Operating System

DineOS is a unified, multi-tenant Restaurant Management SaaS platform built with Next.js App Router, TypeScript strict mode, Tailwind CSS, Supabase (PostgreSQL Data API + RPCs, Auth, Realtime, Storage), and Razorpay.

## Portals & Roles

- **Owner & Manager Console (`/admin`)**: Real-time revenue ledger, menu & category catalog (with bulk CSV import/export: template download, row-level preview, created/updated/skipped/failed report), table & permanent QR management, staff invitations & PIN management, ingredient inventory & recipes, payments & refunds, PDF receipts, customer feedback, persistent alerts, analytics, and GST/Razorpay settings (owner-only core settings).
- **Kitchen Display System (`/kitchen`)**: High-contrast dark display with live elapsed timers, overdue indicators, low-stock alerts banner, sound notifications, and strict `PLACED → ACCEPTED → PREPARING → READY` transitions with zero financial exposure.
- **Waiter / Floor Staff Portal (`/staff`)**: Live table grid, prominent `CALL WAITER` / `BILL REQUEST` / `FOOD READY` / `PAYMENT ISSUE` alerts, `SERVED` confirmation, cash collection reconciliation, table transfer, and guarded session closure.
- **Customer QR Dining App (`/r/[restaurantSlug]/table/[qrToken]` & `/customer/*`)**: Permanent table QR entry, shared group dining sessions, menu browsing with customizations, cart & checkout, live order tracking, Razorpay UPI, Equal/Item-Based/Custom bill splitting, downloadable PDF receipts, post-meal feedback, and multiplayer table mini-games.

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Configure environment variables:
   Copy `.env.example` to `.env.local` and supply your Supabase project keys (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`), cryptographic secrets (`SESSION_SIGNING_SECRET`, `ENCRYPTION_KEY`), and optional Razorpay / Google SMTP / Upstash Redis keys. No direct PostgreSQL connection string (`DATABASE_URL`) is needed.

3. Apply Supabase database schema, RLS policies, and atomic RPC functions:
   Execute these SQL files in order inside your Supabase SQL Editor (or via `supabase db push`):
   1. `supabase/migrations/00002_restroos_production_schema_and_rls.sql` — provisions all 32 multi-tenant tables, enums, composite & partial unique indexes, strict Row Level Security policies, Realtime publications, and Storage buckets (`receipts`, `menu-images`).
   2. `supabase/migrations/00003_supabase_rpc_functions.sql` — provisions `SECURITY DEFINER` PostgreSQL RPC functions (locked strictly to `service_role`) for ACID multi-table transactions, atomic order numbering, inventory deduction/restoration, concurrency-safe table sessions, cash confirmation, bill splitting, and Razorpay webhook reconciliation.
   3. `supabase/migrations/00004_validate_split_participant_reconcile.sql` — updates `internal_reconcile_payment_success()` so a split participant can only be settled against the order and restaurant its parent bill split belongs to. Existing databases only need to run this file.
   4. `supabase/migrations/00005_customer_localization.sql` — adds customer localization settings.
   5. `supabase/migrations/00006_razorpay_refund_confirmation.sql` — adds the `payment_refunds` table and refund RPCs, so Razorpay refunds count only once Razorpay confirms them. Run it before deploying the matching application code.
   6. `supabase/migrations/00008_reservations_waitlist.sql` — adds the reservation and waitlist workflow.
   7. `supabase/migrations/00014_atomic_pin_login_failure.sql` — adds `rpc_record_pin_login_failure()`, which counts failed staff PIN attempts and applies the lockout atomically under a row lock, and replaces `rpc_complete_pin_login()` so a successful PIN login re-checks the lockout under the same row lock (returning a JSONB outcome instead of VOID) before resetting the counter or creating a session. Run it before deploying the matching application change; existing databases only need to run this file.

   For Razorpay, point a webhook at `/api/payments/razorpay/webhook` and subscribe to `payment.captured`, `payment.failed`, `order.paid`, `refund.created`, `refund.processed` and `refund.failed`.

4. Seed development data (`Spice Bistro` demo restaurant, tables, menu, ingredients, recipe):
   - Either run `supabase/seed.sql` in the Supabase SQL Editor, or run:
     ```bash
     npm run db:seed
     ```

5. Start development server:
   ```bash
   npm run dev
   ```

## Quality Checks & Tests

- **Unit & Domain Tests (Vitest)**: `npm test` (includes the refund SQL scenarios in `tests/sql`, run on in-process PGlite)
- **Refund Locking Tests (real PostgreSQL)**: skipped unless `TEST_DATABASE_URL` is set; see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#tests)
- **PIN lockout RPC concurrency**: `npm test` runs `tests/integration/pin-login-rpc-concurrency.test.ts`. Sequential checks use PGlite. Concurrent valid/invalid attempts run only when `PIN_TEST_DATABASE_URL` points at a dedicated local/CI database named `dineos_pin_test` and `PIN_TEST_DATABASE_ALLOW_RESET=true`. The suite never uses `DATABASE_URL` and refuses hosted or non-test databases. If the dedicated URL is unset, the live suite is skipped; run `tests/integration/pin-login-rpc-concurrency.manual.sql` with `psql` instead.
- **TypeScript Strict Check**: `npm run typecheck`
- **ESLint**: `npm run lint`
- **Production Build**: `npm run build`

See [DEPLOYMENT.md](./DEPLOYMENT.md) for Vercel + Supabase (Mumbai `ap-south-1`) production deployment instructions.


## Contributing

DineOS welcomes contributions from developers of all experience levels. Before making a change, please read the [Contributing Guide](./CONTRIBUTING.md), review the [Code of Conduct](./CODE_OF_CONDUCT.md), and check the existing [issues](https://github.com/bhav-17/DineOS/issues).

For bugs and feature ideas, use the GitHub issue templates. For code changes, open a pull request against `main`. Pull requests are checked automatically for lint, TypeScript, tests, and a production build.

- [Contributing guide](./CONTRIBUTING.md)
- [Code of conduct](./CODE_OF_CONDUCT.md)
- [Security policy](./SECURITY.md)
- [Support](./SUPPORT.md)
- [Deployment guide](./DEPLOYMENT.md)
- [Architecture guide](./docs/ARCHITECTURE.md)
- [API reference](./docs/API.md)
- [Supplier and purchase-order guide](./docs/PROCUREMENT.md)
- [Reservations and waitlist](./docs/RESERVATIONS.md)
- [Staff scheduling](./docs/STAFF_SCHEDULING.md)

## Project status

DineOS is under active development. Features, APIs, and database schemas may change. Please discuss larger changes in an issue before implementing them.
