import { ReservationsWorkspace } from '@/components/staff/ReservationsWorkspace';
import { requirePortalPageAccess } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';
export default async function ReservationsPage() {
  await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/reservations');
  return <ReservationsWorkspace />;
}
