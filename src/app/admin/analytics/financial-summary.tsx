'use client';

import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/primitives';
import { formatINR } from '@/lib/utils';
import { SUMMARY_PERIODS, type SummaryPeriod } from '@/services/analytics/financial-summary';

interface FinancialResult {
  anchor: string;
  start: string;
  end: string;
  timeZone: string;
  summary: {
    grossCapturedPaise: number;
    refundsPaise: number;
    netCollectedPaise: number;
    cashNetPaise: number;
    onlineNetPaise: number;
    orderCount: number;
    cancelledOrderCount: number;
    orderValuePaise: number;
    averageOrderValuePaise: number | null;
  };
}

export function FinancialSummary() {
  const [period, setPeriod] = useState<SummaryPeriod>('daily');
  const [date, setDate] = useState('');
  const [loaded, setLoaded] = useState<{ key: string; result?: FinancialResult; error?: string } | null>(null);
  const key = period + ':' + date;
  const result = loaded?.key === key ? loaded.result : undefined;
  const error = loaded?.key === key ? loaded.error : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ period });
    if (date) params.set('date', date);
    fetch('/api/admin/analytics/financial?' + params, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Financial summary unavailable.');
        return response.json() as Promise<FinancialResult>;
      })
      .then((data) => { if (!controller.signal.aborted) setLoaded({ key, result: data }); })
      .catch(() => { if (!controller.signal.aborted) setLoaded({ key, error: 'Financial summary unavailable.' }); });
    return () => controller.abort();
  }, [period, date, key]);

  const summary = result?.summary;
  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium text-[#171717]">Financial summary</h2>
        <div className="flex flex-wrap items-center gap-2">
          {SUMMARY_PERIODS.map((p) => (
            <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize ${period === p ? 'bg-[#171717] text-white' : 'bg-[#f4f4f5] text-[#525252]'}`}>
              {p}
            </button>
          ))}
          <label className="text-xs text-[#525252]">
            Period containing
            <input type="date" value={date || result?.anchor || ''} onChange={(e) => setDate(e.target.value)}
              className="ml-2 rounded-lg border border-[#171717]/10 bg-white px-2 py-1.5" />
          </label>
          {date && <button type="button" onClick={() => setDate('')} className="text-xs underline">Current period</button>}
        </div>
      </div>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : !result || !summary ? (
        <p role="status" className="text-sm text-[#525252]">Loading financial summary…</p>
      ) : (
        <>
          <p className="text-xs text-[#525252]">{result.start} to {result.end} (end exclusive) · {result.timeZone} · weeks start Monday</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Gross captured', formatINR(summary.grossCapturedPaise)],
              ['Refunds', formatINR(summary.refundsPaise)],
              ['Net collected', formatINR(summary.netCollectedPaise)],
              ['Cash net', formatINR(summary.cashNetPaise)],
              ['Online net', formatINR(summary.onlineNetPaise)],
              ['Orders (excluding cancelled)', String(summary.orderCount)],
              ['Order value', formatINR(summary.orderValuePaise)],
              ['Average order value', summary.averageOrderValuePaise === null ? '—' : formatINR(summary.averageOrderValuePaise)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-[#f4f4f5] p-3">
                <p className="text-xs text-[#525252]">{label}</p>
                <p className="mt-1 text-lg font-medium tabular-nums text-[#171717]">{value}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-[#525252]">
            Payments use their confirmation date, or creation date if unavailable. Refunds are cumulative and
            attributed to the original payment period because individual refund dates are unavailable.
            Cancelled orders ({summary.cancelledOrderCount}) are excluded from order value and count.
            Captured payments remain included regardless of order status. Order value uses order creation dates
            and can differ from collections.
          </p>
        </>
      )}
    </Card>
  );
}

