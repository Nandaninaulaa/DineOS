'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Banknote,
  BellRing,
  Check,
  CheckCircle2,
  Lock,
  Receipt,
  RefreshCw,
  Users,
  Utensils,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, Modal, Select, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useRestaurantRealtime } from '@/hooks/useRestaurantRealtime';
import { useNotificationDelivery } from '@/hooks/useNotificationDelivery';
import { cn, elapsedLabel, formatDateTime, formatINR } from '@/lib/utils';
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/services/orders/logic';

interface FloorOrderItem {
  id: string;
  itemNameSnapshot: string;
  quantity: number;
}

interface FloorOrder {
  id: string;
  tableId: string | null;
  tableSessionId: string | null;
  tableNumber: string;
  orderNumber: number;
  status: OrderStatus;
  totalAmountPaise: number;
  paymentStatus: string;
  preferredPaymentMethod: string | null;
  createdAt: string;
  items: FloorOrderItem[];
}

interface FloorAlert {
  id: string;
  type:
    | 'NEW_ORDER'
    | 'ORDER_READY'
    | 'CALL_WAITER'
    | 'BILL_REQUEST'
    | 'LOW_STOCK'
    | 'PAYMENT_FAILED'
    | 'ORDER_DELAYED'
    | 'CUSTOMER_FEEDBACK';
  priority: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  title: string;
  description: string;
  relatedEntityId: string | null;
  createdAt: string;
}

interface FloorTable {
  id: string;
  tableNumber: string;
  section: string | null;
  capacity: number;
  isActive: boolean;
  activeSession: {
    id: string;
    openedAt: string;
    participantCount: number;
    orders: FloorOrder[];
    unpaidAmountPaise: number;
    readyCount: number;
    activeCount: number;
  } | null;
  alerts: FloorAlert[];
}

interface FloorOverviewPayload {
  tables: FloorTable[];
  orders: FloorOrder[];
  alerts: FloorAlert[];
  notificationEvents?: Array<{ id: string; type: string; title: string }>;
}

function alertBadgeMeta(type: FloorAlert['type']): { label: string; tone: 'red' | 'amber' | 'green' | 'blue' | 'accent' | 'neutral' } {
  switch (type) {
    case 'CALL_WAITER':
      return { label: 'CALL WAITER', tone: 'amber' };
    case 'BILL_REQUEST':
      return { label: 'BILL REQUEST', tone: 'blue' };
    case 'ORDER_READY':
      return { label: 'FOOD READY', tone: 'green' };
    case 'PAYMENT_FAILED':
      return { label: 'PAYMENT ISSUE', tone: 'red' };
    case 'ORDER_DELAYED':
      return { label: 'ORDER DELAYED', tone: 'red' };
    case 'NEW_ORDER':
      return { label: 'NEW ORDER', tone: 'accent' };
    default:
      return { label: type.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export function FloorDashboardClient({
  restaurantId,
  authMethod,
  mode = 'grid',
}: {
  restaurantId: string;
  authMethod: 'SUPABASE' | 'PIN';
  mode?: 'grid' | 'requests' | 'orders';
}) {
  const { toast } = useToast();
  const deliverNotifications = useNotificationDelivery();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<FloorOverviewPayload>({ tables: [], orders: [], alerts: [] });

  const [sectionFilter, setSectionFilter] = useState('ALL');
  const [occupancyFilter, setOccupancyFilter] = useState<'ALL' | 'ACTIVE' | 'READY' | 'UNPAID'>('ALL');
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [transferTargetId, setTransferTargetId] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState('');

  const loadFloor = useCallback(async () => {
    try {
      const res = await fetch('/api/staff/floor', { cache: 'no-store' });
      const json = await res.json();
      if (res.ok) {
        setData(json);
        if (json.notificationPreferences) deliverNotifications(json.notificationEvents ?? [], json.notificationPreferences);
      }
    } finally {
      setLoading(false);
    }
  }, [deliverNotifications]);

  useEffect(() => {
    void loadFloor();
  }, [loadFloor]);

  const { connectionMode } = useRestaurantRealtime({
    channelName: `floor-${restaurantId}`,
    tables: ['orders', 'alerts', 'table_sessions', 'payments'],
    filter: `restaurant_id=eq.${restaurantId}`,
    enabled: true,
    enableRealtime: authMethod === 'SUPABASE',
    pollIntervalMs: 5000,
    onChange: loadFloor,
  });

  const handleOrderStatus = async (orderId: string, status: OrderStatus) => {
    setBusyKey(`order:${orderId}`);
    try {
      const res = await fetch(`/api/orders/${orderId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Status update failed', kind: 'error' });
        return;
      }
      toast({ title: `Order #${json.order.orderNumber} marked ${status}`, kind: 'success' });
      await loadFloor();
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmCash = async (orderId: string) => {
    setBusyKey(`cash:${orderId}`);
    try {
      const res = await fetch(`/api/staff/orders/${orderId}/confirm-cash`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not confirm cash', kind: 'error' });
        return;
      }
      toast({ title: `Cash settled for Order #${json.order.orderNumber}`, kind: 'success' });
      await loadFloor();
    } finally {
      setBusyKey(null);
    }
  };

  const handleAlertAction = async (alertId: string, action: 'ACKNOWLEDGE' | 'RESOLVE') => {
    setBusyKey(`alert:${alertId}`);
    try {
      const res = await fetch(`/api/staff/alerts/${alertId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Alert update failed', kind: 'error' });
        return;
      }
      toast({
        title: action === 'ACKNOWLEDGE' ? 'Request acknowledged' : 'Request resolved',
        kind: 'success',
      });
      await loadFloor();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCloseSession = async (sessionId: string) => {
    setSessionError('');
    setBusyKey(`close:${sessionId}`);
    try {
      const res = await fetch(`/api/table-sessions/${sessionId}/close`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        setSessionError(json.error || 'Cannot close table session.');
        return;
      }
      toast({ title: 'Table session closed cleanly', kind: 'success' });
      setSelectedTableId(null);
      await loadFloor();
    } finally {
      setBusyKey(null);
    }
  };

  const handleTransferSession = async (sessionId: string) => {
    if (!transferTargetId) return;
    setSessionError('');
    setBusyKey(`transfer:${sessionId}`);
    try {
      const res = await fetch(`/api/table-sessions/${sessionId}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toTableId: transferTargetId }),
      });
      const json = await res.json();
      if (!res.ok) {
        setSessionError(json.error || 'Could not transfer session.');
        return;
      }
      toast({ title: 'Table session transferred', kind: 'success' });
      setSelectedTableId(null);
      setTransferTargetId('');
      await loadFloor();
    } finally {
      setBusyKey(null);
    }
  };

  const sections = useMemo(() => {
    const set = new Set<string>();
    for (const t of data.tables) {
      if (t.section) set.add(t.section);
    }
    return ['ALL', ...Array.from(set)];
  }, [data.tables]);

  const filteredTables = useMemo(() => {
    return data.tables.filter((t) => {
      if (sectionFilter !== 'ALL' && t.section !== sectionFilter) return false;
      if (occupancyFilter === 'ACTIVE' && !t.activeSession) return false;
      if (occupancyFilter === 'READY' && (!t.activeSession || t.activeSession.readyCount === 0)) {
        return false;
      }
      if (
        occupancyFilter === 'UNPAID' &&
        (!t.activeSession || t.activeSession.unpaidAmountPaise <= 0)
      ) {
        return false;
      }
      return true;
    });
  }, [data.tables, occupancyFilter, sectionFilter]);

  const floorPriorityAlerts = useMemo(() => {
    const priorityOrder = ['PAYMENT_FAILED', 'ORDER_DELAYED', 'ORDER_READY', 'CALL_WAITER', 'BILL_REQUEST', 'NEW_ORDER'];
    return [...data.alerts].sort((a, b) => {
      const ia = priorityOrder.indexOf(a.type);
      const ib = priorityOrder.indexOf(b.type);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  }, [data.alerts]);

  const selectedTable = useMemo(
    () => data.tables.find((t) => t.id === selectedTableId) ?? null,
    [data.tables, selectedTableId]
  );

  const freeActiveTables = useMemo(
    () => data.tables.filter((t) => t.isActive && !t.activeSession),
    [data.tables]
  );

  if (loading) return <Spinner label="Loading floor operations..." />;

  const renderOrderControls = (order: FloorOrder) => (
    <div
      key={order.id}
      className="rounded-xl border border-[#171717]/10 bg-white p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold text-[#171717]">
              #{order.orderNumber}
            </span>
            <Badge tone="neutral">Table {order.tableNumber}</Badge>
            <Badge
              tone={
                order.status === 'READY'
                  ? 'green'
                  : order.status === 'CANCELLED'
                  ? 'red'
                  : order.status === 'SERVED' || order.status === 'COMPLETED'
                  ? 'blue'
                  : 'amber'
              }
            >
              {ORDER_STATUS_LABELS[order.status] || order.status}
            </Badge>
            <Badge tone={order.paymentStatus === 'SUCCESS' ? 'green' : 'amber'}>
              {order.paymentStatus === 'SUCCESS'
                ? 'Paid'
                : `${order.preferredPaymentMethod || 'CASH'} · ${order.paymentStatus}`}
            </Badge>
          </div>
          <p className="text-xs text-[#737373]">
            {elapsedLabel(order.createdAt)} · {formatDateTime(order.createdAt)}
          </p>
        </div>

        <span className="font-mono text-sm font-semibold tabular-nums text-[#171717]">
          {formatINR(order.totalAmountPaise)}
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {order.items.map((item) => (
          <span
            key={item.id}
            className="rounded-md bg-[#f4f4f5] px-2 py-0.5 text-xs text-[#525252]"
          >
            {item.quantity}× {item.itemNameSnapshot}
          </span>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 pt-1">
        {order.status === 'READY' && (
          <Button
            size="sm"
            variant="success"
            loading={busyKey === `order:${order.id}`}
            onClick={() => handleOrderStatus(order.id, 'SERVED')}
          >
            <Utensils className="h-3.5 w-3.5" strokeWidth={1.75} />
            Confirm Served
          </Button>
        )}

        {order.status !== 'CANCELLED' && order.paymentStatus !== 'SUCCESS' && (
          <Button
            size="sm"
            variant="primary"
            loading={busyKey === `cash:${order.id}`}
            onClick={() => handleConfirmCash(order.id)}
          >
            <Banknote className="h-3.5 w-3.5" strokeWidth={1.75} />
            Confirm Cash ({formatINR(order.totalAmountPaise)})
          </Button>
        )}

        {order.status === 'SERVED' && order.paymentStatus === 'SUCCESS' && (
          <Button
            size="sm"
            variant="dark"
            loading={busyKey === `order:${order.id}`}
            onClick={() => handleOrderStatus(order.id, 'COMPLETED')}
          >
            <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            Mark Completed
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {data.notificationEvents?.filter(event =>
        (event.type === 'PAYMENT_FAILED' || event.type === 'ORDER_DELAYED') &&
        !data.alerts.some(alert => alert.id === event.id)
      ).map(event => <div key={event.id} role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{event.title}</div>)}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight text-[#171717]">
            {mode === 'requests'
              ? 'Floor Requests & Alerts'
              : mode === 'orders'
              ? 'Active Floor Orders'
              : 'Floor Table Grid'}
          </h1>
          <p className="text-xs text-[#737373]">
            {data.tables.filter((t) => Boolean(t.activeSession)).length} active table sessions ·{' '}
            {floorPriorityAlerts.length} open alerts ·{' '}
            {data.orders.filter((o) => o.status === 'READY').length} ready to serve
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Badge tone={connectionMode === 'LIVE' ? 'green' : 'neutral'}>
            {connectionMode === 'LIVE' ? 'Realtime Live' : 'Auto-Polling (5s)'}
          </Badge>
          <Button variant="outline" size="sm" onClick={() => void loadFloor()}>
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Prominent Alerts Strip (always shown if alerts exist in grid mode, or full view in requests mode) */}
      {(mode === 'requests' || floorPriorityAlerts.length > 0) && (
        <section aria-label="Floor alerts" aria-live="polite" className="space-y-3">
          {mode !== 'requests' && (
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#171717] flex items-center gap-2">
                <BellRing className="h-4 w-4 text-[#c2410c]" strokeWidth={1.75} />
                Priority Floor Alerts ({floorPriorityAlerts.length})
              </h2>
            </div>
          )}

          {floorPriorityAlerts.length === 0 ? (
            <EmptyState
              title="No active waiter calls or floor alerts"
              subtitle="Customer CALL WAITER, BILL REQUEST, FOOD READY, and PAYMENT ISSUE alerts appear here."
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(mode === 'requests' ? floorPriorityAlerts : [
                ...floorPriorityAlerts.filter(a => a.type === 'PAYMENT_FAILED' || a.type === 'ORDER_DELAYED'),
                ...floorPriorityAlerts.filter(a => a.type !== 'PAYMENT_FAILED' && a.type !== 'ORDER_DELAYED').slice(0, 6),
              ]).map(
                (alert) => {
                  const meta = alertBadgeMeta(alert.type);
                  return (
                    <Card key={alert.id} className="p-4 flex flex-col justify-between gap-3">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          <span className="text-[11px] text-[#737373]">
                            {elapsedLabel(alert.createdAt)}
                          </span>
                        </div>
                        <p className="text-sm font-semibold text-[#171717]">{alert.title}</p>
                        <p className="text-xs text-[#525252]">{alert.description}</p>
                      </div>

                      <div className="flex items-center gap-2 border-t border-[#171717]/8 pt-2.5">
                        {alert.status === 'OPEN' && (
                          <Button
                            size="sm"
                            variant="outline"
                            loading={busyKey === `alert:${alert.id}`}
                            onClick={() => handleAlertAction(alert.id, 'ACKNOWLEDGE')}
                          >
                            Acknowledge
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="dark"
                          loading={busyKey === `alert:${alert.id}`}
                          onClick={() => handleAlertAction(alert.id, 'RESOLVE')}
                        >
                          <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Resolve
                        </Button>
                      </div>
                    </Card>
                  );
                }
              )}
            </div>
          )}
        </section>
      )}

      {/* Visual Table Grid */}
      {mode === 'grid' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {sections.map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setSectionFilter(sec)}
                  className={cn(
                    'min-h-9 rounded-lg px-3 text-xs font-medium transition-colors',
                    sectionFilter === sec
                      ? 'bg-[#171717] text-white'
                      : 'border border-[#171717]/12 bg-white text-[#525252] hover:bg-[#f4f4f5]'
                  )}
                >
                  {sec === 'ALL' ? 'All sections' : sec}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { key: 'ALL', label: 'All tables' },
                { key: 'ACTIVE', label: 'Occupied' },
                { key: 'READY', label: 'Food ready' },
                { key: 'UNPAID', label: 'Unpaid bill' },
              ].map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setOccupancyFilter(f.key as typeof occupancyFilter)}
                  className={cn(
                    'min-h-9 rounded-lg px-3 text-xs font-medium transition-colors',
                    occupancyFilter === f.key
                      ? 'bg-[#c2410c] text-white'
                      : 'border border-[#171717]/12 bg-white text-[#525252] hover:bg-[#f4f4f5]'
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {filteredTables.length === 0 ? (
            <EmptyState
              title="No matching tables"
              subtitle="Adjust section or status filters to view floor tables."
            />
          ) : (
            <div
              className="grid gap-4"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))' }}
            >
              {filteredTables.map((table) => {
                const sess = table.activeSession;
                const latestOrder = sess?.orders[0] ?? null;
                return (
                  <Card
                    key={table.id}
                    className={cn(
                      'p-5 flex flex-col justify-between gap-4 transition-colors',
                      sess?.readyCount
                        ? 'border-emerald-400 ring-1 ring-emerald-200'
                        : table.alerts.length > 0
                        ? 'border-amber-400 ring-1 ring-amber-200'
                        : ''
                    )}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-lg font-semibold text-[#171717]">
                            Table {table.tableNumber}
                          </h3>
                          <p className="text-xs text-[#737373]">
                            {table.section || 'Main'} · {table.capacity} seats
                          </p>
                        </div>
                        {!table.isActive ? (
                          <Badge tone="red">Inactive</Badge>
                        ) : sess ? (
                          <Badge tone="accent">Occupied</Badge>
                        ) : (
                          <Badge tone="green">Available</Badge>
                        )}
                      </div>

                      {table.alerts.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {table.alerts.map((a) => {
                            const meta = alertBadgeMeta(a.type);
                            return (
                              <Badge key={a.id} tone={meta.tone}>
                                {meta.label}
                              </Badge>
                            );
                          })}
                        </div>
                      )}

                      {sess ? (
                        <div className="rounded-lg border border-[#171717]/8 bg-[#fafafa] p-3 text-xs space-y-1.5">
                          <div className="flex justify-between text-[#525252]">
                            <span className="inline-flex items-center gap-1">
                              <Users className="h-3.5 w-3.5" strokeWidth={1.75} />
                              Guests joined
                            </span>
                            <span className="font-mono font-semibold tabular-nums text-[#171717]">
                              {sess.participantCount}
                            </span>
                          </div>
                          <div className="flex justify-between text-[#525252]">
                            <span>Orders (ready / total)</span>
                            <span className="font-mono font-semibold tabular-nums text-[#171717]">
                              {sess.readyCount} / {sess.orders.length}
                            </span>
                          </div>
                          <div className="flex justify-between text-[#525252]">
                            <span>Latest status</span>
                            <span className="font-medium text-[#171717]">
                              {latestOrder ? ORDER_STATUS_LABELS[latestOrder.status] : 'No orders'}
                            </span>
                          </div>
                          <div className="flex justify-between text-[#525252]">
                            <span>Outstanding bill</span>
                            <span
                              className={cn(
                                'font-mono font-semibold tabular-nums',
                                sess.unpaidAmountPaise > 0 ? 'text-[#c2410c]' : 'text-emerald-700'
                              )}
                            >
                              {sess.unpaidAmountPaise > 0
                                ? formatINR(sess.unpaidAmountPaise)
                                : 'Settled'}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <p className="text-xs text-[#737373]">
                          Ready for next walk-in or QR scan.
                        </p>
                      )}
                    </div>

                    {sess && (
                      <Button
                        variant={sess.readyCount > 0 ? 'success' : 'outline'}
                        size="sm"
                        className="w-full min-h-10"
                        onClick={() => {
                          setSessionError('');
                          setTransferTargetId(freeActiveTables[0]?.id || '');
                          setSelectedTableId(table.id);
                        }}
                      >
                        <Receipt className="h-3.5 w-3.5" strokeWidth={1.75} />
                        Manage Table ({sess.orders.length} orders)
                      </Button>
                    )}
                  </Card>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Orders View */}
      {mode === 'orders' && (
        <section className="space-y-4">
          {data.orders.length === 0 ? (
            <EmptyState
              title="No active dining orders"
              subtitle="Orders from active table sessions appear here."
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {data.orders.map((order) => renderOrderControls(order))}
            </div>
          )}
        </section>
      )}

      {/* Table Operations Modal */}
      <Modal
        isOpen={Boolean(selectedTable)}
        onClose={() => setSelectedTableId(null)}
        title={`Table ${selectedTable?.tableNumber || ''} Operations`}
        description={
          selectedTable?.activeSession
            ? `Session started ${elapsedLabel(selectedTable.activeSession.openedAt)} · ${selectedTable.activeSession.participantCount} participant(s)`
            : undefined
        }
      >
        {selectedTable?.activeSession && (
          <div className="space-y-5">
            {sessionError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {sessionError}
              </div>
            )}

            {selectedTable.alerts.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#737373]">
                  Table alerts
                </p>
                {selectedTable.alerts.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs"
                  >
                    <span className="font-medium text-amber-900">{a.title}</span>
                    <Button
                      size="sm"
                      variant="dark"
                      loading={busyKey === `alert:${a.id}`}
                      onClick={() => handleAlertAction(a.id, 'RESOLVE')}
                    >
                      Resolve
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-[#737373]">
                Session orders ({selectedTable.activeSession.orders.length})
              </p>
              {selectedTable.activeSession.orders.length === 0 ? (
                <p className="text-xs text-[#737373]">
                  Guests joined this table but have not placed an order yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {selectedTable.activeSession.orders.map((o) => renderOrderControls(o))}
                </div>
              )}
            </div>

            {freeActiveTables.length > 0 && (
              <div className="border-t border-[#171717]/8 pt-4 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#737373]">
                  Transfer table
                </p>
                <div className="flex gap-2">
                  <div className="flex-1">
                    <Select
                      aria-label="Destination table"
                      value={transferTargetId}
                      onChange={(e) => setTransferTargetId(e.target.value)}
                    >
                      {freeActiveTables.map((ft) => (
                        <option key={ft.id} value={ft.id}>
                          Table {ft.tableNumber} ({ft.section || 'Main'})
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Button
                    variant="outline"
                    loading={busyKey === `transfer:${selectedTable.activeSession.id}`}
                    onClick={() => handleTransferSession(selectedTable.activeSession!.id)}
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
                    Transfer
                  </Button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 border-t border-[#171717]/8 pt-4">
              <div className="text-xs text-[#525252]">
                Outstanding:{' '}
                <span className="font-mono font-semibold text-[#171717]">
                  {formatINR(selectedTable.activeSession.unpaidAmountPaise)}
                </span>
              </div>
              <Button
                variant="danger"
                loading={busyKey === `close:${selectedTable.activeSession.id}`}
                onClick={() => handleCloseSession(selectedTable.activeSession!.id)}
              >
                <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
                Close session
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
