import { requirePortalPageAccess } from '@/lib/auth/session';
import { ReplenishmentWorkspace } from '@/components/admin/ReplenishmentWorkspace';

export const dynamic = 'force-dynamic';

export default async function ReplenishmentPage() {
  await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/procurement/replenishment');
  return <ReplenishmentWorkspace />;
}
