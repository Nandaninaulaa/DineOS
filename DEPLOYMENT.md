# DineOS — Production Deployment Guide

## 1. Infrastructure Architecture

- **Frontend & API**: Vercel (Next.js App Router, Node.js runtime for `@supabase/supabase-js`, `pdf-lib`, `razorpay`, `nodemailer`).
- **Database, Auth, Realtime & Storage**: **Supabase** hosted in **Mumbai (`ap-south-1`)** for minimal latency to Indian restaurants and diners.
- **Database Access Model**: All queries and mutations run through Supabase's HTTPS Data API + `SECURITY DEFINER` PostgreSQL RPCs via `SUPABASE_SERVICE_ROLE_KEY` (server-only) and `@supabase/ssr` for Auth — no direct Postgres connection string or `pgbouncer` pooler URI required.

## 2. Database & Supabase Setup

1. Create a Supabase project in `ap-south-1` (Mumbai).
2. Run the SQL migrations in order in the Supabase SQL Editor (or via Supabase CLI):
   1. `supabase/migrations/00002_restroos_production_schema_and_rls.sql`:
      - Provisions all multi-tenant tables and partial unique indexes (`uq_table_sessions_one_active_per_table`, `uq_alerts_open_dedupe`, `uq_restaurant_members_active`).
      - Enables strict Row Level Security (`ENABLE ROW LEVEL SECURITY`) with `SECURITY DEFINER` membership helpers (`is_active_member`, `has_restaurant_role`).
      - Enables Realtime publication for `orders`, `alerts`, `restaurant_tables`, `table_sessions`, `payments`, `games`, `game_moves`, and `notifications`.
      - Creates Storage buckets: `receipts` (private, served via signed URLs or authorized API route) and `menu-images` (public read).
   2. `supabase/migrations/00003_supabase_rpc_functions.sql`:
      - Provisions transactional PostgreSQL RPCs for owner onboarding, staff invite acceptance, concurrency-safe QR session joining, atomic `order_sequence` placement, inventory deduction/restoration, cash confirmation, bill splits, Razorpay capture/webhooks, and mini-game moves.
      - Explicitly revokes `anon` and `authenticated` execution privileges and grants execute strictly to `service_role`.
3. In **Supabase Auth → URL Configuration**, set:
   - Site URL: `https://your-domain.com`
   - Redirect URLs: `https://your-domain.com/api/auth/callback` and `https://your-domain.com/forgot-password`

## 3. Environment Variables (Vercel)

Generate cryptographic keys before deploying:
```bash
openssl rand -hex 32
```

Set the following in Vercel Project Settings → Environment Variables:
- `NEXT_PUBLIC_APP_URL` — Canonical HTTPS URL (e.g. `https://app.dineos.in`)
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (**Server-only** — never expose to client bundles)
- `SESSION_SIGNING_SECRET` (>= 32 chars; required in production)
- `ENCRYPTION_KEY` (64-char hex AES-256-GCM key; required in production)
- `NEXT_PUBLIC_RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_APP_PASSWORD`, `EMAIL_FROM`
- `CRON_SECRET` — server-only secret for the analytics report worker.
- Optional multi-instance rate limiting: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`

## 4. Razorpay Webhook Setup

1. In Razorpay Dashboard → **Webhooks**, add endpoint:
   `https://your-domain.com/api/payments/razorpay/webhook`
2. Subscribe to events:
   - `payment.captured`
   - `order.paid`
   - `payment.failed`
3. Copy the webhook signing secret into `RAZORPAY_WEBHOOK_SECRET`. Duplicate events are ignored idempotently via `payment_webhook_events.event_id`.

## 5. Pre-Launch Verification Checklist

- [ ] `npm test` passes all test suites.
- [ ] `npm run typecheck` exits 0.
- [ ] `npm run lint` exits 0.
- [ ] `npm run build` succeeds cleanly.
- [ ] `/api/health` reports `database: true` and `supabase: true`.
- [ ] Test owner registration (`/register`) with verified email, table QR scan (`/r/<slug>/table/<token>`), kitchen KDS transition (`/kitchen`), floor cash confirmation (`/staff`), and receipt PDF download (`/api/receipts/<id>/pdf`).

## Coordinated Supabase migration order

The pending feature migrations have unique versions after the latest migration
on `main` (`00014`). Apply them in ascending version order:

| Version | PR | Migration |
|---|---:|---|
| `00015` | #89 | `00015_inventory_wastage_reporting.sql` |
| `00016` | #92 | `00016_configurable_pricing_rules.sql` |
| `00017` | #87 | `00017_scheduled_menu_availability.sql` |
| `00018` | #88 | `00018_staff_attendance.sql` |
| `00019` | #91 | `00019_staff_notification_preferences.sql` |
| `00020` | #86 | `00020_menu_cost_target.sql` |

These feature migrations modify independent parts of the schema. This order
provides unique, increasing migration versions; it does not imply that one
feature depends on another. Apply each migration once through the normal
Supabase migration workflow. Do not rename or replay migrations already
recorded as applied.

## Recurring Analytics Email Reports

1. Ensure all preceding migrations have been applied in numeric order, then apply `supabase/migrations/00026_recurring_analytics_reports.sql`.
2. Configure `CRON_SECRET` in the deployment environment. Use a unique random value and keep it server-only.
3. Configure an external scheduler (for example, Vercel Cron or a trusted uptime scheduler) to send an authenticated **GET** request every five minutes to:
   `https://your-domain.com/api/cron/analytics-reports`
   with the header `Authorization: Bearer <CRON_SECRET>`.
4. The worker processes due schedules in small batches. A unique schedule/occurrence key prevents concurrent duplicate deliveries; definite pre-send failures are retried up to three attempts. SMTP and recipient details are never returned by the worker.
5. Schedules use the restaurant timezone and only active non-customer memberships whose Supabase Auth email is verified.

The endpoint does not create a scheduler by itself. Recurring delivery starts only after the external scheduler is configured and the migration, SMTP settings, and `CRON_SECRET` are deployed.

### Analytics report delivery recovery

Only definite pre-send failures are retried, up to three attempts. An SMTP error with uncertain acceptance, or a worker that remains PROCESSING for more than 15 minutes, is recorded as UNKNOWN and is not automatically resent. Inspect provider delivery logs and the occurrence record before any manual recovery. Do not reset UNKNOWN to FAILED without confirming that the provider did not accept the message. SMTP cannot guarantee exactly-once delivery. Subsequent scheduled occurrences continue normally. Apply the 00026 migration before enabling the worker; environments that already applied an earlier draft of 00015 must update the delivery status check constraint to allow UNKNOWN.
