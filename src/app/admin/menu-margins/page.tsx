'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ChartNoAxesColumn, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui/primitives';

interface MarginIssue {
  code: string;
  message: string;
  ingredientId?: string;
}
interface MarginRow {
  menuItemId: string;
  name: string;
  pricePaise: number;
  netSellingPricePaise: number;
  recipeCostPaise: number | null;
  grossProfitPaise: number | null;
  marginPercent: number | null;
  ingredientCostPercent: number | null;
  complete: boolean;
  issues: MarginIssue[];
}
interface MarginPayload {
  restaurantId: string;
  currency: string;
  pricesIncludeTax: boolean;
  targetCostPercent: number;
  canEditTarget: boolean;
  rows: MarginRow[];
  summary: {
    items: number;
    complete: number;
    incomplete: number;
    aboveTarget: number;
    averageMarginPercent: number | null;
    averageIngredientCostPercent: number | null;
  };
}
type MarginFilter = 'all' | 'complete' | 'incomplete' | 'above-target';
type MarginSort = 'margin-low' | 'margin-high' | 'cost-high' | 'cost-low' | 'name';

function money(paise: number | null, currency: string): string {
  if (paise === null) return '—';
  const amount = paise / 100;
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function percent(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(2)}%`;
}

export default function AdminMenuMarginsPage() {
  const [data, setData] = useState<MarginPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [target, setTarget] = useState('35');
  const [filter, setFilter] = useState<MarginFilter>('all');
  const [sort, setSort] = useState<MarginSort>('margin-low');
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await fetch('/api/admin/menu-margins', { cache: 'no-store' });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || 'Could not load menu margin estimates');
      const next = json as MarginPayload;
      setData(next);
      setTarget(String(next.targetCostPercent));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load margin estimates');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const sorted = useMemo(() => {
    if (!data) return [];
    return data.rows.filter((row) => {
      if (search.trim() && !row.name.toLowerCase().includes(search.trim().toLowerCase())) return false;
      if (filter === 'complete') return row.complete;
      if (filter === 'incomplete') return !row.complete;
      if (filter === 'above-target') return row.complete && (row.ingredientCostPercent ?? 0) > data.targetCostPercent;
      return true;
    }).sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name);
      // Incomplete rows always sort last rather than acquiring an attractive zero margin/cost.
      if (a.complete !== b.complete) return a.complete ? -1 : 1;
      if (sort === 'margin-low') return (a.marginPercent ?? 0) - (b.marginPercent ?? 0);
      if (sort === 'margin-high') return (b.marginPercent ?? 0) - (a.marginPercent ?? 0);
      if (sort === 'cost-high') return (b.recipeCostPaise ?? 0) - (a.recipeCostPaise ?? 0);
      return (a.recipeCostPaise ?? 0) - (b.recipeCostPaise ?? 0);
    });
  }, [data, filter, search, sort]);

  const saveTarget = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = Number(target);
    if (!Number.isFinite(value) || target.trim() === '' || value < 0 || value > 100) {
      setError('Target must be between 0 and 100 percent.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/admin/menu-margins', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetCostPercent: value }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || 'Could not update target');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update target');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Spinner label="Loading menu cost and margin estimates..." />;

  return (
    <div className="max-w-7xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/admin/inventory" className="inline-flex items-center gap-1 text-xs font-medium text-[#c2410c]">
            <ArrowLeft className="h-3.5 w-3.5" /> Inventory &amp; recipes
          </Link>
          <h1 className="mt-1 text-2xl font-semibold text-[#171717]">Menu item profit margins</h1>
          <p className="mt-1 text-sm text-[#525252]">
            Current estimated ingredient-level margins per dish — not accounting profit.
          </p>
        </div>
        <Button variant="outline" onClick={() => void load()}>
          <RefreshCw className="h-4 w-4" /> Refresh costs
        </Button>
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { label: 'Complete recipes', value: `${data.summary.complete} / ${data.summary.items}` },
              { label: 'Missing cost or recipe', value: data.summary.incomplete },
              { label: 'Above cost target', value: data.summary.aboveTarget },
              { label: 'Average estimated margin', value: percent(data.summary.averageMarginPercent) },
            ].map((metric) => (
              <Card key={metric.label} className="p-4">
                <p className="text-xs text-[#737373]">{metric.label}</p>
                <p className="mt-2 text-2xl font-semibold tabular-nums text-[#171717]">{metric.value}</p>
              </Card>
            ))}
          </div>

          <Card className="p-4 space-y-3">
            <form className="flex flex-wrap items-end gap-3" onSubmit={saveTarget}>
              <label className="block space-y-1.5 text-xs font-medium text-[#525252]">
                Ingredient cost target (% of pre-tax selling price)
                <input type="number" min="0" max="100" step="0.01"
                  value={target} onChange={(event) => setTarget(event.target.value)}
                  disabled={!data.canEditTarget}
                  className="block h-10 w-36 rounded-lg border border-[#171717]/15 bg-white px-3 text-sm text-[#171717]" />
              </label>
              {data.canEditTarget ? (
                <Button type="submit" loading={saving}>Save restaurant target</Button>
              ) : (
                <span className="pb-3 text-xs text-[#737373]">Only the owner can change this target.</span>
              )}
            </form>
            <p className="text-xs text-[#737373]">
              The target is an owner-defined warning threshold, not an industry benchmark.
              Items above {percent(data.targetCostPercent)} ingredient cost are flagged;
              incomplete estimates are excluded from the above-target count.
            </p>
          </Card>

          <Card className="space-y-4 p-4">
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex-1 min-w-44 space-y-1.5 text-xs font-medium text-[#525252]">
                Search menu items
                <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
                  placeholder="Dish name"
                  className="block h-10 w-full rounded-lg border border-[#171717]/15 bg-white px-3 text-sm" />
              </label>
              <label className="space-y-1.5 text-xs font-medium text-[#525252]">
                <span className="flex items-center gap-1"><SlidersHorizontal className="h-3.5 w-3.5" /> Filter</span>
                <select value={filter} onChange={(event) => setFilter(event.target.value as MarginFilter)}
                  className="block h-10 rounded-lg border border-[#171717]/15 bg-white px-3 text-sm">
                  <option value="all">All items</option>
                  <option value="complete">Complete only</option>
                  <option value="incomplete">Missing data</option>
                  <option value="above-target">Above target</option>
                </select>
              </label>
              <label className="space-y-1.5 text-xs font-medium text-[#525252]">
                Sort by
                <select value={sort} onChange={(event) => setSort(event.target.value as MarginSort)}
                  className="block h-10 rounded-lg border border-[#171717]/15 bg-white px-3 text-sm">
                  <option value="margin-low">Margin: lowest first</option>
                  <option value="margin-high">Margin: highest first</option>
                  <option value="cost-high">Ingredient cost: highest first</option>
                  <option value="cost-low">Ingredient cost: lowest first</option>
                  <option value="name">Item name</option>
                </select>
              </label>
            </div>

            {sorted.length === 0 ? (
              <EmptyState icon={<ChartNoAxesColumn className="h-8 w-8" />}
                title="No menu items match this view"
                subtitle="Add a menu item or change the search and filters." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-left text-xs">
                  <caption className="sr-only">Estimated ingredient costs, profit and margin for current menu items</caption>
                  <thead className="border-b bg-[#fafafa] text-[#525252]">
                    <tr>
                      <th scope="col" className="p-3">Menu item</th>
                      <th scope="col" className="p-3 text-right">Menu price</th>
                      <th scope="col" className="p-3 text-right">Pre-tax basis</th>
                      <th scope="col" className="p-3 text-right">Ingredient cost</th>
                      <th scope="col" className="p-3 text-right">Gross profit</th>
                      <th scope="col" className="p-3 text-right">Gross margin</th>
                      <th scope="col" className="p-3 text-right">Cost %</th>
                      <th scope="col" className="p-3">Estimate quality</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {sorted.map((row) => {
                      const above = row.complete && (row.ingredientCostPercent ?? 0) > data.targetCostPercent;
                      return (
                        <tr key={row.menuItemId} className="align-top">
                          <th scope="row" className="p-3 font-medium text-[#171717]">{row.name}</th>
                          <td className="p-3 text-right font-mono tabular-nums">{money(row.pricePaise, data.currency)}</td>
                          <td className="p-3 text-right font-mono tabular-nums">{money(row.netSellingPricePaise, data.currency)}</td>
                          <td className="p-3 text-right font-mono tabular-nums">{money(row.recipeCostPaise, data.currency)}</td>
                          <td className="p-3 text-right font-mono tabular-nums">{money(row.grossProfitPaise, data.currency)}</td>
                          <td className="p-3 text-right font-mono tabular-nums">{percent(row.marginPercent)}</td>
                          <td className="p-3 text-right font-mono tabular-nums">{percent(row.ingredientCostPercent)}</td>
                          <td className="p-3">
                            {row.complete ? (
                              <Badge tone={above ? 'amber' : 'green'}>
                                {above ? 'Above target' : 'Complete'}
                              </Badge>
                            ) : (
                              <div className="space-y-1">
                                <Badge tone="red">Missing cost data</Badge>
                                <ul className="list-disc pl-4 text-xs text-[#9a3412]">
                                  {row.issues.map((issue, index) => (
                                    <li key={`${issue.code}-${issue.ingredientId ?? index}`}>{issue.message}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <p className="text-xs leading-relaxed text-[#525252]">
            <strong>Method:</strong> Recipe quantities × current ingredient unit costs, rounded once to the nearest
            { ' ' }1/100 of {data.currency} per dish. Gross profit = pre-tax selling-price basis − recipe cost;
            gross margin = gross profit ÷ pre-tax selling-price basis × 100. If menu prices include tax,
            included tax is removed using the restaurant tax rate; otherwise menu price is the pre-tax basis.
            The unweighted average shown above covers only complete recipes. Taxes, service charges,
            packaging, labour, payment fees, discounts, waste and customization options are not included
            as costs. This is a current estimate, not historical order profitability.
            Recipe and cost edits never recalculate saved orders or receipts.
          </p>
        </>
      )}
    </div>
  );
}
