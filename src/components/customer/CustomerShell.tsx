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
      taxConfig: {
        taxRatePercent: number;
        serviceChargePercent: number;
        pricesIncludeTax?: boolean;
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
  { href: '/customer/menu', label: 'Menu', icon: Utensils },
  { href: '/customer/cart', label: 'Cart', icon: ShoppingBag },
  { href: '/customer/orders', label: 'Orders', icon: ClipboardList },
  { href: '/customer/bills', label: 'Bill', icon: Receipt },
  { href: '/customer/profile', label: 'Account', icon: User },
];

export function CustomerShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { itemCount, setSessionScope } = useCart();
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
    } catch {
      // Non-blocking context fetch
    }
  }, [setSessionScope]);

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
        toast({ title: json.error || 'Could not send request', kind: 'error' });
        return;
      }
      toast({
        title: type === 'BILL_REQUEST' ? 'Bill requested' : 'Waiter called',
        msg: 'Floor staff has been notified for your table.',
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
    <div className="customer-a11y min-h-dvh bg-[#f7f4ee] text-[#1f1b16] flex flex-col pb-20 sm:pb-8">
      <a href="#customer-main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-white focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-[#171717] focus:shadow-xl">
        Skip to main content
      </a>
      <header className="sticky top-0 z-30 border-b border-[#1f1b16]/10 bg-[#fdfbf7]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/customer"
              aria-label="DineOS Dining home"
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
                  <Badge tone="accent">Table {ctx.dining.table.tableNumber}</Badge>
                ) : (
                  <span>Guest & Diner Portal</span>
                )}
              </div>
            </div>
          </div>

          <nav aria-label="Primary customer navigation" className="hidden md:flex items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active =
                pathname === item.href ||
                (item.href !== '/customer' && pathname.startsWith(`${item.href}/`));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors',
                    active
                      ? 'bg-[#c2410c] text-white'
                      : 'text-[#5e554a] hover:bg-[#1f1b16]/5 hover:text-[#1f1b16]'
                  )}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>{item.label}</span>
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

          {ctx?.dining ? (
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="outline"
                size="sm"
                loading={sendingType === 'CALL_WAITER'}
                aria-label={waiterReq ? waiterReq.status === 'ACKNOWLEDGED' ? 'Waiter is coming' : 'Waiter has been paged' : 'Call waiter'}
                onClick={() => handleQuickRequest('CALL_WAITER')}
                className="min-h-10 sm:min-h-8"
              >
                <BellRing className="h-3.5 w-3.5 text-[#c2410c]" strokeWidth={1.75} />
                <span className="hidden sm:inline">
                  {waiterReq
                    ? waiterReq.status === 'ACKNOWLEDGED'
                      ? 'Waiter coming'
                      : 'Waiter paged'
                    : 'Call waiter'}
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
                <span>{billReq ? 'Bill requested' : 'Request bill'}</span>
              </Button>
            </div>
          ) : (
            !ctx?.user && (
              <Link
                href="/login"
                className="inline-flex min-h-10 items-center rounded-lg border border-[#1f1b16]/15 bg-white px-3 text-xs font-medium text-[#1f1b16] hover:bg-[#fafafa]"
              >
                Sign in
              </Link>
            )
          )}
        </div>
      </header>

      <main id="customer-main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6">{children}</main>

      <nav
        aria-label="Mobile dining navigation"
        className="fixed bottom-0 inset-x-0 z-30 border-t border-[#1f1b16]/10 bg-[#fdfbf7]/95 backdrop-blur-sm md:hidden"
      >
        <div className="grid grid-cols-5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              pathname === item.href ||
              (item.href !== '/customer' && pathname.startsWith(`${item.href}/`));
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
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
