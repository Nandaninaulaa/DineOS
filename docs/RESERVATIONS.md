# Reservations and waitlist

Open **Reservations** in the admin or floor portal. Staff with the floor order-update permission can manage the selected restaurant's schedule. The date filter uses the restaurant's configured timezone. Contact details and notes are visible to these staff in the booking editor and are never included in public dining responses.

## Allocation and seating

- Reservations require one active table with sufficient capacity. Table combinations are not supported.
- Pending, confirmed and seated reservations hold the table for their requested duration. Windows are half-open, so adjacent bookings are allowed. Cancelled and no-show bookings release their holds.
- Walk-ins enter the waitlist at the current time. They do not hold a table until staff seat them. Staff select one table and a dining session is opened. Existing active sessions prevent seating.
- A walk-in's estimated duration is checked against upcoming reservations when seating. Active sessions have no reliable end time, so future bookings can be made while a table is occupied. Staff must close the session before seating another party. Existing QR dining sessions can still be opened through the normal dining workflow.
- Reservation windows must fit within configured opening hours. Overnight hours are supported when the closing time is earlier than the opening time. Equal times and invalid hours are treated as closed. Local times in daylight-saving gaps are rejected. Ambiguous times use PostgreSQL's timezone conversion choice.
- Reservations progress from pending to confirmed, then seated or no-show. Waiting parties can be seated, cancelled or marked no-show. Terminal bookings cannot be edited.

## Deployment and verification

Apply `supabase/migrations/00008_reservations_waitlist.sql` before deploying the application. The booking transaction locks the destination table and checks overlapping holds before writing. The existing unique active-session index protects seating against concurrent session creation.

Run `npm test` for booking route and in-process PostgreSQL transaction tests. The transaction tests use a minimal schema fixture; apply the migration to a staging Supabase project to verify deployment against the full schema.
