import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('menu cost target migration 00021', () => {
  let db: PGlite;
  const migration = fs.readFileSync(path.resolve(import.meta.dirname, '../../supabase/migrations/00021_menu_cost_target.sql'), 'utf8');
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE TABLE public.restaurants (id integer PRIMARY KEY);
      INSERT INTO public.restaurants VALUES (1), (2);
      CREATE TABLE public.orders (id integer PRIMARY KEY, pricing_snapshot jsonb);
      INSERT INTO public.orders VALUES (1, '{"total":123}'::jsonb);`);
    await db.exec(migration);
  }, 30000);
  afterAll(async () => { await db?.close(); });
  it('defaults existing and newly inserted restaurants to 35 percent', async () => {
    await db.exec('INSERT INTO public.restaurants(id) VALUES (3)');
    const result = await db.query<{ target: string }>('SELECT ingredient_cost_target_percent::text AS target FROM public.restaurants ORDER BY id');
    expect(result.rows.map(row => row.target)).toEqual(['35.00','35.00','35.00']);
  });
  it('preserves independent targets and rejects invalid percentages', async () => {
    await db.exec('UPDATE public.restaurants SET ingredient_cost_target_percent=42.50 WHERE id=1');
    for (const invalid of ['-0.01','100.01','NULL','\'NaN\'']) {
      await expect(db.exec('UPDATE public.restaurants SET ingredient_cost_target_percent='+invalid+' WHERE id=1')).rejects.toThrow();
    }
    const result = await db.query<{ target: string }>('SELECT ingredient_cost_target_percent::text AS target FROM public.restaurants WHERE id IN (1,2) ORDER BY id');
    expect(result.rows.map(row => row.target)).toEqual(['42.50','35.00']);
  });
  it('does not rewrite historical order snapshots and can be reapplied', async () => {
    await db.exec(migration);
    const result = await db.query('SELECT pricing_snapshot FROM public.orders WHERE id=1');
    expect(result.rows).toEqual([{ pricing_snapshot: { total: 123 } }]);
  });
});
