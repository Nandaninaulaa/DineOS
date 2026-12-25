'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BellRing,
  ClipboardList,
  Receipt,
  ShoppingBag,
  User,
  Utensils,
} from 'lucide-react';
import { useCart } from '@/contexts/CartContext';
import { useLocale } from '@/contexts/LocaleContext';
import type { LanguageConfig, Locale } from '@/lib/i18n/locales';
import { useToast } from '@/components/ui/Toast';
import { Badge, Button } from '@/components/ui/primitives';
import { DineOSLogo } from '@/components/shared/DineOSLogo';
import { cn } from '@/lib/utils';

export interface CustomerContextPayload {
  user: {
    id: string;
    email: string | null;
    phone: string | null;
    fullName: string | null;
  } | null;
  dining: {
    restaurant: {
      id: string;
      slug: string;
      name: string;
      address: string;
      phone: string;
      currency: string;
      languageConfig?: LanguageConfig;
      taxConfig: {
        taxRatePercent: number;
        serviceChargePercent: number;
        pricesIncludeTax?: boolean;
        serviceChargeApplyAfterDiscount?: boolean;
        discountRules?: Array<{ id: string; label: string; enabled: boolean; type: 'PERCENTAGE' | 'FIXED'; value: number; priority: number; startsAt?: string | null; endsAt?: string | null; minimumSubtotalPaise?: number; menuItemIds?: string[]; categoryIds?: string[]; requiresCustomer?: boolean }>;
      };
      paymentConfig: {
        allowCash: boolean;
        allowOnline: boolean;
        upiId?: string | null;
      };
      orderingPreferences: {
        allowGuestOrders: boolean;
        enableGames: boolean;
      };
    };
    table: {
      id: string;
      tableNumber: string;
      section: string | null;
    };
    session: {
      id: string;
      openedAt: string;
      status: string;
    };
  } | null;
  openRequests: Array<{
    id: string;
    type: 'CALL_WAITER' | 'BILL_REQUEST';
    status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
    title: string;
  }>;
}

const NAV_ITEMS = [
  { href: '/customer/menu', label: 'common.menu', icon: Utensils },
  { href: '/customer/cart', label: 'common.cart', icon: ShoppingBag },
  { href: '/customer/orders', label: 'common.orders', icon: ClipboardList },
  { href: '/customer/bills', label: 'common.bill', icon: Receipt },
  { href: '/customer/profile', label: 'common.account', icon: User },
] as const;

export function CustomerShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { itemCount, setSessionScope } = useCart();
  const { locale, config, setLocale, setRestaurantConfig, t } = useLocale();
  const { toast } = useToast();

  const [ctx, setCtx] = useState<CustomerContextPayload | null>(null);
  const [sendingType, setSendingType] = useState<'CALL_WAITER' | 'BILL_REQUEST' | null>(null);

  const loadContext = useCallback(async () => {
    try {
      const res = await fetch('/api/customer/context', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as CustomerContextPayload;
      setCtx(json);
      setSessionScope(json.dining?.session.id ?? null);
      if (json.dining?.restaurant) {
        setRestaurantConfig(json.dining.restaurant.id, json.dining.restaurant.languageConfig);
      }
    } catch {
      // Non-blocking context fetch
    }
  }, [setSessionScope, setRestaurantConfig]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadContext();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadContext, pathname]);

  const handleQuickRequest = async (type: 'CALL_WAITER' | 'BILL_REQUEST') => {
    setSendingType(type);
    try {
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
        msg: t('common.staffNotified'),
        kind: 'success',
      });
      await loadContext();
    } finally {
      setSendingType(null);
    }
  };

  const waiterReq = ctx?.openRequests?.find((r) => r.type === 'CALL_WAITER');
  const billReq = ctx?.openRequests?.find((r) => r.type === 'BILL_REQUEST');

  return (
    <div className="min-h-dvh bg-[#f7f4ee] text-[#1f1b16] flex flex-col pb-20 sm:pb-8">
      <header className="sticky top-0 z-30 border-b border-[#1f1b16]/10 bg-[#fdfbf7]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/customer"
              aria-label={t("common.home")}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
            >
              <DineOSLogo variant="mark" height={34} />
            </Link>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#1f1b16] truncate">
                {ctx?.dining?.restaurant.name || 'DineOS Dining'}
              </p>
              <div className="flex items-center gap-2 text-xs text-[#5e554a]">
                {ctx?.dining ? (
                  <Badge tone="accent">{t('common.table', { number: ctx.dining.table.tableNumber })}</Badge>
                ) : (
                  <span>{t('common.guest')}</span>
                )}
              </div>
            </div>
          </div>

          <nav aria-label="Primary customer navigation" className="hidden md:flex items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active =
                pathname === item.href ||
                pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    'inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors',
                    active
                      ? 'bg-[#c2410c] text-white'
                      : 'text-[#5e554a] hover:bg-[#1f1b16]/5 hover:text-[#1f1b16]'
                  )}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>{t(item.label)}</span>
                  {item.href === '/customer/cart' && itemCount > 0 && (
                    <span
                      className={cn(
                        'ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                        active ? 'bg-white text-[#c2410c]' : 'bg-[#c2410c] text-white'
                      )}
                    >
                      {itemCount}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          <label className="shrink-0">
            <span className="sr-only">{t('common.language')}</span>
            <select aria-label={t('common.language')} value={locale}
              onChange={(event) => setLocale(event.target.value as Locale)}
              className="max-w-24 rounded-lg border border-[#1f1b16]/15 bg-white px-2 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#c2410c]">
              {config.supportedLocales.map((language) => (
                <option key={language} value={language}>
                  {{ en: 'English', hi: 'हिन्दी', es: 'Español' }[language]}
                </option>
              ))}
            </select>
          </label>
          {ctx?.dining ? (
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="outline"
                size="sm"
                loading={sendingType === 'CALL_WAITER'}
                onClick={() => handleQuickRequest('CALL_WAITER')}
                className="min-h-10 sm:min-h-8"
              >
                <BellRing className="h-3.5 w-3.5 text-[#c2410c]" strokeWidth={1.75} />
                <span className="hidden sm:inline">
                  {waiterReq
                    ? waiterReq.status === 'ACKNOWLEDGED'
                      ? t('common.waiterComing')
                      : t('common.waiterPaged')
                    : t('common.callWaiter')}
                </span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                loading={sendingType === 'BILL_REQUEST'}
                onClick={() => handleQuickRequest('BILL_REQUEST')}
                className="min-h-10 sm:min-h-8 hidden sm:inline-flex"
              >
                <Receipt className="h-3.5 w-3.5 text-[#c2410c]" strokeWidth={1.75} />
                <span>{billReq ? t('common.billRequested') : t('common.requestBill')}</span>
              </Button>
            </div>
          ) : (
            !ctx?.user && (
              <Link
                href="/login"
                className="inline-flex min-h-10 items-center rounded-lg border border-[#1f1b16]/15 bg-white px-3 text-xs font-medium text-[#1f1b16] hover:bg-[#fafafa]"
              >
                {t('common.signIn')}
              </Link>
            )
          )}
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6">{children}</main>

      <nav
        aria-label="Mobile dining navigation"
        className="fixed bottom-0 inset-x-0 z-30 border-t border-[#1f1b16]/10 bg-[#fdfbf7]/95 backdrop-blur-sm md:hidden"
      >
        <div className="grid grid-cols-5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              pathname === item.href ||
              pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  'relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors',
                  active ? 'text-[#c2410c]' : 'text-[#5e554a]'
                )}
              >
                <Icon className="h-4 w-4" strokeWidth={1.75} />
                <span>{item.label}</span>
                {item.href === '/customer/cart' && itemCount > 0 && (
                  <span className="absolute right-3 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#c2410c] px-1 text-[10px] font-semibold text-white tabular-nums">
                    {itemCount}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
