import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildRateLimitKey,
  checkRateLimit,
  RATE_LIMIT_POLICIES,
  rateLimitHeaders,
  rateLimitResponse,
  resetRateLimitMemoryStore,
} from '@/lib/security/rate-limit';

interface StoredEntry {
  count: number;
  expiresAtMs: number;
}

/**
 * Simulates a shared atomic Upstash Redis REST `EVAL` endpoint backing
 * multiple independent application instances, with optional async network jitter.
 */
function createSharedAtomicUpstashMock(clock: () => number, jitterMs = 0) {
  const store = new Map<string, StoredEntry>();
  const seenKeys: string[] = [];
  const seenEndpoints: string[] = [];

  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    seenEndpoints.push(url);
    const parsedUrl = new URL(url);
    if (parsedUrl.pathname !== '/' && parsedUrl.pathname !== '') {
      return new Response('Not found', { status: 404 });
    }
    if (jitterMs > 0) {
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * jitterMs)));
    }

    const cmd = JSON.parse(String(init?.body ?? '[]')) as Array<string | number>;
    if (String(cmd[0]).toUpperCase() !== 'EVAL' || String(cmd[2]) !== '1') {
      return new Response(JSON.stringify({ error: 'ERR invalid EVAL payload' }), { status: 200 });
    }

    const key = String(cmd[3]);
    const windowSeconds = Number(cmd[4]);
    const now = clock();

    // Atomic single-script execution in Redis: INCR -> EXPIRE NX -> TTL
    seenKeys.push(key);
    const existing = store.get(key);
    let count: number;
    let expiresAtMs: number;
    if (!existing || existing.expiresAtMs <= now) {
      count = 1;
      expiresAtMs = now + windowSeconds * 1000;
      store.set(key, { count, expiresAtMs });
    } else {
      existing.count += 1;
      count = existing.count;
      expiresAtMs = existing.expiresAtMs;
    }

    const ttl = Math.max(1, Math.ceil((expiresAtMs - now) / 1000));
    return new Response(JSON.stringify({ result: [count, ttl] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  return { fetchFn, seenKeys, seenEndpoints, store };
}

const upstashEnv = {
  NODE_ENV: 'production',
  UPSTASH_REDIS_REST_URL: 'https://redis.example.test',
  UPSTASH_REDIS_REST_TOKEN: 'test-token-do-not-leak',
};

describe('distributed rate limiter (#51)', () => {
  beforeEach(() => {
    resetRateLimitMemoryStore();
  });

  it('hashes raw identifiers in Redis keys and isolates policies', () => {
    const rawEmail = 'Owner@Example.COM';
    const loginKey = buildRateLimitKey(`login:${rawEmail}`, RATE_LIMIT_POLICIES.authLogin.name);
    const pinKey = buildRateLimitKey(`login:${rawEmail}`, RATE_LIMIT_POLICIES.pinLogin.name);

    expect(loginKey).not.toContain('owner');
    expect(loginKey).not.toContain('example.com');
    expect(loginKey).toMatch(/^rl:v1:auth:login:[0-9a-f]{32}$/);
    expect(pinKey).toMatch(/^rl:v1:auth:pin-login:[0-9a-f]{32}$/);
    expect(loginKey).not.toBe(pinKey);
  });

  it('shares atomic counters across multiple instances and enforces concurrent limits', async () => {
    let now = 1_700_000_000_000;
    const mock = createSharedAtomicUpstashMock(() => now);

    // 10 concurrent requests spread across 2 simulated instances with limit=5.
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        checkRateLimit('login:203.0.113.42', {
          limit: 5,
          windowSeconds: 60,
          policy: idx % 2 === 0 ? 'auth:login' : 'auth:login',
          nowMs: now,
          fetchFn: mock.fetchFn,
          env: upstashEnv,
        })
      )
    );

    const allowed = results.filter((r) => r.allowed);
    const denied = results.filter((r) => !r.allowed);
    expect(allowed).toHaveLength(5);
    expect(denied).toHaveLength(5);
    expect(results.every((r) => r.backend === 'upstash')).toBe(true);
    expect(denied.every((r) => r.remaining === 0 && r.retryAfterSeconds >= 1)).toBe(true);
    expect(mock.seenKeys.every((k) => !k.includes('203.0.113.42'))).toBe(true);

    // Advance past window expiry -> counter resets cleanly.
    now += 61_000;
    const afterExpiry = await checkRateLimit('login:203.0.113.42', {
      limit: 5,
      windowSeconds: 60,
      policy: 'auth:login',
      nowMs: now,
      fetchFn: mock.fetchFn,
      env: upstashEnv,
    });
    expect(afterExpiry.allowed).toBe(true);
    expect(afterExpiry.remaining).toBe(4);
  });

  it('isolates endpoint policies so exhausting login does not block payments', async () => {
    const now = 1_700_000_000_000;
    const mock = createSharedAtomicUpstashMock(() => now);

    const login1 = await checkRateLimit('actor-1', {
      limit: 1,
      windowSeconds: 60,
      policy: RATE_LIMIT_POLICIES.authLogin.name,
      nowMs: now,
      fetchFn: mock.fetchFn,
      env: upstashEnv,
    });
    const login2 = await checkRateLimit('actor-1', {
      limit: 1,
      windowSeconds: 60,
      policy: RATE_LIMIT_POLICIES.authLogin.name,
      nowMs: now,
      fetchFn: mock.fetchFn,
      env: upstashEnv,
    });
    const payment = await checkRateLimit('actor-1', {
      limit: 1,
      windowSeconds: 60,
      policy: RATE_LIMIT_POLICIES.paymentCreateOrder.name,
      nowMs: now,
      fetchFn: mock.fetchFn,
      env: upstashEnv,
    });

    expect(login1.allowed).toBe(true);
    expect(login2.allowed).toBe(false);
    expect(payment.allowed).toBe(true);
  });

  it('fails closed with 503 and Retry-After on store outage or malformed payload', async () => {
    const errorFetch: typeof fetch = async () => new Response('Internal error', { status: 500 });
    const outage = await checkRateLimit('login:ip1', {
      limit: 5,
      windowSeconds: 60,
      fetchFn: errorFetch,
      env: upstashEnv,
    });

    expect(outage.allowed).toBe(false);
    expect(outage.unavailable).toBe(true);
    expect(outage.backend).toBe('unavailable');
    expect(outage.reason).toBe('store_error');

    const res = rateLimitResponse(outage);
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(res.headers.get('X-RateLimit-Backend')).toBe('unavailable');

    const badJsonFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'ERR oops' }), { status: 200 });
    const badJson = await checkRateLimit('login:ip1', {
      limit: 5,
      windowSeconds: 60,
      fetchFn: badJsonFetch,
      env: upstashEnv,
    });
    expect(badJson.allowed).toBe(false);
    expect(badJson.unavailable).toBe(true);
    expect(badJson.reason).toBe('store_error');

    // Malformed EVAL result (missing TTL element).
    const partialFailFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ result: [1] }), { status: 200 });
    const partialFail = await checkRateLimit('login:ip1', {
      limit: 5,
      windowSeconds: 60,
      fetchFn: partialFailFetch,
      env: upstashEnv,
    });
    expect(partialFail.allowed).toBe(false);
    expect(partialFail.unavailable).toBe(true);
    expect(partialFail.reason).toBe('store_error');
  });

  it('fails closed on store timeout (AbortError)', async () => {
    const slowFetch: typeof fetch = async (_url, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const timedOut = await checkRateLimit('pin:ip1', {
      limit: 5,
      windowSeconds: 60,
      timeoutMs: 50,
      fetchFn: slowFetch,
      env: upstashEnv,
    });

    expect(timedOut.allowed).toBe(false);
    expect(timedOut.unavailable).toBe(true);
    expect(timedOut.reason).toBe('store_timeout');
  });

  it('fails closed on invalid configuration and missing production store', async () => {
    const invalidLimit = await checkRateLimit('k', {
      limit: 0,
      windowSeconds: 60,
      env: { NODE_ENV: 'test' },
    });
    expect(invalidLimit.allowed).toBe(false);
    expect(invalidLimit.reason).toBe('invalid_config');

    const partialConfig = await checkRateLimit('k', {
      limit: 5,
      windowSeconds: 60,
      env: { NODE_ENV: 'production', UPSTASH_REDIS_REST_URL: 'https://redis.example.test' },
    });
    expect(partialConfig.allowed).toBe(false);
    expect(partialConfig.reason).toBe('invalid_config');

    const missingInProd = await checkRateLimit('k', {
      limit: 5,
      windowSeconds: 60,
      env: { NODE_ENV: 'production' },
    });
    expect(missingInProd.allowed).toBe(false);
    expect(missingInProd.reason).toBe('not_configured');
    expect(missingInProd.backend).toBe('unavailable');

    const httpInProd = await checkRateLimit('k', {
      limit: 5,
      windowSeconds: 60,
      env: {
        NODE_ENV: 'production',
        UPSTASH_REDIS_REST_URL: 'http://redis.example.test',
        UPSTASH_REDIS_REST_TOKEN: 'secret-token',
      },
    });
    expect(httpInProd.allowed).toBe(false);
    expect(httpInProd.unavailable).toBe(true);
    expect(httpInProd.reason).toBe('invalid_config');
  });

  it('fails closed as store_error when Redis returns TTL = -1', async () => {
    const res = await checkRateLimit('login:ip1', {
      limit: 5,
      windowSeconds: 60,
      env: upstashEnv,
      fetchFn: async () =>
        new Response(JSON.stringify({ result: [1, -1] }), { status: 200 }),
    });

    expect(res.allowed).toBe(false);
    expect(res.unavailable).toBe(true);
    expect(res.reason).toBe('store_error');
    expect(res.backend).toBe('unavailable');
  });

  it('enforces exact limit under async-interleaved concurrent bursts via atomic EVAL', async () => {
    const now = 1_700_000_000_000;
    const mock = createSharedAtomicUpstashMock(() => now, 10);

    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        checkRateLimit('burst:actor-99', {
          limit: 5,
          windowSeconds: 60,
          policy: RATE_LIMIT_POLICIES.authLogin.name,
          nowMs: now,
          fetchFn: mock.fetchFn,
          env: upstashEnv,
        })
      )
    );

    const allowed = results.filter((r) => r.allowed);
    const denied = results.filter((r) => !r.allowed);
    expect(allowed).toHaveLength(5);
    expect(denied).toHaveLength(20);
    expect(mock.seenEndpoints.every((u) => u === 'https://redis.example.test')).toBe(true);
    const [entry] = Array.from(mock.store.values());
    expect(entry?.count).toBe(25);
    expect(entry?.expiresAtMs).toBe(now + 60_000);
  });

  it('uses explicit memory-dev backend only in non-production and returns standard 429 headers', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const now = 1_700_000_000_000;

    const first = await checkRateLimit('dev:user-1', {
      limit: 2,
      windowSeconds: 60,
      nowMs: now,
      env: { NODE_ENV: 'development' },
    });
    const second = await checkRateLimit('dev:user-1', {
      limit: 2,
      windowSeconds: 60,
      nowMs: now + 1000,
      env: { NODE_ENV: 'development' },
    });
    const third = await checkRateLimit('dev:user-1', {
      limit: 2,
      windowSeconds: 60,
      nowMs: now + 2000,
      env: { NODE_ENV: 'development' },
    });

    expect(first.backend).toBe('memory-dev');
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(third.allowed).toBe(false);
    expect(third.reason).toBe('limit_exceeded');

    const headers = rateLimitHeaders(third);
    expect(headers['X-RateLimit-Limit']).toBe('2');
    expect(headers['X-RateLimit-Remaining']).toBe('0');
    expect(headers['X-RateLimit-Backend']).toBe('memory-dev');
    expect(Number(headers['Retry-After'])).toBeGreaterThanOrEqual(58);

    const res = rateLimitResponse(third, 'Slow down');
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Slow down' });
    warnSpy.mockRestore();
  });
});
