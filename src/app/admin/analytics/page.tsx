'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Card, EmptyState, Spinner } from '@/components/ui/primitives';
import { formatINR } from '@/lib/utils';
import { FinancialSummary } from './financial-summary';
import { KitchenPreparation } from './kitchen-preparation';
import { WeekdayDemand } from './weekday-demand';
import type { aggregateWeekdayDemand } from '@/services/analytics/logic';
import type { aggregateKitchenPreparation } from '@/services/analytics/kitchen-preparation';
import {
  analyticsCsvFilename,
  applyAnalyticsLoadResult,
  buildAnalyticsCsv,
  canExportAnalytics,
  formatDateOnlyLabel,
  validateCustomRange,
  type AnalyticsRangeSelection,
  type LoadedAnalytics,
} from '@/services/analytics/logic';

interface AnalyticsData {
  weekdayDemand: ReturnType<typeof aggregateWeekdayDemand> | null;
  kitchenPreparation: ReturnType<typeof aggregateKitchenPreparation> & { active: Array<{ status: string; count: number }> };
  verifiedRevenuePaise: number;
  totalOrders: number;
  validOrdersCount: number;
  completedOrders: number;
  cancelledOrders: number;
  averageOrderValuePaise: number;
  pendingOrdersCount: number;
  pendingPaymentsCount: number;
  pendingPaymentsAmountPaise: number;
  lowStockCount: number;
  averageRating: number | null;
  feedbackCount: number;
  seriesOverTime: Array<{ date: string; revenuePaise: number; ordersCount: number }>;
  paymentMethodDistribution: Array<{ method: string; count: number; amountPaise: number }>;
  popularMenuItems: Array<{ name: string; quantity: number; revenuePaise: number }>;
  peakHours: Array<{ hour: number; orders: number }>;
  categoryPerformance: Array<{ category: string; quantity: number; revenuePaise: number }>;
}

export default function AdminAnalyticsPage() {
  const [range, setRange] = useState<AnalyticsRangeSelection>('7d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [appliedCustom, setAppliedCustom] = useState<{ start: string; end: string } | null>(null);
  const customError =
    range === 'custom' && (customStart || customEnd)
      ? validateCustomRange(customStart, customEnd)
      : null;
  // The tag data is loaded/exported under: presets by id, custom by its dates.
  const selectionKey =
    range === 'custom' && appliedCustom
      ? `custom:${appliedCustom.start}:${appliedCustom.end}`
      : range;
  const activeRangeLabel =
    range === 'custom' && appliedCustom
      ? `${formatDateOnlyLabel(appliedCustom.start)} – ${formatDateOnlyLabel(appliedCustom.end)}`
      : { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', custom: 'Custom range' }[range];
  const [loading, setLoading] = useState(true);
  // Data stays tagged with the range it loaded for, so a failed reload
  // can't re-label the previous range's numbers as the new range.
  const [loaded, setLoaded] = useState<LoadedAnalytics<AnalyticsData> | null>(null);
  const analytics = loaded?.data ?? null;
  const exportable = canExportAnalytics(loaded, selectionKey, loading);

  const loadSeqRef = useRef(0);

  const loadAnalytics = useCallback(async (selectedRange: string) => {
    // Only the latest request may update the page: a slow earlier
    // response must not show its numbers under the new range's label.
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const query = selectedRange.startsWith('custom:')
        ? `range=custom&from=${selectedRange.split(':')[1]}&to=${selectedRange.split(':')[2]}`
        : `range=${selectedRange}`;
      const res = await fetch(`/api/admin/analytics?${query}`, { cache: 'no-store' });
      const json = res.ok ? await res.json() : null;
      if (seq !== loadSeqRef.current) return;
      setLoaded((prev) =>
        applyAnalyticsLoadResult(
          prev,
          selectedRange,
          res.ok ? { ok: true, data: json.analytics } : { ok: false }
        )
      );
    } catch {
      if (seq === loadSeqRef.current) {
        setLoaded((prev) => applyAnalyticsLoadResult(prev, selectedRange, { ok: false }));
      }
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  const exportCsv = () => {
    if (!canExportAnalytics(loaded, selectionKey, loading)) return;
    const blob = new Blob([buildAnalyticsCsv(loaded.data, loaded.range)], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = analyticsCsvFilename(loaded.range);
    link.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    if (range === 'custom' && !appliedCustom) return; // wait for Apply
    const t = setTimeout(() => void loadAnalytics(selectionKey), 0);
    return () => clearTimeout(t);
  }, [loadAnalytics, range, appliedCustom, selectionKey]);

  if (loading && !analytics) return <Spinner label="Aggregating live restaurant metrics..." />;

  const maxDayRev = Math.max(1, ...(analytics?.seriesOverTime.map((d) => d.revenuePaise) || [1]));
  const maxPeak = Math.max(1, ...(analytics?.peakHours.map((h) => h.orders) || [1]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Analytics &amp; revenue</h1>
          <a href="/admin/analytics/reports" className="rounded-lg border border-[#171717]/10 bg-white px-3 py-1.5 text-xs font-medium text-[#171717]">
            Schedule email reports
          </a>
          <p className="text-sm text-[#525252]">
            Computed strictly from verified online payments and confirmed cash collections
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            disabled={!exportable}
            className="rounded-lg border border-[#171717]/10 bg-white px-3 py-1.5 text-xs font-medium text-[#171717] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Export CSV
          </button>
          <div className="flex gap-1.5 rounded-lg bg-[#f4f4f5] p-1">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: '7d', label: '7 days' },
                { id: '30d', label: '30 days' },
                { id: '90d', label: '90 days' },
                { id: 'custom', label: 'Custom' },
              ] as const
            ).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRange(r.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  range === r.id ? 'bg-white text-[#171717] shadow-xs' : 'text-[#525252]'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-[#525252]">
        <span>
          Showing: <span className="font-medium text-[#171717]">{activeRangeLabel}</span>
        </span>
        {range === 'custom' && (
          <>
            <label className="flex items-center gap-1.5">
              From
              <input
                type="date"
                value={customStart}
                max={customEnd || undefined}
                onChange={(e) => setCustomStart(e.target.value)}
                className="rounded-lg border border-[#171717]/10 bg-white px-2 py-1.5 text-xs text-[#171717]"
              />
            </label>
            <label className="flex items-center gap-1.5">
              To
              <input
                type="date"
                value={customEnd}
                min={customStart || undefined}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="rounded-lg border border-[#171717]/10 bg-white px-2 py-1.5 text-xs text-[#171717]"
              />
            </label>
            <button
              type="button"
              disabled={Boolean(validateCustomRange(customStart, customEnd))}
              onClick={() => setAppliedCustom({ start: customStart, end: customEnd })}
              className="rounded-lg bg-[#171717] px-3 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              Apply range
            </button>
            {customError && <span className="text-[#b91c1c]">{customError}</span>}
          </>
        )}
      </div>

      {!analytics ? (
        <EmptyState title="Analytics unavailable" />
      ) : (
        <>
          <FinancialSummary />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                label: 'Verified revenue',
                value: formatINR(analytics.verifiedRevenuePaise),
                sub: `${analytics.completedOrders} served/completed orders`,
              },
              {
                label: 'Total orders',
                value: String(analytics.totalOrders),
                sub: `${analytics.cancelledOrders} cancelled · ${analytics.pendingOrdersCount} active`,
              },
              {
                label: 'Average order value',
                value: formatINR(analytics.averageOrderValuePaise),
                sub: `${analytics.pendingPaymentsCount} pending (${formatINR(analytics.pendingPaymentsAmountPaise)})`,
              },
              {
                label: 'Customer rating',
                value:
                  analytics.averageRating !== null
                    ? `${analytics.averageRating} / 5`
                    : 'No reviews',
                sub: `${analytics.feedbackCount} review(s) · ${analytics.lowStockCount} low-stock`,
              },
            ].map((kpi) => (
              <Card key={kpi.label} className="p-5">
                <p className="text-xs font-medium text-[#737373]">{kpi.label}</p>
                <p className="mt-2 text-2xl font-medium tabular-nums text-[#171717]">
                  {kpi.value}
                </p>
                <p className="mt-1 text-xs text-[#525252]">{kpi.sub}</p>
              </Card>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            {/* Revenue Over Time */}
            <Card className="lg:col-span-7 p-6 space-y-4">
              <h2 className="text-sm font-semibold text-[#171717]">Revenue &amp; orders over time</h2>
              {analytics.seriesOverTime.length === 0 ? (
                <p className="text-xs text-[#737373]">No settled activity in this date range.</p>
              ) : (
                <div className="space-y-2.5">
                  {analytics.seriesOverTime.map((d) => (
                    <div key={d.date} className="space-y-1 text-xs">
                      <div className="flex justify-between">
                        <span className="font-mono text-[#525252]">{d.date}</span>
                        <span className="font-mono font-medium tabular-nums text-[#171717]">
                          {formatINR(d.revenuePaise)} · {d.ordersCount} order(s)
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-[#f4f4f5] overflow-hidden">
                        <div
                          className="h-full bg-[#c2410c] rounded-full"
                          style={{
                            width: `${Math.max(3, Math.round((d.revenuePaise / maxDayRev) * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* Payment Method Distribution */}
            <Card className="lg:col-span-5 p-6 space-y-4">
              <h2 className="text-sm font-semibold text-[#171717]">Payment method distribution</h2>
              {analytics.paymentMethodDistribution.length === 0 ? (
                <p className="text-xs text-[#737373]">No verified payments recorded yet.</p>
              ) : (
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">Verified payments by method</caption>
                  <thead className="border-b border-[#171717]/8 text-[#737373]">
                    <tr>
                      <th scope="col" className="py-2">Method</th>
                      <th scope="col" className="py-2">Count</th>
                      <th scope="col" className="py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#171717]/8">
                    {analytics.paymentMethodDistribution.map((m) => (
                      <tr key={m.method}>
                        <td className="py-2.5 font-medium">
                          <Badge tone="neutral">{m.method}</Badge>
                        </td>
                        <td className="py-2.5 tabular-nums">{m.count}</td>
                        <td className="py-2.5 text-right font-mono font-medium tabular-nums">
                          {formatINR(m.amountPaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            {/* Popular Menu Items */}
            <Card className="lg:col-span-6 p-6 space-y-4">
              <h2 className="text-sm font-semibold text-[#171717]">Popular menu items</h2>
              {analytics.popularMenuItems.length === 0 ? (
                <p className="text-xs text-[#737373]">No dish sales in this window.</p>
              ) : (
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">Top selling menu items</caption>
                  <thead className="border-b border-[#171717]/8 text-[#737373]">
                    <tr>
                      <th scope="col" className="py-2">Dish</th>
                      <th scope="col" className="py-2">Qty</th>
                      <th scope="col" className="py-2 text-right">Sales</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#171717]/8">
                    {analytics.popularMenuItems.map((item) => (
                      <tr key={item.name}>
                        <td className="py-2.5 font-medium text-[#171717]">{item.name}</td>
                        <td className="py-2.5 tabular-nums">{item.quantity}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums">
                          {formatINR(item.revenuePaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>

            {/* Category Performance */}
            <Card className="lg:col-span-6 p-6 space-y-4">
              <h2 className="text-sm font-semibold text-[#171717]">Category performance</h2>
              {analytics.categoryPerformance.length === 0 ? (
                <p className="text-xs text-[#737373]">No category sales in this window.</p>
              ) : (
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">Sales by menu category</caption>
                  <thead className="border-b border-[#171717]/8 text-[#737373]">
                    <tr>
                      <th scope="col" className="py-2">Category</th>
                      <th scope="col" className="py-2">Units</th>
                      <th scope="col" className="py-2 text-right">Sales</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#171717]/8">
                    {analytics.categoryPerformance.map((cat) => (
                      <tr key={cat.category}>
                        <td className="py-2.5 font-medium text-[#171717]">{cat.category}</td>
                        <td className="py-2.5 tabular-nums">{cat.quantity}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums">
                          {formatINR(cat.revenuePaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>

          {analytics.kitchenPreparation && <KitchenPreparation report={analytics.kitchenPreparation} />}
          {analytics.weekdayDemand && <WeekdayDemand demand={analytics.weekdayDemand} />}

          {/* Peak Hours */}
          <Card className="p-6 space-y-4">
            <h2 className="text-sm font-semibold text-[#171717]">Peak dining hours (00:00 – 23:00)</h2>
            <div className="grid grid-cols-12 sm:grid-cols-24 gap-1.5 items-end h-28 pt-4">
              {analytics.peakHours.map((h) => (
                <div key={h.hour} className="flex flex-col items-center gap-1 h-full justify-end">
                  <div
                    title={`${h.hour}:00 — ${h.orders} order(s)`}
                    className="w-full rounded-t bg-[#c2410c]/85 min-h-[3px]"
                    style={{
                      height: `${h.orders > 0 ? Math.max(12, Math.round((h.orders / maxPeak) * 100)) : 4}%`,
                      opacity: h.orders > 0 ? 1 : 0.2,
                    }}
                  />
                  <span className="text-[10px] font-mono text-[#737373]">{h.hour}</span>
                </div>
              ))}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
