import Link from 'next/link';
import { requirePortalPageAccess } from '@/lib/auth/session';
import { ProcurementWorkspace } from '@/components/admin/ProcurementWorkspace';

export const dynamic = 'force-dynamic';

export default async function ProcurementPage() {
  await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/procurement');
  return <div className="space-y-4">
    <div className="flex justify-end">
      <Link href="/admin/procurement/replenishment"
        className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50">
        Review replenishment suggestions
      </Link>
    </div>
    <ProcurementWorkspace />
  </div>;
}
