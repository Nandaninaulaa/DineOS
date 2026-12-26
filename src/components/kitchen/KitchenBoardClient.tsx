'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChefHat,
  Clock,
  Flame,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useToast } from '@/components/ui/Toast';
import { useRestaurantRealtime } from '@/hooks/useRestaurantRealtime';
import { useNotificationDelivery } from '@/hooks/useNotificationDelivery';
import { cn, formatDateTime } from '@/lib/utils';
import {
  canAdvanceTicket,
  isEditableTarget,
  KDS_SHORTCUT_REFERENCE,
  nextFocusIndex,
  nextKitchenStatus,
  resolveKdsShortcut,
} from '@/components/kitchen/kds-shortcuts';
import {
  sortKitchenTickets,
  type KitchenProjectedTicket,
  type KitchenTicketSortMode,
  type OrderStatus,
} from '@/services/orders/logic';

interface StockAlertRow {
  id: string;
  title: string;
  description: string;
  createdAt: string;
}

function playKitchenChime() {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // Audio playback may be blocked prior to gesture
  }
}

function formatTimer(createdAtIso: string, nowMs: number): { text: string; minutes: number } {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(createdAtIso).getTime()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return {
    text: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
    minutes: mins,
  };
}

export function KitchenBoardClient({
  restaurantId,
  authMethod,
  view = 'active',
}: {
  restaurantId: string;
  authMethod: 'SUPABASE' | 'PIN';
  view?: 'active' | 'history';
}) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [tickets, setTickets] = useState<KitchenProjectedTicket[]>([]);
  const [stations, setStations] = useState<Array<{id:string;name:string;isActive:boolean}>>([]);
  const [stationFilter, setStationFilter] = useState('ALL');
  const [overdueThreshold, setOverdueThreshold] = useState(15);
  const [stockAlerts, setStockAlerts] = useState<StockAlertRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sortMode, setSortMode] = useState<KitchenTicketSortMode>('oldest');
  const [search, setSearch] = useState('');
  const deliverNotifications = useNotificationDelivery(playKitchenChime);
  const [criticalAlerts, setCriticalAlerts] = useState<Array<{ id: string; title: string }>>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [focusedTicketId, setFocusedTicketId] = useState<string | null>(null);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const ticketRefs = useRef(new Map<string, HTMLElement>());
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadSeqRef = useRef(0);

  const loadOrders = useCallback(async () => {
    // Only the latest request may update the board: a slow earlier
    // response must not overwrite fresher tickets.
    const seq = ++loadSeqRef.current;
    try {
      const res = await fetch(`/api/kitchen/orders?view=${view}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok || seq !== loadSeqRef.current) return;

      const list: KitchenProjectedTicket[] = json.tickets || [];
      setTickets(list);
      setStations(json.stations ?? []);
      setOverdueThreshold(json.overdueThresholdMinutes ?? 15);
      setStockAlerts(json.stockAlerts || []);

      if (view === 'active') {
        const events: Array<{ id: string; type: string; title: string }> = json.notificationEvents ?? [];
        setCriticalAlerts(events.filter(e => e.type === 'ORDER_DELAYED'));
        if (json.notificationPreferences) deliverNotifications(events, json.notificationPreferences);
      }
    } catch {
      // Keep showing the last good board; polling/realtime retries.
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [deliverNotifications, view]);

  useEffect(() => {
    const timer = setTimeout(() => void loadOrders(), 0);
    return () => clearTimeout(timer);
  }, [loadOrders]);

  useEffect(() => {
    if (view !== 'active') return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [view]);

  const { connectionMode } = useRestaurantRealtime({
    channelName: `kitchen-${restaurantId}-${view}`,
    tables: ['orders', 'alerts', 'preparation_station_tickets'],
    filter: `restaurant_id=eq.${restaurantId}`,
    enabled: true,
    enableRealtime: authMethod === 'SUPABASE',
    pollIntervalMs: 5000,
    onChange: loadOrders,
  });

  // JWT RLS may intentionally fail closed for users who belong to multiple
  // restaurants, even while the realtime channel is connected. A low-frequency
  // independent refresh keeps their server-authorized station view current.
  useEffect(() => {
    const timer = setInterval(() => void loadOrders(), 15000);
    return () => clearInterval(timer);
  }, [loadOrders]);

  // Stabilised so the keyboard listener below can depend on it (and on
  // loadOrders, which closes over soundEnabled/view) instead of risking
  // a stale closure. toast is already a stable useCallback.
  const handleTransition = useCallback(
    async (ticket: KitchenProjectedTicket, nextStatus: OrderStatus) => {
      setBusyId(ticket.id);
      try {
        const res = await fetch(
          ticket.stationTicketId
            ? `/api/kitchen/station-tickets/${ticket.stationTicketId}`
            : `/api/orders/${ticket.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ticket.stationTicketId
            ? { expectedStatus: ticket.status, status: nextStatus }
            : { status: nextStatus }),
        });
        const json = await res.json();
        if (!res.ok) {
          toast({ title: json.error || 'Could not update order', kind: 'error' });
          return;
        }
        toast({
          title: ticket.stationTicketId
            ? `${ticket.stationName ?? 'Station'} · Order #${json.order.orderNumber} → ${nextStatus}`
            : `Order #${json.order.orderNumber} → ${nextStatus}`,
          kind: 'success',
        });
        await loadOrders();
      } finally {
        setBusyId(null);
      }
    },
    [loadOrders, toast]
  );

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    const visible = tickets.filter((t) => {
      if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
      if (stationFilter !== 'ALL' && t.stationId !== stationFilter) return false;
      if (
        q &&
        !String(t.orderNumber).includes(q) &&
        !t.tableNumber.toLowerCase().includes(q) &&
        !t.items.some((i) => i.itemNameSnapshot.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });
    return sortKitchenTickets(visible, sortMode);
  }, [search, sortMode, statusFilter, stationFilter, tickets]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { ALL: tickets.length };
    for (const t of tickets) {
      map[t.status] = (map[t.status] ?? 0) + 1;
    }
    return map;
  }, [tickets]);

  const filterTabs =
    view === 'active'
      ? [
          { key: 'ALL', label: `All (${counts.ALL ?? 0})` },
          { key: 'PLACED', label: `Incoming (${counts.PLACED ?? 0})` },
          { key: 'ACCEPTED', label: `Accepted (${counts.ACCEPTED ?? 0})` },
          { key: 'PREPARING', label: `Preparing (${counts.PREPARING ?? 0})` },
          { key: 'READY', label: `Ready (${counts.READY ?? 0})` },
        ]
      : [
          { key: 'ALL', label: `All (${counts.ALL ?? 0})` },
          { key: 'READY', label: `Ready (${counts.READY ?? 0})` },
          { key: 'SERVED', label: `Served (${counts.SERVED ?? 0})` },
          { key: 'COMPLETED', label: `Completed (${counts.COMPLETED ?? 0})` },
          { key: 'CANCELLED', label: `Cancelled (${counts.CANCELLED ?? 0})` },
        ];

  // Keyboard shortcuts (see kds-shortcuts.ts for the rules). Enter only
  // selects the focused ticket; advancing goes through the same
  // handleTransition path as the on-card button, so the status API's
  // validation and role checks still decide.
  useEffect(() => {
    const focusTicketAt = (index: number) => {
      const ticket = filteredTickets[index];
      if (!ticket) return;
      setFocusedTicketId(ticket.id);
      const el = ticketRefs.current.get(ticket.id);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: 'nearest' });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveKdsShortcut(event, {
        editable: isEditableTarget(event.target),
        helpOpen: showShortcuts,
      });
      if (!action) return;
      const focusedIndex = filteredTickets.findIndex((t) => t.id === focusedTicketId);
      const focused = focusedIndex >= 0 ? filteredTickets[focusedIndex] : null;

      switch (action.type) {
        case 'move':
          event.preventDefault();
          focusTicketAt(nextFocusIndex(focusedIndex, filteredTickets.length, action.delta));
          break;
        case 'first':
          event.preventDefault();
          focusTicketAt(0);
          break;
        case 'last':
          event.preventDefault();
          focusTicketAt(filteredTickets.length - 1);
          break;
        case 'select':
          // A focused button already handles Enter natively; only claim
          // it when focus is on a ticket card / the board itself.
          if ((event.target as HTMLElement | null)?.tagName === 'BUTTON') return;
          if (focused) {
            event.preventDefault();
            setSelectedTicketId(focused.id);
          }
          break;
        case 'advance':
          if (view === 'active' && canAdvanceTicket(focused, busyId)) {
            event.preventDefault();
            const next = nextKitchenStatus(focused.status);
            if (next) void handleTransition(focused, next);
          }
          break;
        case 'refresh':
          event.preventDefault();
          void loadOrders();
          break;
        case 'focus-search':
          event.preventDefault();
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
          break;
        case 'toggle-help':
          event.preventDefault();
          setShowShortcuts((open) => !open);
          break;
        case 'close-help':
          event.preventDefault();
          setShowShortcuts(false);
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busyId, filteredTickets, focusedTicketId, handleTransition, loadOrders, showShortcuts, view]);

  return (
    <div className="space-y-5">
      {view === 'active' && criticalAlerts.map(alert => (
        <div key={alert.id} role="alert" className="rounded-lg border border-red-500 bg-red-950 p-3 text-sm text-red-100">{alert.title}</div>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">
            {view === 'active' ? 'Live Preparation Queue' : 'Kitchen Ticket History'}
          </h1>
          <p className="text-xs text-[#a1a1a6]">
            {view === 'active'
              ? `Tickets marked overdue after ${overdueThreshold} minutes`
              : 'Recently completed, served, and cancelled kitchen tickets'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium',
              connectionMode === 'LIVE'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-white/15 bg-white/5 text-[#d4d4d8]'
            )}
          >
            <span
              className={cn(
                'h-2 w-2 rounded-full',
                connectionMode === 'LIVE' ? 'bg-emerald-400' : 'bg-amber-400'
              )}
            />
            {connectionMode === 'LIVE'
              ? 'Realtime Live'
              : connectionMode === 'RECONNECTING'
                ? 'Reconnecting · Auto-Polling (5s)'
                : 'Auto-Polling (5s)'}
          </span>



          <button
            type="button"
            onClick={() => setShowShortcuts((open) => !open)}
            aria-expanded={showShortcuts}
            aria-label="Keyboard shortcuts"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-[#d4d4d8] hover:bg-white/10"
          >
            Shortcuts (?)
          </button>

          <button
            type="button"
            onClick={() => void loadOrders()}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-[#d4d4d8] hover:bg-white/10"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
            Refresh
          </button>
        </div>
      </div>

      {showShortcuts && (
        <div
          role="region"
          aria-label="Keyboard shortcuts"
          className="rounded-xl border border-white/10 bg-[#19191b] px-4 py-3 text-xs text-[#d4d4d8]"
        >
          <p className="mb-2 font-semibold text-white">Keyboard shortcuts</p>
          <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {KDS_SHORTCUT_REFERENCE.map((shortcut) => (
              <li key={shortcut.keys} className="flex items-baseline gap-2">
                <kbd className="min-w-14 rounded bg-white/10 px-1.5 py-0.5 text-center font-mono text-[11px] text-white">
                  {shortcut.keys}
                </kbd>
                <span>{shortcut.action}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[#a1a1a6]">
            Shortcuts pause while you are typing in search or another field.
          </p>
        </div>
      )}

      {stockAlerts.length > 0 && view === 'active' && (
        <div
          role="region"
          aria-label="Low stock alerts"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex flex-wrap items-center gap-3"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" strokeWidth={1.75} />
          <div className="flex flex-wrap gap-2">
            <span className="font-semibold">Stock Alerts:</span>
            {stockAlerts.map((a) => (
              <span key={a.id} className="rounded bg-amber-500/20 px-2 py-0.5">
                {a.title}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {filterTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={cn(
                'min-h-9 rounded-lg px-3.5 text-xs font-medium transition-colors',
                statusFilter === tab.key
                  ? 'bg-white text-[#171717]'
                  : 'bg-[#19191b] text-[#a1a1a6] border border-white/10 hover:text-white'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {stations.length > 0 && (
            <select aria-label="Preparation station" value={stationFilter}
              onChange={event=>setStationFilter(event.target.value)}
              className="h-10 max-w-44 rounded-lg border border-white/15 bg-[#19191b] px-2.5 text-xs text-white">
              <option value="ALL">All permitted stations</option>
              {stations.map(station=>(
                <option key={station.id} value={station.id}>
                  {station.name}{station.isActive?'':' (inactive)'}
                </option>
              ))}
            </select>
          )}
          <label htmlFor="kds-sort" className="text-xs font-medium text-[#a1a1a6]">
            Sort
          </label>
          <select
            id="kds-sort"
            aria-label="Sort kitchen tickets"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as KitchenTicketSortMode)}
            className="h-10 rounded-lg border border-white/15 bg-[#19191b] px-2.5 text-xs text-white focus:border-[#c2410c] focus:outline-none"
          >
            <option value="oldest">Oldest first</option>
            <option value="newest">Newest first</option>
            <option value="longest-waiting">Longest waiting (overdue first)</option>
          </select>
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#737373]"
            strokeWidth={1.75}
          />
          <input
            ref={searchInputRef}
            type="search"
            aria-label="Filter tickets by order number, table, or dish"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Order #, table, or dish..."
            className="h-10 w-full rounded-lg border border-white/15 bg-[#19191b] pl-9 pr-3 text-xs text-white placeholder:text-[#737373] focus:border-[#c2410c] focus:outline-none"
          />
        </div>
      </div>

      {loading ? (
        <div className="rounded-xl border border-white/10 bg-[#19191b] p-12 text-center text-sm text-[#a1a1a6]">
          Loading kitchen queue...
        </div>
      ) : filteredTickets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 bg-[#19191b] p-12 text-center space-y-2">
          <ChefHat className="mx-auto h-8 w-8 text-[#737373]" strokeWidth={1.5} />
          <p className="text-sm font-medium text-white">
            {view === 'active' ? 'Kitchen queue is clear' : 'No matching ticket history'}
          </p>
          <p className="text-xs text-[#a1a1a6]">
            New table orders appear here automatically as customers place them.
          </p>
        </div>
      ) : (
        <div
          className="grid gap-4"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))' }}
        >
          {filteredTickets.map((ticket) => {
            const timer = formatTimer(ticket.createdAt, nowMs);
            const isOverdue =
              view === 'active' &&
              ['PLACED', 'ACCEPTED', 'PREPARING'].includes(ticket.status) &&
              (ticket.isOverdue || timer.minutes >= overdueThreshold);

            const statusBadgeClass =
              ticket.status === 'PLACED'
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : ticket.status === 'ACCEPTED'
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : ticket.status === 'PREPARING'
                ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                : ticket.status === 'READY'
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-white/10 text-[#d4d4d8] border-white/15';

            return (
              <article
                key={ticket.id}
                ref={(el) => {
                  if (el) ticketRefs.current.set(ticket.id, el);
                  else ticketRefs.current.delete(ticket.id);
                }}
                tabIndex={0}
                aria-label={`Order ${ticket.orderNumber}, table ${ticket.tableNumber}, ${ticket.status}`}
                aria-current={selectedTicketId === ticket.id || undefined}
                onFocus={() => setFocusedTicketId(ticket.id)}
                onClick={() => setSelectedTicketId(ticket.id)}
                className={cn(
                  'flex flex-col justify-between rounded-2xl border bg-[#19191b] p-5 transition-colors',
                  'focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c2410c]',
                  selectedTicketId === ticket.id && 'ring-2 ring-[#c2410c]/70',
                  isOverdue ? 'border-red-500/70 ring-1 ring-red-500/30' : 'border-white/10'
                )}
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-2 border-b border-white/10 pb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xl font-bold text-white">
                          #{ticket.orderNumber}
                        </span>
                        <span className="rounded-md bg-white/10 px-2 py-0.5 text-xs font-semibold text-white">
                          Table {ticket.tableNumber}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#a1a1a6]">
                        {ticket.tableSection || 'Main'} · {formatDateTime(ticket.createdAt)}
                      </p>
                    </div>

                    <div className="flex flex-col items-end gap-1.5">
                      <span
                        className={cn(
                          'rounded-md border px-2 py-0.5 text-[11px] font-semibold',
                          statusBadgeClass
                        )}
                      >
                        {ticket.status}
                      </span>
                      {view === 'active' && (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 font-mono text-xs font-semibold tabular-nums',
                            isOverdue ? 'text-red-400' : 'text-[#a1a1a6]'
                          )}
                        >
                          <Clock className="h-3.5 w-3.5" strokeWidth={1.75} />
                          {timer.text}
                          {isOverdue && ' OVERDUE'}
                        </span>
                      )}
                    </div>
                  </div>

                  {ticket.stationName && (
                    <div className="inline-flex rounded-full border border-orange-500/30 bg-orange-500/10 px-2 py-1 text-xs font-semibold text-orange-300">
                      {ticket.stationName} · Order-level: {ticket.orderId ? 'station-managed' : 'legacy'}
                    </div>
                  )}
                  <ul className="space-y-2.5">
                    {ticket.items.map((item) => (
                      <li key={item.id} className="rounded-xl bg-white/[0.04] p-3 space-y-1">
                        <div className="flex items-start gap-2.5">
                          <span className="flex h-6 min-w-6 items-center justify-center rounded-md bg-[#c2410c] px-1.5 font-mono text-xs font-bold text-white tabular-nums">
                            {item.quantity}×
                          </span>
                          <p className="text-sm font-semibold text-white leading-snug">
                            {item.itemNameSnapshot}
                          </p>
                        </div>

                        {item.customizationSnapshot.length > 0 && (
                          <div className="flex flex-wrap gap-1 pl-8">
                            {item.customizationSnapshot.map((c, idx) => (
                              <span
                                key={`${c.customizationId}-${idx}`}
                                className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-[#e4e4e7]"
                              >
                                {c.groupName}: {c.name}
                              </span>
                            ))}
                          </div>
                        )}

                        {item.specialInstructions && (
                          <p className="pl-8 text-xs font-medium text-amber-300">
                            Note: {item.specialInstructions}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>

                  {ticket.specialInstructions && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                      <span className="font-semibold">Order note:</span>{' '}
                      {ticket.specialInstructions}
                    </div>
                  )}
                </div>

                {view === 'active' && (
                  <div className="mt-4 border-t border-white/10 pt-3">
                    {ticket.status === 'PLACED' && (
                      <button
                        type="button"
                        disabled={busyId === ticket.id}
                        onClick={() => handleTransition(ticket, 'ACCEPTED')}
                        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                      >
                        <Check className="h-4 w-4" strokeWidth={2} />
                        Accept Order
                      </button>
                    )}

                    {ticket.status === 'ACCEPTED' && (
                      <button
                        type="button"
                        disabled={busyId === ticket.id}
                        onClick={() => handleTransition(ticket, 'PREPARING')}
                        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#c2410c] px-4 text-sm font-semibold text-white hover:bg-[#ea580c] disabled:opacity-50"
                      >
                        <Flame className="h-4 w-4" strokeWidth={2} />
                        Start Preparing
                      </button>
                    )}

                    {ticket.status === 'PREPARING' && (
                      <button
                        type="button"
                        disabled={busyId === ticket.id}
                        onClick={() => handleTransition(ticket, 'READY')}
                        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Check className="h-4 w-4" strokeWidth={2} />
                        Mark Ready for Pickup
                      </button>
                    )}

                    {ticket.status === 'READY' && (
                      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 py-2.5 text-center text-xs font-medium text-emerald-300">
                        {ticket.stationTicketId && ticket.orderStatus !== 'READY'
                          ? 'Station finished · Waiting for other preparation stations'
                          : `Waiting for floor staff to serve Table ${ticket.tableNumber}`}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
