import { describe, expect, it } from 'vitest';
import {
  PIN_TEST_DATABASE_NAME,
  PIN_TEST_MARKER_TOKEN,
  PinTestDatabaseGuardError,
  assertConnectedDatabaseName,
  assertDisposablePinTestDatabaseUrl,
  assertPinTestResetAllowed,
  assertSafeToResetPinTestDatabase,
  parsePinTestDatabaseUrl,
  readPinTestDatabaseUrl,
} from '../integration/pin-test-database-guard';

describe('PIN test database fail-closed guard', () => {
  it('treats a missing PIN_TEST_DATABASE_URL as unset and never falls back to DATABASE_URL', () => {
    expect(
      readPinTestDatabaseUrl({
        DATABASE_URL: 'postgres://dineos:dineos@127.0.0.1:5432/dineos_pin_test',
      })
    ).toBeUndefined();
    expect(readPinTestDatabaseUrl({})).toBeUndefined();
  });

  it('accepts a dedicated local disposable test database URL', () => {
    const target = assertDisposablePinTestDatabaseUrl(
      'postgres://dineos:dineos@127.0.0.1:5432/dineos_pin_test'
    );
    expect(target.databaseName).toBe(PIN_TEST_DATABASE_NAME);
    expect(target.hostname).toBe('127.0.0.1');

    expect(
      assertDisposablePinTestDatabaseUrl(
        'postgresql://dineos:dineos@localhost:5432/dineos_pin_test'
      ).hostname
    ).toBe('localhost');
    expect(
      assertDisposablePinTestDatabaseUrl(
        'postgres://dineos:dineos@postgres:5432/dineos_pin_test'
      ).hostname
    ).toBe('postgres');
  });

  it('rejects generic, production, and non-test database names', () => {
    for (const url of [
      'postgres://dineos:dineos@127.0.0.1:5432/postgres',
      'postgres://dineos:dineos@127.0.0.1:5432/dineos',
      'postgres://dineos:dineos@127.0.0.1:5432/dineos_test',
      'postgres://dineos:dineos@127.0.0.1:5432/production',
      'postgres://dineos:dineos@localhost:5432/app',
    ]) {
      expect(() => assertDisposablePinTestDatabaseUrl(url)).toThrow(PinTestDatabaseGuardError);
    }
  });

  it('rejects Supabase and other hosted database URLs even if the name looks disposable', () => {
    for (const url of [
      'postgres://postgres:secret@db.abcdefgh.supabase.co:5432/dineos_pin_test',
      'postgres://postgres:secret@aws-0-ap-south-1.pooler.supabase.com:6543/dineos_pin_test',
      'postgres://user:secret@ep-example.neon.tech:5432/dineos_pin_test',
      'postgres://user:secret@mydb.amazonaws.com:5432/dineos_pin_test',
    ]) {
      expect(() => assertDisposablePinTestDatabaseUrl(url)).toThrow(/hosted database|Allowed hosts/);
    }
  });

  it('rejects non-postgres URLs and current_database mismatches', () => {
    expect(() => parsePinTestDatabaseUrl('https://example.test/dineos_pin_test')).toThrow(
      PinTestDatabaseGuardError
    );
    expect(() => assertConnectedDatabaseName('postgres')).toThrow(/expected disposable database/);
    expect(() => assertConnectedDatabaseName('dineos')).toThrow(PinTestDatabaseGuardError);
    expect(() => assertConnectedDatabaseName(PIN_TEST_DATABASE_NAME)).not.toThrow();
  });

  it('requires an explicit reset opt-in', () => {
    expect(() => assertPinTestResetAllowed({})).toThrow(/PIN_TEST_DATABASE_ALLOW_RESET/);
    expect(() => assertPinTestResetAllowed({ PIN_TEST_DATABASE_ALLOW_RESET: 'false' })).toThrow(
      PinTestDatabaseGuardError
    );
    expect(() => assertPinTestResetAllowed({ PIN_TEST_DATABASE_ALLOW_RESET: 'true' })).not.toThrow();
  });

  it('refuses to reset a connected database that is not empty and has no disposable marker', async () => {
    const occupied = {
      query: async (sql: string) => {
        if (sql.includes('current_database()')) return { rows: [{ name: PIN_TEST_DATABASE_NAME }] };
        if (sql.includes('information_schema.tables') && sql.includes('marker')) return { rows: [] };
        if (sql.includes('COUNT(*)')) return { rows: [{ count: 4 }] };
        return { rows: [] };
      },
    };
    await expect(assertSafeToResetPinTestDatabase(occupied)).rejects.toThrow(/no disposable marker/);
  });

  it('allows reset of an empty dedicated database or one that already has the disposable marker', async () => {
    const empty = {
      query: async (sql: string) => {
        if (sql.includes('current_database()')) return { rows: [{ name: PIN_TEST_DATABASE_NAME }] };
        if (sql.includes('information_schema.tables') && sql.includes('marker')) return { rows: [] };
        if (sql.includes('COUNT(*)')) return { rows: [{ count: 0 }] };
        return { rows: [] };
      },
    };
    await expect(assertSafeToResetPinTestDatabase(empty)).resolves.toBeUndefined();

    const marked = {
      query: async (sql: string) => {
        if (sql.includes('current_database()')) return { rows: [{ name: PIN_TEST_DATABASE_NAME }] };
        if (sql.includes('information_schema.tables') && sql.includes('marker')) {
          return { rows: [{ '?column?': 1 }] };
        }
        if (sql.includes('pin_test_guard.marker')) return { rows: [{ token: PIN_TEST_MARKER_TOKEN }] };
        return { rows: [] };
      },
    };
    await expect(assertSafeToResetPinTestDatabase(marked)).resolves.toBeUndefined();
  });
});
