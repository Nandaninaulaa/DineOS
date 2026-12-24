import { requirePortalPageAccess } from '@/lib/auth/session';
import { PersonalSchedule } from '@/components/staff/PersonalSchedule';
export const dynamic = 'force-dynamic';
export default async function SchedulePage() {
  await requirePortalPageAccess(['WAITER','MANAGER','OWNER'], '/staff/schedule');
  return <PersonalSchedule />;
}
