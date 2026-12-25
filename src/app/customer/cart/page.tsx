'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Banknote, Minus, Plus, ShoppingBag, Smartphone, Trash2 } from 'lucide-react';
import type { CustomerContextPayload } from '@/components/customer/CustomerShell';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useCart } from '@/contexts/CartContext';
import { useLocale } from '@/contexts/LocaleContext';
import { localizedField } from '@/lib/i18n/locales';
import { formatINR } from '@/lib/utils';
import {
  ORDER_IDEMPOTENCY_HEADER,
  serializeCanonicalOrderPayload,
} from '@/services/orders/logic';
import { calculateConfigurableOrderPricing } from '@/services/orders/pricing-rules';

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
  const { locale, t } = useLocale();

  const [loading, setLoading] = useState(true);
  const [ctx, setCtx] = useState<CustomerContextPayload | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'UPI'>('CASH');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const submitErrorRef = useRef<HTMLParagraphElement>(null);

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

  if (loading) return <Spinner label={t('cart.loading')} />;

  if (!ctx?.dining) {
    return (
      <EmptyState
        icon={<ShoppingBag className="h-8 w-8" strokeWidth={1.5} />}
        title={t('cart.noSession')}
        subtitle={t('cart.scanCode')}
        action={
          <Link
            href="/customer"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
          >
            {t('menu.backHome')}
          </Link>
        }
      />
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<ShoppingBag className="h-8 w-8" strokeWidth={1.5} />}
        title={t('cart.empty')}
        subtitle={t('cart.emptyDescription')}
        action={
          <Link
            href="/customer/menu"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
          >
            {t('common.browseMenu')}
          </Link>
        }
      />
    );
  }

  const taxConfig = ctx.dining.restaurant.taxConfig;
  const pricing = calculateConfigurableOrderPricing({
    lines: items.map((item) => ({
      basePricePaise: item.menuItem.pricePaise,
      customizations: item.customizations.map((c) => ({ priceDeltaPaise: c.priceDeltaPaise })),
      quantity: item.quantity,
      menuItemId: item.menuItem.id,
      categoryId: item.menuItem.categoryId,
    })),
    taxConfig,
    customerId: ctx.user?.id ?? null,
  });

  const allowCash = ctx.dining.restaurant.paymentConfig.allowCash;
  const allowOnline = ctx.dining.restaurant.paymentConfig.allowOnline;

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ctx?.dining || submitting) return;
    const sessionId = ctx.dining.session.id;
    setSubmitError('');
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
        const message = json.error || 'Could not place order';
        setSubmitError(message);
        toast({ title: message, kind: 'error' });
        requestAnimationFrame(() => submitErrorRef.current?.focus());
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
      const networkMessage = 'Network error placing order. Retry safely without duplicating your order.';
      setSubmitError(networkMessage);
      toast({ title: networkMessage, kind: 'error' });
      requestAnimationFrame(() => submitErrorRef.current?.focus());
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
            {t('cart.backToMenu')}
          </Link>
          <h1 className="mt-1 text-2xl font-medium tracking-tight text-[#1f1b16]">
            {t('cart.review')}
          </h1>
          <p className="text-xs text-[#5e554a]">
            {ctx.dining.restaurant.name} · {t('common.table', { number: ctx.dining.table.tableNumber })}
          </p>
        </div>
        <Badge tone="accent">{t('cart.itemsCount', { count: items.reduce((s, i) => s + i.quantity, 0) })}</Badge>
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
                    <p className="text-sm font-semibold text-[#171717]">{localizedField(item.menuItem.name, item.menuItem.translations, locale, 'name')}</p>
                    {item.customizations.length > 0 && (
                      <p className="text-xs text-[#525252]">
                        {item.customizations
                          .map((c) => `${localizedField(c.groupName, c.translations, locale, 'groupName')}: ${localizedField(c.name, c.translations, locale, 'name')}`)
                          .join(' · ')}
                      </p>
                    )}
                    {item.notes && (
                      <p className="text-xs text-[#c2410c]">{t('common.note')}: {item.notes}</p>
                    )}
                    <p className="font-mono text-xs tabular-nums text-[#737373]">
                      {formatINR(unitPaise)} {t('common.each')}
                    </p>
                  </div>

                  <div className="flex flex-col items-end gap-2 shrink-0">
                    <span className="font-mono text-sm font-semibold tabular-nums text-[#171717]">
                      {formatINR(unitPaise * item.quantity)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <div role="group" aria-label={`Quantity of ${item.menuItem.name}`} className="inline-flex items-center rounded-lg border border-[#171717]/15">
                        <button
                          type="button"
                          aria-label={t('common.decrease', { item: localizedField(item.menuItem.name, item.menuItem.translations, locale, 'name') })}
                          onClick={() => updateQuantity(item.id, item.quantity - 1)}
                          className="flex min-h-11 min-w-11 items-center justify-center text-[#525252] hover:text-[#171717]"
                        >
                          <Minus className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                        <span role="status" aria-label={`Quantity of ${item.menuItem.name}`} className="w-6 text-center font-mono text-xs font-semibold tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={t('common.increase', { item: localizedField(item.menuItem.name, item.menuItem.translations, locale, 'name') })}
                          onClick={() => updateQuantity(item.id, item.quantity + 1)}
                          className="flex min-h-11 min-w-11 items-center justify-center text-[#525252] hover:text-[#171717]"
                        >
                          <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      </div>
                      <button
                        type="button"
                        aria-label={t('common.remove', { item: localizedField(item.menuItem.name, item.menuItem.translations, locale, 'name') })}
                        onClick={() => removeItem(item.id)}
                        className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[#525252] hover:bg-red-50 hover:text-[#b91c1c]"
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
              {t('cart.instructions')}
            </label>
            <textarea
              id="order-special-instructions"
              rows={2}
              maxLength={500}
              value={specialInstructions}
              onChange={(e) => setSpecialInstructions(e.target.value)}
              placeholder={t('cart.instructionsPlaceholder')}
              className="w-full rounded-lg border border-[#171717]/15 p-3 text-sm text-[#171717] placeholder:text-[#737373] focus:border-[#c2410c] focus:outline-none"
            />
          </Card>
        </div>

        <div className="lg:col-span-5 space-y-4">
          <Card className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-[#171717]">{t('cart.payment')}</h2>
            <div role="group" aria-label="Select payment method" className="grid gap-2.5">
              {allowCash && (
                <button
                  type="button"
                  aria-pressed={paymentMethod === 'CASH'}
                  onClick={() => setPaymentMethod('CASH')}
                  className={`flex min-h-12 items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${
                    paymentMethod === 'CASH'
                      ? 'border-[#c2410c] bg-orange-50/70 text-[#171717]'
                      : 'border-[#171717]/12 bg-white text-[#525252]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Banknote className="h-4 w-4 text-[#c2410c]" strokeWidth={1.75} />
                    {t('cart.cash')}
                  </span>
                  <span className="text-[11px] text-[#737373]">{t('cart.cashHint')}</span>
                </button>
              )}
              {allowOnline && (
                <button
                  type="button"
                  aria-pressed={paymentMethod === 'UPI'}
                  onClick={() => setPaymentMethod('UPI')}
                  className={`flex min-h-12 items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${
                    paymentMethod === 'UPI'
                      ? 'border-[#c2410c] bg-orange-50/70 text-[#171717]'
                      : 'border-[#171717]/12 bg-white text-[#525252]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Smartphone className="h-4 w-4 text-[#c2410c]" strokeWidth={1.75} />
                    {t('cart.online')}
                  </span>
                  <span className="text-[11px] text-[#737373]">{t('cart.onlineHint')}</span>
                </button>
              )}
            </div>
            <p className="text-[11px] text-[#737373]">
              {t('cart.paymentHint')}
            </p>
          </Card>

          <Card className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#171717]">{t('cart.billSummary')}</h2>
            <div className="space-y-2 text-xs text-[#525252]">
              <div className="flex justify-between">
                <span>{t('cart.itemSubtotal')}</span>
                <span className="font-mono tabular-nums text-[#171717]">
                  {formatINR(subtotalPaise)}
                </span>
              </div>
              {pricing.discountAmountPaise > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>{pricing.pricingSnapshot.discount?.label ?? 'Discount'}</span>
                  <span className="font-mono tabular-nums">−{formatINR(pricing.discountAmountPaise)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>
                  {t('common.tax')} ({taxConfig.taxRatePercent}%
                  {taxConfig.pricesIncludeTax ? ` ${t('cart.taxIncluded')}` : ''})
                </span>
                <span className="font-mono tabular-nums text-[#171717]">
                  {formatINR(pricing.taxAmountPaise)}
                </span>
              </div>
              {pricing.serviceChargePaise > 0 && (
                <div className="flex justify-between">
                  <span>{t('common.serviceCharge')} ({taxConfig.serviceChargePercent}%)</span>
                  <span className="font-mono tabular-nums text-[#171717]">
                    {formatINR(pricing.serviceChargePaise)}
                  </span>
                </div>
              )}
              <div className="flex justify-between border-t border-[#171717]/8 pt-2.5 text-sm font-semibold text-[#171717]">
                <span>{t('cart.totalVerified')}</span>
                <span className="font-mono tabular-nums">{formatINR(pricing.totalAmountPaise)}</span>
              </div>
            </div>

            {submitError && (
              <p ref={submitErrorRef} id="cart-submit-error" role="alert" tabIndex={-1} className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                {submitError}
              </p>
            )}
            <Button
              type="submit"
              loading={submitting}
              aria-describedby={submitError ? 'cart-submit-error' : undefined}
              disabled={!allowCash && !allowOnline}
              className="w-full min-h-11 mt-2"
            >
              {t('cart.placeOrder', { amount: formatINR(pricing.totalAmountPaise) })}
            </Button>
          </Card>
        </div>
      </form>
    </div>
  );
}
