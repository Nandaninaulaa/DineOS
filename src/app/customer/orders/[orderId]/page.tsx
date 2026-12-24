'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, BellRing, CheckCircle2, Clock, Receipt, XCircle } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useLocale } from '@/contexts/LocaleContext';
import { useRestaurantRealtime } from '@/hooks/useRestaurantRealtime';
import { cn, formatDateTime, formatINR } from '@/lib/utils';
import { estimateOrderPreparation, shouldApplyOrderUpdate, type PreparationEstimate } from '@/services/orders/preparation-estimate';
import {
  ORDER_STATUS_LABELS,
  ORDER_STATUS_STEPS,
  type OrderStatus,
} from '@/services/orders/logic';

interface OrderDetailPayload {
  id: string;
  restaurantName: string;
  tableNumber: string | null;
  orderNumber: number;
  status: OrderStatus;
  subtotalPaise: number;
  taxAmountPaise: number;
  serviceChargePaise: number;
  discountAmountPaise: number;
  totalAmountPaise: number;
  paymentStatus: string;
  preferredPaymentMethod: string | null;
  specialInstructions: string | null;
  createdAt: string;
  updatedAt: string;
  preparationEstimate?: PreparationEstimate;
  items: Array<{
    id: string;
    itemNameSnapshot: string;
    quantity: number;
    unitPriceSnapshotPaise: number;
    customizationSnapshot: Array<{ groupName: string; name: string; priceDeltaPaise: number }>;
    specialInstructions: string | null;
    totalPricePaise: number;
  }>;
  history: Array<{
    id: string;
    previousStatus: string | null;
    newStatus: OrderStatus;
    notes: string | null;
    changedAt: string;
  }>;
}

export default function CustomerOrderDetailPage() {
  const params = useParams<{ orderId: string }>();
  const orderId = params?.orderId || '';
  const { toast } = useToast();
  const { t } = useLocale();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [order, setOrder] = useState<OrderDetailPayload | null>(null);
  const orderRef = useRef<OrderDetailPayload | null>(null);
  const requestSequence = useRef(0);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const loadDetail = useCallback(async () => {
    if (!orderId) return;
    const sequence = ++requestSequence.current;
    try {
      const res = await fetch(`/api/customer/orders/${encodeURIComponent(orderId)}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) {
        setError(t('orders.loadFailed'));
        return;
      }
      if (sequence !== requestSequence.current) return;
      const incoming = json.order as OrderDetailPayload;
      if (!shouldApplyOrderUpdate(orderRef.current, incoming)) return;
      orderRef.current = incoming;
      setOrder(incoming);
      setClockMs(Date.now());
      setLastRefreshedAt(new Date().toISOString());
    } catch {
if (sequence === requestSequence.current) {
  setError(t('orders.networkError'));
}
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [orderId, t]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadDetail();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadDetail]);

  const isTerminal = order ? ['COMPLETED', 'CANCELLED'].includes(order.status) : false;

  useEffect(() => {
    if (isTerminal) return;
    // Presentation only. No network polling or kitchen mutations on each tick.
    const interval = setInterval(() => setClockMs(Date.now()), 30_000);
    return () => clearInterval(interval);
  }, [isTerminal]);

  const { connectionMode } = useRestaurantRealtime({
    channelName: `order-track-${orderId}`,
    tables: ['orders', 'payments'],
    filter: orderId ? `id=eq.${orderId}` : undefined,
    enabled: Boolean(orderId) && !isTerminal,
    pollIntervalMs: 6000,
    onChange: loadDetail,
  });

  const handleCancelOrder = async () => {
    if (!order) return;
    setCancelling(true);
    try {
      const res = await fetch(`/api/customer/orders/${order.id}/cancel`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: t('orders.cancelFailed'), kind: 'error' });
        return;
      }
      toast({ title: t('orders.cancelled'), kind: 'info' });
      await loadDetail();
    } finally {
      setCancelling(false);
    }
  };

  const sendTableRequest = async (type: 'CALL_WAITER' | 'BILL_REQUEST') => {
    const res = await fetch('/api/customer/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type }),
    });
    const json = await res.json();
    if (!res.ok) {
      toast({ title: t('common.sendFailed'), kind: 'error' });
      return;
    }
    toast({
      title: type === 'BILL_REQUEST' ? t('common.billRequested') : t('common.waiterCalled'),
      kind: 'success',
    });
  };

  if (loading) return <Spinner label={t('orders.loadingDetail')} />;
  if (error || !order) {
    return (
      <EmptyState
        title={t('orders.unavailable')}
        subtitle={error || t('orders.notFound')}
        action={
          <Link
            href="/customer/orders"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
          >
            {t('orders.back')}
          </Link>
        }
      />
    );
  }

  const currentStepIdx = ORDER_STATUS_STEPS.indexOf(order.status);
  const estimate = order.preparationEstimate
const estimatedPreparation =
  order.preparationEstimate
    ? estimateOrderPreparation({
        status: order.status,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        history: order.history,
        itemPrepMinutes: [
          order.preparationEstimate.estimatedPrepMinutes,
        ],
        asOfMs: clockMs,
        observedAt: lastRefreshedAt,
      })
    : null;

const estimate = order.preparationEstimate;
    ? estimateOrderPreparation({
        status: order.status,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        history: order.history,
        // Use the server's validated prep duration, never raw unrelated menu data.
        itemPrepMinutes: [order.preparationEstimate.estimatedPrepMinutes],
        asOfMs: clockMs,
        observedAt: lastRefreshedAt,
      })
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href="/customer/orders"
            className="inline-flex items-center gap-1 text-xs font-medium text-[#c2410c] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t('orders.all')}
          </Link>
          <h1 className="mt-1 text-2xl font-medium tracking-tight text-[#1f1b16]">
            {t('orders.orderNumber', { number: order.orderNumber })}
          </h1>
          <p className="text-xs text-[#5e554a]">
            {order.restaurantName}
            {order.tableNumber ? ` · ${t('common.table', { number: order.tableNumber })}` : ''} ·{' '}
            {formatDateTime(order.createdAt)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Badge tone={connectionMode === 'LIVE' ? 'green' : 'neutral'}>
            {connectionMode === 'LIVE' ? t('orders.live') : t('orders.autoRefresh')}
          </Badge>
          <Badge tone={order.paymentStatus === 'SUCCESS' ? 'green' : 'amber'}>
            {order.paymentStatus === 'SUCCESS' ? t('orders.paid') : t('orders.payment', { status: order.paymentStatus })}
          </Badge>
        </div>
      </div>

      {/* Estimates are advisory and deliberately disappear when stale or delayed. */}
      {estimate && (
        <Card className="space-y-2 p-4" >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#171717]">Estimated preparation & waiting time</h2>
            <Badge tone="neutral">Estimate, not a guaranteed ready time</Badge>
          </div>
          {estimate.kind === 'waiting' || estimate.kind === 'preparing' ? (
            <div className="space-y-1" role="status" aria-live="polite">
              <p className="text-2xl font-semibold tabular-nums text-[#171717]">
                About {estimate.remainingMinutes} min remaining
              </p>
              <p className="text-xs text-[#525252]">
                {estimate.kind === 'waiting'
                  ? 'Waiting for the kitchen to begin preparation.'
                  : 'The kitchen is preparing your order.'}
                {' '}Based on a {estimate.estimatedPrepMinutes}-minute preparation estimate for the slowest dish.
              </p>
            </div>
          ) : (
            <p className="text-sm text-[#525252]" role="status">
              {estimate.kind === 'ready'
                ? 'Your order is ready. The serving time may vary.'
                : estimate.kind === 'served'
                ? 'Your order has been served.'
                : estimate.kind === 'complete'
                ? 'Order completed.'
                : estimate.kind === 'cancelled'
                ? 'Order cancelled. No preparation countdown is shown.'
                : estimate.kind === 'delayed'
                ? 'Preparation is taking longer than estimated. Please check the live order status.'
                : 'A reliable preparation estimate is temporarily unavailable. The kitchen status is still shown above.'}
            </p>
          )}
          <p className="text-xs text-[#737373]">
            Times are approximate and may change if the kitchen updates the order.
            We do not promise an exact ready time.
          </p>
        </Card>
      )}

{estimate && (
  <Card className="space-y-2 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-[#171717]">
        {t('orders.preparationEstimate')}
      </h2>
      <Badge tone="neutral">{t('orders.estimateDisclaimer')}</Badge>
    </div>

    {estimate.kind === 'waiting' || estimate.kind === 'preparing' ? (
      <div className="space-y-1" role="status" aria-live="polite">
        <p className="text-2xl font-semibold tabular-nums text-[#171717]">
          {t('orders.minutesRemaining', {
            minutes: estimate.remainingMinutes,
          })}
        </p>
        <p className="text-xs text-[#525252]">
          {estimate.kind === 'waiting'
            ? t('orders.waitingKitchen')
            : t('orders.kitchenPreparing')}{' '}
          {t('orders.basedOnPrepEstimate', {
            minutes: estimate.estimatedPrepMinutes,
          })}
        </p>
      </div>
    ) : (
      <p className="text-sm text-[#525252]" role="status">
        {t(`orders.estimate.${estimate.kind}`)}
      </p>
    )}

    <p className="text-xs text-[#737373]">
      {t('orders.estimateMayChange')}
    </p>
  </Card>
)}
      {/* Live Status Stepper */}
      <Card className="p-5 space-y-4">
        <div className="flex items-center justify-between gap-2" aria-live="polite">
          <div>
            <p className="text-xs text-[#737373]">Current status</p>
            <p className="text-lg font-semibold text-[#171717]">
              {t(`status.${order.status}`)}
            </p>
          </div>
          {order.status === 'PLACED' && order.paymentStatus === 'PENDING' && (
            <Button variant="outline" size="sm" loading={cancelling} onClick={handleCancelOrder}>
              <XCircle className="h-3.5 w-3.5 text-[#dc2626]" strokeWidth={1.75} />
              Cancel order
            </Button>
          )}
        </div>

        {order.status === 'CANCELLED' ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800">
            This order has been cancelled. Any pending cash hold has been closed.
          </div>
        ) : (
          <ol className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            {ORDER_STATUS_STEPS.map((step, idx) => {
              const reached = currentStepIdx >= idx;
              const active = currentStepIdx === idx;
              return (
                <li
                  key={step}
                  className={cn(
                    'rounded-xl border p-2.5 text-center transition-colors',
                    active
                      ? 'border-[#c2410c] bg-orange-50 text-[#c2410c]'
                      : reached
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-[#171717]/10 bg-[#fafafa] text-[#737373]'
                  )}
                >
                  <div className="mx-auto mb-1 flex h-5 w-5 items-center justify-center">
                    {reached ? (
                      <CheckCircle2 className="h-4 w-4" strokeWidth={1.75} />
                    ) : (
                      <Clock className="h-3.5 w-3.5" strokeWidth={1.75} />
                    )}
                  </div>
                  <p className="text-[11px] font-medium leading-tight">
                    {t(`status.${step}`)}
                  </p>
                </li>
              );
            })}
          </ol>
        )}

        <div className="flex flex-wrap gap-2 border-t border-[#171717]/8 pt-3">
          <Button variant="outline" size="sm" onClick={() => sendTableRequest('CALL_WAITER')}>
            <BellRing className="h-3.5 w-3.5 text-[#c2410c]" strokeWidth={1.75} />
            {t('common.callWaiter')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => sendTableRequest('BILL_REQUEST')}>
            <Receipt className="h-3.5 w-3.5 text-[#c2410c]" strokeWidth={1.75} />
            {t('common.requestBill')}
          </Button>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-7 p-5 space-y-4">
          <h2 className="text-sm font-semibold text-[#171717]">{t('orders.items')}</h2>
          <div className="divide-y divide-[#171717]/8">
            {order.items.map((item) => (
              <div key={item.id} className="py-3 flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-[#171717]">
                    {item.quantity}× {item.itemNameSnapshot}
                  </p>
                  {item.customizationSnapshot.length > 0 && (
                    <p className="text-xs text-[#525252]">
                      {item.customizationSnapshot
                        .map((c) => `${c.groupName}: ${c.name}`)
                        .join(' · ')}
                    </p>
                  )}
                  {item.specialInstructions && (
                    <p className="text-xs text-[#c2410c]">Note: {item.specialInstructions}</p>
                  )}
                </div>
                <span className="font-mono text-sm tabular-nums text-[#171717]">
                  {formatINR(item.totalPricePaise)}
                </span>
              </div>
            ))}
          </div>

          {order.specialInstructions && (
            <div className="rounded-lg bg-[#fafafa] p-3 text-xs text-[#525252]">
              <span className="font-medium text-[#171717]">Order note:</span>{' '}
              {order.specialInstructions}
            </div>
          )}

          <div className="border-t border-[#171717]/8 pt-3 space-y-1.5 text-xs text-[#525252]">
            <div className="flex justify-between">
              <span>{t('common.subtotal')}</span>
              <span className="font-mono tabular-nums">{formatINR(order.subtotalPaise)}</span>
            </div>
            <div className="flex justify-between">
              <span>{t('common.tax')}</span>
              <span className="font-mono tabular-nums">{formatINR(order.taxAmountPaise)}</span>
            </div>
            {order.serviceChargePaise > 0 && (
              <div className="flex justify-between">
                <span>{t('common.serviceCharge')}</span>
                <span className="font-mono tabular-nums">
                  {formatINR(order.serviceChargePaise)}
                </span>
              </div>
            )}
            <div className="flex justify-between pt-1.5 text-sm font-semibold text-[#171717]">
              <span>{t('common.total')}</span>
              <span className="font-mono tabular-nums">{formatINR(order.totalAmountPaise)}</span>
            </div>
          </div>
        </Card>

        <Card className="lg:col-span-5 p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[#171717]">{t('orders.timeline')}</h2>
          <ol className="space-y-3">
            {order.history.map((h) => (
              <li key={h.id} className="border-l-2 border-[#c2410c]/30 pl-3 text-xs space-y-0.5">
                <p className="font-medium text-[#171717]">
                  {t(`status.${h.newStatus}`)}
                </p>
                {h.notes && <p className="text-[#525252]">{h.notes}</p>}
                <p className="text-[11px] text-[#737373]">{formatDateTime(h.changedAt)}</p>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </div>
  );
}
