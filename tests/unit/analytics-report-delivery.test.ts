import { beforeEach, describe, expect, it, vi } from 'vitest';
import { processDueAnalyticsReports } from '@/services/analytics-reports';
import { requireSupabaseDb } from '@/lib/db';
import { sendAnalyticsReportEmail } from '@/lib/email/smtp';

vi.mock('@/lib/db', () => ({
  requireSupabaseDb: vi.fn(),
  unwrapList: (r: { data: unknown }) => r.data,
  unwrapMaybe: (r: { data: unknown }) => r.data,
}));
vi.mock('@/lib/email/smtp', () => ({ sendAnalyticsReportEmail: vi.fn() }));
vi.mock('@/services/analytics', () => ({
  getRestaurantTimeZone: async () => 'UTC',
  getRestaurantAnalytics: async () => ({ verifiedRevenuePaise: 100 }),
}));

const now = new Date('2026-12-26T10:00:00Z');
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let failFinalize: boolean;

function database() {
  return {
    auth: { admin: { getUserById: async () => ({ data: { user: { email: 'staff@example.com', email_confirmed_at: 'yes' } } }) } },
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let operation = 'select';
      let values: Row = {};
      const execute = () => {
        const rows = tables[table] ?? [];
        if (operation === 'insert') {
          if (rows.some((row) => row.schedule_id === values.schedule_id && row.scheduled_for === values.scheduled_for)) return { data: null, error: { code: '23505' } };
          const row = { id: 'delivery', attempted_at: now.toISOString(), ...values };
          rows.push(row);
          return { data: [row], error: null };
        }
        const matched = rows.filter((row) => filters.every((filter) => filter(row)));
        if (operation === 'update') {
          if (failFinalize && values.status === 'SENT') return { data: null, error: { code: 'DB_ERROR' } };
          matched.forEach((row) => Object.assign(row, values));
        }
        return { data: matched.map((row) => ({ ...row })), error: null };
      };
      const q = {
        select: () => q, order: () => q, limit: () => q,
        eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return q; },
        neq: (key: string, value: unknown) => { filters.push((row) => row[key] !== value); return q; },
        lte: (key: string, value: string) => { filters.push((row) => String(row[key]) <= value); return q; },
        in: (key: string, value: unknown[]) => { filters.push((row) => value.includes(row[key])); return q; },
        insert: (row: Row) => { operation = 'insert'; values = row; return q; },
        update: (row: Row) => { operation = 'update'; values = row; return q; },
        returns: async () => execute(),
        maybeSingle: async () => { const result = execute(); return { ...result, data: result.data?.[0] ?? null }; },
        then: (resolve: (result: ReturnType<typeof execute>) => unknown) => Promise.resolve(execute()).then(resolve),
      };
      return q;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  failFinalize = false;
  tables = {
    analytics_report_schedules: [{ id: 'schedule', restaurant_id: 'a', recipient_member_id: 'member', frequency: 'DAILY', send_time: '09:00', weekday: null, month_day: null, period_days: 1, report_types: ['REVENUE'], timezone: 'UTC', is_active: true, next_run_at: '2026-12-26T09:00:00.000Z' }],
    analytics_report_deliveries: [],
    restaurant_members: [{ id: 'member', restaurant_id: 'a', user_id: 'user', status: 'ACTIVE', role: 'MANAGER' }],
    profiles: [{ id: 'user', email: 'staff@example.com' }],
    restaurants: [{ id: 'a', name: 'Restaurant A', currency: 'INR', timezone: 'UTC' }],
  };
  vi.mocked(requireSupabaseDb).mockReturnValue(database() as unknown as ReturnType<typeof requireSupabaseDb>);
  vi.mocked(sendAnalyticsReportEmail).mockResolvedValue({ sent: true });
});

describe('analytics delivery worker', () => {
  it('claims an occurrence once across concurrent workers', async () => {
    await Promise.all([processDueAnalyticsReports(now), processDueAnalyticsReports(now)]);
    expect(sendAnalyticsReportEmail).toHaveBeenCalledTimes(1);
    expect(tables.analytics_report_deliveries[0].status).toBe('SENT');
  });
  it('does not resend after SMTP success and failed database finalization', async () => {
    failFinalize = true;
    await processDueAnalyticsReports(now);
    await processDueAnalyticsReports(now);
    expect(sendAnalyticsReportEmail).toHaveBeenCalledTimes(1);
    expect(tables.analytics_report_deliveries[0].status).toBe('UNKNOWN');
  });
  it('limits definite pre-send failures to three attempts', async () => {
    vi.mocked(sendAnalyticsReportEmail).mockResolvedValue({ sent: false, reason: 'SMTP_NOT_CONFIGURED' });
    for (let i = 0; i < 4; i++) await processDueAnalyticsReports(now);
    expect(sendAnalyticsReportEmail).toHaveBeenCalledTimes(3);
    expect(tables.analytics_report_deliveries[0]).toMatchObject({ status: 'FAILED', attempt_count: 3 });
  });
  it('never sends to a membership in another tenant', async () => {
    tables.restaurant_members[0].restaurant_id = 'b';
    await processDueAnalyticsReports(now);
    expect(sendAnalyticsReportEmail).not.toHaveBeenCalled();
    expect(tables.analytics_report_deliveries[0].failure_code).toBe('RECIPIENT_UNAVAILABLE');
  });
  it('quarantines ambiguous SMTP failures without retrying', async () => {
    vi.mocked(sendAnalyticsReportEmail).mockResolvedValue({ sent: false, reason: 'SMTP_SEND_FAILED' });
    await processDueAnalyticsReports(now);
    await processDueAnalyticsReports(now);
    expect(sendAnalyticsReportEmail).toHaveBeenCalledTimes(1);
    expect(tables.analytics_report_deliveries[0].status).toBe('UNKNOWN');
  });
});
