import { requirePortalPageAccess } from '@/lib/auth/session';
import { PersonalSchedule } from '@/components/staff/PersonalSchedule';
export const dynamic = 'force-dynamic';
export default async function SchedulePage() {
  await requirePortalPageAccess(['KITCHEN','MANAGER','OWNER'], '/kitchen/schedule');
  return <PersonalSchedule />;
}
