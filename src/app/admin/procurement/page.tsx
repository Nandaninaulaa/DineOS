import { requirePortalPageAccess } from '@/lib/auth/session';
import { ProcurementWorkspace } from '@/components/admin/ProcurementWorkspace';

export const dynamic = 'force-dynamic';
export default async function ProcurementPage() {
  await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/procurement');
  return <ProcurementWorkspace />;
}
