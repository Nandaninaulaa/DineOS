'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Download, FileText, Receipt, Smartphone, Split, Users } from 'lucide-react';
import type { CustomerContextPayload } from '@/components/customer/CustomerShell';
import { Badge, Button, Card, EmptyState, Input, Modal, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useLocale } from '@/contexts/LocaleContext';
import { formatDateTime, formatINR } from '@/lib/utils';

interface SessionOrderRow {
  id: string;
  tableSessionId: string | null;
  orderNumber: number;
  status: string;
  totalAmountPaise: number;
  paymentStatus: string;
  preferredPaymentMethod: string | null;
  createdAt: string;
  items: Array<{ id: string; itemNameSnapshot: string; quantity: number; totalPricePaise: number }>;
}

interface ReceiptListRow {
  id: string;
  receiptNumber: string;
  documentType: string;
  generatedAt: string;
  snapshotData: {
    restaurant: { name: string };
    order: { orderNumber: number; tableNumber?: string | null };
    financials: { totalPaise: number; paymentStatus: string };
  };
}

interface BillSplitState {
  billSplit: { id: string; splitType: string; status: string } | null;
  participants: Array<{
    id: string;
    participantName: string;
    amountDuePaise: number;
    amountPaidPaise: number;
    paymentStatus: string;
  }>;
  items: Array<{ id: string; itemNameSnapshot: string; quantity: number; totalPricePaise: number }>;
}

declare global {
  interface Window {
    Razorpay?: new (opts: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export default function CustomerBillsPage() {
  const { toast } = useToast();
  const { t } = useLocale();
  const [loading, setLoading] = useState(true);
  const [ctx, setCtx] = useState<CustomerContextPayload | null>(null);
  const [orders, setOrders] = useState<SessionOrderRow[]>([]);
  const [receipts, setReceipts] = useState<ReceiptListRow[]>([]);
  const [receiptSearch, setReceiptSearch] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [payingKey, setPayingKey] = useState<string | null>(null);

  // Bill split modal
  const [splitOrder, setSplitOrder] = useState<SessionOrderRow | null>(null);
  const [splitState, setSplitState] = useState<BillSplitState | null>(null);
  const [splitMode, setSplitMode] = useState<'EQUAL' | 'CUSTOM' | 'ITEM_BASED'>('EQUAL');
  const [namesInput, setNamesInput] = useState('Guest 1, Guest 2');
  const [customRows, setCustomRows] = useState<Array<{ participantName: string; rupees: string }>>([
    { participantName: 'Guest 1', rupees: '' },
    { participantName: 'Guest 2', rupees: '' },
  ]);
  const [itemAllocations, setItemAllocations] = useState<Record<string, number>>({});
  const [splitBusy, setSplitBusy] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [ctxRes, ordRes, recRes] = await Promise.all([
        fetch('/api/customer/context', { cache: 'no-store' }),
        fetch('/api/customer/orders', { cache: 'no-store' }),
        fetch(
          `/api/receipts${receiptSearch.trim() ? `?search=${encodeURIComponent(receiptSearch.trim())}` : ''}`,
          { cache: 'no-store' }
        ),
      ]);
      const ctxJson = (await ctxRes.json()) as CustomerContextPayload;
      const ordJson = await ordRes.json();
      const recJson = await recRes.json();
      setCtx(ctxJson);
      setOrders(ordJson.orders || []);
      setReceipts(recJson.receipts || []);
    } finally {
      setLoading(false);
    }
  }, [receiptSearch]);

  useEffect(() => {
    const t = setTimeout(() => void loadData(), 0);
    return () => clearTimeout(t);
  }, [loadData]);

  const handleRequestBill = async () => {
    setRequesting(true);
    try {
      const res = await fetch('/api/customer/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'BILL_REQUEST' }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: t('common.sendFailed'), kind: 'error' });
        return;
      }
      toast({ title: t('bills.billSent'), kind: 'success' });
    } finally {
      setRequesting(false);
    }
  };

  const handlePayOnline = async (orderId: string, splitParticipantId?: string) => {
    const key = splitParticipantId || orderId;
    setPayingKey(key);
    try {
      const res = await fetch('/api/payments/razorpay/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, splitParticipantId }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: t('bills.onlineUnavailable'), kind: 'error' });
        return;
      }

      const loaded = await loadRazorpayScript();
      if (!loaded || !window.Razorpay) {
        toast({ title: 'Could not load Razorpay checkout script', kind: 'error' });
        return;
      }

      const rzp = new window.Razorpay({
        key: json.keyId,
        amount: json.amountPaise,
        currency: json.currency,
        name: json.restaurantName,
        description: `Order #${json.orderNumber}`,
        order_id: json.razorpayOrderId,
        handler: async (resp: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          const verifyRes = await fetch('/api/payments/razorpay/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              razorpayOrderId: resp.razorpay_order_id,
              razorpayPaymentId: resp.razorpay_payment_id,
              razorpaySignature: resp.razorpay_signature,
            }),
          });
          const verifyJson = await verifyRes.json();
          if (!verifyRes.ok) {
            toast({ title: verifyJson.error || 'Signature verification failed', kind: 'error' });
            return;
          }
          toast({ title: t('bills.paymentVerified'), kind: 'success' });
          await loadData();
          if (splitOrder) {
            await openSplitModal(splitOrder);
          }
        },
      });
      rzp.open();
    } finally {
      setPayingKey(null);
    }
  };

  const openSplitModal = async (order: SessionOrderRow) => {
    setSplitOrder(order);
    setSplitBusy(true);
    try {
      const res = await fetch(`/api/orders/${order.id}/split`, { cache: 'no-store' });
      const json = await res.json();
      if (res.ok) {
        setSplitState(json);
        const half = (order.totalAmountPaise / 200).toFixed(2);
        const rem = ((order.totalAmountPaise - Math.round(Number(half) * 100)) / 100).toFixed(2);
        setCustomRows([
          { participantName: 'Guest 1', rupees: half },
          { participantName: 'Guest 2', rupees: rem },
        ]);
        const defaultAlloc: Record<string, number> = {};
        for (const it of json.items || []) {
          defaultAlloc[it.id] = 0;
        }
        setItemAllocations(defaultAlloc);
      }
    } finally {
      setSplitBusy(false);
    }
  };

  const handleCreateSplit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!splitOrder) return;
    setSplitBusy(true);
    try {
      let body: Record<string, unknown>;
      if (splitMode === 'EQUAL') {
        const names = namesInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        body = {
          splitType: 'EQUAL',
          participants: names.map((participantName) => ({ participantName })),
        };
      } else if (splitMode === 'CUSTOM') {
        body = {
          splitType: 'CUSTOM',
          participants: customRows.map((r) => ({
            participantName: r.participantName.trim(),
            amountDuePaise: Math.round(Number(r.rupees) * 100),
          })),
        };
      } else {
        const p1Items: Array<{ orderItemId: string; quantityAllocated: number }> = [];
        const p2Items: Array<{ orderItemId: string; quantityAllocated: number }> = [];
        for (const it of splitState?.items || []) {
          const p1Qty = Math.min(it.quantity, Math.max(0, Number(itemAllocations[it.id] || 0)));
          const p2Qty = Number((it.quantity - p1Qty).toFixed(3));
          if (p1Qty > 0) p1Items.push({ orderItemId: it.id, quantityAllocated: p1Qty });
          if (p2Qty > 0) p2Items.push({ orderItemId: it.id, quantityAllocated: p2Qty });
        }
        body = {
          splitType: 'ITEM_BASED',
          participants: [
            { participantName: customRows[0]?.participantName || 'Guest 1', items: p1Items },
            { participantName: customRows[1]?.participantName || 'Guest 2', items: p2Items },
          ],
        };
      }

      const res = await fetch(`/api/orders/${splitOrder.id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: t('bills.splitFailed'), kind: 'error' });
        return;
      }
      toast({ title: t('bills.splitCreated'), kind: 'success' });
      await openSplitModal(splitOrder);
    } finally {
      setSplitBusy(false);
    }
  };

  if (loading) return <Spinner label={t('bills.loading')} />;

  const activeSessionOrders = ctx?.dining
    ? orders.filter(
        (o) => o.tableSessionId === ctx.dining?.session.id && o.status !== 'CANCELLED'
      )
    : [];

  const totalPaise = activeSessionOrders.reduce((s, o) => s + o.totalAmountPaise, 0);
  const paidPaise = activeSessionOrders
    .filter((o) => o.paymentStatus === 'SUCCESS')
    .reduce((s, o) => s + o.totalAmountPaise, 0);
  const balancePaise = Math.max(0, totalPaise - paidPaise);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight text-[#1f1b16]">
            {t('bills.title')}
          </h1>
          <p className="text-xs text-[#5e554a]">
            {ctx?.dining
              ? `${ctx.dining.restaurant.name} · ${t('common.table', { number: ctx.dining.table.tableNumber })}`
              : t('bills.subtitle')}
          </p>
        </div>
        {ctx?.dining && balancePaise > 0 && (
          <Button onClick={handleRequestBill} loading={requesting}>
            <Receipt className="h-4 w-4" strokeWidth={1.75} />
            {t('bills.request')}
          </Button>
        )}
      </div>

      {ctx?.dining && activeSessionOrders.length > 0 && (
        <section className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Card className="p-5">
              <p className="text-xs text-[#737373]">{t('bills.totalBilled')}</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#171717]">
                {formatINR(totalPaise)}
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#737373]">{t('bills.confirmedPaid')}</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
                {formatINR(paidPaise)}
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#737373]">{t('bills.balance')}</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#c2410c]">
                {formatINR(balancePaise)}
              </p>
            </Card>
          </div>

          <Card className="divide-y divide-[#171717]/8">
            {activeSessionOrders.map((o) => (
              <div key={o.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <Link
                    href={`/customer/orders/${o.id}`}
                    className="text-sm font-semibold text-[#171717] hover:text-[#c2410c]"
                  >
                    {t('orders.orderNumber', { number: o.orderNumber })} · {formatINR(o.totalAmountPaise)}
                  </Link>
                  <p className="text-xs text-[#737373]">{formatDateTime(o.createdAt)}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={o.paymentStatus === 'SUCCESS' ? 'green' : 'amber'}>
                    {o.paymentStatus === 'SUCCESS' ? t('orders.paid') : t('bills.paymentPending')}
                  </Badge>
                  {o.paymentStatus !== 'SUCCESS' && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void openSplitModal(o)}
                      >
                        <Split className="h-3.5 w-3.5" strokeWidth={1.75} />
                        {t('bills.split')}
                      </Button>
                      {ctx.dining?.restaurant.paymentConfig.allowOnline && (
                        <Button
                          size="sm"
                          variant="primary"
                          loading={payingKey === o.id}
                          onClick={() => void handlePayOnline(o.id)}
                        >
                          <Smartphone className="h-3.5 w-3.5" strokeWidth={1.75} />
                          {t('bills.payUPI')}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
          </Card>
        </section>
      )}

      {/* Digital Receipts Archive */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#1f1b16]">{t('bills.digitalReceipts')}</h2>
          <input
            type="search"
            aria-label={t('bills.search')}
            value={receiptSearch}
            onChange={(e) => setReceiptSearch(e.target.value)}
            placeholder={t('bills.searchPlaceholder')}
            className="h-9 w-full sm:w-60 rounded-lg border border-[#171717]/15 bg-white px-3 text-xs"
          />
        </div>

        {receipts.length === 0 ? (
          <EmptyState
            title={t('bills.noReceipts')}
            subtitle={t('bills.noReceiptsDescription')}
          />
        ) : (
          <div className="grid gap-3">
            {receipts.map((r) => (
              <Card key={r.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{r.receiptNumber}</span>
                    <Badge
                      tone={r.snapshotData.financials.paymentStatus === 'SUCCESS' ? 'green' : 'amber'}
                    >
                      {r.documentType.replace(/_/g, ' ')}
                    </Badge>
                  </div>
                  <p className="text-xs text-[#525252]">
                    {r.snapshotData.restaurant.name} · {t('orders.orderNumber', { number: r.snapshotData.order.orderNumber })} ·{' '}
                    {formatDateTime(r.generatedAt)}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-semibold tabular-nums">
                    {formatINR(r.snapshotData.financials.totalPaise)}
                  </span>
                  <Link
                    href={`/customer/bills/${r.id}`}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#171717]/15 bg-white px-2.5 text-xs font-medium"
                  >
                    <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />
                    {t('bills.view')}
                  </Link>
                  <a
                    href={`/api/receipts/${r.id}/pdf`}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#171717] px-2.5 text-xs font-medium text-white"
                  >
                    <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                    PDF
                  </a>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Bill Splitting Modal */}
      <Modal
        isOpen={Boolean(splitOrder)}
        onClose={() => setSplitOrder(null)}
        title={splitOrder ? t('bills.splitOrder', { number: splitOrder.orderNumber }) : t('bills.split')}
        description={
          splitOrder
            ? `Order total ${formatINR(splitOrder.totalAmountPaise)} — tax and discounts allocated proportionally.`
            : undefined
        }
      >
        {splitOrder && (
          <div className="space-y-4">
            {splitState?.billSplit && splitState.participants.length > 0 ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <Badge tone="blue">{splitState.billSplit.splitType.replace('_', ' ')} SPLIT</Badge>
                  <Badge tone={splitState.billSplit.status === 'SETTLED' ? 'green' : 'amber'}>
                    {splitState.billSplit.status}
                  </Badge>
                </div>
                <div className="divide-y divide-[#171717]/8 rounded-xl border border-[#171717]/10">
                  {splitState.participants.map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2 p-3 text-xs">
                      <div>
                        <p className="font-semibold text-[#171717]">{p.participantName}</p>
                        <p className="font-mono tabular-nums text-[#525252]">
                          Share: {formatINR(p.amountDuePaise)} · Paid:{' '}
                          {formatINR(p.amountPaidPaise)}
                        </p>
                      </div>
                      {p.paymentStatus === 'SUCCESS' ? (
                        <Badge tone="green">{t('orders.paid')}</Badge>
                      ) : ctx?.dining?.restaurant.paymentConfig.allowOnline ? (
                        <Button
                          size="sm"
                          loading={payingKey === p.id}
                          onClick={() => void handlePayOnline(splitOrder.id, p.id)}
                        >
                          Pay {formatINR(Math.max(0, p.amountDuePaise - p.amountPaidPaise))}
                        </Button>
                      ) : (
                        <Badge tone="amber">Pay cash to waiter</Badge>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateSplit} className="space-y-4">
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#f4f4f5] p-1 text-xs">
                  {(['EQUAL', 'ITEM_BASED', 'CUSTOM'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSplitMode(m)}
                      className={`rounded-md py-1.5 font-medium ${
                        splitMode === m ? 'bg-white text-[#171717] shadow-xs' : 'text-[#525252]'
                      }`}
                    >
                      {m === 'EQUAL' ? 'Equal' : m === 'ITEM_BASED' ? 'By Items' : 'Custom'}
                    </button>
                  ))}
                </div>

                {splitMode === 'EQUAL' && (
                  <Input
                    label="Participant names (comma-separated)"
                    value={namesInput}
                    onChange={(e) => setNamesInput(e.target.value)}
                    placeholder="Ananya, Rohan, Kabir"
                  />
                )}

                {splitMode === 'CUSTOM' && (
                  <div className="space-y-2">
                    {customRows.map((r, idx) => (
                      <div key={idx} className="grid grid-cols-2 gap-2">
                        <Input
                          label={`Person ${idx + 1}`}
                          value={r.participantName}
                          onChange={(e) =>
                            setCustomRows((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, participantName: e.target.value } : row
                              )
                            )
                          }
                        />
                        <Input
                          label="Amount (Rs.)"
                          type="number"
                          step="0.01"
                          value={r.rupees}
                          onChange={(e) =>
                            setCustomRows((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, rupees: e.target.value } : row
                              )
                            )
                          }
                        />
                      </div>
                    ))}
                  </div>
                )}

                {splitMode === 'ITEM_BASED' && (
                  <div className="space-y-3 text-xs">
                    <p className="text-[#525252]">
                      Assign quantity for <strong>{customRows[0]?.participantName || 'Guest 1'}</strong>;
                      remaining units go to <strong>{customRows[1]?.participantName || 'Guest 2'}</strong>.
                    </p>
                    {(splitState?.items || []).map((it) => (
                      <div
                        key={it.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#171717]/10 p-2.5"
                      >
                        <div>
                          <p className="font-medium text-[#171717]">
                            {it.itemNameSnapshot} (×{it.quantity})
                          </p>
                          <p className="text-[#737373]">{formatINR(it.totalPricePaise)}</p>
                        </div>
                        <input
                          type="number"
                          min="0"
                          max={it.quantity}
                          step="0.5"
                          value={itemAllocations[it.id] ?? 0}
                          onChange={(e) =>
                            setItemAllocations((prev) => ({
                              ...prev,
                              [it.id]: Number(e.target.value),
                            }))
                          }
                          className="h-8 w-20 rounded border border-[#171717]/15 px-2 text-right font-mono"
                        />
                      </div>
                    ))}
                  </div>
                )}

                <Button type="submit" loading={splitBusy} className="w-full">
                  <Users className="h-4 w-4" strokeWidth={1.75} />
                  Create bill split
                </Button>
              </form>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
