'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { compatibleCostUnits, convertQuantity } from '@/services/inventory/margins';
import { BookOpen, Download, History, Package, Plus, SlidersHorizontal } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  Select,
  Spinner,
} from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { formatDateTime, formatINR } from '@/lib/utils';

interface IngredientRow {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  costPerUnitPaise: number;
  supplier: string | null;
  currentQuantity: number;
  lowStockThreshold: number;
  isLowStock: boolean;
}

interface RecipeRow {
  id: string;
  menuItemId: string;
  menuItemName: string;
  instructions: string | null;
  ingredients: Array<{
    id: string;
    ingredientId: string;
    ingredientName: string;
    unit: string;
    quantityRequired: string;
  }>;
}

interface MovementRow {
  id: string;
  ingredientName: string;
  unit: string;
  movementType: string;
  wastageReason: string | null;
  quantityDelta: string;
  balanceAfter: string;
  notes: string | null;
  createdAt: string;
}

export default function AdminInventoryPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'STOCK' | 'RECIPES' | 'HISTORY'>('STOCK');
  const [ingredients, setIngredients] = useState<IngredientRow[]>([]);
  const [recipes, setRecipes] = useState<RecipeRow[]>([]);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [menuItems, setMenuItems] = useState<Array<{ id: string; name: string }>>([]);

  // Add ingredient modal
  const [addOpen, setAddOpen] = useState(false);
  const [newIng, setNewIng] = useState({
    name: '',
    sku: '',
    unit: 'kg',
    costRupees: '100',
    supplier: '',
    initialQuantity: '10',
    lowStockThreshold: '2',
  });

  // Adjust stock modal
  const [adjustTarget, setAdjustTarget] = useState<IngredientRow | null>(null);
  const [adjustType, setAdjustType] = useState<'RESTOCK' | 'ADJUSTMENT' | 'WASTAGE'>('RESTOCK');
  const [adjustDelta, setAdjustDelta] = useState('5');
  const [adjustThreshold, setAdjustThreshold] = useState('');
  const [adjustNotes, setAdjustNotes] = useState('');
  const [adjustWastageReason, setAdjustWastageReason] = useState<
    'SPOILAGE' | 'EXPIRY' | 'DAMAGE' | 'PREPARATION_ERROR' | 'OTHER'
  >('SPOILAGE');

  // Recipe modal
  const [recipeOpen, setRecipeOpen] = useState(false);
  const [recipeDishId, setRecipeDishId] = useState('');
  const [recipeInstructions, setRecipeInstructions] = useState('');
  const [recipeLines, setRecipeLines] = useState<
    Array<{ ingredientId: string; quantityRequired: string; quantityUnit: string }>
  >([]);

  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState<'stock' | 'movements' | null>(null);
  const [exportFrom, setExportFrom] = useState('');
  const [exportTo, setExportTo] = useState('');

  const loadData = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/inventory', { cache: 'no-store' });
      const json = await res.json();
      if (res.ok) {
        setIngredients(json.ingredients || []);
        setRecipes(json.recipes || []);
        setMovements(json.movements || []);
        setMenuItems(json.menuItems || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void loadData(), 0);
    return () => clearTimeout(t);
  }, [loadData]);

  const handleCreateIngredient = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newIng.name,
          sku: newIng.sku,
          unit: newIng.unit,
          costPerUnitPaise: Math.round(Number(newIng.costRupees || 0) * 100),
          supplier: newIng.supplier,
          initialQuantity: Number(newIng.initialQuantity || 0),
          lowStockThreshold: Number(newIng.lowStockThreshold || 0),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not add ingredient', kind: 'error' });
        return;
      }
      toast({ title: `Added ${newIng.name}`, kind: 'success' });
      setAddOpen(false);
      setNewIng({
        name: '',
        sku: '',
        unit: 'kg',
        costRupees: '100',
        supplier: '',
        initialQuantity: '10',
        lowStockThreshold: '2',
      });
      await loadData();
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/admin/inventory/${adjustTarget.id}/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          movementType: adjustType,
          quantityDelta: Number(adjustDelta),
          lowStockThreshold: adjustThreshold ? Number(adjustThreshold) : undefined,
          notes: adjustNotes,
          wastageReason: adjustType === 'WASTAGE' ? adjustWastageReason : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Stock update failed', kind: 'error' });
        return;
      }
      toast({ title: `Updated stock for ${adjustTarget.name}`, kind: 'success' });
      setAdjustTarget(null);
      await loadData();
    } finally {
      setSubmitting(false);
    }
  };

  const openRecipeModal = (existing?: RecipeRow) => {
    if (existing) {
      setRecipeDishId(existing.menuItemId);
      setRecipeInstructions(existing.instructions || '');
      setRecipeLines(
        existing.ingredients.map((ri) => ({
          ingredientId: ri.ingredientId,
          quantityRequired: ri.quantityRequired,
          quantityUnit: ri.unit.trim().toLowerCase(),
        }))
      );
    } else {
      setRecipeDishId(menuItems[0]?.id || '');
      setRecipeInstructions('');
      setRecipeLines(
        ingredients[0] ? [{ ingredientId: ingredients[0].id, quantityRequired: '0.200', quantityUnit: ingredients[0].unit.trim().toLowerCase() }] : []
      );
    }
    setRecipeOpen(true);
  };

  const handleSaveRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          menuItemId: recipeDishId,
          instructions: recipeInstructions,
          ingredients: recipeLines.map((l) => ({
            ingredientId: l.ingredientId,
            quantityRequired: Number(l.quantityRequired),
            quantityUnit: l.quantityUnit,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not save recipe', kind: 'error' });
        return;
      }
      toast({ title: 'Recipe saved', kind: 'success' });
      setRecipeOpen(false);
      await loadData();
    } finally {
      setSubmitting(false);
    }
  };

  const handleExport = async (type: 'stock' | 'movements') => {
    setExporting(type);
    try {
      const params = new URLSearchParams({ type });
      if (type === 'movements') {
        if (exportFrom) params.set('from', exportFrom);
        if (exportTo) params.set('to', exportTo);
      }
      const res = await fetch(`/api/admin/inventory/export?${params.toString()}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        toast({ title: json?.error || 'Export failed', kind: 'error' });
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const filename =
        disposition.match(/filename="([^"]+)"/)?.[1] || `dineos-inventory-${type}.csv`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      // Delay revoking so the browser has started the download first.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: 'CSV export downloaded', kind: 'success' });
    } catch {
      toast({ title: 'Export failed', kind: 'error' });
    } finally {
      setExporting(null);
    }
  };

  if (loading) return <Spinner label="Loading inventory and recipes..." />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Inventory &amp; recipes</h1>
          <p className="text-sm text-[#525252]">
            Ingredient-level stock tracking, automated deductions on order acceptance, and low-stock
            alerts
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link href="/admin/inventory/batches" className="inline-flex min-h-9 items-center rounded-lg border border-[#171717]/15 px-3 text-xs font-medium text-[#525252] hover:bg-[#f4f4f5]">
            Batches &amp; expiries
          </Link>
          <a
            href="/admin/inventory/wastage"
            className="inline-flex h-9 items-center rounded-lg border border-[#171717]/15 px-3 text-xs font-medium text-[#525252] hover:bg-[#f4f4f5]"
          >
            Wastage report
          </a>
          <Button
            variant="outline"
            onClick={() => void handleExport('stock')}
            loading={exporting === 'stock'}
          >
            <Download className="h-4 w-4" strokeWidth={1.75} />
            Export stock CSV
          </Button>
          <Link href="/admin/menu-margins" className="inline-flex min-h-10 items-center rounded-lg border border-[#171717]/15 bg-white px-3.5 py-2 text-xs font-semibold text-[#171717] hover:bg-[#fafafa]">
            Profit margins
          </Link>
          <Button variant="outline" onClick={() => openRecipeModal()} disabled={menuItems.length === 0}>
            <BookOpen className="h-4 w-4" strokeWidth={1.75} />
            Configure recipe
          </Button>
          <Button onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            Add ingredient
          </Button>
        </div>
      </div>

      <div className="flex gap-1.5 rounded-lg bg-[#f4f4f5] p-1 w-fit">
        {[
          { id: 'STOCK', label: `Ingredients (${ingredients.length})`, icon: Package },
          { id: 'RECIPES', label: `Recipes (${recipes.length})`, icon: BookOpen },
          { id: 'HISTORY', label: `Stock movements (${movements.length})`, icon: History },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium ${
                tab === t.id ? 'bg-white text-[#171717] shadow-xs' : 'text-[#525252]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
              {t.label}
            </button>
          );
        })}
      </div>

      {tab === 'STOCK' && (
        ingredients.length === 0 ? (
          <EmptyState
            title="No ingredients configured"
            subtitle="Add raw ingredients like Paneer, Basmati Rice, or Butter to enable recipe stock tracking."
            action={<Button onClick={() => setAddOpen(true)}>Add first ingredient</Button>}
          />
        ) : (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Ingredient inventory levels</caption>
                <thead className="bg-[#fafafa] text-xs font-medium text-[#737373] border-b border-[#171717]/8">
                  <tr>
                    <th scope="col" className="px-4 py-3">Ingredient</th>
                    <th scope="col" className="px-4 py-3">Unit cost</th>
                    <th scope="col" className="px-4 py-3">On hand</th>
                    <th scope="col" className="px-4 py-3">Threshold</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#171717]/8">
                  {ingredients.map((ing) => (
                    <tr key={ing.id} className="hover:bg-[#fafafa]">
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#171717]">{ing.name}</p>
                        <p className="text-xs text-[#737373]">
                          {[ing.sku, ing.supplier].filter(Boolean).join(' · ') || ing.unit}
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">
                        {formatINR(ing.costPerUnitPaise)} / {ing.unit}
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold tabular-nums">
                        {ing.currentQuantity.toFixed(3)} {ing.unit}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#525252]">
                        {ing.lowStockThreshold.toFixed(3)} {ing.unit}
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone={ing.isLowStock ? 'red' : 'green'}>
                          {ing.isLowStock ? 'Low stock' : 'Healthy'}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setAdjustTarget(ing);
                            setAdjustType('RESTOCK');
                            setAdjustDelta('5');
                            setAdjustThreshold(String(ing.lowStockThreshold));
                            setAdjustNotes('');
                          }}
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Adjust stock
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )
      )}

      {tab === 'RECIPES' && (
        recipes.length === 0 ? (
          <EmptyState
            title="No recipes mapped yet"
            subtitle="Link menu dishes to ingredient quantities for automatic deduction."
            action={<Button onClick={() => openRecipeModal()}>Create recipe</Button>}
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {recipes.map((r) => (
              <Card key={r.id} className="p-5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-[#171717]">{r.menuItemName}</h2>
                    {r.instructions && (
                      <p className="text-xs text-[#525252] mt-0.5">{r.instructions}</p>
                    )}
                  </div>
                  <Button size="sm" variant="outline" onClick={() => openRecipeModal(r)}>
                    Edit
                  </Button>
                </div>
                <ul className="space-y-1 text-xs text-[#525252]">
                  {r.ingredients.map((ri) => (
                    <li key={ri.id} className="flex justify-between border-b border-[#171717]/6 py-1">
                      <span>{ri.ingredientName}</span>
                      <span className="font-mono tabular-nums text-[#171717]">
                        {ri.quantityRequired} {ri.unit}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        )
      )}

      {tab === 'HISTORY' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <Input
              label="From"
              type="date"
              value={exportFrom}
              max={exportTo || undefined}
              onChange={(e) => setExportFrom(e.target.value)}
            />
            <Input
              label="To"
              type="date"
              value={exportTo}
              min={exportFrom || undefined}
              onChange={(e) => setExportTo(e.target.value)}
            />
            <Button
              variant="outline"
              onClick={() => void handleExport('movements')}
              loading={exporting === 'movements'}
            >
              <Download className="h-4 w-4" strokeWidth={1.75} />
              Export movements CSV
            </Button>
          </div>
          {movements.length === 0 ? (
          <EmptyState title="No stock movements recorded" />
        ) : (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Stock movement audit trail</caption>
                <thead className="bg-[#fafafa] text-[#737373] border-b border-[#171717]/8">
                  <tr>
                    <th scope="col" className="px-4 py-3">Ingredient</th>
                    <th scope="col" className="px-4 py-3">Type</th>
                    <th scope="col" className="px-4 py-3">Delta</th>
                    <th scope="col" className="px-4 py-3">Balance</th>
                    <th scope="col" className="px-4 py-3">Notes</th>
                    <th scope="col" className="px-4 py-3">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#171717]/8">
                  {movements.map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-2.5 font-medium text-[#171717]">
                        {m.ingredientName}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone="neutral">{m.movementType.replace(/_/g, ' ')}</Badge>
                        {m.wastageReason && (
                          <p className="mt-1 text-[10px] text-[#737373]">
                            {m.wastageReason.replace(/_/g, ' ')}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">
                        {Number(m.quantityDelta) > 0 ? `+${m.quantityDelta}` : m.quantityDelta}{' '}
                        {m.unit}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">
                        {m.balanceAfter} {m.unit}
                      </td>
                      <td className="px-4 py-2.5 text-[#525252]">{m.notes || '—'}</td>
                      <td className="px-4 py-2.5 text-[#737373]">{formatDateTime(m.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          )}
        </div>
      )}

      {/* Add Ingredient Modal */}
      <Modal isOpen={addOpen} onClose={() => setAddOpen(false)} title="Add ingredient">
        <form onSubmit={handleCreateIngredient} className="space-y-4">
          <Input
            label="Ingredient name"
            required
            value={newIng.name}
            onChange={(e) => setNewIng({ ...newIng, name: e.target.value })}
            placeholder="Paneer"
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Unit (kg, g, l, ml, pcs)"
              required
              value={newIng.unit}
              onChange={(e) => setNewIng({ ...newIng, unit: e.target.value })}
            />
            <Input
              label="Cost per unit (Rs.)"
              type="number"
              step="0.5"
              value={newIng.costRupees}
              onChange={(e) => setNewIng({ ...newIng, costRupees: e.target.value })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Initial stock"
              type="number"
              step="0.001"
              value={newIng.initialQuantity}
              onChange={(e) => setNewIng({ ...newIng, initialQuantity: e.target.value })}
            />
            <Input
              label="Low-stock threshold"
              type="number"
              step="0.001"
              value={newIng.lowStockThreshold}
              onChange={(e) => setNewIng({ ...newIng, lowStockThreshold: e.target.value })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="SKU (optional)"
              value={newIng.sku}
              onChange={(e) => setNewIng({ ...newIng, sku: e.target.value })}
            />
            <Input
              label="Supplier (optional)"
              value={newIng.supplier}
              onChange={(e) => setNewIng({ ...newIng, supplier: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Create ingredient
            </Button>
          </div>
        </form>
      </Modal>

      {/* Adjust Stock Modal */}
      <Modal
        isOpen={Boolean(adjustTarget)}
        onClose={() => setAdjustTarget(null)}
        title={`Update stock: ${adjustTarget?.name || ''}`}
      >
        <form onSubmit={handleAdjustStock} className="space-y-4">
          <Select
            label="Movement type"
            value={adjustType}
            onChange={(e) => setAdjustType(e.target.value as typeof adjustType)}
          >
            <option value="RESTOCK">Restock (+)</option>
            <option value="WASTAGE">Wastage (-)</option>
            <option value="ADJUSTMENT">Manual adjustment (+/-)</option>
          </Select>
          {adjustType === 'WASTAGE' && (
            <Select
              label="Wastage reason"
              value={adjustWastageReason}
              onChange={(e) =>
                setAdjustWastageReason(
                  e.target.value as typeof adjustWastageReason
                )
              }
            >
              <option value="SPOILAGE">Spoilage</option>
              <option value="EXPIRY">Expired stock</option>
              <option value="DAMAGE">Damage</option>
              <option value="PREPARATION_ERROR">Preparation error</option>
              <option value="OTHER">Other</option>
            </Select>
          )}
          <Input
            label={`Quantity (${adjustTarget?.unit || ''})`}
            type="number"
            step="0.001"
            required
            value={adjustDelta}
            onChange={(e) => setAdjustDelta(e.target.value)}
          />
          <Input
            label="Low-stock alert threshold"
            type="number"
            step="0.001"
            value={adjustThreshold}
            onChange={(e) => setAdjustThreshold(e.target.value)}
          />
          <Input
            label="Notes"
            value={adjustNotes}
            onChange={(e) => setAdjustNotes(e.target.value)}
            placeholder="Delivery invoice or audit reason"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAdjustTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Save movement
            </Button>
          </div>
        </form>
      </Modal>

      {/* Recipe Modal */}
      <Modal
        isOpen={recipeOpen}
        onClose={() => setRecipeOpen(false)}
        title="Configure dish recipe"
        description="Ingredients deduct automatically when orders are accepted."
      >
        <form onSubmit={handleSaveRecipe} className="space-y-4">
          <Select
            label="Menu item"
            value={recipeDishId}
            onChange={(e) => setRecipeDishId(e.target.value)}
          >
            {menuItems.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
          <Input
            label="Prep notes (optional)"
            value={recipeInstructions}
            onChange={(e) => setRecipeInstructions(e.target.value)}
          />
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#171717]">Recipe ingredients</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  ingredients[0] &&
                  setRecipeLines((prev) => [
                    ...prev,
                    { ingredientId: ingredients[0].id, quantityRequired: '0.100', quantityUnit: ingredients[0].unit.trim().toLowerCase() },
                  ])
                }
              >
                Add row
              </Button>
            </div>
            <p className="text-xs text-[#737373]">
              Recipe quantities are converted to each ingredient stock unit before saving,
              so stock deductions and cost estimates use the same units.
            </p>
            {recipeLines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-2 gap-2 items-center sm:grid-cols-4">
                <select
                  value={line.ingredientId}
                  onChange={(e) =>
                    setRecipeLines((prev) =>
                      prev.map((l, i) => (i === idx ? {
                        ...l,
                        ingredientId: e.target.value,
                        quantityUnit: ingredients.find((ing) => ing.id === e.target.value)?.unit.trim().toLowerCase() ?? l.quantityUnit,
                        quantityRequired: '0.100',
                      } : l))
                    )
                  }
                  aria-label={`Ingredient ${idx + 1}`}
                  className="col-span-2 h-9 min-w-0 rounded-lg border border-[#171717]/15 px-2 text-xs"
                >
                  {ingredients.map((ing) => (
                    <option key={ing.id} value={ing.id}>
                      {ing.name} ({ing.unit})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.001"
                  min="0.001"
                  aria-label={`Quantity ${idx + 1}`}
                  value={line.quantityRequired}
                  onChange={(e) =>
                    setRecipeLines((prev) =>
                      prev.map((l, i) =>
                        i === idx ? { ...l, quantityRequired: e.target.value } : l
                      )
                    )
                  }
                  className="h-9 min-w-0 rounded-lg border border-[#171717]/15 px-2 text-xs font-mono"
                />
                <select
                  value={line.quantityUnit}
                  aria-label={`Quantity unit ${idx + 1}`}
                  onChange={(event) => {
                    const nextUnit = event.target.value;
                    setRecipeLines((prev) => prev.map((entry, i) => {
                      if (i !== idx) return entry;
                      const equivalent = convertQuantity(Number(entry.quantityRequired), entry.quantityUnit, nextUnit);
                      return {
                        ...entry,
                        quantityUnit: nextUnit,
                        quantityRequired: equivalent === null ? entry.quantityRequired : String(Number(equivalent.toFixed(6))),
                      };
                    }));
                  }}
                  className="h-9 min-w-0 rounded-lg border border-[#171717]/15 bg-white px-2 text-xs"
                >
                  {compatibleCostUnits(ingredients.find((ing) => ing.id === line.ingredientId)?.unit ?? line.quantityUnit)
                    .map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setRecipeOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Save recipe
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
