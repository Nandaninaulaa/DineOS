export interface AnalyticsOrderRow {
  id: string;
  status: string;
  totalAmountPaise: number;
  paymentStatus: string;
  createdAt: Date | string;
}

export interface AnalyticsOrderItemRow {
  orderId: string;
  menuItemId: string | null;
  itemNameSnapshot: string;
  categoryName: string | null;
  quantity: number;
  totalPricePaise: number;
}

export interface AnalyticsPaymentRow {
  id: string;
  orderId: string;
  amountPaise: number;
  refundedAmountPaise: number;
  method: string;
  status: string;
  confirmedAt: Date | string | null;
  createdAt: Date | string;
}

export interface AnalyticsInput {
  orders: AnalyticsOrderRow[];
  orderItems: AnalyticsOrderItemRow[];
  payments: AnalyticsPaymentRow[];
  lowStockCount: number;
  feedbackRatings: number[];
  /**
   * Restaurant-configured timezone. Daily buckets and peak hours are
   * restaurant-local, matching the range boundaries — grouping by UTC
   * date / server-local hour would put late-evening orders on the
   * wrong day (and hour) for any restaurant outside the server's zone.
   * Defaults to Asia/Kolkata, same fallback as resolveAnalyticsRange.
   */
  timeZone?: string;
  range?: { from: Date; to: Date };
}

// Intl formatters are expensive to construct and aggregation calls these
// per order/payment row, so cache one formatter per timezone.
const hourFormatters = new Map<string, Intl.DateTimeFormat>();
const dateOnlyFormatters = new Map<string, Intl.DateTimeFormat>();

function cachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  let formatter = cache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone });
    cache.set(timeZone, formatter);
  }
  return formatter;
}

/** Hour of day (0-23) of `instant` in `timeZone`. */
export function hourInTimeZone(instant: Date, timeZone: string): number {
  const hour = cachedFormatter(hourFormatters, timeZone, {
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(instant);
  // h23 gives 00-23, but some ICU builds still emit 24 at midnight.
  return Number(hour) % 24;
}

export function aggregateRestaurantAnalytics(input: AnalyticsInput) {
  const verifiedPayments = input.payments.filter((p) => ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(p.status));
  const verifiedRevenuePaise = verifiedPayments.reduce(
    (sum, p) => sum + Math.max(0, p.amountPaise - (p.refundedAmountPaise || 0)),
    0
  );

  const validOrders = input.orders.filter((o) => o.status !== 'CANCELLED');
  const completedOrders = input.orders.filter((o) =>
    ['SERVED', 'COMPLETED'].includes(o.status)
  ).length;
  const cancelledOrders = input.orders.filter((o) => o.status === 'CANCELLED').length;
  const pendingOrdersCount = input.orders.filter((o) =>
    ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'].includes(o.status)
  ).length;

  const pendingPaymentOrders = validOrders.filter((o) => o.paymentStatus !== 'SUCCESS');
  const pendingPaymentsCount = pendingPaymentOrders.length;
  const pendingPaymentsAmountPaise = pendingPaymentOrders.reduce(
    (sum, o) => sum + o.totalAmountPaise,
    0
  );

  const validOrderValueSum = validOrders.reduce((s, o) => s + o.totalAmountPaise, 0);
  const averageOrderValuePaise =
    validOrders.length > 0 ? Math.round(validOrderValueSum / validOrders.length) : 0;

  const averageRating =
    input.feedbackRatings.length > 0
      ? Number(
          (
            input.feedbackRatings.reduce((s, r) => s + r, 0) / input.feedbackRatings.length
          ).toFixed(2)
        )
      : null;

  const timeZone =
    input.timeZone && isValidTimeZone(input.timeZone) ? input.timeZone : 'Asia/Kolkata';

  // Revenue & Orders over time (YYYY-MM-DD, restaurant-local days)
  const dayRevenueMap = new Map<string, number>();
  for (const p of verifiedPayments) {
    const dt = new Date(p.confirmedAt || p.createdAt);
    const key = dateOnlyInTimeZone(dt, timeZone);
    const net = Math.max(0, p.amountPaise - (p.refundedAmountPaise || 0));
    dayRevenueMap.set(key, (dayRevenueMap.get(key) ?? 0) + net);
  }

  const dayOrdersMap = new Map<string, number>();
  const peakHoursCounts = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0 }));

  for (const o of validOrders) {
    const dt = new Date(o.createdAt);
    const key = dateOnlyInTimeZone(dt, timeZone);
    dayOrdersMap.set(key, (dayOrdersMap.get(key) ?? 0) + 1);
    const hour = hourInTimeZone(dt, timeZone);
    if (peakHoursCounts[hour]) peakHoursCounts[hour].orders += 1;
  }

  const allDays = Array.from(new Set([...dayRevenueMap.keys(), ...dayOrdersMap.keys()])).sort();
  const seriesOverTime = allDays.map((date) => ({
    date,
    revenuePaise: dayRevenueMap.get(date) ?? 0,
    ordersCount: dayOrdersMap.get(date) ?? 0,
  }));

  // Payment method distribution (verified payments only)
  const methodMap = new Map<string, { method: string; count: number; amountPaise: number }>();
  for (const p of verifiedPayments) {
    const net = Math.max(0, p.amountPaise - (p.refundedAmountPaise || 0));
    const entry = methodMap.get(p.method) ?? { method: p.method, count: 0, amountPaise: 0 };
    entry.count += 1;
    entry.amountPaise += net;
    methodMap.set(p.method, entry);
  }

  // Popular items & category performance (from non-cancelled orders)
  const validOrderIdSet = new Set(validOrders.map((o) => o.id));
  const itemAgg = new Map<string, { name: string; quantity: number; revenuePaise: number }>();
  const catAgg = new Map<string, { category: string; quantity: number; revenuePaise: number }>();

  for (const item of input.orderItems) {
    if (!validOrderIdSet.has(item.orderId)) continue;
    const itemKey = item.menuItemId || item.itemNameSnapshot;
    const iEntry = itemAgg.get(itemKey) ?? {
      name: item.itemNameSnapshot,
      quantity: 0,
      revenuePaise: 0,
    };
    iEntry.quantity += item.quantity;
    iEntry.revenuePaise += item.totalPricePaise;
    itemAgg.set(itemKey, iEntry);

    const catName = item.categoryName || 'Uncategorized';
    const cEntry = catAgg.get(catName) ?? {
      category: catName,
      quantity: 0,
      revenuePaise: 0,
    };
    cEntry.quantity += item.quantity;
    cEntry.revenuePaise += item.totalPricePaise;
    catAgg.set(catName, cEntry);
  }

  const popularMenuItems = Array.from(itemAgg.values())
    .sort((a, b) => b.quantity - a.quantity || b.revenuePaise - a.revenuePaise)
    .slice(0, 8);

  const categoryPerformance = Array.from(catAgg.values()).sort(
    (a, b) => b.revenuePaise - a.revenuePaise
  );

  return {
    verifiedRevenuePaise,
    totalOrders: input.orders.length,
    validOrdersCount: validOrders.length,
    completedOrders,
    cancelledOrders,
    averageOrderValuePaise,
    pendingOrdersCount,
    pendingPaymentsCount,
    pendingPaymentsAmountPaise,
    lowStockCount: input.lowStockCount,
    averageRating,
    feedbackCount: input.feedbackRatings.length,
    seriesOverTime,
    paymentMethodDistribution: Array.from(methodMap.values()),
    popularMenuItems,
    peakHours: peakHoursCounts,
    weekdayDemand: input.range ? aggregateWeekdayDemand(validOrders, input.range, timeZone) : null,
    categoryPerformance,
  };
}

export type AnalyticsReport = ReturnType<typeof aggregateRestaurantAnalytics>;

// Quote when needed, and neutralise leading =/+/-/@ so a dish or category
// name can't turn into a spreadsheet formula when the file is opened.
function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const csvRow = (cells: Array<string | number | null | undefined>) => cells.map(csvCell).join(',');
// Money stays as plain 2dp rupees (from the source paise), not the formatted
// display string, so spreadsheets can sum it.
const rupees = (paise: number) => (paise / 100).toFixed(2);

/**
 * CSV for the analytics report the dashboard is already showing, so the
 * export inherits the active date range and restaurant scope of that fetch.
 * Empty sections still emit their headers instead of erroring.
 */
export function buildAnalyticsCsv(report: AnalyticsReport, rangeLabel: string): string {
  const lines: string[] = [
    csvRow(['DineOS analytics export']),
    csvRow(['Range', rangeLabel]),
    '',
    csvRow(['Summary']),
    csvRow(['Metric', 'Value']),
    csvRow(['Verified revenue (INR)', rupees(report.verifiedRevenuePaise)]),
    csvRow(['Total orders', report.totalOrders]),
    csvRow(['Valid orders', report.validOrdersCount]),
    csvRow(['Completed orders', report.completedOrders]),
    csvRow(['Cancelled orders', report.cancelledOrders]),
    csvRow(['Average order value (INR)', rupees(report.averageOrderValuePaise)]),
    csvRow(['Pending orders', report.pendingOrdersCount]),
    csvRow(['Pending payments', report.pendingPaymentsCount]),
    csvRow(['Pending payments amount (INR)', rupees(report.pendingPaymentsAmountPaise)]),
    csvRow(['Low-stock items', report.lowStockCount]),
    csvRow(['Average rating', report.averageRating]),
    csvRow(['Feedback count', report.feedbackCount]),
    '',
    csvRow(['Revenue and orders by day']),
    csvRow(['Date', 'Revenue (INR)', 'Orders']),
    ...report.seriesOverTime.map((d) => csvRow([d.date, rupees(d.revenuePaise), d.ordersCount])),
    '',
    csvRow(['Payment methods']),
    csvRow(['Method', 'Count', 'Amount (INR)']),
    ...report.paymentMethodDistribution.map((m) => csvRow([m.method, m.count, rupees(m.amountPaise)])),
    '',
    csvRow(['Popular menu items']),
    csvRow(['Item', 'Quantity', 'Sales (INR)']),
    ...report.popularMenuItems.map((i) => csvRow([i.name, i.quantity, rupees(i.revenuePaise)])),
    '',
    csvRow(['Category performance']),
    csvRow(['Category', 'Units', 'Sales (INR)']),
    ...report.categoryPerformance.map((c) => csvRow([c.category, c.quantity, rupees(c.revenuePaise)])),
    '',
    csvRow(['Peak hours']),
    csvRow(['Hour', 'Orders']),
    ...report.peakHours.map((h) => csvRow([h.hour, h.orders])),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

export function analyticsCsvFilename(rangeLabel: string, exportedAt = new Date()): string {
  const safeRange =
    rangeLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'report';
  const day = Number.isNaN(exportedAt.getTime())
    ? 'export'
    : exportedAt.toISOString().slice(0, 10);
  return `dineos-analytics-${safeRange}-${day}.csv`;
}

/**
 * Analytics data tagged with the range it was actually loaded for. Keeping
 * the range with the data (instead of trusting the currently selected range)
 * is what stops a failed reload from exporting the previous range's numbers
 * under the new range's name.
 */
export interface LoadedAnalytics<T> {
  range: string;
  data: T;
}

/**
 * Apply a load result: success replaces the tagged data, failure (non-OK
 * response or a thrown fetch) keeps the previous data for display but leaves
 * its old range tag untouched, so it stays un-exportable for the new range.
 */
export function applyAnalyticsLoadResult<T>(
  previous: LoadedAnalytics<T> | null,
  requestedRange: string,
  result: { ok: true; data: T } | { ok: false }
): LoadedAnalytics<T> | null {
  return result.ok ? { range: requestedRange, data: result.data } : previous;
}

/** Export is only allowed for data that loaded successfully for this range. */
export function canExportAnalytics<T>(
  loaded: LoadedAnalytics<T> | null,
  selectedRange: string,
  loading: boolean
): loaded is LoadedAnalytics<T> {
  return !loading && loaded !== null && loaded.range === selectedRange;
}

// ---------------------------------------------------------------------------
// Analytics date ranges: presets plus a custom start/end window (#7).
// Custom dates are calendar dates (YYYY-MM-DD) interpreted in the
// restaurant's configured timezone, inclusive on both ends, so a manager
// picking 1 Dec–7 Dec gets exactly those restaurant-local days regardless
// of where the server or browser sits.
// ---------------------------------------------------------------------------

export const ANALYTICS_PRESETS = ['today', '7d', '30d', '90d'] as const;
export type AnalyticsPreset = (typeof ANALYTICS_PRESETS)[number];
export type AnalyticsRangeSelection = AnalyticsPreset | 'custom';

/** Widest custom window allowed, so one request can't scan unbounded history. */
export const MAX_CUSTOM_RANGE_DAYS = 366;

export interface ResolvedAnalyticsRange {
  from: Date;
  to: Date;
  /** 'today' | '7d' | ... | 'custom' */
  preset: AnalyticsRangeSelection;
  /** Human label for the active range, e.g. "1 Dec 2026 – 7 Dec 2026". */
  label: string;
  timeZone: string;
}

export type AnalyticsRangeResult =
  | { ok: true; range: ResolvedAnalyticsRange }
  | { ok: false; error: string };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Strict YYYY-MM-DD calendar-date check (rejects 2026-02-30, 12/01/2026...). */
export function isValidDateOnly(value: string): boolean {
  if (!DATE_ONLY.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * UTC instant of local midnight on `dateOnly` in `timeZone`.
 * Iterates the Intl-derived offset so DST transitions land correctly.
 */
export function startOfDayInTimeZone(dateOnly: string, timeZone: string): Date {
  const [y, m, d] = dateOnly.split('-').map(Number);
  let utc = Date.UTC(y, m - 1, d);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(utc)).map((p) => [p.type, p.value]));
    const asUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second)
    );
    const offset = asUtc - utc;
    const next = Date.UTC(y, m - 1, d) - offset;
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}

/** Calendar date (YYYY-MM-DD) of `instant` in `timeZone`. */
export function dateOnlyInTimeZone(instant: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    cachedFormatter(dateOnlyFormatters, timeZone, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function shiftDateOnly(dateOnly: string, days: number): string {
  const [y, m, d] = dateOnly.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Compare weekdays using the fraction of each local calendar day covered by the range.
 * The analytics range has an inclusive end, including for rolling presets.
 */
export function aggregateWeekdayDemand(
  orders: AnalyticsOrderRow[],
  range: { from: Date; to: Date },
  timeZone: string
) {
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
    .map((name) => ({ name, orders: 0, orderValuePaise: 0, calendarDays: 0, dayEquivalents: 0, ordersPerDay: 0 }));
  const from = range.from.getTime();
  const end = range.to.getTime() + 1;
  const startDate = dateOnlyInTimeZone(range.from, timeZone);
  const endDate = dateOnlyInTimeZone(range.to, timeZone);
  const weekdayIndex = (date: string) => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;

  if (end > from) {
    for (let date = startDate; date <= endDate; date = shiftDateOnly(date, 1)) {
      const dayStart = startOfDayInTimeZone(date, timeZone).getTime();
      const dayEnd = startOfDayInTimeZone(shiftDateOnly(date, 1), timeZone).getTime();
      const covered = Math.max(0, Math.min(end, dayEnd) - Math.max(from, dayStart));
      if (covered > 0 && dayEnd > dayStart) {
        const day = days[weekdayIndex(date)];
        day.calendarDays++;
        day.dayEquivalents += covered / (dayEnd - dayStart);
      }
    }
    for (const order of orders) {
      const instant = new Date(order.createdAt);
      if (order.status === 'CANCELLED' || instant.getTime() < from || instant.getTime() >= end) continue;
      const day = days[weekdayIndex(dateOnlyInTimeZone(instant, timeZone))];
      day.orders++;
      day.orderValuePaise += order.totalAmountPaise;
    }
    for (const day of days) {
      day.ordersPerDay = day.dayEquivalents > 0 ? day.orders / day.dayEquivalents : 0;
    }
  }
  return { days, startDate, endDate, timeZone, from: range.from.toISOString(), to: range.to.toISOString() };
}

function daysBetweenInclusive(start: string, end: string): number {
  const ms = Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}

/** Validate a custom start/end pair; returns an error message or null. */
export function validateCustomRange(start: string, end: string): string | null {
  if (!start || !end) return 'Pick both a start date and an end date.';
  if (!isValidDateOnly(start)) return 'Start date must be a valid date.';
  if (!isValidDateOnly(end)) return 'End date must be a valid date.';
  if (end < start) return 'End date cannot be earlier than the start date.';
  if (daysBetweenInclusive(start, end) > MAX_CUSTOM_RANGE_DAYS) {
    return `Custom range cannot be longer than ${MAX_CUSTOM_RANGE_DAYS} days.`;
  }
  return null;
}

const PRESET_LABELS: Record<AnalyticsPreset, string> = {
  today: 'Today',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
};

export function formatDateOnlyLabel(dateOnly: string): string {
  const [y, m, d] = dateOnly.split('-').map(Number);
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * Resolve query params into an exact [from, to] window. Invalid input is an
 * error, never a silent fallback to a preset — showing 7-day numbers under a
 * custom label is worse than failing loudly.
 */
export function resolveAnalyticsRange(
  params: { range?: string | null; from?: string | null; to?: string | null },
  options: { now?: Date; timeZone?: string } = {}
): AnalyticsRangeResult {
  const now = options.now ?? new Date();
  const timeZone =
    options.timeZone && isValidTimeZone(options.timeZone) ? options.timeZone : 'Asia/Kolkata';
  const fromParam = params.from?.trim() || null;
  const toParam = params.to?.trim() || null;
  const rangeParam = params.range?.trim() || null;

  if (fromParam || toParam || rangeParam === 'custom') {
    if (!fromParam || !toParam) {
      return { ok: false, error: 'Custom range needs both from and to dates (YYYY-MM-DD).' };
    }
    const error = validateCustomRange(fromParam, toParam);
    if (error) return { ok: false, error };
    const from = startOfDayInTimeZone(fromParam, timeZone);
    // Inclusive end: last millisecond of the end date, restaurant-local.
    const to = new Date(startOfDayInTimeZone(shiftDateOnly(toParam, 1), timeZone).getTime() - 1);
    return {
      ok: true,
      range: {
        from,
        to,
        preset: 'custom',
        label: `${formatDateOnlyLabel(fromParam)} – ${formatDateOnlyLabel(toParam)}`,
        timeZone,
      },
    };
  }

  const preset = (rangeParam || '7d') as AnalyticsPreset;
  if (!ANALYTICS_PRESETS.includes(preset)) {
    return { ok: false, error: `Unknown analytics range "${rangeParam}".` };
  }
  let from: Date;
  if (preset === 'today') {
    from = startOfDayInTimeZone(dateOnlyInTimeZone(now, timeZone), timeZone);
  } else {
    const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
    from = new Date(now.getTime() - days * 86_400_000);
  }
  return {
    ok: true,
    range: { from, to: now, preset, label: PRESET_LABELS[preset], timeZone },
  };
}
