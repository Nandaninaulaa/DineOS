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

## Pricing migration order

Apply migrations in ascending version order. Pricing uses
`00011_configurable_pricing_rules.sql` after the migrations already on main
through `00010_staff_shift_scheduling.sql`. The inventory wastage migration
from PR #73 is version 00006 and must be applied before pricing if included
in the deployment. Confirm the final migration list with maintainers before
deploying any remaining pending PRs.
