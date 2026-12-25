'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { ScrollText } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Select,
  Spinner,
} from '@/components/ui/primitives';
import { formatDateTime } from '@/lib/utils';

interface AuditLogItem {
  id: string;
  createdAt: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
}

interface AuditLogResponse {
  logs: AuditLogItem[];
  total: number;
  page: number;
  pageSize: number;
  filterOptions: {
    actions: string[];
    actors: Array<{ userId: string; name: string }>;
  };
}

interface AppliedFilters {
  from: string;
  to: string;
  action: string;
  actorUserId: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  from: '',
  to: '',
  action: '',
  actorUserId: '',
};

const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;

function formatMetadata(metadata: Record<string, unknown>): string {
  const entries = Object.entries(metadata ?? {});
  if (entries.length === 0) return '—';
  return entries
    .map(([key, value]) => {
      const rendered =
        typeof value === 'string'
          ? value
          : Array.isArray(value)
            ? value.join(', ')
            : String(value);
      return `${key}: ${rendered}`;
    })
    .join(' · ');
}

export function AuditLogWorkspace() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [action, setAction] = useState('');
  const [actorUserId, setActorUserId] = useState('');
  const [pageSize, setPageSize] = useState<number>(25);
  const [page, setPage] = useState(1);
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [reloadToken, setReloadToken] = useState(0);
  const [data, setData] = useState<AuditLogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    const load = async () => {
      setLoading(true);
      setError('');

      try {
        const params = new URLSearchParams();
        if (applied.from) params.set('from', applied.from);
        if (applied.to) params.set('to', applied.to);
        if (applied.action) params.set('action', applied.action);
        if (applied.actorUserId) params.set('actorUserId', applied.actorUserId);
        params.set('page', String(page));
        params.set('pageSize', String(pageSize));

        const response = await fetch(`/api/admin/audit-logs?${params.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => ({}))) as Partial<AuditLogResponse> & {
          error?: string;
        };
        if (!response.ok) {
          throw new Error(payload.error || 'Unable to load audit logs.');
        }
        if (!active) return;
        setData(payload as AuditLogResponse);
      } catch (err) {
        if (!active || (err as { name?: string }).name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [applied, page, pageSize, reloadToken]);

  const handleApply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPage(1);
    setApplied({ from, to, action, actorUserId });
    setReloadToken((token) => token + 1);
  };

  const handleReset = () => {
    setFrom('');
    setTo('');
    setAction('');
    setActorUserId('');
    setPageSize(25);
    setPage(1);
    setApplied(EMPTY_FILTERS);
    setReloadToken((token) => token + 1);
  };

  const handlePageSizeChange = (nextPageSize: number) => {
    setPageSize(nextPageSize);
    setPage(1);
  };

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / (data?.pageSize ?? pageSize)));
  const currentPage = data?.page ?? page;
  const filterOptions = data?.filterOptions ?? { actions: [], actors: [] };
  const actionOptions =
    action && !filterOptions.actions.includes(action)
      ? [action, ...filterOptions.actions]
      : filterOptions.actions;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Audit logs</h1>
          <p className="text-sm text-[#525252]">
            Owner-only staff activity ledger for this restaurant. Metadata is restricted to safe
            operational fields.
          </p>
        </div>
        {data && !error && (
          <Badge tone="neutral">
            {total} matching {total === 1 ? 'entry' : 'entries'}
          </Badge>
        )}
      </div>

      <Card className="p-4">
        <form onSubmit={handleApply} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-6 xl:items-end">
            <Input
              label="From date (UTC)"
              type="date"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
            <Input
              label="To date (UTC)"
              type="date"
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
            <Select
              label="Action"
              value={action}
              onChange={(event) => setAction(event.target.value)}
            >
              <option value="">All actions</option>
              {actionOptions.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </Select>
            <Select
              label="Actor"
              value={actorUserId}
              onChange={(event) => setActorUserId(event.target.value)}
            >
              <option value="">All actors</option>
              {filterOptions.actors.map((actor) => (
                <option key={actor.userId} value={actor.userId}>
                  {actor.name}
                </option>
              ))}
            </Select>
            <Select
              label="Rows per page"
              value={String(pageSize)}
              onChange={(event) => handlePageSizeChange(Number(event.target.value))}
            >
              {PAGE_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </Select>
            <div className="flex gap-2 md:col-span-2 xl:col-span-1">
              <Button type="submit" variant="primary" className="flex-1" loading={loading}>
                Apply
              </Button>
              <Button type="button" variant="outline" onClick={handleReset} disabled={loading}>
                Reset
              </Button>
            </div>
          </div>
          <p className="text-xs text-[#737373]">
            Date filters use UTC calendar days and are inclusive on both ends.
          </p>
        </form>
      </Card>

      {loading ? (
        <Card>
          <Spinner label="Loading audit logs..." />
        </Card>
      ) : error ? (
        <Card className="space-y-3 p-6 text-center">
          <p className="text-sm font-medium text-[#171717]">Unable to load audit logs</p>
          <p className="text-xs text-[#525252]">{error}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setReloadToken((token) => token + 1)}
          >
            Retry
          </Button>
        </Card>
      ) : !data || data.logs.length === 0 ? (
        <EmptyState
          icon={<ScrollText className="h-6 w-6" strokeWidth={1.75} />}
          title="No audit log entries"
          subtitle="No staff activity matches the current UTC date, action and actor filters."
          action={
            <Button type="button" variant="outline" size="sm" onClick={handleReset}>
              Reset filters
            </Button>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="border-b border-[#171717]/8 bg-[#fafafa] text-xs uppercase tracking-wide text-[#737373]">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Timestamp</th>
                  <th scope="col" className="px-4 py-3 font-medium">Actor</th>
                  <th scope="col" className="px-4 py-3 font-medium">Action</th>
                  <th scope="col" className="px-4 py-3 font-medium">Entity Type</th>
                  <th scope="col" className="px-4 py-3 font-medium">Entity Reference</th>
                  <th scope="col" className="px-4 py-3 font-medium">Metadata</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#171717]/8">
                {data.logs.map((log) => (
                  <tr key={log.id} className="align-top hover:bg-[#fafafa]">
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-[#525252]">
                      <time dateTime={log.createdAt} title={log.createdAt}>
                        {formatDateTime(log.createdAt)}
                      </time>
                    </td>
                    <td className="px-4 py-3 text-sm text-[#171717]">{log.actorName}</td>
                    <td className="px-4 py-3">
                      <Badge tone="neutral" className="font-mono text-[11px]">
                        {log.action}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#525252]">{log.entityType}</td>
                    <td className="max-w-[180px] break-all px-4 py-3 font-mono text-xs text-[#525252]">
                      {log.entityId || '—'}
                    </td>
                    <td className="max-w-[360px] break-words px-4 py-3 text-xs text-[#525252]">
                      {formatMetadata(log.metadata)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#171717]/8 px-4 py-3">
            <p className="text-xs text-[#737373]">
              Page {currentPage} of {totalPages} · {total} total{' '}
              {total === 1 ? 'entry' : 'entries'}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                disabled={loading || currentPage <= 1}
              >
                Previous
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPage((current) => current + 1)}
                disabled={loading || currentPage >= totalPages}
              >
                Next
              </Button>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
