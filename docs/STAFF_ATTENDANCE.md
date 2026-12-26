# Staff attendance

Attendance records represent actual clock events and are intentionally separate from planned shifts and payroll.

## Event model

- Clock-in creates one open attendance record for the active restaurant membership.
- A partial unique index prevents more than one open record per staff membership.
- Clock-out closes the open record and is rejected while a break is still open.
- Breaks are stored as UTC start/end intervals in the record's `breaks` JSON array. An unfinished break is represented by a null `endedAt`.
- A missed clock-out remains an open record for manager review. An owner or manager closes it by correcting the clock-out timestamp and supplying a reason.

## Corrections and audit

Managers and owners can correct clock-in/clock-out timestamps only within their active restaurant. Each correction requires a reason and is persisted with before/after snapshots in `staff_attendance_audit` in the same database transaction. Corrected shift boundaries must contain every recorded break interval; corrections that move clock-in after a break starts or clock-out before a break ends are rejected without changing the attendance record or audit trail.

## Timezone and summaries

Database timestamps are `TIMESTAMPTZ` instants (UTC). The UI formats dates and times with the restaurant's configured IANA timezone. The attendance dashboard supports daily totals and a selectable reporting period. Totals subtract recorded break intervals and are informational only; they are not payroll calculations.

## Access boundaries

Staff API requests are scoped to the authenticated membership and restaurant. Staff can view and record their own attendance. Owners and managers can view and correct records for their active restaurant. Database read policies mirror those boundaries; writes are performed through the server-side API after role checks.

## Atomic transitions and deployment

Apply `supabase/migrations/00018_staff_attendance.sql` in coordinated migration order. Break-start, break-end and clock-out use `rpc_transition_staff_attendance`, locking the active attendance row before validation and updating it in the same transaction. Owners and managers may also record their own attendance. PostgreSQL concurrency tests must be run against a disposable staging database before merge.
