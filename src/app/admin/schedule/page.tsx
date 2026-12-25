import { requirePortalPageAccess } from '@/lib/auth/session';
import { ScheduleWorkspace } from '@/components/admin/ScheduleWorkspace';
export const dynamic = 'force-dynamic';
export default async function SchedulePage() {
  await requirePortalPageAccess(['OWNER','MANAGER'], '/admin/schedule');
  return <ScheduleWorkspace />;
}
