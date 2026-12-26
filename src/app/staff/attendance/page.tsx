import { AttendanceDashboard } from '@/components/staff/AttendanceDashboard';
import { requirePortalPageAccess } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function StaffAttendancePage() {
  const actor = await requirePortalPageAccess(['WAITER', 'KITCHEN', 'MANAGER', 'OWNER'], '/staff/attendance');
  return <AttendanceDashboard canReview={false} memberId={actor.memberId} />;
}
