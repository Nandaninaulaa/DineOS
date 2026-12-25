/**
 * Fail-closed guard for the live PIN RPC concurrency suite.
 *
 * The suite may reset `public` and `auth` because the DineOS migrations and
 * RPCs are schema-qualified to those names. That reset is only safe on an
 * explicitly dedicated disposable database. This module never reads
 * `DATABASE_URL`.
 */

export const PIN_TEST_DATABASE_NAME = 'dineos_pin_test';
export const PIN_TEST_MARKER_SCHEMA = 'pin_test_guard';
export const PIN_TEST_MARKER_TOKEN = 'dineos-pin-rpc-concurrency-disposable';

const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'postgres']);

const BLOCKED_HOST_PATTERNS = [
  /(^|\.)supabase\.co$/i,
  /(^|\.)supabase\.com$/i,
  /(^|\.)neon\.tech$/i,
  /(^|\.)amazonaws\.com$/i,
  /(^|\.)azure\.com$/i,
  /(^|\.)railway\.app$/i,
  /(^|\.)render\.com$/i,
  /(^|\.)elephantsql\.com$/i,
  /(^|\.)cockroachlabs\.cloud$/i,
  /(^|\.)planetscale\.com$/i,
];

export type PinTestDatabaseTarget = {
  connectionString: string;
  databaseName: string;
  hostname: string;
};

export class PinTestDatabaseGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PinTestDatabaseGuardError';
  }
}

function fail(message: string): never {
  throw new PinTestDatabaseGuardError(message);
}

export function readPinTestDatabaseUrl(
  env: Record<string, string | undefined> = process.env
): string | undefined {
  const value = env.PIN_TEST_DATABASE_URL?.trim();
  return value ? value : undefined;
}

export function parsePinTestDatabaseUrl(raw: string): PinTestDatabaseTarget {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    fail(
      'PIN_TEST_DATABASE_URL is not a valid URL. Use postgres://…/dineos_pin_test on a local or CI Postgres instance.'
    );
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    fail(
      `PIN_TEST_DATABASE_URL must use the postgres: or postgresql: protocol, got ${parsed.protocol}`
    );
  }

  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, '')).split('/')[0] ?? '';
  if (!databaseName) {
    fail('PIN_TEST_DATABASE_URL must include a database name.');
  }

  return {
    connectionString: raw,
    databaseName,
    hostname: parsed.hostname,
  };
}

function assertDisposableHost(hostname: string) {
  if (!hostname) {
    fail('PIN_TEST_DATABASE_URL must include a hostname.');
  }

  if (BLOCKED_HOST_PATTERNS.some((pattern) => pattern.test(hostname))) {
    fail(
      `Refusing to run PIN concurrency tests against hosted database ${hostname}. ` +
        'Use a local or CI Postgres database named dineos_pin_test.'
    );
  }

  if (!ALLOWED_HOSTS.has(hostname)) {
    fail(
      `Refusing to run PIN concurrency tests against host ${hostname}. ` +
        'Allowed hosts are localhost, 127.0.0.1, ::1, and the CI service host "postgres".'
    );
  }
}

function assertDisposableDatabaseName(databaseName: string) {
  if (databaseName !== PIN_TEST_DATABASE_NAME) {
    fail(
      `Refusing to reset database "${databaseName}". ` +
        `PIN_TEST_DATABASE_URL must point at the dedicated disposable database "${PIN_TEST_DATABASE_NAME}".`
    );
  }
}

export function assertDisposablePinTestDatabaseUrl(raw: string): PinTestDatabaseTarget {
  const target = parsePinTestDatabaseUrl(raw);
  assertDisposableHost(target.hostname);
  assertDisposableDatabaseName(target.databaseName);
  return target;
}

export function assertPinTestResetAllowed(env: Record<string, string | undefined> = process.env) {
  if (env.PIN_TEST_DATABASE_ALLOW_RESET !== 'true') {
    fail(
      'Refusing to reset the PIN test database because PIN_TEST_DATABASE_ALLOW_RESET is not "true". ' +
        'Set PIN_TEST_DATABASE_ALLOW_RESET=true only for the dedicated dineos_pin_test database.'
    );
  }
}

export function assertConnectedDatabaseName(actualName: string, expectedName = PIN_TEST_DATABASE_NAME) {
  if (actualName !== expectedName) {
    fail(
      `Connected database is "${actualName}", expected disposable database "${expectedName}". ` +
        'Aborting before any schema reset.'
    );
  }
}

type Queryable = {
  query: (
    sql: string,
    params?: unknown[]
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
};

export async function assertSafeToResetPinTestDatabase(db: Queryable) {
  const current = await db.query('SELECT current_database() AS name');
  assertConnectedDatabaseName(String(current.rows[0]?.name ?? ''));

  const markerTable = await db.query(
    `SELECT 1
     FROM information_schema.tables
     WHERE table_schema = $1 AND table_name = 'marker'`,
    [PIN_TEST_MARKER_SCHEMA]
  );

  if (markerTable.rows.length > 0) {
    const marker = await db.query(
      `SELECT token FROM ${PIN_TEST_MARKER_SCHEMA}.marker LIMIT 1`
    );
    if (marker.rows[0]?.token !== PIN_TEST_MARKER_TOKEN) {
      fail(
        'PIN test database marker is missing or invalid. Refusing to drop public/auth schemas.'
      );
    }
    return;
  }

  const existing = await db.query(
    `SELECT COUNT(*)::int AS count
     FROM information_schema.tables
     WHERE table_schema IN ('public', 'auth')
       AND table_type = 'BASE TABLE'`
  );
  const tableCount = Number(existing.rows[0]?.count ?? 0);
  if (tableCount > 0) {
    fail(
      `Database ${PIN_TEST_DATABASE_NAME} already contains ${tableCount} public/auth table(s) ` +
        'and no disposable marker. Refusing to drop schemas on a database that may not be empty.'
    );
  }
}

export async function writePinTestDisposableMarker(db: Queryable) {
  await db.query(`CREATE SCHEMA IF NOT EXISTS ${PIN_TEST_MARKER_SCHEMA}`);
  await db.query(
    `CREATE TABLE IF NOT EXISTS ${PIN_TEST_MARKER_SCHEMA}.marker (
       token TEXT PRIMARY KEY
     )`
  );
  await db.query(
    `INSERT INTO ${PIN_TEST_MARKER_SCHEMA}.marker (token)
     VALUES ($1)
     ON CONFLICT (token) DO NOTHING`,
    [PIN_TEST_MARKER_TOKEN]
  );
}
