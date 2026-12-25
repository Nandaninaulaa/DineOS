'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { CalendarDays, ChefHat, History, LayoutGrid, LogOut, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';

export function KitchenShell({
  restaurantName,
  userName,
  role,
  authMethod,
  children,
}: {
  restaurantName: string;
  userName: string;
  role: string;
  authMethod: 'SUPABASE' | 'PIN';
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  };

  const navItems = [
    { href: '/kitchen/schedule', label: 'My schedule', icon: CalendarDays },
    { href: '/kitchen', label: 'Live Queue', icon: LayoutGrid },
    { href: '/kitchen/history', label: 'Ticket History', icon: History },
    { href: '/notification-preferences', label: 'Notifications', icon: History },
  ];

  return (
    <div className="min-h-dvh bg-[#0f0f10] text-[#ededed] flex flex-col">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#141416]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#c2410c] text-white">
              <ChefHat className="h-5 w-5" strokeWidth={1.75} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white truncate">
                {restaurantName} · Kitchen Display
              </p>
              <p className="text-xs text-[#a1a1a6] truncate">
                {userName} · {role}
                {authMethod === 'PIN' ? ' (PIN Terminal)' : ''}
              </p>
            </div>
          </div>

          <nav aria-label="Kitchen navigation" className="flex w-full sm:w-auto items-center gap-1.5 overflow-x-auto no-scrollbar">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active =
                item.href === '/kitchen'
                  ? pathname === '/kitchen' || pathname === '/kitchen/orders'
                  : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    'inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium whitespace-nowrap transition-colors',
                    active
                      ? 'bg-[#c2410c] text-white'
                      : 'bg-white/5 text-[#d4d4d8] hover:bg-white/10'
                  )}
                >
                  <Icon className="h-4 w-4" strokeWidth={1.75} />
                  <span>{item.label}</span>
                </Link>
              );
            })}

            {(role === 'OWNER' || role === 'MANAGER') && (
              <Link
                href="/admin"
                className="hidden sm:inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-white/15 px-3 text-xs font-medium text-[#d4d4d8] hover:bg-white/10"
              >
                <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
                Admin
              </Link>
            )}

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-white/15 px-3 text-xs font-medium text-[#d4d4d8] hover:bg-white/10"
            >
              <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1600px] flex-1 p-4 sm:p-6">{children}</main>
    </div>
  );
}
