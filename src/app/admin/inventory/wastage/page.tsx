'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatDateTime, formatINR } from '@/lib/utils';

type Reason = 'SPOILAGE' | 'EXPIRY' | 'DAMAGE' | 'PREPARATION_ERROR' | 'OTHER';

interface IngredientOption {
  id: string;
  name: string;
  unit: string;
  currentQuantity: number;
}

interface ReportGroup {
  key: string;
  label: string;
  unit: string | null;
  eventCount: number;
  quantity: number;
  estimatedCostPaise: number | null;
  costedEvents: number;
}

interface WastageEvent {
  id: string;
  ingredientId: string;
  ingredientName: string;
  unit: string;
  reason: Reason;
  quantity: number;
  notes: string | null;
  actor: string | null;
  createdAt: string;
  costPerUnitPaise: number | null;
}

interface Report {
  totals: {
    eventCount: number;
    quantityByUnit: Array<{ unit: string; quantity: number }>;
    estimatedCostPaise: number | null;
    costedEvents: number;
  };
  byIngredient: ReportGroup[];
  byReason: ReportGroup[];
  events: WastageEvent[];
}

const EMPTY_REPORT: Report = {
  totals: { eventCount: 0, quantityByUnit: [], estimatedCostPaise: null, costedEvents: 0 },
  byIngredient: [],
  byReason: [],
  events: [],
};

const REASONS: Array<{ value: Reason; label: string }> = [
  { value: 'SPOILAGE', label: 'Spoilage' },
  { value: 'EXPIRY', label: 'Expired stock' },
  { value: 'DAMAGE', label: 'Damage' },
  { value: 'PREPARATION_ERROR', label: 'Preparation error' },
  { value: 'OTHER', label: 'Other' },
];

const reasonLabel = (reason: Reason) =>
  REASONS.find((item) => item.value === reason)?.label ?? 'Other';

function Cost({ value }: { value: number | null }) {
  return <>{value === null ? 'Not available' : formatINR(value)}</>;
}

export default function InventoryWastagePage() {
  const [ingredients, setIngredients] = useState<IngredientOption[]>([]);
  const [report, setReport] = useState<Report>(EMPTY_REPORT);
  const [ingredientId, setIngredientId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState<Reason>('SPOILAGE');
  const [notes, setNotes] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const loadReport = useCallback(async () => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const query = params.toString();
    const response = await fetch(
      `/api/admin/inventory/wastage${query ? `?${query}` : ''}`,
      { cache: 'no-store' }
    );
    const json = await response.json();
    if (!response.ok) throw new Error(json.error || 'Could not load wastage report');
    setReport(json);
  }, [from, to]);

  const loadIngredients = useCallback(async () => {
    const response = await fetch('/api/admin/inventory', { cache: 'no-store' });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error || 'Could not load inventory');
    const rows = (json.ingredients || []) as IngredientOption[];
    setIngredients(rows);
    setIngredientId((current) => current || rows[0]?.id || '');
  }, []);

  const refresh = useCallback(async () => {
    setError('');
    try {
      await Promise.all([loadIngredients(), loadReport()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load wastage data');
    } finally {
      setLoading(false);
    }
  }, [loadIngredients, loadReport]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const selectedIngredient = ingredients.find((item) => item.id === ingredientId);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch('/api/admin/inventory/wastage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ingredientId,
          quantity: Number(quantity),
          reason,
          notes,
        }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || 'Could not record wastage');
      setQuantity('');
      setNotes('');
      await Promise.all([loadIngredients(), loadReport()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record wastage');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="py-16 text-center text-sm text-[#737373]">Loading wastage report…</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/admin/inventory" className="text-xs font-medium text-[#c2410c] hover:underline">
            ← Back to inventory
          </Link>
          <h1 className="mt-2 text-2xl font-medium text-[#171717]">Inventory wastage</h1>
          <p className="mt-1 text-sm text-[#525252]">
            Record stock losses and understand which ingredients and causes drive wastage.
          </p>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <section className="rounded-xl border border-[#171717]/10 bg-white p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#171717]">Record wastage</h2>
        <p className="mt-1 text-xs text-[#737373]">
          This records a WASTAGE movement and deducts stock atomically. The movement cannot be edited later.
        </p>
        <form onSubmit={handleSubmit} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="space-y-1 text-xs font-medium text-[#525252]">
            Ingredient
            <select
              required
              value={ingredientId}
              onChange={(event) => setIngredientId(event.target.value)}
              className="h-10 w-full rounded-lg border border-[#171717]/15 bg-white px-3 text-sm text-[#171717]"
            >
              {ingredients.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} ({item.currentQuantity} {item.unit})
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-[#525252]">
            Quantity {selectedIngredient ? `(${selectedIngredient.unit})` : ''}
            <input
              required
              type="number"
              min="0.001"
              step="0.001"
              max={selectedIngredient?.currentQuantity}
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              className="h-10 w-full rounded-lg border border-[#171717]/15 px-3 text-sm text-[#171717]"
              placeholder="0.000"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-[#525252]">
            Reason
            <select
              value={reason}
              onChange={(event) => setReason(event.target.value as Reason)}
              className="h-10 w-full rounded-lg border border-[#171717]/15 bg-white px-3 text-sm text-[#171717]"
            >
              {REASONS.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-[#525252]">
            Notes (optional)
            <input
              maxLength={300}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              className="h-10 w-full rounded-lg border border-[#171717]/15 px-3 text-sm text-[#171717]"
              placeholder="Additional context"
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={submitting || ingredients.length === 0}
              className="h-10 w-full rounded-lg bg-[#171717] px-4 text-sm font-medium text-white hover:bg-[#333] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Recording…' : 'Record wastage'}
            </button>
          </div>
        </form>
        {ingredients.length === 0 && (
          <p className="mt-3 text-xs text-[#737373]">Add an ingredient before recording wastage.</p>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#171717]">Wastage analysis</h2>
            <p className="text-xs text-[#737373]">Only WASTAGE movements are included in these totals.</p>
          </div>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void loadReport().catch((err) =>
                setError(err instanceof Error ? err.message : 'Could not load report')
              );
            }}
          >
            <label className="space-y-1 text-xs text-[#525252]">
              From
              <input
                type="date"
                value={from}
                max={to || undefined}
                onChange={(event) => setFrom(event.target.value)}
                className="block h-9 rounded-lg border border-[#171717]/15 px-2 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs text-[#525252]">
              To
              <input
                type="date"
                value={to}
                min={from || undefined}
                onChange={(event) => setTo(event.target.value)}
                className="block h-9 rounded-lg border border-[#171717]/15 px-2 text-sm"
              />
            </label>
            <button
              type="submit"
              className="h-9 rounded-lg border border-[#171717]/15 px-3 text-xs font-medium text-[#171717] hover:bg-[#f4f4f5]"
            >
              Apply range
            </button>
          </form>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-[#171717]/10 bg-white p-4">
            <p className="text-xs text-[#737373]">Wastage events</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{report.totals.eventCount}</p>
          </div>
          <div className="rounded-xl border border-[#171717]/10 bg-white p-4">
            <p className="text-xs text-[#737373]">Quantity wasted</p>
            <p className="mt-1 text-lg font-semibold tabular-nums">
              {report.totals.quantityByUnit.length === 0
                ? '0'
                : report.totals.quantityByUnit
                    .map((item) => `${item.quantity.toFixed(3)} ${item.unit}`)
                    .join(' · ')}
            </p>
          </div>
          <div className="rounded-xl border border-[#171717]/10 bg-white p-4">
            <p className="text-xs text-[#737373]">Estimated cost</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              <Cost value={report.totals.estimatedCostPaise} />
            </p>
          </div>
          <div className="rounded-xl border border-[#171717]/10 bg-white p-4">
            <p className="text-xs text-[#737373]">Events with cost data</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {report.totals.costedEvents} / {report.totals.eventCount}
            </p>
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="overflow-hidden rounded-xl border border-[#171717]/10 bg-white">
            <div className="border-b border-[#171717]/8 px-4 py-3">
              <h3 className="text-sm font-semibold">By ingredient</h3>
            </div>
            {report.byIngredient.length === 0 ? (
              <p className="p-4 text-sm text-[#737373]">No wastage in this date range.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#fafafa] text-[#737373]">
                    <tr><th className="px-4 py-2">Ingredient</th><th className="px-4 py-2">Quantity</th><th className="px-4 py-2">Events</th><th className="px-4 py-2">Cost</th></tr>
                  </thead>
                  <tbody className="divide-y divide-[#171717]/8">
                    {report.byIngredient.map((item) => (
                      <tr key={item.key}>
                        <td className="px-4 py-3 font-medium">{item.label}</td>
                        <td className="px-4 py-3 tabular-nums">{item.quantity.toFixed(3)} {item.unit}</td>
                        <td className="px-4 py-3 tabular-nums">{item.eventCount}</td>
                        <td className="px-4 py-3"><Cost value={item.estimatedCostPaise} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="overflow-hidden rounded-xl border border-[#171717]/10 bg-white">
            <div className="border-b border-[#171717]/8 px-4 py-3">
              <h3 className="text-sm font-semibold">By reason</h3>
            </div>
            {report.byReason.length === 0 ? (
              <p className="p-4 text-sm text-[#737373]">No wastage in this date range.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#fafafa] text-[#737373]">
                    <tr><th className="px-4 py-2">Reason</th><th className="px-4 py-2">Quantity</th><th className="px-4 py-2">Events</th><th className="px-4 py-2">Cost</th></tr>
                  </thead>
                  <tbody className="divide-y divide-[#171717]/8">
                    {report.byReason.map((item) => (
                      <tr key={item.key}>
                        <td className="px-4 py-3 font-medium">{item.label}</td>
                        <td className="px-4 py-3 tabular-nums">{item.quantity.toFixed(3)} {item.unit}</td>
                        <td className="px-4 py-3 tabular-nums">{item.eventCount}</td>
                        <td className="px-4 py-3"><Cost value={item.estimatedCostPaise} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-[#171717]/10 bg-white">
        <div className="border-b border-[#171717]/8 px-4 py-3">
          <h2 className="text-sm font-semibold">Wastage movement history</h2>
        </div>
        {report.events.length === 0 ? (
          <p className="p-4 text-sm text-[#737373]">No wastage movements recorded for this range.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#fafafa] text-[#737373]">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Ingredient</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Quantity</th>
                  <th className="px-4 py-3">Estimated cost</th>
                  <th className="px-4 py-3">Recorded by</th>
                  <th className="px-4 py-3">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#171717]/8">
                {report.events.map((item) => (
                  <tr key={item.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-[#737373]">{formatDateTime(item.createdAt)}</td>
                    <td className="px-4 py-3 font-medium">{item.ingredientName}</td>
                    <td className="px-4 py-3">{reasonLabel(item.reason)}</td>
                    <td className="whitespace-nowrap px-4 py-3 tabular-nums">{item.quantity.toFixed(3)} {item.unit}</td>
                    <td className="px-4 py-3">
                      <Cost value={item.costPerUnitPaise === null ? null : Math.round(item.quantity * item.costPerUnitPaise)} />
                    </td>
                    <td className="px-4 py-3">{item.actor || '—'}</td>
                    <td className="max-w-56 px-4 py-3 text-[#737373]">{item.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
