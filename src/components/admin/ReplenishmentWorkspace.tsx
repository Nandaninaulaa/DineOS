'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { calculateReplenishmentQuantity, createReplenishmentDrafts, type ReplenishmentSuggestion } from '@/services/inventory/replenishment';

type EditableSuggestion = ReplenishmentSuggestion & { selected: boolean; draftCreated?: boolean };

export function ReplenishmentWorkspace() {
  const inFlight = useRef(false);
  const [rows, setRows] = useState<EditableSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/procurement/replenishment', { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Could not load replenishment suggestions.');
      setRows((payload.suggestions ?? []).map((row: ReplenishmentSuggestion) => ({
        ...row,
        selected: Boolean(row.supplierId) && row.suggestedQuantity > 0,
      })));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load replenishment suggestions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const selectedRows = useMemo(() => rows.filter((row) => row.selected && !row.draftCreated && row.suggestedQuantity > 0), [rows]);
  const rowsWithoutSupplier = rows.filter((row) => !row.supplierId);
  const grouped = useMemo(() => {
    const groups = new Map<string, EditableSuggestion[]>();
    for (const row of selectedRows) {
      if (!row.supplierId) continue;
      const group = groups.get(row.supplierId) ?? [];
      group.push(row);
      groups.set(row.supplierId, group);
    }
    return groups;
  }, [selectedRows]);

  function updateRow(id: string, changes: Partial<EditableSuggestion>) {
    setRows((current) => current.map((row) => {
      if (row.ingredientId !== id) return row;
      const next = { ...row, ...changes };
      if (changes.targetQuantity !== undefined) {
        next.suggestedQuantity = calculateReplenishmentQuantity(
          Number(changes.targetQuantity), row.currentQuantity, row.openOrderQuantity
        );
      }
      return next;
    }));
  }

  async function createDraftOrders() {
    if (grouped.size === 0 || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setMessage('');
    setError('');
    let created = 0;
    try {
      await createReplenishmentDrafts(grouped, async (supplierId, items) => {
        const response = await fetch('/api/admin/procurement/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            supplierId,
            expectedDate: null,
            notes: 'Draft created from low-stock replenishment suggestions. Review before submitting.',
            lines: items.map((item) => ({
              ingredientId: item.ingredientId,
              quantity: item.suggestedQuantity,
              unitCostPaise: item.costPerUnitPaise,
            })),
          }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Could not create a draft purchase order.');
      }, (_supplierId, items) => {
        created += 1;
        const ids = new Set(items.map((item) => item.ingredientId));
        setRows((current) => current.map((row) => ids.has(row.ingredientId)
          ? { ...row, selected: false, draftCreated: true } : row));
      });
      setMessage(`Created ${created} draft purchase order${created === 1 ? '' : 's'}. No orders were submitted.`);
      // Keep confirmed drafts excluded until an explicit refresh.
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create draft purchase orders.');
      if (created > 0) setMessage(`Created ${created} draft purchase order(s) before the error. Review them in Purchase orders.`);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
    <header className="space-y-2">
      <p className="text-sm font-medium text-neutral-500">Procurement / Replenishment</p>
      <h1 className="text-2xl font-semibold text-neutral-950">Replenishment suggestions</h1>
      <p className="max-w-3xl text-sm text-neutral-600">
        Review low-stock ingredients, account for quantities already on submitted purchase orders,
        adjust targets and quantities, then create draft purchase orders. Nothing is submitted automatically.
      </p>
    </header>

    <section className="rounded-xl border border-neutral-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-medium text-neutral-900">{selectedRows.length} selected ingredient(s)</p>
          <p className="text-xs text-neutral-500">Drafts will be grouped by the supplier explicitly recorded on each ingredient.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void load()} disabled={loading || saving}
            className="rounded-lg border border-neutral-300 px-3 py-2 text-sm disabled:opacity-50">Refresh</button>
          <button type="button" onClick={() => void createDraftOrders()} disabled={saving || grouped.size === 0}
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
            {saving ? 'Creating drafts…' : `Create ${grouped.size} draft PO(s)`}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="mt-3 rounded-lg bg-green-50 p-3 text-sm text-green-800">{message}</p>}
      {rowsWithoutSupplier.length > 0 && <p className="mt-3 text-sm text-amber-700">
        {rowsWithoutSupplier.length} ingredient(s) have no unique matching active supplier and cannot be added to a draft PO. Add or correct the supplier on the ingredient first.
      </p>}
    </section>

    {loading ? <p className="py-10 text-center text-sm text-neutral-500">Loading suggestions…</p>
      : rows.length === 0 ? <div className="rounded-xl border border-dashed border-neutral-300 p-10 text-center">
        <h2 className="font-medium">No ingredients below their reorder thresholds</h2>
        <p className="mt-1 text-sm text-neutral-500">Ingredients without a configured positive threshold are not included.</p>
      </div> : <div className="space-y-3">
        {rows.map((row) => <article key={row.ingredientId} className="rounded-xl border border-neutral-200 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <label className="flex min-w-0 items-start gap-3">
              <input type="checkbox" checked={row.selected} disabled={saving || row.draftCreated || !row.supplierId || row.suggestedQuantity <= 0}
                onChange={(event) => updateRow(row.ingredientId, { selected: event.target.checked })}
                className="mt-1 h-4 w-4" />
              <span className="min-w-0">
                <span className="block font-semibold text-neutral-900">{row.ingredientName}</span>
                <span className="block text-xs text-neutral-500">{row.supplierMatchAmbiguous ? 'Ambiguous supplier name — correct supplier records before ordering' : row.supplierName ? `Supplier: ${row.supplierName}` : 'No supplier explicitly associated'}</span>
              </span>
            </label>
            <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">{row.draftCreated ? 'Draft created' : 'Low stock'}</span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-4">
            <div><p className="text-xs text-neutral-500">Current usable stock</p><p className="font-medium">{row.currentQuantity} {row.unit}</p></div>
            <div><p className="text-xs text-neutral-500">Reorder threshold</p><p className="font-medium">{row.reorderThreshold} {row.unit}</p></div>
            <div><p className="text-xs text-neutral-500">Open PO outstanding</p><p className="font-medium">{row.openOrderQuantity} {row.unit}</p></div>
            <div><p className="text-xs text-neutral-500">Recent average / day</p>
              <p className="font-medium">{row.usageHistorySufficient ? `${row.recentAverageDailyUsage} ${row.unit}` : 'Insufficient history'}</p>
              <p className="text-xs text-neutral-500">{row.usageOrderCount} fulfilled order(s) in last 30 days</p>
            </div>
          </div>

          {row.incompatibleOpenOrderUnits.length > 0 && <p className="mt-3 text-xs text-amber-700">
            Outstanding PO line unit(s) {row.incompatibleOpenOrderUnits.join(', ')} do not match {row.unit}; they were not subtracted.
          </p>}

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              <span className="mb-1 block text-neutral-600">Target stock ({row.unit})</span>
              <input type="number" disabled={saving || row.draftCreated} min={0} step="0.001" value={row.targetQuantity}
                onChange={(event) => updateRow(row.ingredientId, { targetQuantity: Math.max(0, Number(event.target.value)) })}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2" />
            </label>
            <div className="text-sm">
              <span className="mb-1 block text-neutral-600">Suggested purchase quantity ({row.unit})</span>
              <input type="number" disabled={saving || row.draftCreated} min={0} step="0.001" value={row.suggestedQuantity}
                onChange={(event) => updateRow(row.ingredientId, { suggestedQuantity: Math.max(0, Number(event.target.value)) })}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-semibold" />
              <p className="mt-1 text-xs text-neutral-500">Editable quantity; initially calculated as target − current stock − outstanding open PO quantity.</p>
            </div>
          </div>
        </article>)}
      </div>}
  </main>;
}
