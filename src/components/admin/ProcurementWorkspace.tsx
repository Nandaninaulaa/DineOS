'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Card, Input, Modal, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';

type Supplier = { id: string; name: string; contact: string | null; address: string | null; notes: string | null; is_active: boolean };
type Ingredient = { id: string; name: string; unit: string; cost_per_unit_paise: number };
type Line = { id: string; ingredient_id: string; ingredient_name: string; unit: string; quantity: number; received_quantity: number; unit_cost_paise: number };
type Receipt = { id: string; received_at: string; notes: string | null; items: Array<{ lineId: string; quantity: number; lotReference?: string | null; expiresOn?: string | null; batchId?: string | null }> };
type Order = { id: string; supplier_id: string; status: string; expected_date: string | null; notes: string | null; created_at: string; lines: Line[]; receipts: Receipt[] };
type Data = { suppliers: Supplier[]; ingredients: Ingredient[]; orders: Order[] };
type SupplierForm = { name: string; contact: string; address: string; notes: string; isActive: boolean };
type OrderForm = { supplierId: string; expectedDate: string; notes: string; lines: Array<{ ingredientId: string; quantity: string; cost: string }> };
const blankSupplier = (): SupplierForm => ({ name: '', contact: '', address: '', notes: '', isActive: true });
const blankOrder = (): OrderForm => ({ supplierId: '', expectedDate: '', notes: '', lines: [{ ingredientId: '', quantity: '1', cost: '0' }] });

export function ProcurementWorkspace() {
  const { toast } = useToast();
  const [data, setData] = useState<Data>({ suppliers: [], ingredients: [], orders: [] });
  const [tab, setTab] = useState<'suppliers' | 'orders'>('orders');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [supplierForm, setSupplierForm] = useState<SupplierForm | null>(null);
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [orderForm, setOrderForm] = useState<OrderForm | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Order | null>(null);
  const [receiving, setReceiving] = useState<Order | null>(null);
  const [receiptQty, setReceiptQty] = useState<Record<string, string>>({});
  const [receiptLot, setReceiptLot] = useState<Record<string, string>>({});
  const [receiptExpiry, setReceiptExpiry] = useState<Record<string, string>>({});
  const [requestId, setRequestId] = useState('');
  const [receiptNotes, setReceiptNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/procurement', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not load procurement.');
      setData(json);
      setError('');
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not load procurement.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { const timer = setTimeout(() => void load(), 0); return () => clearTimeout(timer); }, [load]);
  async function save(url: string, method: string, body: unknown) {
    setBusy(true);
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not save.');
      setSupplierForm(null); setOrderForm(null); setReceiving(null); setDetail(null);
      toast({ title: 'Saved successfully', kind: 'success' });
      await load();
    } catch (err) { toast({ title: err instanceof Error ? err.message : 'Could not save.', kind: 'error' }); }
    finally { setBusy(false); }
  }
  const supplierName = (id: string) => data.suppliers.find(s => s.id === id)?.name || 'Supplier';
  function editSupplier(s?: Supplier) {
    setSupplierId(s?.id || null);
    setSupplierForm(s ? { name: s.name, contact: s.contact || '', address: s.address || '', notes: s.notes || '', isActive: s.is_active } : blankSupplier());
  }
  function editOrder(o?: Order) {
    setOrderId(o?.id || null);
    setOrderForm(o ? {
      supplierId: o.supplier_id, expectedDate: o.expected_date || '', notes: o.notes || '',
      lines: o.lines.map(l => ({ ingredientId: l.ingredient_id, quantity: String(l.quantity), cost: String(l.unit_cost_paise / 100) })),
    } : blankOrder());
  }
  function submitOrder(e: FormEvent) {
    e.preventDefault();
    if (!orderForm) return;
    const body = { ...orderForm, expectedDate: orderForm.expectedDate || null,
      lines: orderForm.lines.map(l => ({ ingredientId: l.ingredientId, quantity: Number(l.quantity), unitCostPaise: Math.round(Number(l.cost) * 100) })) };
    void save('/api/admin/procurement/orders' + (orderId ? '/' + orderId : ''), orderId ? 'PATCH' : 'POST', body);
  }
  function startReceipt(o: Order) {
    setReceiving(o); setRequestId(crypto.randomUUID()); setReceiptQty({});
    setReceiptLot({}); setReceiptExpiry({}); setReceiptNotes('');
  }
  function submitReceipt(e: FormEvent) {
    e.preventDefault();
    if (!receiving) return;
    const items = Object.entries(receiptQty).filter(([, q]) => Number(q) > 0).map(([lineId, q]) => ({
      lineId, quantity: Number(q), lotReference: receiptLot[lineId]?.trim() || null,
      expiresOn: receiptExpiry[lineId] || null,
    }));
    if (!items.length) { toast({ title: 'Enter at least one received quantity.', kind: 'error' }); return; }
    void save('/api/admin/procurement/orders/' + receiving.id, 'POST', { action: 'RECEIVE', requestId, items, notes: receiptNotes });
  }
  const orders = data.orders.filter(o => !status || o.status === status);
  return <div className="space-y-5">
    <div><h1 className="text-2xl font-semibold">Suppliers and purchase orders</h1>
      <p className="text-sm text-neutral-600">Track purchasing and receive goods into inventory.</p></div>
    <div className="flex flex-wrap gap-2">
      <Button variant={tab === 'orders' ? 'dark' : 'outline'} onClick={() => setTab('orders')}>Purchase orders</Button>
      <Button variant={tab === 'suppliers' ? 'dark' : 'outline'} onClick={() => setTab('suppliers')}>Suppliers</Button>
      <Button onClick={() => tab === 'orders' ? editOrder() : editSupplier()}>Add {tab === 'orders' ? 'purchase order' : 'supplier'}</Button>
    </div>
    {error ? <p role="alert">{error} <Button variant="outline" onClick={() => void load()}>Retry</Button></p>
      : loading ? <p>Loading procurement…</p> : tab === 'suppliers' ? <>
      <Input label="Search suppliers" value={search} onChange={e => setSearch(e.target.value)} />
      {data.suppliers.filter(s => s.name.toLowerCase().includes(search.toLowerCase())).map(s =>
        <Card key={s.id} className="space-y-2 p-4"><h2 className="font-semibold">{s.name} · {s.is_active ? 'Active' : 'Inactive'}</h2>
          <p>{s.contact} {s.address}</p><Button size="sm" variant="outline" onClick={() => editSupplier(s)}>Edit supplier</Button></Card>)}
    </> : <>
      <Select label="Status" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">All statuses</option>
        {['DRAFT','SUBMITTED','PARTIALLY_RECEIVED','RECEIVED','CANCELLED'].map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
      </Select>
      {orders.length === 0 && <p>No purchase orders match.</p>}
      {orders.map(o => <Card key={o.id} className="space-y-3 p-4">
        <h2 className="font-semibold">{supplierName(o.supplier_id)} · {o.status.replace('_', ' ')}</h2>
        <p className="text-sm">PO {o.id} · Expected {o.expected_date || 'unspecified'} · {o.lines.length} lines</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setDetail(o)}>Details and receipts</Button>
          {o.status === 'DRAFT' && <>
            <Button size="sm" variant="outline" onClick={() => editOrder(o)}>Edit</Button>
            <Button size="sm" disabled={busy} onClick={() => void save('/api/admin/procurement/orders/' + o.id, 'POST', { action: 'SUBMIT' })}>Submit</Button>
          </>}
          {['SUBMITTED','PARTIALLY_RECEIVED'].includes(o.status) && <Button size="sm" onClick={() => startReceipt(o)}>Receive goods</Button>}
          {['DRAFT','SUBMITTED','PARTIALLY_RECEIVED'].includes(o.status) && <Button size="sm" variant="outline" disabled={busy}
            onClick={() => { if (window.confirm('Cancel the remaining order?')) void save('/api/admin/procurement/orders/' + o.id, 'POST', { action: 'CANCEL' }); }}>Cancel</Button>}
        </div>
      </Card>)}
    </>}
    <Modal isOpen={!!supplierForm} onClose={() => setSupplierForm(null)} title="Supplier details">
      {supplierForm && <form className="space-y-3" onSubmit={e => {
        e.preventDefault(); void save('/api/admin/procurement/suppliers' + (supplierId ? '/' + supplierId : ''), supplierId ? 'PATCH' : 'POST', supplierForm);
      }}>
        {(['name','contact','address','notes'] as const).map(key => <Input key={key} label={key[0].toUpperCase() + key.slice(1)}
          required={key === 'name'} value={supplierForm[key]} onChange={e => setSupplierForm({ ...supplierForm, [key]: e.target.value })} />)}
        <label className="flex items-center gap-2"><input type="checkbox" checked={supplierForm.isActive}
          onChange={e => setSupplierForm({ ...supplierForm, isActive: e.target.checked })} /> Active supplier</label>
        <Button type="submit" loading={busy}>Save supplier</Button>
      </form>}
    </Modal>
    <Modal isOpen={!!orderForm} onClose={() => setOrderForm(null)} title="Purchase order">
      {orderForm && <form className="space-y-3" onSubmit={submitOrder}>
        <Select label="Supplier" required value={orderForm.supplierId} onChange={e => setOrderForm({ ...orderForm, supplierId: e.target.value })}>
          <option value="">Select supplier</option>
          {data.suppliers.filter(s => s.is_active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <Input label="Expected delivery" type="date" value={orderForm.expectedDate} onChange={e => setOrderForm({ ...orderForm, expectedDate: e.target.value })} />
        {orderForm.lines.map((line, index) => <div key={index} className="space-y-2 rounded border p-3">
          <Select label="Ingredient" required value={line.ingredientId} onChange={e => {
            const ing = data.ingredients.find(i => i.id === e.target.value);
            const lines = [...orderForm.lines]; lines[index] = { ...line, ingredientId: e.target.value, cost: String((ing?.cost_per_unit_paise || 0) / 100) };
            setOrderForm({ ...orderForm, lines });
          }}>
            <option value="">Select ingredient</option>
            {data.ingredients.map(i => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
          </Select>
          {(['quantity','cost'] as const).map(key => <Input key={key} label={key === 'cost' ? 'Unit cost (INR)' : 'Quantity'}
            type="number" min={key === 'cost' ? '0' : '0.001'} step={key === 'cost' ? '0.01' : '0.001'} required value={line[key]}
            onChange={e => { const lines = [...orderForm.lines]; lines[index] = { ...line, [key]: e.target.value }; setOrderForm({ ...orderForm, lines }); }} />)}
          {orderForm.lines.length > 1 && <Button type="button" size="sm" variant="outline" onClick={() => setOrderForm({ ...orderForm, lines: orderForm.lines.filter((_, i) => i !== index) })}>Remove line</Button>}
        </div>)}
        <Button type="button" variant="outline" onClick={() => setOrderForm({ ...orderForm, lines: [...orderForm.lines, { ingredientId: '', quantity: '1', cost: '0' }] })}>Add line</Button>
        <Input label="Notes" value={orderForm.notes} onChange={e => setOrderForm({ ...orderForm, notes: e.target.value })} />
        <Button type="submit" loading={busy}>Save draft</Button>
      </form>}
    </Modal>
    <Modal isOpen={!!detail} onClose={() => setDetail(null)} title="Purchase order history">
      {detail && <div className="space-y-3">
        {detail.lines.map(l => <p key={l.id}>{l.ingredient_name} · {l.received_quantity}/{l.quantity} {l.unit} received · ₹{(l.unit_cost_paise / 100).toFixed(2)}/unit</p>)}
        <h3 className="font-semibold">Receipts</h3>
        {detail.receipts.length === 0 && <p>No receipts yet.</p>}
        {detail.receipts.map(r => <div key={r.id}><p>{new Date(r.received_at).toLocaleString()} · {r.notes}</p>
          {r.items.map(i => <p key={i.lineId}>
            {detail.lines.find(l => l.id === i.lineId)?.ingredient_name}: {i.quantity}
            {i.lotReference ? ` · Lot ${i.lotReference}` : ''}
            {i.expiresOn ? ` · Expires ${i.expiresOn}` : ' · No expiry supplied'}
            {i.batchId && <a href={`/admin/inventory/batches#batch-${i.batchId}`}
              className="ml-2 text-orange-700 underline">View stock batch</a>}
          </p>)}</div>)}
      </div>}
    </Modal>
    <Modal isOpen={!!receiving} onClose={() => setReceiving(null)} title="Receive goods">
      {receiving && <form className="space-y-3" onSubmit={submitReceipt}>
        {receiving.lines.filter(l => l.quantity > l.received_quantity).map(l => <div key={l.id}
          className="space-y-2 rounded border border-neutral-200 p-3">
          <p className="text-sm font-semibold">{l.ingredient_name} · {l.unit}</p>
          <Input label={'Received quantity · outstanding ' + (l.quantity - l.received_quantity).toFixed(3)}
            type="number" min="0" max={(l.quantity - l.received_quantity).toFixed(3)}
            step="0.001" value={receiptQty[l.id] || ''}
            onChange={e => setReceiptQty({ ...receiptQty, [l.id]: e.target.value })}/>
          <Input label="Batch / lot reference (optional)" maxLength={120}
            value={receiptLot[l.id] || ''}
            onChange={e => setReceiptLot({ ...receiptLot, [l.id]: e.target.value })}/>
          <Input label="Expiry date (optional; never inferred)" type="date"
            value={receiptExpiry[l.id] || ''}
            onChange={e => setReceiptExpiry({ ...receiptExpiry, [l.id]: e.target.value })}/>
        </div>)}
        <Input label="Receipt notes" value={receiptNotes} onChange={e => setReceiptNotes(e.target.value)} />
        <Button type="submit" loading={busy}>Record receipt</Button>
      </form>}
    </Modal>
  </div>;
}
