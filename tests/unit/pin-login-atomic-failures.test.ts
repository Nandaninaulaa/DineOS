import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regression coverage for staff PIN failed-attempt tracking (issue #59).
 * verifyStaffPinLogin() must delegate the failed-attempt increment and lockout
 * decision to the atomic rpc_record_pin_login_failure() database function, and
 * must keep the existing error messages, status codes and audit behaviour.
 *
 * Supabase is faked in-memory. The fake RPC mirrors the semantics of
 * supabase/migrations/00005_atomic_pin_login_failure.sql and serialises calls
 * per member (as the row lock does), with an artificial delay so concurrent
 * requests overlap.
 */

type Row = Record<string, unknown>;

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_RESTAURANT_ID = '22222222-2222-4222-8222-222222222222';
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const CORRECT_PIN = '4321';
const WRONG_PIN = '0000';

const hoisted = vi.hoisted(() => {
  const state = {
    restaurants: [] as Row[],
    members: [] as Row[],
    audit: [] as Row[],
    rpcCalls: [] as Array<{ name: string; args: Row }>,
    directMemberUpdates: 0,
    lockQueue: Promise.resolve() as Promise<unknown>,
    sessions: [] as Row[],
    memberReads: 0,
    // When set, rpc_complete_pin_login waits for this before taking the row lock.
    completeGate: null as Promise<void> | null,
  };

  class FakeQuery {
    private filters: Array<[string, unknown]> = [];
    private isUpdate = false;

    constructor(private table: string) {}

    select() {
      return this;
    }

    update() {
      this.isUpdate = true;
      if (this.table === 'restaurant_members') state.directMemberUpdates += 1;
      return this;
    }

    eq(column: string, value: unknown) {
      this.filters.push([column, value]);
      return this;
    }

    private rows(): Row[] {
      const source =
        this.table === 'restaurants'
          ? state.restaurants
          : this.table === 'restaurant_members'
            ? state.members
            : [];
      return source.filter((row) => this.filters.every(([c, v]) => row[c] === v));
    }

    async maybeSingle() {
      if (this.table === 'restaurant_members') state.memberReads += 1;
      return { data: this.rows()[0] ? { ...this.rows()[0] } : null, error: null };
    }

    then(resolve: (value: { data: null; error: null }) => unknown) {
      return Promise.resolve({ data: null, error: null }).then(resolve);
    }
  }

  async function recordFailure(args: Row) {
    const run = async () => {
      // Simulate network/database latency so concurrent callers overlap.
      await new Promise((r) => setTimeout(r, 5));
      const member = state.members.find(
        (m) => m.id === args.p_member_id && m.restaurant_id === args.p_restaurant_id
      );
      if (!member || member.status !== 'ACTIVE' || !member.pin_hash) {
        return { outcome: 'UNAVAILABLE' };
      }
      const lockedUntil = member.pin_locked_until as string | null;
      if (lockedUntil && new Date(lockedUntil).getTime() > Date.now()) {
        return { outcome: 'LOCKED', failed_attempts: member.pin_failed_attempts, locked_until: lockedUntil };
      }
      const maxAttempts = Number(args.p_max_attempts ?? 5);
      const lockMinutes = Number(args.p_lock_minutes ?? 15);
      const attempts = Number(member.pin_failed_attempts) + 1;
      member.pin_failed_attempts = attempts;
      if (attempts >= maxAttempts) {
        member.pin_locked_until = new Date(Date.now() + lockMinutes * 60_000).toISOString();
        state.audit.push({ action: 'PIN_LOCKED', metadata: { deviceId: args.p_device_id, attempts } });
        return { outcome: 'LOCKED_NOW', failed_attempts: attempts, locked_until: member.pin_locked_until };
      }
      member.pin_locked_until = null;
      state.audit.push({ action: 'PIN_LOGIN_FAILED', metadata: { deviceId: args.p_device_id, attempts } });
      return { outcome: 'FAILED', failed_attempts: attempts, locked_until: null };
    };
    // Serialise like SELECT ... FOR UPDATE on the member row.
    const next = state.lockQueue.then(run, run);
    state.lockQueue = next.catch(() => undefined);
    return next;
  }

  async function completeLogin(args: Row) {
    if (state.completeGate) await state.completeGate;
    const run = async () => {
      await new Promise((r) => setTimeout(r, 5));
      const member = state.members.find(
        (m) => m.id === args.p_member_id && m.restaurant_id === args.p_restaurant_id
      );
      if (
        !member ||
        member.status !== 'ACTIVE' ||
        !member.pin_hash ||
        member.user_id !== args.p_user_id
      ) {
        return { outcome: 'UNAVAILABLE' };
      }
      const lockedUntil = member.pin_locked_until as string | null;
      if (lockedUntil && new Date(lockedUntil).getTime() > Date.now()) {
        return { outcome: 'LOCKED', locked_until: lockedUntil };
      }
      member.pin_failed_attempts = 0;
      member.pin_locked_until = null;
      state.sessions.push({ member_id: member.id, token_hash: args.p_token_hash });
      state.audit.push({ action: 'PIN_LOGIN_SUCCESS', metadata: { deviceId: args.p_device_id } });
      return { outcome: 'COMPLETED' };
    };
    // Serialise on the same per-member row lock as failed attempts.
    const next = state.lockQueue.then(run, run);
    state.lockQueue = next.catch(() => undefined);
    return next;
  }

  const db = {
    from: (table: string) => new FakeQuery(table),
    rpc: async (name: string, args: Row) => {
      state.rpcCalls.push({ name, args });
      if (name === 'rpc_record_pin_login_failure') {
        return { data: await recordFailure(args), error: null };
      }
      if (name === 'rpc_complete_pin_login') {
        return { data: await completeLogin(args), error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
  };

  return { state, db };
});

vi.mock('@/lib/db', () => ({
  requireSupabaseDb: () => hoisted.db,
  getSupabaseDb: () => hoisted.db,
  unwrapData: (result: { data: unknown; error: unknown }) => {
    if (result.error) throw new Error('fake db error');
    if (result.data === null || result.data === undefined) throw new Error('no data');
    return result.data;
  },
  unwrapMaybe: (result: { data: unknown; error: unknown }) => {
    if (result.error) throw new Error('fake db error');
    return result.data ?? null;
  },
  unwrapVoid: (result: { error: unknown }) => {
    if (result.error) throw new Error('fake db error');
  },
}));

vi.mock('@/lib/auth/session', () => ({
  clearActiveRestaurantCookie: vi.fn(async () => undefined),
  clearPinSessionCookie: vi.fn(async () => undefined),
  getUserMemberships: vi.fn(async () => []),
  setActiveRestaurantCookie: vi.fn(async () => undefined),
  setPinSessionCookie: vi.fn(async () => undefined),
}));

vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 10, resetAtMs: Date.now() + 1000 })),
}));

import { verifyStaffPinLogin } from '@/services/auth';
import { hashPin } from '@/lib/security/crypto';
import { setPinSessionCookie } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';

function member(): Row {
  return hoisted.state.members.find((m) => m.id === MEMBER_ID)!;
}

function attempt(pin: string, ip = '10.0.0.1') {
  return verifyStaffPinLogin(
    { restaurantSlug: 'test-restaurant', memberId: MEMBER_ID, pin, deviceId: 'terminal-1' },
    ip
  );
}

async function capture(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (err) {
    return err as DomainError;
  }
  throw new Error('expected the PIN login to fail');
}

beforeEach(() => {
  const s = hoisted.state;
  s.restaurants = [
    { id: RESTAURANT_ID, name: 'Test', slug: 'test-restaurant', is_active: true },
    { id: OTHER_RESTAURANT_ID, name: 'Other', slug: 'other-restaurant', is_active: true },
  ];
  s.members = [
    {
      id: MEMBER_ID,
      restaurant_id: RESTAURANT_ID,
      user_id: USER_ID,
      role: 'WAITER',
      status: 'ACTIVE',
      pin_hash: hashPin(CORRECT_PIN),
      pin_failed_attempts: 0,
      pin_locked_until: null,
    },
  ];
  s.audit = [];
  s.rpcCalls = [];
  s.directMemberUpdates = 0;
  s.lockQueue = Promise.resolve();
  s.sessions = [];
  s.memberReads = 0;
  s.completeGate = null;
  vi.mocked(setPinSessionCookie).mockClear();
});

describe('verifyStaffPinLogin failed-attempt tracking', () => {
  it('records a failed attempt through the atomic RPC, scoped to the restaurant', async () => {
    const err = await capture(attempt(WRONG_PIN));

    expect(err.statusCode).toBe(401);
    expect(err.message).toBe('Incorrect PIN (4 attempts remaining).');
    expect(member().pin_failed_attempts).toBe(1);
    expect(hoisted.state.directMemberUpdates).toBe(0);
    expect(hoisted.state.rpcCalls).toEqual([
      {
        name: 'rpc_record_pin_login_failure',
        args: {
          p_restaurant_id: RESTAURANT_ID,
          p_member_id: MEMBER_ID,
          p_device_id: 'terminal-1',
          p_ip_address: '10.0.0.1',
          p_max_attempts: 5,
          p_lock_minutes: 15,
        },
      },
    ]);
    expect(hoisted.state.audit).toEqual([
      { action: 'PIN_LOGIN_FAILED', metadata: { deviceId: 'terminal-1', attempts: 1 } },
    ]);
  });

  it('counts every concurrent invalid PIN attempt and locks at the threshold', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => capture(attempt(WRONG_PIN, `10.0.1.${i}`)))
    );

    expect(member().pin_failed_attempts).toBe(5);
    expect(new Date(member().pin_locked_until as string).getTime()).toBeGreaterThan(Date.now());

    const messages = results.map((r) => `${r.statusCode}:${r.message}`).sort();
    expect(messages).toEqual(
      [
        '401:Incorrect PIN (4 attempts remaining).',
        '401:Incorrect PIN (3 attempts remaining).',
        '401:Incorrect PIN (2 attempts remaining).',
        '401:Incorrect PIN (1 attempts remaining).',
        '401:Incorrect PIN. Account locked for 15 minutes.',
        '423:This staff PIN is temporarily locked due to failed attempts.',
        '423:This staff PIN is temporarily locked due to failed attempts.',
        '423:This staff PIN is temporarily locked due to failed attempts.',
      ].sort()
    );
    expect(hoisted.state.audit.map((a) => a.action)).toEqual([
      'PIN_LOGIN_FAILED',
      'PIN_LOGIN_FAILED',
      'PIN_LOGIN_FAILED',
      'PIN_LOGIN_FAILED',
      'PIN_LOCKED',
    ]);
  });

  it('does not lose increments when concurrent failures start below the threshold', async () => {
    member().pin_failed_attempts = 1;

    await Promise.all(
      Array.from({ length: 3 }, (_, i) => capture(attempt(WRONG_PIN, `10.0.2.${i}`)))
    );

    expect(member().pin_failed_attempts).toBe(4);
    expect(member().pin_locked_until).toBeNull();
  });

  it('rejects attempts while the PIN is locked without recording another failure', async () => {
    member().pin_failed_attempts = 5;
    member().pin_locked_until = new Date(Date.now() + 10 * 60_000).toISOString();

    const wrong = await capture(attempt(WRONG_PIN));
    const correct = await capture(attempt(CORRECT_PIN));

    expect(wrong.statusCode).toBe(423);
    expect(correct.statusCode).toBe(423);
    expect(member().pin_failed_attempts).toBe(5);
    expect(hoisted.state.rpcCalls).toHaveLength(0);
  });

  it('locks again on a failure after an expired lockout', async () => {
    member().pin_failed_attempts = 5;
    member().pin_locked_until = new Date(Date.now() - 60_000).toISOString();

    const err = await capture(attempt(WRONG_PIN));

    expect(err.statusCode).toBe(401);
    expect(err.message).toBe('Incorrect PIN. Account locked for 15 minutes.');
    expect(member().pin_failed_attempts).toBe(6);
    expect(hoisted.state.audit.map((a) => a.action)).toEqual(['PIN_LOCKED']);
  });

  it('resets the failure counter and lockout after a successful PIN login', async () => {
    member().pin_failed_attempts = 4;
    member().pin_locked_until = new Date(Date.now() - 60_000).toISOString();

    const result = await attempt(CORRECT_PIN);

    expect(result.restaurantId).toBe(RESTAURANT_ID);
    expect(result.redirectTo).toBeTruthy();
    expect(member().pin_failed_attempts).toBe(0);
    expect(member().pin_locked_until).toBeNull();
    expect(hoisted.state.rpcCalls.map((c) => c.name)).toEqual(['rpc_complete_pin_login']);
    expect(hoisted.state.sessions).toHaveLength(1);
    expect(setPinSessionCookie).toHaveBeenCalledTimes(1);
  });

  it('does not let an in-flight correct-PIN login clear a lockout activated by concurrent failures', async () => {
    member().pin_failed_attempts = 4;

    // Hold the correct-PIN request just before it completes, so it has
    // already passed the initial (unlocked) lockout check.
    let release!: () => void;
    hoisted.state.completeGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const validLogin = capture(attempt(CORRECT_PIN, '10.0.3.1'));
    await vi.waitFor(() => {
      expect(hoisted.state.memberReads).toBeGreaterThanOrEqual(1);
    });
    // Give the correct-PIN request time to verify the PIN and reach completion.
    await new Promise((r) => setTimeout(r, 50));

    // Concurrent wrong-PIN attempts reach the fifth failure and lock the PIN.
    const failures = await Promise.all(
      Array.from({ length: 2 }, (_, i) => capture(attempt(WRONG_PIN, `10.0.3.${i + 2}`)))
    );
    expect(member().pin_failed_attempts).toBe(5);
    const lockedUntil = member().pin_locked_until as string;
    expect(new Date(lockedUntil).getTime()).toBeGreaterThan(Date.now());

    // Now let the in-flight correct-PIN request finish.
    release();
    const validResult = await validLogin;

    expect(validResult.statusCode).toBe(423);
    expect(validResult.message).toBe('This staff PIN is temporarily locked due to failed attempts.');
    expect(member().pin_failed_attempts).toBe(5);
    expect(member().pin_locked_until).toBe(lockedUntil);
    expect(hoisted.state.sessions).toHaveLength(0);
    expect(setPinSessionCookie).not.toHaveBeenCalled();
    expect(failures.every((f) => f.statusCode === 401 || f.statusCode === 423)).toBe(true);
    expect(hoisted.state.audit.map((a) => a.action)).not.toContain('PIN_LOGIN_SUCCESS');

    // The lockout is still enforced for later attempts, correct PIN included.
    const later = await capture(attempt(CORRECT_PIN, '10.0.3.9'));
    expect(later.statusCode).toBe(423);
  });

  it('returns the generic unavailable error if the member loses PIN access before completion', async () => {
    const originalRpc = hoisted.db.rpc;
    hoisted.db.rpc = async (name: string, args: Row) => {
      if (name === 'rpc_complete_pin_login') return { data: { outcome: 'UNAVAILABLE' }, error: null };
      return originalRpc(name, args);
    };
    try {
      const err = await capture(attempt(CORRECT_PIN));
      expect(err.statusCode).toBe(403);
      expect(err.message).toBe('Staff member is not active or PIN login is not enabled.');
      expect(setPinSessionCookie).not.toHaveBeenCalled();
    } finally {
      hoisted.db.rpc = originalRpc;
    }
  });

  it('does not resolve a member through a different restaurant', async () => {
    member().restaurant_id = OTHER_RESTAURANT_ID;

    const err = await capture(attempt(WRONG_PIN));

    expect(err.statusCode).toBe(403);
    expect(hoisted.state.rpcCalls).toHaveLength(0);
  });

  it('returns the generic unavailable error if the member loses PIN access mid-attempt', async () => {
    hoisted.db.rpc = async () => ({ data: { outcome: 'UNAVAILABLE' }, error: null });

    const err = await capture(attempt(WRONG_PIN));

    expect(err.statusCode).toBe(403);
    expect(err.message).toBe('Staff member is not active or PIN login is not enabled.');
  });
});
