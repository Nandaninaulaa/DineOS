'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card } from '@/components/ui/primitives';
import { formatINR } from '@/lib/utils';
import { buildReconciliationCsv, REPORT_METHODS, REPORT_STATUSES,
  type ReconciliationRow, type groupReconciliation } from '@/services/payments/reconciliation';

interface Report {
  from: string;
  to: string;
  timeZone: string;
  rows: ReconciliationRow[];
  groups: ReturnType<typeof groupReconciliation>;
}

export default function PaymentReconciliationPage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const load = useCallback(async (query: string) => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/payment-reconciliation?' + query, { cache: 'no-store' });
      if (!response.ok) throw new Error('Report unavailable. Check the date range and try again.');
      const data: Report = await response.json();
      setReport(data);
      setFrom(data.from);
      setTo(data.to);
      setPage(0);
    } catch (e) {
      setReport(null);
      setError(e instanceof Error ? e.message : 'Report unavailable.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void load(''), 0);
    return () => clearTimeout(timer);
  }, [load]);

  function apply(event: React.FormEvent) {
    event.preventDefault();
    const query = new URLSearchParams({ from, to });
    if (method) query.set('method', method);
    if (status) query.set('status', status);
    void load(query.toString());
  }
  function download() {
    if (!report || loading) return;
    const url = URL.createObjectURL(new Blob([buildReconciliationCsv(report.rows)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'payment-reconciliation-' + report.from + '-' + report.to + '.csv';
    link.click();
    URL.revokeObjectURL(url);
  }
  const pageSize = 50;
  const rows = report?.rows.slice(page * pageSize, (page + 1) * pageSize) ?? [];
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium text-[#171717]">Payment reconciliation</h1>
        <p className="text-sm text-[#525252]">Internal payment records and recorded provider events. This report does not include bank settlements or provider fees.</p>
      </div>
      <Card className="p-5">
        <form onSubmit={apply} className="flex flex-wrap items-end gap-3 text-sm">
          <label>From<input required type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} className="ml-2 rounded border p-2" /></label>
          <label>To<input required type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} className="ml-2 rounded border p-2" /></label>
          <label>Method<select value={method} onChange={e => setMethod(e.target.value)} className="ml-2 rounded border p-2">
            <option value="">All methods</option>{REPORT_METHODS.map(m => <option key={m}>{m}</option>)}
          </select></label>
          <label>Status<select value={status} onChange={e => setStatus(e.target.value)} className="ml-2 rounded border p-2">
            <option value="">All statuses</option>{[...REPORT_STATUSES, 'REFUND_PENDING'].map(s => <option key={s}>{s}</option>)}
          </select></label>
          <button disabled={loading} className="rounded bg-[#171717] px-4 py-2 text-white disabled:opacity-50">Apply filters</button>
          <button type="button" onClick={download} disabled={!report || loading} className="rounded border px-4 py-2 disabled:opacity-50">Export CSV</button>
        </form>
        {report && <p className="mt-3 text-xs text-[#525252]">Showing payments created {report.from} through {report.to} · {report.timeZone}</p>}
      </Card>
      {loading && <p role="status">Loading report…</p>}
      {error && <p role="alert">{error}</p>}
      {report && !loading && <>
        <Card className="space-y-3 p-5">
          <h2 className="font-medium">Status and method totals</h2>
          <div className="overflow-x-auto"><table className="w-full text-left text-sm">
            <thead><tr>{['Status', 'Method / provider', 'Count', 'Amount', 'Refunded', 'Net collected'].map(h => <th key={h} scope="col" className="py-2">{h}</th>)}</tr></thead>
            <tbody>{report.groups.map(g => <tr key={[g.status, g.method, g.provider].join(':')} className="border-t">
              <td className="py-2">{g.status}</td><td>{g.method} / {g.provider}</td><td>{g.count}</td>
              <td>{formatINR(g.amountPaise)}</td><td>{formatINR(g.refundedAmountPaise)}</td><td>{formatINR(g.netAmountPaise)}</td>
            </tr>)}</tbody>
          </table></div>
        </Card>
        <Card className="space-y-3 p-5">
          <h2 className="font-medium">Transactions ({report.rows.length})</h2>
          {report.rows.length === 0 && <p>No matching transactions.</p>}
          <div className="overflow-x-auto"><table className="w-full text-left text-xs">
            <thead><tr>{['Transaction / order', 'Method', 'Status', 'Amount', 'Refunded', 'Net', 'Created / confirmed', 'Provider reference', 'Provider observation'].map(h =>
              <th key={h} scope="col" className="whitespace-nowrap py-2 pr-3">{h}</th>)}</tr></thead>
            <tbody>{rows.map(r => <tr key={r.id} className="border-t align-top">
              <td className="py-2 pr-3"><div>{r.id}</div><div>Order {r.orderNumber ?? r.orderId}</div></td>
              <td className="pr-3">{r.method} / {r.provider}</td><td className="pr-3">{r.group}</td>
              <td className="pr-3">{formatINR(r.amountPaise)}</td><td className="pr-3">{formatINR(r.refundedAmountPaise)}</td>
              <td className="pr-3">{formatINR(r.netAmountPaise)}</td>
              <td className="pr-3">{r.createdAt}<br />{r.confirmedAt ?? '—'}</td>
              <td className="pr-3">{r.providerPaymentReference ?? (r.missingReference ? 'Missing reference' : '—')}<br />{r.providerOrderReference}</td>
              <td>{r.providerState ?? 'Unavailable'}{r.disagreement && <strong className="block text-red-700">Status mismatch</strong>}
                {r.providerObservedAt && <div>{r.providerObservedAt}</div>}</td>
            </tr>)}</tbody>
          </table></div>
          <div className="flex items-center gap-3 text-sm">
            <button disabled={page === 0} onClick={() => setPage(p => p - 1)}>Previous</button>
            <span>Page {page + 1} of {Math.max(1, Math.ceil(report.rows.length / pageSize))}</span>
            <button disabled={(page + 1) * pageSize >= report.rows.length} onClick={() => setPage(p => p + 1)}>Next</button>
          </div>
        </Card>
      </>}
    </div>
  );
}

