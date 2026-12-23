# Customer Order Submission Idempotency

DineOS enforces transactional idempotency on `POST /api/customer/orders` (`placeCustomerOrder` + `rpc_place_customer_order`) so retries, double taps, page refreshes, and ambiguous network timeouts never create duplicate orders, kitchen tickets, or initial payment rows.

## Client Key Lifecycle (`src/app/customer/cart/page.tsx`)

1. Before posting a cart submission, the cart page builds a canonical payload signature via `serializeCanonicalOrderPayload` (normalized sorted items + customization IDs + special instructions + payment method).
2. A stable key (`ord-<uuid>`) is generated once per `(sessionId, signature)` and persisted in `sessionStorage` (`dineos_pending_order_idemp_<sessionId>`).
3. The same key is sent in both the `Idempotency-Key` request header and the JSON request body (`idempotencyKey`).
4. Double taps, network timeouts, or browser refreshes before confirmation reuse the exact same pending key; changing cart items, instructions, or payment method generates a new key.
5. Once `POST /api/customer/orders` returns success (`201` on creation or `200` on replay), the pending key is cleared and the cart is emptied.

## Server & Database Guarantees (`00005_order_submission_idempotency.sql`)

- **Strict tenant & actor scoping:** Both `public.order_idempotency_keys` (`uq_order_idempotency_scope`) and `public.orders` (`uq_orders_restaurant_session_actor_idempotency`) enforce uniqueness on `(restaurant_id, table_session_id, actor_key, idempotency_key)` where `actor_key` is `customer:<uuid>`, `guest:<guest_session_id>`, or `session:<table_session_id>`, allowing distinct customers or guests sharing the same table session to submit independent orders even if they send identical keys.
- **Canonical payload verification:** `payload_hash` (SHA-256 of canonical order details) prevents reusing an idempotency key with materially different items, quantities, instructions, or payment method (`409 Conflict`).
- **Atomic concurrency lock:** `rpc_place_customer_order` acquires `pg_advisory_xact_lock` on the scoped key tuple and tracks `IN_PROGRESS` → `COMPLETED` inside the same database transaction as order/item/payment creation.
- **Ambiguous timeout recovery:**
  - If the original request completed cleanly before the client received the response (even if inventory stock subsequently became unavailable), retrying with the same key and equivalent payload returns the existing `orders` record with `idempotentReplay: true` (`HTTP 200`), without re-deducting inventory or emitting duplicate alerts.
  - If the first request is still executing (`IN_PROGRESS`), a concurrent retry receives `409 Conflict` without creating a second order.
- **Expiry / Retention:** Keys expire after **24 hours** (`ORDER_IDEMPOTENCY_TTL_SECONDS = 86400`); expired records are cleaned up inside the RPC and do not replay stale orders.

## Migration Notes

Apply `supabase/migrations/00005_order_submission_idempotency.sql` via `supabase db push` or your Supabase SQL migration pipeline before deploying.
