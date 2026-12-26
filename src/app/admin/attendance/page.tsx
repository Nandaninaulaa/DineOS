import { AttendanceDashboard } from '@/components/staff/AttendanceDashboard';
import { requirePortalPageAccess } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function AdminAttendancePage() {
  const actor = await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/attendance');
  return <AttendanceDashboard canReview memberId={actor.memberId} />;
}
