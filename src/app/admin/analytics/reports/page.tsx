import { AnalyticsReportSchedules } from '@/components/admin/AnalyticsReportSchedules';
import { requirePortalPageAccess } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function AnalyticsReportsPage() {
  await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/analytics/reports');
  return <div className="space-y-6">
    <div>
      <a href="/admin/analytics" className="text-sm text-[#737373] hover:text-[#171717]">← Back to analytics</a>
      <h1 className="mt-2 text-2xl font-medium text-[#171717]">Scheduled analytics reports</h1>
      <p className="mt-1 text-sm text-[#737373]">Send recurring restaurant performance summaries by email.</p>
    </div>
    <AnalyticsReportSchedules />
  </div>;
}
