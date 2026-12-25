import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * In-memory Supabase stand-in for the audit log service. It applies the same
 * eq/in/gte/lt/order/range filters that the service builds so tenant scoping,
 * metadata redaction, filtering and pagination run against mixed-tenant rows.
 */

type Row = Record<string, unknown>;

interface QuerySnapshot {
  table: string;
  columns: string | null;
  options: { count?: string; head?: boolean } | undefined;
  filters: Array<{ op: string; col: string; value: unknown }>;
  orders: Array<{ col: string; ascending: boolean }>;
  range: { from: number; to: number };
}

const state = vi.hoisted(() => ({
  tables: {
    staff_audit_logs: [] as Row[],
    profiles: [] as Row[],
    restaurant_members: [] as Row[],
  },
  queries: [] as QuerySnapshot[],
  failNextListCode: null as string | null,
}));

vi.mock('@/lib/db', () => {
  class Query {
    private table: string;
    private columns: string | null = null;
    private options: { count?: string; head?: boolean } | undefined;
    private filters: Array<{ op: string; col: string; value: unknown }> = [];
    private orders: Array<{ col: string; ascending: boolean }> = [];
    private rangeFrom = 0;
    private rangeTo = Number.MAX_SAFE_INTEGER;

    constructor(table: string) {
      this.table = table;
    }

    select(columns?: string, options?: { count?: string; head?: boolean }) {
      this.columns = columns ?? '*';
      this.options = options;
      return this;
    }

    eq(col: string, value: unknown) {
      this.filters.push({ op: 'eq', col, value });
      return this;
    }

    in(col: string, values: unknown[]) {
      this.filters.push({ op: 'in', col, value: values });
      return this;
    }

    gte(col: string, value: unknown) {
      this.filters.push({ op: 'gte', col, value });
      return this;
    }

    lt(col: string, value: unknown) {
      this.filters.push({ op: 'lt', col, value });
      return this;
    }

    order(col: string, options: { ascending?: boolean } = {}) {
      this.orders.push({ col, ascending: options.ascending !== false });
      return this;
    }

    range(from: number, to: number) {
      this.rangeFrom = from;
      this.rangeTo = to;
      return this;
    }

    returns() {
      return this;
    }

    private matches(row: Row) {
      return this.filters.every((filter) => {
        const value = row[filter.col];
        if (filter.op === 'eq') return value === filter.value;
        if (filter.op === 'in') return (filter.value as unknown[]).includes(value);
        if (filter.op === 'gte') return String(value ?? '') >= String(filter.value ?? '');
        if (filter.op === 'lt') return String(value ?? '') < String(filter.value ?? '');
        return true;
      });
    }

    private sorted(rows: Row[]) {
      return [...rows].sort((a, b) => {
        for (const order of this.orders) {
          const left = String(a[order.col] ?? '');
          const right = String(b[order.col] ?? '');
          if (left === right) continue;
          const cmp = left.localeCompare(right);
          return order.ascending ? cmp : -cmp;
        }
        return 0;
      });
    }

    then(resolve: (value: unknown) => void, reject?: (reason: unknown) => void) {
      try {
        state.queries.push({
          table: this.table,
          columns: this.columns,
          options: this.options,
          filters: [...this.filters],
          orders: [...this.orders],
          range: { from: this.rangeFrom, to: this.rangeTo },
        });

        const rows = (state.tables as Record<string, Row[]>)[this.table] ?? [];
        const matched = rows.filter((row) => this.matches(row));

        if (this.table === 'staff_audit_logs') {
          if (this.options?.head) {
            resolve({ data: null, error: null, count: matched.length });
            return;
          }
          if (state.failNextListCode) {
            const code = state.failNextListCode;
            state.failNextListCode = null;
            resolve({
              data: null,
              error: { code, message: 'Simulated database failure' },
              count: null,
            });
            return;
          }
          if (this.rangeFrom > 0 && this.rangeFrom >= matched.length) {
            resolve({
              data: null,
              error: { code: 'PGRST103', message: 'Requested range not satisfiable' },
              count: null,
            });
            return;
          }
          const page = this.sorted(matched).slice(this.rangeFrom, this.rangeTo + 1);
          resolve({
            data: page,
            error: null,
            count: this.options?.count === 'exact' ? matched.length : null,
          });
          return;
        }

        resolve({
          data: this.orders.length ? this.sorted(matched) : matched,
          error: null,
          count: null,
        });
      } catch (err) {
        if (reject) reject(err);
        else throw err;
      }
    }
  }

  return {
    requireSupabaseDb: () => ({
      from: (table: string) => new Query(table),
    }),
    unwrapList: (result: { data: unknown[] | null; error: unknown }) => {
      if (result.error) throw new Error('Database operation failed.');
      return result.data ?? [];
    },
    throwSupabaseError: (_error: unknown, context = 'database') => {
      throw new Error(`Database operation failed (${context}).`);
    },
  };
});

import { staffAuditLogActions, staffAuditLogQuerySchema } from '@/lib/validations/schemas';
import {
  auditLogDateRange,
  auditLogRange,
  auditLogTotalPages,
  resolveAuditActorName,
  sanitizeAuditLogMetadata,
} from '@/services/audit/logic';
import { listRestaurantAuditLogs } from '@/services/audit';

const USER_1 = '11111111-1111-4111-8111-111111111111';

const auditRow = (over: Row): Row => ({
  id: 'audit-1',
  restaurant_id: 'rest-1',
  actor_user_id: 'user-1',
  actor_member_id: 'member-1',
  action: 'TABLE_UPDATED',
  entity_type: 'restaurant_table',
  entity_id: 'table-1',
  metadata: { tableNumber: 'T1' },
  ip_address: '203.0.113.7',
  created_at: '2026-01-10T10:00:00.000Z',
  ...over,
});

const profile = (over: Row): Row => ({
  id: 'user-1',
  full_name: 'Asha',
  email: 'asha@example.com',
  phone: '+91 99999 00000',
  ...over,
});

const member = (over: Row): Row => ({
  id: 'member-1',
  restaurant_id: 'rest-1',
  user_id: 'user-1',
  ...over,
});

beforeEach(() => {
  state.tables.staff_audit_logs = [];
  state.tables.profiles = [];
  state.tables.restaurant_members = [];
  state.queries = [];
  state.failNextListCode = null;
});

describe('staffAuditLogQuerySchema', () => {
  it('applies safe pagination defaults and accepts valid filters', () => {
    expect(staffAuditLogQuerySchema.parse({})).toEqual({ page: 1, pageSize: 25 });

    expect(
      staffAuditLogQuerySchema.parse({
        from: '2026-01-01',
        to: '2026-01-31',
        action: 'TABLE_UPDATED',
        actorUserId: USER_1,
        page: '2',
        pageSize: '50',
      })
    ).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
      action: 'TABLE_UPDATED',
      actorUserId: USER_1,
      page: 2,
      pageSize: 50,
    });
  });

  it('rejects invalid calendar dates, inverted ranges, invalid actions and actors', () => {
    expect(staffAuditLogQuerySchema.safeParse({ from: '2026-02-31' }).success).toBe(false);
    expect(staffAuditLogQuerySchema.safeParse({ to: '2026-13-01' }).success).toBe(false);
    expect(staffAuditLogQuerySchema.safeParse({ from: '2026-1-1' }).success).toBe(false);
    expect(
      staffAuditLogQuerySchema.safeParse({ from: '2026-05-02', to: '2026-05-01' }).success
    ).toBe(false);
    expect(staffAuditLogQuerySchema.safeParse({ action: 'table_updated' }).success).toBe(false);
    expect(staffAuditLogQuerySchema.safeParse({ action: 'TABLE UPDATED' }).success).toBe(false);
    expect(staffAuditLogQuerySchema.safeParse({ actorUserId: 'not-a-uuid' }).success).toBe(false);
    expect(staffAuditLogQuerySchema.safeParse({ restaurantId: 'rest-2' }).success).toBe(false);
  });

  it('rejects non-integer, out-of-range and huge pagination values', () => {
    for (const bad of [
      { page: '0' },
      { page: '-1' },
      { page: '1.5' },
      { page: '999999999' },
      { pageSize: '9' },
      { pageSize: '101' },
      { pageSize: '25.5' },
      { pageSize: 'abc' },
      { pageSize: '999999999' },
    ]) {
      expect(staffAuditLogQuerySchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('audit query bounds and pagination helpers', () => {
  it('computes inclusive UTC day bounds with an exclusive next-day upper bound', () => {
    expect(auditLogDateRange({})).toEqual({});
    expect(auditLogDateRange({ from: '2026-01-15', to: '2026-01-31' })).toEqual({
      fromIso: '2026-01-15T00:00:00.000Z',
      toExclusiveIso: '2026-02-01T00:00:00.000Z',
    });
    expect(auditLogDateRange({ to: '2026-12-31' })).toEqual({
      toExclusiveIso: '2027-01-01T00:00:00.000Z',
    });
  });

  it('computes server-side ranges and total pages safely', () => {
    expect(auditLogRange(1, 25)).toEqual({ offset: 0, from: 0, to: 24 });
    expect(auditLogRange(3, 50)).toEqual({ offset: 100, from: 100, to: 149 });
    expect(auditLogTotalPages(0, 25)).toBe(1);
    expect(auditLogTotalPages(1, 25)).toBe(1);
    expect(auditLogTotalPages(50, 25)).toBe(2);
    expect(auditLogTotalPages(51, 25)).toBe(3);
  });
});

describe('sanitizeAuditLogMetadata', () => {
  it('preserves known safe operational keys and short permission arrays', () => {
    const safe = {
      role: 'MANAGER',
      slug: 'spice-bistro',
      restaurantName: 'Spice Bistro',
      tableNumber: 'T1',
      capacity: 4,
      orderNumber: 101,
      from: 'PLACED',
      to: 'ACCEPTED',
      amountPaise: 25000,
      orderCount: 3,
      signedDelta: -2.5,
      balanceAfter: 10,
      ingredientCount: 4,
      isAvailable: true,
      alertType: 'LOW_STOCK',
      attempts: 2,
      status: 'ACTIVE',
      section: 'Main',
      department: 'Kitchen',
      assignedSection: 'Patio',
      fullName: 'Asha Rao',
      name: 'Paneer',
      unit: 'kg',
      permissions: ['MENU_MANAGE', 'ORDERS_VIEW'],
      invitationId: 'inv-1',
      tableId: 'table-1',
      fromTableId: 'table-1',
      toTableId: 'table-2',
      toTableNumber: 'T2',
      orderId: 'order-1',
      menuItemId: 'item-1',
      pricePaise: 12000,
      nextStatus: 'PARTIALLY_REFUNDED',
      displayOrder: 1,
      isActive: true,
      relatedEntityId: 'entity-1',
    };

    expect(sanitizeAuditLogMetadata(safe)).toEqual(safe);
  });

  it('drops unknown keys, nested values, long strings and all sensitive/PII/free-text keys', () => {
    const raw = {
      role: 'OWNER',
      tableNumber: 'T1',
      email: 'leak@example.com',
      phone: '+91 99999 00000',
      deviceId: 'shared-terminal-1',
      ipAddress: '203.0.113.7',
      ip_address: '203.0.113.7',
      pin_hash: 'pin-hash',
      pinHash: 'pin-hash',
      invitation_token_hash: 'token-hash',
      token: 'raw-token',
      tokenHash: 'token-hash',
      password: 'password',
      secret: 'secret',
      razorpayKeySecretEncrypted: 'encrypted-secret',
      notes: 'free text note',
      reason: 'free text reason',
      description: 'free text description',
      nested: { role: 'OWNER' },
      unknown: 'not allowlisted',
      name: 'x'.repeat(121),
      permissions: ['MENU_MANAGE', 'x'.repeat(65)],
    };

    expect(sanitizeAuditLogMetadata(raw)).toEqual({ role: 'OWNER', tableNumber: 'T1' });
  });

  it('drops non-object metadata and invalid primitive or array values', () => {
    expect(sanitizeAuditLogMetadata(null)).toEqual({});
    expect(sanitizeAuditLogMetadata('metadata')).toEqual({});
    expect(sanitizeAuditLogMetadata(['role'])).toEqual({});
    expect(
      sanitizeAuditLogMetadata({
        role: { nested: 'OWNER' },
        capacity: '4',
        orderNumber: Number.NaN,
        signedDelta: Number.POSITIVE_INFINITY,
        permissions: ['OK', 7],
        status: null,
        name: '   ',
      })
    ).toEqual({});
  });
});

describe('resolveAuditActorName', () => {
  it('prefers the profile name and uses safe fallbacks for deleted profiles or system events', () => {
    expect(resolveAuditActorName('  Asha Rao  ', 'user-1', 'member-1')).toBe('Asha Rao');
    expect(resolveAuditActorName('', 'user-1', 'member-1')).toBe('Former staff');
    expect(resolveAuditActorName(null, null, 'member-1')).toBe('Staff member');
    expect(resolveAuditActorName(null, null, null)).toBe('System');
  });
});

describe('listRestaurantAuditLogs', () => {
  it('scopes to the tenant, excludes null-tenant rows and drops secrets, PII and IP addresses', async () => {
    state.tables.staff_audit_logs = [
      auditRow({
        id: 'audit-1',
        actor_user_id: 'user-1',
        actor_member_id: 'member-1',
        created_at: '2026-01-10T10:00:00.000Z',
        metadata: {
          tableNumber: 'T1',
          email: 'leak@example.com',
          phone: '+91 99999 00000',
          deviceId: 'shared-terminal-1',
          pin_hash: 'pin-hash',
          notes: 'private note',
          reason: 'private reason',
          nested: { secret: 'value' },
        },
      }),
      auditRow({
        id: 'audit-2',
        actor_user_id: 'user-2',
        actor_member_id: 'member-2',
        created_at: '2026-01-11T10:00:00.000Z',
        metadata: { role: 'WAITER', deviceId: 'shared-terminal-2' },
      }),
      auditRow({
        id: 'audit-other',
        restaurant_id: 'rest-2',
        actor_user_id: 'user-3',
        actor_member_id: 'member-3',
        created_at: '2026-01-12T10:00:00.000Z',
      }),
      auditRow({
        id: 'audit-null-restaurant',
        restaurant_id: null,
        actor_user_id: 'user-1',
        actor_member_id: 'member-1',
        action: 'USER_LOGIN_PASSWORD',
        created_at: '2026-01-13T10:00:00.000Z',
      }),
    ];
    state.tables.profiles = [
      profile({ id: 'user-1', full_name: 'Asha' }),
      profile({ id: 'user-2', full_name: 'Ravi', email: 'ravi@example.com' }),
      profile({ id: 'user-3', full_name: 'Other Tenant Owner' }),
    ];
    state.tables.restaurant_members = [
      member({ id: 'member-1', restaurant_id: 'rest-1', user_id: 'user-1' }),
      member({ id: 'member-2', restaurant_id: 'rest-1', user_id: 'user-2' }),
      member({ id: 'member-3', restaurant_id: 'rest-2', user_id: 'user-3' }),
    ];

    const result = await listRestaurantAuditLogs('rest-1', { page: 1, pageSize: 25 });

    expect(result.total).toBe(2);
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(25);
    expect(result.logs.map((log) => log.id)).toEqual(['audit-2', 'audit-1']);
    expect(result.logs[1]?.metadata).toEqual({ tableNumber: 'T1' });
    expect(result.logs[1]?.actorName).toBe('Asha');
    expect(result.logs[0]?.actorName).toBe('Ravi');
    expect(result.logs[0]?.metadata).toEqual({ role: 'WAITER' });
    expect(result.filterOptions.actions).toEqual([...staffAuditLogActions].sort());
    expect(result.filterOptions.actors).toEqual([
      { userId: 'user-1', name: 'Asha' },
      { userId: 'user-2', name: 'Ravi' },
    ]);
    expect(
      state.queries.filter(
        (query) => query.table === 'staff_audit_logs' && query.columns === 'action'
      )
    ).toEqual([]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('203.0.113.7');
    expect(serialized).not.toContain('leak@example.com');
    expect(serialized).not.toContain('asha@example.com');
    expect(serialized).not.toContain('ravi@example.com');
    expect(serialized).not.toContain('Other Tenant Owner');
    expect(serialized).not.toContain('pin-hash');
    expect(serialized).not.toContain('private note');
    expect(serialized).not.toContain('private reason');
    expect(serialized).not.toContain('shared-terminal');

    const listQuery = state.queries.find(
      (query) => query.table === 'staff_audit_logs' && query.options?.count === 'exact'
    );
    expect(listQuery?.columns).toBeTruthy();
    expect(listQuery?.columns).not.toContain('ip_address');
    expect(listQuery?.columns).not.toContain('*');
    expect(listQuery?.options).toEqual({ count: 'exact' });
    expect(listQuery?.filters).toContainEqual({ op: 'eq', col: 'restaurant_id', value: 'rest-1' });
    expect(listQuery?.orders).toEqual([
      { col: 'created_at', ascending: false },
      { col: 'id', ascending: false },
    ]);
    expect(listQuery?.range).toEqual({ from: 0, to: 24 });

    const profileQueries = state.queries.filter((query) => query.table === 'profiles');
    expect(profileQueries.length).toBeGreaterThan(0);
    for (const profileQuery of profileQueries) {
      expect(profileQuery.columns).toBe('id, full_name');
      expect(profileQuery.columns).not.toContain('email');
      expect(profileQuery.columns).not.toContain('phone');
    }
    const memberQuery = state.queries.find((query) => query.table === 'restaurant_members');
    expect(memberQuery?.filters).toContainEqual({ op: 'eq', col: 'restaurant_id', value: 'rest-1' });
  });

  it('uses safe actor display fallbacks for deleted profiles, member-only actors and system events', async () => {
    state.tables.staff_audit_logs = [
      auditRow({
        id: 'deleted-profile',
        actor_user_id: 'deleted-user',
        actor_member_id: 'member-1',
        created_at: '2026-01-10T10:00:00.000Z',
      }),
      auditRow({
        id: 'member-only',
        actor_user_id: null,
        actor_member_id: 'member-2',
        created_at: '2026-01-09T10:00:00.000Z',
      }),
      auditRow({
        id: 'system-event',
        actor_user_id: null,
        actor_member_id: null,
        created_at: '2026-01-08T10:00:00.000Z',
      }),
    ];

    const result = await listRestaurantAuditLogs('rest-1', { page: 1, pageSize: 25 });

    expect(result.logs.map((log) => [log.id, log.actorName])).toEqual([
      ['deleted-profile', 'Former staff'],
      ['member-only', 'Staff member'],
      ['system-event', 'System'],
    ]);
  });

  it('applies exact action/actor filters and inclusive UTC date bounds server-side', async () => {
    state.tables.staff_audit_logs = [
      auditRow({
        id: 'from-boundary',
        actor_user_id: 'user-1',
        action: 'TABLE_UPDATED',
        created_at: '2026-01-10T00:00:00.000Z',
      }),
      auditRow({
        id: 'to-boundary',
        actor_user_id: 'user-1',
        action: 'TABLE_UPDATED',
        created_at: '2026-01-12T23:59:59.999Z',
      }),
      auditRow({
        id: 'before',
        actor_user_id: 'user-1',
        action: 'TABLE_UPDATED',
        created_at: '2026-01-09T23:59:59.999Z',
      }),
      auditRow({
        id: 'after',
        actor_user_id: 'user-1',
        action: 'TABLE_UPDATED',
        created_at: '2026-01-13T00:00:00.000Z',
      }),
      auditRow({
        id: 'other-action',
        actor_user_id: 'user-1',
        action: 'TABLE_CREATED',
        created_at: '2026-01-11T10:00:00.000Z',
      }),
      auditRow({
        id: 'other-actor',
        actor_user_id: 'user-2',
        actor_member_id: 'member-2',
        action: 'TABLE_UPDATED',
        created_at: '2026-01-11T10:00:00.000Z',
      }),
    ];

    const result = await listRestaurantAuditLogs('rest-1', {
      from: '2026-01-10',
      to: '2026-01-12',
      action: 'TABLE_UPDATED',
      actorUserId: 'user-1',
      page: 1,
      pageSize: 10,
    });

    expect(result.logs.map((log) => log.id)).toEqual(['to-boundary', 'from-boundary']);
    expect(result.total).toBe(2);

    const listQuery = state.queries.find(
      (query) => query.table === 'staff_audit_logs' && query.options?.count === 'exact'
    );
    expect(listQuery?.filters).toContainEqual({ op: 'eq', col: 'restaurant_id', value: 'rest-1' });
    expect(listQuery?.filters).toContainEqual({ op: 'eq', col: 'action', value: 'TABLE_UPDATED' });
    expect(listQuery?.filters).toContainEqual({ op: 'eq', col: 'actor_user_id', value: 'user-1' });
    expect(listQuery?.filters).toContainEqual({
      op: 'gte',
      col: 'created_at',
      value: '2026-01-10T00:00:00.000Z',
    });
    expect(listQuery?.filters).toContainEqual({
      op: 'lt',
      col: 'created_at',
      value: '2026-01-13T00:00:00.000Z',
    });
    expect(listQuery?.range).toEqual({ from: 0, to: 9 });
  });

  it('paginates server-side and orders by created_at then id descending', async () => {
    state.tables.staff_audit_logs = Array.from({ length: 30 }, (_, index) => {
      const n = index + 1;
      return auditRow({
        id: `row-${String(n).padStart(2, '0')}`,
        actor_user_id: 'user-1',
        created_at: `2026-01-01T00:${String(n).padStart(2, '0')}:00.000Z`,
      });
    });

    const result = await listRestaurantAuditLogs('rest-1', { page: 2, pageSize: 10 });

    expect(result.total).toBe(30);
    expect(result.logs).toHaveLength(10);
    expect(result.logs.map((log) => log.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `row-${String(20 - index).padStart(2, '0')}`)
    );

    const listQuery = state.queries.find(
      (query) => query.table === 'staff_audit_logs' && query.options?.count === 'exact'
    );
    expect(listQuery?.range).toEqual({ from: 10, to: 19 });
    expect(listQuery?.orders).toEqual([
      { col: 'created_at', ascending: false },
      { col: 'id', ascending: false },
    ]);

    state.tables.staff_audit_logs = [
      auditRow({ id: 'tie-a', actor_user_id: 'user-1', created_at: '2026-01-01T00:00:00.000Z' }),
      auditRow({ id: 'tie-b', actor_user_id: 'user-1', created_at: '2026-01-01T00:00:00.000Z' }),
    ];
    const tied = await listRestaurantAuditLogs('rest-1', { page: 1, pageSize: 10 });
    expect(tied.logs.map((log) => log.id)).toEqual(['tie-b', 'tie-a']);
  });

  it('handles PGRST103 out-of-range pages with empty logs and an accurate total', async () => {
    state.tables.staff_audit_logs = Array.from({ length: 12 }, (_, index) =>
      auditRow({
        id: `row-${index + 1}`,
        actor_user_id: 'user-1',
        created_at: `2026-01-${String(index + 1).padStart(2, '0')}T10:00:00.000Z`,
      })
    );

    const result = await listRestaurantAuditLogs('rest-1', { page: 9, pageSize: 25 });

    expect(result.logs).toEqual([]);
    expect(result.total).toBe(12);
    expect(result.page).toBe(9);
    expect(result.pageSize).toBe(25);

    const countQuery = state.queries.find(
      (query) => query.table === 'staff_audit_logs' && query.options?.head === true
    );
    expect(countQuery?.options).toEqual({ count: 'exact', head: true });
    expect(countQuery?.filters).toContainEqual({
      op: 'eq',
      col: 'restaurant_id',
      value: 'rest-1',
    });
    expect(result.filterOptions.actions).toEqual([...staffAuditLogActions].sort());
    expect(
      state.queries.filter(
        (query) => query.table === 'staff_audit_logs' && query.columns === 'action'
      )
    ).toEqual([]);
  });

  it('builds action filter options from the shared allowlist without scanning audit rows', async () => {
    state.tables.staff_audit_logs = [
      auditRow({
        id: 'legacy-action',
        action: 'UNLISTED_LEGACY_ACTION',
        actor_user_id: 'user-1',
        created_at: '2026-01-10T10:00:00.000Z',
      }),
    ];
    state.tables.restaurant_members = [
      member({ id: 'member-1', restaurant_id: 'rest-1', user_id: 'user-1' }),
    ];

    const result = await listRestaurantAuditLogs('rest-1', { page: 1, pageSize: 25 });

    expect(result.filterOptions.actions).toEqual([...staffAuditLogActions].sort());
    expect(result.filterOptions.actions).not.toContain('UNLISTED_LEGACY_ACTION');
    expect(
      state.queries.filter(
        (query) => query.table === 'staff_audit_logs' && query.columns === 'action'
      )
    ).toEqual([]);
  });

  it('surfaces non-range database errors through the shared error helper', async () => {
    state.failNextListCode = 'XX000';
    await expect(listRestaurantAuditLogs('rest-1', { page: 1, pageSize: 25 })).rejects.toThrow(
      'Database operation failed (listRestaurantAuditLogs).'
    );
  });
});
