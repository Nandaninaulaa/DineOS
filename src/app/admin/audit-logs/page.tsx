import { requirePortalPageAccess } from '@/lib/auth/session';
import { AuditLogWorkspace } from '@/components/admin/AuditLogWorkspace';

export const dynamic = 'force-dynamic';

export default async function AuditLogsPage() {
  await requirePortalPageAccess(['OWNER'], '/admin/audit-logs');
  return <AuditLogWorkspace />;
}
