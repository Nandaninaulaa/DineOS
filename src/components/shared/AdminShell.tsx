'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  Bell,
  ChefHat,
  CreditCard,
  FolderKanban,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Truck,
  QrCode,
  Receipt,
  ScrollText,
  Settings,
  ShoppingBag,
  Star,
  Table2,
  CalendarDays,
  CalendarClock,
  Clock3,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import { cn, elapsedLabel } from '@/lib/utils';
import { DineOSLogo } from '@/components/shared/DineOSLogo';

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  ownerOnly?: boolean;
}

const ADMIN_NAV: NavItem[] = [
  { href: '/admin', label: 'Overview', icon: LayoutDashboard },
  { href: '/admin/orders', label: 'Orders', icon: ShoppingBag },
  { href: '/admin/menu', label: 'Menu items', icon: Utensils },
  { href: '/admin/categories', label: 'Categories', icon: FolderKanban },
  { href: '/admin/tables', label: 'Tables', icon: Table2 },
  { href: '/admin/reservations', label: 'Reservations', icon: CalendarDays },
  { href: '/admin/qr-management', label: 'QR codes', icon: QrCode },
  { href: '/admin/staff', label: 'Staff & invites', icon: Users },
  { href: '/admin/attendance', label: 'Attendance', icon: Clock3 },
  { href: '/admin/schedule', label: 'Staff schedule', icon: CalendarClock },
  { href: '/admin/inventory', label: 'Inventory', icon: Package },
  { href: '/admin/menu-margins', label: 'Menu margins', icon: BarChart3 },
  { href: '/admin/procurement', label: 'Suppliers & purchases', icon: Truck },
  { href: '/admin/payments', label: 'Payments', icon: CreditCard },
  { href: '/admin/payment-reconciliation', label: 'Reconciliation', icon: Receipt },
  { href: '/admin/receipts', label: 'Receipts', icon: Receipt },
  { href: '/admin/feedback', label: 'Feedback', icon: Star },
  { href: '/admin/alerts', label: 'Alerts', icon: Bell },
  { href: '/notification-preferences', label: 'Notification preferences', icon: Bell },
  { href: '/admin/analytics', label: 'Analytics', icon: BarChart3 },
  { href: '/admin/audit-logs', label: 'Audit logs', icon: ScrollText, ownerOnly: true },
  { href: '/admin/settings', label: 'Settings', icon: Settings, ownerOnly: true },
];

export function AdminShell({
  restaurantName,
  restaurantSlug,
  userName,
  role,
  children,
}: {
  restaurantName: string;
  restaurantSlug: string;
  userName: string;
  role: 'OWNER' | 'MANAGER';
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<
    Array<{
      id: string;
      title: string;
      body: string;
      link: string | null;
      isRead: boolean;
      createdAt: string;
    }>
  >([]);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await fetch('/api/notifications', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      setNotifications(json.notifications || []);
    } catch {
      // Non-blocking
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void loadNotifications(), 0);
    return () => clearTimeout(t);
  }, [loadNotifications, pathname]);

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const markAllRead = async () => {
    await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    await loadNotifications();
  };

  const visibleNav = ADMIN_NAV.filter((item) => !item.ownerOnly || role === 'OWNER');

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  };

  const SidebarContent = (
    <div className="flex h-full flex-col justify-between bg-white px-4 py-5">
      <div>
        <div className="flex items-center justify-between px-2 pb-4 border-b border-[#171717]/8">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#171717] truncate">{restaurantName}</p>
            <p className="text-xs text-[#737373] font-mono truncate">/{restaurantSlug}</p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-label={`Notifications (${unreadCount} unread)`}
              onClick={() => setNotifOpen((o) => !o)}
              className="relative rounded-md p-1.5 text-[#525252] hover:bg-[#f4f4f5]"
            >
              <Bell className="h-4 w-4" strokeWidth={1.75} />
              {unreadCount > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[#c2410c] px-1 text-[9px] font-bold text-white">
                  {unreadCount}
                </span>
              )}
            </button>
            <span className="rounded-md bg-[#f4f4f5] px-2 py-0.5 text-[11px] font-medium text-[#525252]">
              {role === 'OWNER' ? 'Owner' : 'Manager'}
            </span>
          </div>
        </div>

        {notifOpen && (
          <div className="mt-2 rounded-xl border border-[#171717]/12 bg-[#fafafa] p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#171717]">Notifications</span>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead()}
                  className="text-[11px] font-medium text-[#c2410c] hover:underline"
                >
                  Mark all read
                </button>
              )}
            </div>
            {notifications.length === 0 ? (
              <p className="text-[#737373]">No notifications yet.</p>
            ) : (
              <div className="max-h-48 overflow-y-auto space-y-1.5">
                {notifications.slice(0, 6).map((n) => (
                  <Link
                    key={n.id}
                    href={n.link || '/admin/alerts'}
                    onClick={() => setNotifOpen(false)}
                    className={`block rounded-lg border p-2 ${
                      n.isRead ? 'border-transparent bg-white' : 'border-orange-200 bg-orange-50/70'
                    }`}
                  >
                    <p className="font-medium text-[#171717] truncate">{n.title}</p>
                    <p className="text-[11px] text-[#737373]">{elapsedLabel(n.createdAt)}</p>
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}

        <nav className="mt-4 space-y-0.5" aria-label="Admin navigation">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/admin'
                ? pathname === '/admin'
                : pathname === item.href || pathname.startsWith(`${item.href}/`);

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={cn(
                  'flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors',
                  active
                    ? 'bg-[#f4f4f5] text-[#171717]'
                    : 'text-[#525252] hover:bg-[#fafafa] hover:text-[#171717]'
                )}
              >
                <Icon
                  className={cn('h-4 w-4 shrink-0', active ? 'text-[#c2410c]' : 'text-[#737373]')}
                  strokeWidth={1.75}
                />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="mt-6 border-t border-[#171717]/8 pt-4 space-y-0.5">
          <p className="px-2.5 pb-1 text-xs text-[#737373]">Operations</p>
          <Link
            href="/kitchen"
            className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-[#525252] hover:bg-[#fafafa] hover:text-[#171717]"
          >
            <ChefHat className="h-4 w-4 text-[#737373]" strokeWidth={1.75} />
            <span>Kitchen display</span>
          </Link>
          <Link
            href="/staff"
            className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-[#525252] hover:bg-[#fafafa] hover:text-[#171717]"
          >
            <Utensils className="h-4 w-4 text-[#737373]" strokeWidth={1.75} />
            <span>Floor staff</span>
          </Link>
        </div>
      </div>

      <div className="border-t border-[#171717]/8 pt-4 space-y-2.5">
        <div className="px-2 space-y-1.5">
          <DineOSLogo variant="full" height={20} priority={false} />
          <p className="text-xs font-medium text-[#171717] truncate">{userName}</p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/select-restaurant"
            className="flex-1 rounded-lg border border-[#171717]/12 px-2.5 py-1.5 text-center text-xs font-medium text-[#525252] hover:bg-[#f4f4f5]"
          >
            Switch
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#171717]/12 px-2.5 py-1.5 text-xs font-medium text-[#525252] hover:bg-[#f4f4f5]"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
            Sign out
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#fafafa] text-[#171717] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-[#171717]/8 bg-white">
        <div className="sticky top-0 h-screen overflow-y-auto">{SidebarContent}</div>
      </aside>

      {/* Mobile Header + Drawer */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="lg:hidden flex h-14 items-center justify-between border-b border-[#171717]/8 bg-white px-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              className="rounded-lg p-1.5 text-[#525252] hover:bg-[#f4f4f5]"
            >
              <Menu className="h-5 w-5" strokeWidth={1.75} />
            </button>
            <span className="text-sm font-semibold text-[#171717]">{restaurantName}</span>
          </div>
          <span className="rounded-md bg-[#f4f4f5] px-2 py-0.5 text-xs font-medium text-[#525252]">
            {role === 'OWNER' ? 'Owner' : 'Manager'}
          </span>
        </header>

        {mobileOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="fixed inset-0 bg-black/40" onClick={() => setMobileOpen(false)} />
            <div className="relative z-10 w-64 max-w-[80vw] bg-white h-full shadow-xl">
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
                className="absolute right-3 top-4 rounded-lg p-1 text-[#737373] hover:bg-[#f4f4f5]"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
              {SidebarContent}
            </div>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
