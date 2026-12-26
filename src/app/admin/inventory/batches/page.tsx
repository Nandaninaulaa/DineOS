import { requirePortalPageAccess } from '@/lib/auth/session';
import { BatchExpiryWorkspace } from '@/components/admin/BatchExpiryWorkspace';

export const dynamic='force-dynamic';
export default async function IngredientBatchesPage(){
  await requirePortalPageAccess(['OWNER','MANAGER'],'/admin/inventory/batches');
  return <BatchExpiryWorkspace />;
}
