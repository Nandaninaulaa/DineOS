# Staff scheduling

Owners and managers with floor staff-management permission can plan shifts in **Staff schedule**. Select an active staff member to set the shift role from their current membership. Staff can see their published shifts and edit their weekly availability from **My schedule** in the floor and kitchen portals.

## Planning

- Create a single shift or up to 12 weekly occurrences. Each occurrence is a draft and can be edited, published, or cancelled independently.
- Daily and weekly views show published staff counts and draft shifts. Editing a published shift updates its published schedule immediately.
- Shift times use the restaurant timezone. Nonexistent local times during daylight-saving changes are rejected. PostgreSQL resolves ambiguous times using its timezone rules.
- Weekly availability windows use local weekdays. If any available windows exist, each day's portion of a shift must fit within an available window. Unavailable windows always block scheduling. Split overnight windows at midnight.
- Changes to availability apply to subsequent shift saves and publications. Existing shifts remain in place for managers to review.
- Draft and published shifts cannot overlap for the same member. Updates use versions to detect stale edits, and database transactions serialize changes for each member.

Scheduled shifts do not create attendance records or establish that a person worked.

## Deployment

Apply `supabase/migrations/00010_staff_shift_scheduling.sql` before deploying. Run `npm test` for the scheduling transaction and timezone tests.
