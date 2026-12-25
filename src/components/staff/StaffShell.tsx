'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BellRing,
  CalendarDays,
  ClipboardList,
  Clock3,
  LayoutGrid,
  LogOut,
  ShieldCheck,
  Table2,
  UtensilsCrossed,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export function StaffShell({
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
    { href: '/staff/schedule', label: 'My schedule', icon: CalendarDays },
    { href: '/staff', label: 'Floor Grid', icon: LayoutGrid },
    { href: '/staff/tables', label: 'Tables', icon: Table2 },
    { href: '/staff/reservations', label: 'Reservations', icon: CalendarDays },
    { href: '/staff/requests', label: 'Requests', icon: BellRing },
    { href: '/staff/orders', label: 'Orders', icon: ClipboardList },
    { href: '/staff/attendance', label: 'Attendance', icon: Clock3 },
    { href: '/notification-preferences', label: 'Notifications', icon: BellRing },
  ];

  return (
    <div className="min-h-dvh bg-[#fafafa] text-[#171717] flex flex-col">
      <header className="sticky top-0 z-30 border-b border-[#171717]/10 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#c2410c] text-white">
              <UtensilsCrossed className="h-5 w-5" strokeWidth={1.75} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#171717] truncate">
                {restaurantName} · Floor Operations
              </p>
              <p className="text-xs text-[#737373] truncate">
                {userName} · {role}
                {authMethod === 'PIN' ? ' (PIN Terminal)' : ''}
              </p>
            </div>
          </div>

          <nav aria-label="Floor staff navigation" className="flex w-full sm:w-auto items-center gap-1.5 overflow-x-auto no-scrollbar">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    'inline-flex min-h-10 sm:min-h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors',
                    active
                      ? 'bg-[#171717] text-white'
                      : 'text-[#525252] hover:bg-[#f4f4f5] hover:text-[#171717]'
                  )}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>{item.label}</span>
                </Link>
              );
            })}

            {(role === 'OWNER' || role === 'MANAGER') && (
              <Link
                href="/admin"
                className="hidden sm:inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#171717]/12 px-3 text-xs font-medium text-[#525252] hover:bg-[#f4f4f5]"
              >
                <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
                Admin
              </Link>
            )}

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#171717]/12 px-3 text-xs font-medium text-[#525252] hover:bg-[#f4f4f5]"
            >
              <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">{children}</main>
    </div>
  );
}
