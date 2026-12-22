'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Banknote, Minus, Plus, ShoppingBag, Smartphone, Trash2 } from 'lucide-react';
import type { CustomerContextPayload } from '@/components/customer/CustomerShell';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useCart } from '@/contexts/CartContext';
import { formatINR } from '@/lib/utils';
import {
  calculateOrderPricing,
  ORDER_IDEMPOTENCY_HEADER,
  serializeCanonicalOrderPayload,
} from '@/services/orders/logic';

function getOrCreateSubmissionKey(sessionId: string, signature: string): string {
  const randomKey = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `ord-${crypto.randomUUID()}`
      : `ord-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

  if (typeof window === 'undefined') return randomKey();
  const storageKey = `dineos_pending_order_idemp_${sessionId}`;
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as { signature?: string; key?: string };
      if (parsed.signature === signature && typeof parsed.key === 'string' && parsed.key.length >= 8) {
        return parsed.key;
      }
    }
    const freshKey = randomKey();
    window.sessionStorage.setItem(storageKey, JSON.stringify({ signature, key: freshKey }));
    return freshKey;
  } catch {
    return randomKey();
  }
}

function clearPendingSubmissionKey(sessionId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(`dineos_pending_order_idemp_${sessionId}`);
  } catch {
    // Ignore storage removal failures
  }
}

export default function CustomerCartPage() {
  const router = useRouter();
  const { items, updateQuantity, removeItem, clearCart, subtotalPaise } = useCart();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [ctx, setCtx] = useState<CustomerContextPayload | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'UPI'>('CASH');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    fetch('/api/customer/context', { cache: 'no-store' })
      .then((r) => r.json())
      .then((json: CustomerContextPayload) => {
        setCtx(json);
        if (json.dining) {
          if (!json.dining.restaurant.paymentConfig.allowCash && json.dining.restaurant.paymentConfig.allowOnline) {
            setPaymentMethod('UPI');
          }
        }
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <Spinner label="Loading your cart..." />;

  if (!ctx?.dining) {
    return (
      <EmptyState
        icon={<ShoppingBag className="h-8 w-8" strokeWidth={1.5} />}
        title="No active table session"
        subtitle="Scan your table QR code before placing an order."
        action={
          <Link
            href="/customer"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
          >
            Back to dining home
          </Link>
        }
      />
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<ShoppingBag className="h-8 w-8" strokeWidth={1.5} />}
        title="Your cart is empty"
        subtitle="Add dishes from the menu to send an order to the kitchen."
        action={
          <Link
            href="/customer/menu"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
          >
            Browse menu
          </Link>
        }
      />
    );
  }

  const taxConfig = ctx.dining.restaurant.taxConfig;
  const pricing = calculateOrderPricing(
    items.map((item) => ({
      basePricePaise: item.menuItem.pricePaise,
      customizations: item.customizations.map((c) => ({ priceDeltaPaise: c.priceDeltaPaise })),
      quantity: item.quantity,
    })),
    taxConfig,
    0
  );

  const allowCash = ctx.dining.restaurant.paymentConfig.allowCash;
  const allowOnline = ctx.dining.restaurant.paymentConfig.allowOnline;

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ctx?.dining || submitting) return;
    const sessionId = ctx.dining.session.id;
    setSubmitting(true);
    try {
      const payload = {
        items: items.map((ci) => ({
          menuItemId: ci.menuItem.id,
          quantity: ci.quantity,
          customizationIds: ci.customizations.map((c) => c.id),
          specialInstructions: ci.notes || undefined,
        })),
        specialInstructions: specialInstructions.trim() || undefined,
        paymentMethod,
      };
      const signature = serializeCanonicalOrderPayload(payload);
      const idempotencyKey = getOrCreateSubmissionKey(sessionId, signature);

      const res = await fetch('/api/customer/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ORDER_IDEMPOTENCY_HEADER]: idempotencyKey,
        },
        body: JSON.stringify({
          ...payload,
          idempotencyKey,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not place order', kind: 'error' });
        return;
      }
      clearPendingSubmissionKey(sessionId);
      clearCart();
      toast({
        title: json.idempotentReplay
          ? `Order #${json.order.orderNumber} already received`
          : `Order #${json.order.orderNumber} sent to kitchen`,
        kind: 'success',
      });
      router.push(`/customer/orders/${json.order.id}`);
    } catch {
      toast({ title: 'Network error placing order. Retry safely without duplicating your order.', kind: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href="/customer/menu"
            className="inline-flex items-center gap-1 text-xs font-medium text-[#c2410c] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
            Back to menu
          </Link>
          <h1 className="mt-1 text-2xl font-medium tracking-tight text-[#1f1b16]">
            Review your order
          </h1>
          <p className="text-xs text-[#5e554a]">
            {ctx.dining.restaurant.name} · Table {ctx.dining.table.tableNumber}
          </p>
        </div>
        <Badge tone="accent">{items.reduce((s, i) => s + i.quantity, 0)} items</Badge>
      </div>

      <form onSubmit={handlePlaceOrder} className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 space-y-4">
          <Card className="divide-y divide-[#171717]/8">
            {items.map((item) => {
              const unitPaise =
                item.menuItem.pricePaise +
                item.customizations.reduce((s, c) => s + c.priceDeltaPaise, 0);
              return (
                <div key={item.id} className="p-4 flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-sm font-semibold text-[#171717]">{item.menuItem.name}</p>
                    {item.customizations.length > 0 && (
                      <p className="text-xs text-[#525252]">
                        {item.customizations
                          .map((c) => `${c.groupName}: ${c.name}`)
                          .join(' · ')}
                      </p>
                    )}
                    {item.notes && (
                      <p className="text-xs text-[#c2410c]">Note: {item.notes}</p>
                    )}
                    <p className="font-mono text-xs tabular-nums text-[#737373]">
                      {formatINR(unitPaise)} each
                    </p>
                  </div>

                  <div className="flex flex-col items-end gap-2 shrink-0">
                    <span className="font-mono text-sm font-semibold tabular-nums text-[#171717]">
                      {formatINR(unitPaise * item.quantity)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <div className="inline-flex items-center rounded-lg border border-[#171717]/15">
                        <button
                          type="button"
                          aria-label={`Decrease ${item.menuItem.name}`}
                          onClick={() => updateQuantity(item.id, item.quantity - 1)}
                          className="flex h-8 w-8 items-center justify-center text-[#525252] hover:text-[#171717]"
                        >
                          <Minus className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                        <span className="w-6 text-center font-mono text-xs font-semibold tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase ${item.menuItem.name}`}
                          onClick={() => updateQuantity(item.id, item.quantity + 1)}
                          className="flex h-8 w-8 items-center justify-center text-[#525252] hover:text-[#171717]"
                        >
                          <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${item.menuItem.name}`}
                        onClick={() => removeItem(item.id)}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[#737373] hover:bg-red-50 hover:text-[#dc2626]"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </Card>

          <Card className="p-4 space-y-2">
            <label
              htmlFor="order-special-instructions"
              className="block text-xs font-medium text-[#525252]"
            >
              Kitchen / table instructions (optional)
            </label>
            <textarea
              id="order-special-instructions"
              rows={2}
              maxLength={500}
              value={specialInstructions}
              onChange={(e) => setSpecialInstructions(e.target.value)}
              placeholder="Allergies, cutlery requests, or serving sequence..."
              className="w-full rounded-lg border border-[#171717]/15 p-3 text-sm text-[#171717] placeholder:text-[#737373] focus:border-[#c2410c] focus:outline-none"
            />
          </Card>
        </div>

        <div className="lg:col-span-5 space-y-4">
          <Card className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-[#171717]">Preferred payment method</h2>
            <div className="grid gap-2.5">
              {allowCash && (
                <button
                  type="button"
                  onClick={() => setPaymentMethod('CASH')}
                  className={`flex min-h-12 items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${
                    paymentMethod === 'CASH'
                      ? 'border-[#c2410c] bg-orange-50/70 text-[#171717]'
                      : 'border-[#171717]/12 bg-white text-[#525252]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Banknote className="h-4 w-4 text-[#c2410c]" strokeWidth={1.75} />
                    Pay Cash at Table
                  </span>
                  <span className="text-[11px] text-[#737373]">Waiter confirms</span>
                </button>
              )}
              {allowOnline && (
                <button
                  type="button"
                  onClick={() => setPaymentMethod('UPI')}
                  className={`flex min-h-12 items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${
                    paymentMethod === 'UPI'
                      ? 'border-[#c2410c] bg-orange-50/70 text-[#171717]'
                      : 'border-[#171717]/12 bg-white text-[#525252]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Smartphone className="h-4 w-4 text-[#c2410c]" strokeWidth={1.75} />
                    UPI / Online Checkout
                  </span>
                  <span className="text-[11px] text-[#737373]">Pending settlement</span>
                </button>
              )}
            </div>
            <p className="text-[11px] text-[#737373]">
              Orders start with payment status <span className="font-mono">PENDING</span> until
              cash collection is confirmed by floor staff or settled via Razorpay UPI checkout.
            </p>
          </Card>

          <Card className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#171717]">Bill summary</h2>
            <div className="space-y-2 text-xs text-[#525252]">
              <div className="flex justify-between">
                <span>Item subtotal</span>
                <span className="font-mono tabular-nums text-[#171717]">
                  {formatINR(subtotalPaise)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>
                  Tax ({taxConfig.taxRatePercent}%
                  {taxConfig.pricesIncludeTax ? ' incl.' : ''})
                </span>
                <span className="font-mono tabular-nums text-[#171717]">
                  {formatINR(pricing.taxAmountPaise)}
                </span>
              </div>
              {pricing.serviceChargePaise > 0 && (
                <div className="flex justify-between">
                  <span>Service charge ({taxConfig.serviceChargePercent}%)</span>
                  <span className="font-mono tabular-nums text-[#171717]">
                    {formatINR(pricing.serviceChargePaise)}
                  </span>
                </div>
              )}
              <div className="flex justify-between border-t border-[#171717]/8 pt-2.5 text-sm font-semibold text-[#171717]">
                <span>Total (server-verified)</span>
                <span className="font-mono tabular-nums">{formatINR(pricing.totalAmountPaise)}</span>
              </div>
            </div>

            <Button
              type="submit"
              loading={submitting}
              disabled={!allowCash && !allowOnline}
              className="w-full min-h-11 mt-2"
            >
              Place order · {formatINR(pricing.totalAmountPaise)}
            </Button>
          </Card>
        </div>
      </form>
    </div>
  );
}
