# Staff waitlist guidance (#101)

## Purpose and visibility

The staff-only \`GET /api/staff/waitlist\` endpoint lists every **WAITING** walk-in
for the authenticated restaurant, independent of the daily booking filter. It
returns chronological queue positions (arrival timestamp, creation timestamp,
then ID), party sizes, elapsed wait, optional \`notifiedAt\`, and advisory
wait ranges. The API requires OWNER/MANAGER/WAITER plus
\`ORDERS_WAITER_UPDATE\`. No public/customer queue API is added.
Contact and notes are accessible only through authorized staff APIs.

## Estimation

Each active restaurant table with capacity at least the party size counts as a
compatible table. Only completed dining sessions **closed in the last 30 days**
contribute durations, with a plausible turnover of 15–240 minutes. History
is restricted to the same restaurant **and** compatible table IDs; at least
**eight** valid sessions are required. This is a deliberate data-quality
threshold, not a trained prediction model.

A 25th/75th percentile of historical turnover times bounds anticipated
turnover cycles, using overall FIFO queue position, number of compatible tables,
and the number currently occupied. Values are rounded to 5 minutes and shown
as **ranges**, not exact seating times. For zero suitable active tables or
fewer than eight reliable samples, the UI says no reliable estimate is
available and never invents a number. Existing reservations, unknown active
session end times, guest behavior, party-size mix and walk-in spikes can
increase real waits beyond the range.

Wait estimates are **not reservations or holds**, do not change table
availability, and do not cause automatic seating. The existing
\`rpc_floor_booking(...,'SEAT',...)\` remains the sole seating operation. It
locks the destination table, verifies capacity, opening hours, reservation
conflicts and active sessions, and opens the dining session atomically.

## Status and timestamp semantics

- \`WAITING\` is the only active waitlist state. \`SEATED\`, \`CANCELLED\` and
  \`NO_SHOW\` remove an entry immediately from the queue on the next refresh.
- \`NOTIFY\` writes \`notified_at\` once for a waiting party, without changing
  \`starts_at\`. The API restricts notification to authorized staff and its
  PostgreSQL RPC locks the entry and validates tenant and state.
- Existing \`EDIT\` for waitlists retains the original \`starts_at\`; it may
  change party size, name, contact and notes, but does not reorder the party.
- The staff interface formats arrival time using the restaurant's configured
  IANA timezone. Current wait durations are elapsed wall-clock minutes,
  independent of DST boundaries.
- The staff board refreshes periodically and immediately after any mutation;
  queue position is computed from current persisted state, not cached
  client positions.

## Deployment and verification

Apply \`supabase/migrations/00023_waitlist_seating_guidance.sql\` after the
previous migrations and before deploying the UI and API. Coordinate numbering
with concurrent \`00022\` changes. Run lint, typecheck, Vitest, build, then
stage-test notification, departure, cross-tenant access and final seating.
The existing transaction prevents double seating and must not be bypassed.
