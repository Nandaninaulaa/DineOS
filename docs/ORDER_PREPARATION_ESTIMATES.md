# Order preparation and waiting-time estimates (#36)

DineOS provides a **customer-only, advisory** estimated preparation time in the
existing order detail tracker. It is not a guaranteed delivery or ready time.

## Configuration and algorithm

Restaurant managers already configure `prepTimeMinutes` (0–240 minutes) for
each menu item through **Admin → Menu → Edit dish**; this feature uses that
existing setting without adding new pricing or inventory configuration.
Missing/zero/invalid configurations fall back to **15 minutes per dish**.
For an order with multiple dishes, the estimate is based on the **maximum**
individual dish preparation time, assuming dishes can be prepared in parallel.
It is not a sum of all dishes, a kitchen queue model, or a historical-data
prediction. No other customer's orders or kitchen queue data are exposed.

The endpoint `GET /api/customer/orders/:orderId` first verifies order access
through existing table session, signed-in customer, or guest session ownership.
Only after that check does it load the order's items, join menu preparation
settings scoped to **the order's restaurant**, and project the estimate.
No new public endpoint is introduced. This avoids leaking kitchen workloads,
other customers' records, or unrelated restaurants' settings.

- **PLACED / ACCEPTED**: approximate remaining time from the order creation
  time and the longest dish setting. Actual prep may start later.
- **PREPARING**: approximate remaining time is counted from the *confirmed*
  PREPARING status transition in the order's history, not from stale browser
  state. If that event is missing or contradictory, no countdown is shown.
- **READY / SERVED / COMPLETED / CANCELLED**: display status-specific feedback,
  not a countdown.
- **Delayed**: after the estimated deadline, replace the countdown with
  "taking longer than estimated"; no negative timer or automatic READY status.
- **Uncertain data**: invalid time data, contradictory status history or an
  older-than-two-minute response makes the countdown unavailable rather than
  inventing a refreshed estimate.

All internal calculations use ISO-8601 instants and epoch milliseconds, avoiding
local-midnight, daylight-saving and restaurant timezone ambiguities. The
estimated ready instant is intended for internal arithmetic; the tracker
currently displays a duration only. Its text explicitly explains that the
number is approximate and can change.

## Refresh and lifecycle

The existing order-tracker realtime subscription and bounded fallback polling
remain the only sources of updated **order status**. A lightweight 30-second
client display tick does not make a network request or mutate kitchen state.
Out-of-order response generations or older `updatedAt` versions are ignored.
A stale estimate never advances the order's workflow or silently rewrites order
snapshots. Realtime / polling updates compute the estimate from the latest
confirmed order status and history; no background timer/daemon is introduced.

**Limitations:** Existing orders use *current* menu preparation settings,
not historical prep-time snapshots. Deleted menu items use the fallback.
Actual kitchen delays, holding pauses and staff availability have no dedicated
status values in the existing order state machine; when the estimate expires,
the view shows a delay message. There is no promise of a verified kitchen ETA.

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

Unit tests cover per-dish configuration, fallback, parallel preparation,
PREPARING transitions, ready/served/cancelled statuses, time crossings around
midnight, stale/invalid data, and non-regression of older API refreshes.

Manual staging checks: create a test table order with two dishes, change
PREPARING/READY/served statuses through the KDS, test cancellation, wait beyond
the predicted time, confirm mobile layout and screen-reader text, and ensure
order access is still denied to unrelated sessions.
