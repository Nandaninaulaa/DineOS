import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const db = new PGlite();
const restaurantA = randomUUID(), restaurantB = randomUUID();
const customerA = randomUUID(), customerB = randomUUID();
const itemA = randomUUID(), itemB = randomUUID(), unavailableItem = randomUUID(), archivedItem = randomUUID();

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE SQL AS
      $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.restaurants (id UUID PRIMARY KEY);
    CREATE TABLE public.profiles (id UUID PRIMARY KEY);
    CREATE TABLE public.menu_items (
      id UUID PRIMARY KEY,
      restaurant_id UUID NOT NULL REFERENCES public.restaurants(id),
      is_archived BOOLEAN NOT NULL DEFAULT false,
      is_available BOOLEAN NOT NULL DEFAULT true
    );
  `);
  await db.query('INSERT INTO restaurants (id) VALUES ($1), ($2)', [restaurantA, restaurantB]);
  await db.query('INSERT INTO profiles (id) VALUES ($1), ($2)', [customerA, customerB]);
  await db.query(`INSERT INTO menu_items (id, restaurant_id, is_available, is_archived)
    VALUES ($1, $2, true, false), ($3, $4, true, false),
      ($5, $2, false, false), ($6, $2, false, true)`,
    [itemA, restaurantA, itemB, restaurantB, unavailableItem, archivedItem]);
  await db.exec(readFileSync('supabase/migrations/00020_customer_menu_favourites.sql', 'utf8'));
  await db.exec('GRANT USAGE ON SCHEMA public, auth TO authenticated');
}, 30_000);

afterAll(() => db.close());

const favour = (tenant: string, customer: string, item: string) =>
  db.query('INSERT INTO customer_menu_favourites (restaurant_id, customer_id, menu_item_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [tenant, customer, item]);

describe('favourites SQL tenancy and ownership', () => {
  it('deduplicates repeated saves within each customer and restaurant', async () => {
    await favour(restaurantA, customerA, itemA);
    await favour(restaurantA, customerA, itemA);
    const res = await db.query('SELECT count(*)::integer AS count FROM customer_menu_favourites WHERE menu_item_id=$1', [itemA]);
    expect(res.rows[0]).toEqual({ count: 1 });
  });

  it('rejects cross-restaurant item references', async () => {
    await expect(favour(restaurantB, customerA, itemA)).rejects.toThrow(/foreign key/i);
  });

  it('is usable only by its owner under RLS, with no guest identity', async () => {
    await db.exec(`SET test.uid = '${customerA}'; SET ROLE authenticated;`);
    try {
      const mine = await db.query('SELECT menu_item_id FROM customer_menu_favourites');
      expect(mine.rows).toEqual([{ menu_item_id: itemA }]);
      await expect(favour(restaurantA, customerB, itemA)).rejects.toThrow(/row-level security/i);
      await db.exec(`SET test.uid = '${customerB}'`);
      expect((await db.query('SELECT * FROM customer_menu_favourites')).rows).toEqual([]);
      const deniedDelete = await db.query('DELETE FROM customer_menu_favourites WHERE menu_item_id=$1 RETURNING menu_item_id', [itemA]);
      expect(deniedDelete.rows).toEqual([]);
      await db.exec(`SET test.uid = ''`);
      expect((await db.query('SELECT * FROM customer_menu_favourites')).rows).toEqual([]);
    } finally {
      await db.exec('RESET ROLE');
    }
    expect((await db.query('SELECT * FROM customer_menu_favourites WHERE menu_item_id=$1', [itemA])).rows).toHaveLength(1);
  });

  it('retains favourites when a dish is unavailable or archived', async () => {
    await favour(restaurantA, customerA, unavailableItem);
    await favour(restaurantA, customerA, archivedItem);
    expect((await db.query('SELECT menu_item_id FROM customer_menu_favourites WHERE menu_item_id IN ($1,$2)',
      [unavailableItem, archivedItem])).rows).toHaveLength(2);
    await db.query('UPDATE menu_items SET is_archived=true WHERE id=$1', [unavailableItem]);
    expect((await db.query('SELECT * FROM customer_menu_favourites WHERE menu_item_id=$1', [unavailableItem])).rows).toHaveLength(1);
  });

  it('removes favourites automatically when the menu item is deleted', async () => {
    await db.query('DELETE FROM menu_items WHERE id=$1', [archivedItem]);
    expect((await db.query('SELECT * FROM customer_menu_favourites WHERE menu_item_id=$1', [archivedItem])).rows).toHaveLength(0);
  });
});
