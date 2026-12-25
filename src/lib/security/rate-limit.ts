import 'server-only';
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';

export type RateLimitBackend = 'upstash' | 'memory-dev' | 'unavailable';

export interface RateLimitPolicy {
  name: string;
  limit: number;
  windowSeconds: number;
}

export interface RateLimitOptions {
  limit: number;
  windowSeconds: number;
  /** Policy/scope name for metrics and key isolation. */
  policy?: string;
  /** Optional override for timeout in ms (defaults to RATE_LIMIT_TIMEOUT_MS or 2000). */
  timeoutMs?: number;
  /** Optional override for testing. */
  nowMs?: number;
  /** Optional override for testing. */
  fetchFn?: typeof fetch;
  /** Optional override for testing without mutating process.env. */
  env?: Record<string, string | undefined>;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
  backend: RateLimitBackend;
  /** True when the distributed store failed/timed out or is missing in production. */
  unavailable?: boolean;
  /** Safe error reason (never contains secrets or raw identifiers). */
  reason?: 'limit_exceeded' | 'store_timeout' | 'store_error' | 'invalid_config' | 'not_configured';
}

export const RATE_LIMIT_POLICIES = {
  authLogin: { name: 'auth:login', limit: 20, windowSeconds: 300 },
  authRegister: { name: 'auth:register', limit: 10, windowSeconds: 300 },
  pinRoster: { name: 'auth:pin-roster', limit: 30, windowSeconds: 300 },
  pinLogin: { name: 'auth:pin-login', limit: 15, windowSeconds: 300 },
  qrJoin: { name: 'table:qr-join', limit: 60, windowSeconds: 300 },
  customerRequest: { name: 'customer:request', limit: 12, windowSeconds: 300 },
  placeOrder: { name: 'orders:place', limit: 20, windowSeconds: 300 },
  paymentCreateOrder: { name: 'payments:create-order', limit: 20, windowSeconds: 300 },
  paymentVerify: { name: 'payments:verify', limit: 30, windowSeconds: 300 },
  paymentWebhook: { name: 'payments:webhook', limit: 120, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitPolicy>;

interface BucketEntry {
  count: number;
  resetAtMs: number;
}

const MAX_BUCKETS = 5000;
const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_RETRY_AFTER_ON_OUTAGE_SECONDS = 5;

const memoryStore = new Map<string, BucketEntry>();
let warnedInMemoryFallback = false;

/** Clears the local dev-only in-memory store (intended for tests). */
export function resetRateLimitMemoryStore(): void {
  memoryStore.clear();
  warnedInMemoryFallback = false;
}

function hashIdentifier(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}

/** Builds a scoped Redis key without storing raw IPs, emails, or session IDs. */
export function buildRateLimitKey(rawKey: string, policy?: string): string {
  const rawScope = policy ?? (rawKey.includes(':') ? rawKey.split(':')[0] : 'default');
  const scope = rawScope.toLowerCase().replace(/[^a-z0-9:_-]/g, '_').slice(0, 40) || 'default';
  return `rl:v1:${scope}:${hashIdentifier(rawKey)}`;
}

function parseTimeoutMs(override: number | undefined, env: Record<string, string | undefined>): number {
  const candidate = override ?? (env.RATE_LIMIT_TIMEOUT_MS ? Number(env.RATE_LIMIT_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS);
  if (!Number.isFinite(candidate) || candidate <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.floor(candidate), 50), 15_000);
}

function pruneMemoryStore(now: number): void {
  if (memoryStore.size <= MAX_BUCKETS) return;
  for (const [k, entry] of memoryStore.entries()) {
    if (entry.resetAtMs <= now) {
      memoryStore.delete(k);
    }
    if (memoryStore.size <= MAX_BUCKETS * 0.8) break;
  }
  if (memoryStore.size > MAX_BUCKETS) {
    const oldestKey = memoryStore.keys().next().value;
    if (oldestKey !== undefined) memoryStore.delete(oldestKey);
  }
}

function failClosedResult(
  limit: number,
  now: number,
  reason: 'store_timeout' | 'store_error' | 'invalid_config' | 'not_configured'
): RateLimitResult {
  return {
    allowed: false,
    limit,
    remaining: 0,
    resetAtMs: now + DEFAULT_RETRY_AFTER_ON_OUTAGE_SECONDS * 1000,
    retryAfterSeconds: DEFAULT_RETRY_AFTER_ON_OUTAGE_SECONDS,
    backend: 'unavailable',
    unavailable: true,
    reason,
  };
}

function checkMemoryDev(
  redisKey: string,
  limit: number,
  windowSeconds: number,
  now: number
): RateLimitResult {
  pruneMemoryStore(now);
  const windowMs = windowSeconds * 1000;
  const existing = memoryStore.get(redisKey);

  if (!existing || existing.resetAtMs <= now) {
    const resetAtMs = now + windowMs;
    memoryStore.set(redisKey, { count: 1, resetAtMs });
    return {
      allowed: 1 <= limit,
      limit,
      remaining: Math.max(0, limit - 1),
      resetAtMs,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - now) / 1000)),
      backend: 'memory-dev',
      reason: 1 <= limit ? undefined : 'limit_exceeded',
    };
  }

  existing.count += 1;
  const allowed = existing.count <= limit;
  return {
    allowed,
    limit,
    remaining: Math.max(0, limit - existing.count),
    resetAtMs: existing.resetAtMs,
    retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000)),
    backend: 'memory-dev',
    reason: allowed ? undefined : 'limit_exceeded',
  };
}

async function checkUpstashAtomic(
  url: string,
  token: string,
  redisKey: string,
  limit: number,
  windowSeconds: number,
  timeoutMs: number,
  now: number,
  fetchFn: typeof fetch
): Promise<RateLimitResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const cleanUrl = url.replace(/\/+$/, '');

  try {
    const res = await fetchFn(`${cleanUrl}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      // Atomic per-key increment + fixed-window expiry set only on first hit + TTL read
      body: JSON.stringify([
        ['INCR', redisKey],
        ['EXPIRE', redisKey, windowSeconds, 'NX'],
        ['TTL', redisKey],
      ]),
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!res.ok) {
      return failClosedResult(limit, now, 'store_error');
    }

    const payload = (await res.json()) as unknown;
    if (!Array.isArray(payload) || payload.length < 3) {
      return failClosedResult(limit, now, 'store_error');
    }

    const countEntry = payload[0] as { result?: unknown; error?: unknown } | undefined;
    const expireEntry = payload[1] as { result?: unknown; error?: unknown } | undefined;
    const ttlEntry = payload[2] as { result?: unknown; error?: unknown } | undefined;
    if (countEntry?.error || expireEntry?.error || ttlEntry?.error) {
      return failClosedResult(limit, now, 'store_error');
    }

    const count = Number(countEntry?.result);
    if (!Number.isFinite(count) || count < 1) {
      return failClosedResult(limit, now, 'store_error');
    }

    const rawTtl = Number(ttlEntry?.result);
    if (!Number.isFinite(rawTtl) || rawTtl < 0) {
      return failClosedResult(limit, now, 'store_error');
    }
    const ttlSeconds = rawTtl === 0 ? 1 : Math.ceil(rawTtl);
    const allowed = count <= limit;

    return {
      allowed,
      limit,
      remaining: Math.max(0, limit - count),
      resetAtMs: now + ttlSeconds * 1000,
      retryAfterSeconds: ttlSeconds,
      backend: 'upstash',
      reason: allowed ? undefined : 'limit_exceeded',
    };
  } catch (err) {
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
    return failClosedResult(limit, now, isAbort ? 'store_timeout' : 'store_error');
  } finally {
    clearTimeout(timer);
  }
}

export async function checkRateLimit(
  key: string,
  options: RateLimitOptions
): Promise<RateLimitResult> {
  const now = options.nowMs ?? Date.now();
  const env = options.env ?? process.env;
  const { limit, windowSeconds } = options;

  if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowSeconds) || windowSeconds < 1) {
    return failClosedResult(Math.max(0, Math.floor(Number(limit) || 0)), now, 'invalid_config');
  }

  const redisKey = buildRateLimitKey(key, options.policy);
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();

  // Partial configuration is a misconfiguration — fail closed rather than silently bypassing.
  if (Boolean(url) !== Boolean(token)) {
    return failClosedResult(limit, now, 'invalid_config');
  }

  if (url && token) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
      const isProd = env.NODE_ENV === 'production';
      if (isProd ? parsedUrl.protocol !== 'https:' : parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        return failClosedResult(limit, now, 'invalid_config');
      }
    } catch {
      return failClosedResult(limit, now, 'invalid_config');
    }

    const timeoutMs = parseTimeoutMs(options.timeoutMs, env);
    const fetchFn = options.fetchFn ?? fetch;
    return checkUpstashAtomic(url, token, redisKey, limit, windowSeconds, timeoutMs, now, fetchFn);
  }

  // Upstash is not configured.
  const isProd = env.NODE_ENV === 'production';
  const allowInMemoryInProd = env.RATE_LIMIT_ALLOW_IN_MEMORY === 'true';

  if (isProd && !allowInMemoryInProd) {
    return failClosedResult(limit, now, 'not_configured');
  }

  if (isProd && allowInMemoryInProd && !warnedInMemoryFallback) {
    warnedInMemoryFallback = true;
    console.warn(
      '[DineOS RateLimit] WARNING: Running in-memory rate limiting in production (RATE_LIMIT_ALLOW_IN_MEMORY=true). Limits are NOT shared across instances.'
    );
  }

  return checkMemoryDev(redisKey, limit, windowSeconds, now);
}

/** Builds standardized HTTP rate-limit response headers. */
export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  return {
    'Retry-After': String(Math.max(1, result.retryAfterSeconds)),
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(Math.ceil(result.resetAtMs / 1000)),
    'X-RateLimit-Backend': result.backend,
  };
}

/** Returns 429 for limit exhaustion or 503 when the distributed store is unavailable. */
export function rateLimitResponse(
  result: RateLimitResult,
  limitMessage = 'Too many requests. Please wait and try again.'
): NextResponse {
  const status = result.unavailable ? 503 : 429;
  const error = result.unavailable
    ? 'Rate limiting service is temporarily unavailable. Please try again shortly.'
    : limitMessage;
  return NextResponse.json({ error }, { status, headers: rateLimitHeaders(result) });
}
