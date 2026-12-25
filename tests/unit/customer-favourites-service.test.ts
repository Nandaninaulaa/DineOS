import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError } from '@/lib/errors';

const fakes = vi.hoisted(() => ({ from: vi.fn(), item: { id: 'item-a' } as { id: string } | null }));
vi.mock('@/lib/db', async original => ({
  ...await original<typeof import('@/lib/db')>(),
  requireSupabaseDb: () => ({ from: fakes.from }),
}));

import { listCustomerFavourites, removeCustomerFavourite, saveCustomerFavourite } from '@/services/favourites';

let queries: Array<{ table: string; filters: Record<string, string>; action?: string; options?: unknown; payload?: unknown }>;
beforeEach(() => {
  queries = [];
  fakes.item = { id: 'item-a' };
  fakes.from.mockImplementation((table: string) => {
    const record = { table, filters: {} as Record<string, string>, action: undefined as string | undefined,
      options: undefined as unknown, payload: undefined as unknown };
    queries.push(record);
    const query = {
      select: () => query,
      eq: (field: string, value: string) => { record.filters[field] = value; return query; },
      order: () => query,
      returns: async () => ({ data: [{ menu_item_id: 'item-a' }], error: null }),
      maybeSingle: async () => ({ data: fakes.item, error: null }),
      upsert: async (payload: unknown, options: unknown) => { record.action = 'upsert'; record.payload = payload; record.options = options; return { error: null }; },
      delete: () => { record.action = 'delete'; return query; },
    };
    // Supabase's query builder is thenable when DELETE has finished.
    return { ...query, then: (done: (value: unknown) => unknown) => done({ error: null }) };
  });
});

describe('customer favourites service tenant predicates', () => {
  it('lists only the authenticated user's favourites in a restaurant', async () => {
    expect(await listCustomerFavourites('customer-a', 'restaurant-a')).toEqual(['item-a']);
    expect(queries[0].filters).toEqual({ restaurant_id: 'restaurant-a', customer_id: 'customer-a' });
  });
  it('rejects another tenant or archived item before writing', async () => {
    fakes.item = null;
    await expect(saveCustomerFavourite('customer-a','restaurant-b','item-a')).rejects.toBeInstanceOf(DomainError);
    expect(queries[0].filters).toEqual({ restaurant_id: 'restaurant-b', id: 'item-a', is_archived: false });
    expect(queries).toHaveLength(1);
  });
  it('idempotently saves temporarily unavailable items with a composite uniqueness scope', async () => {
    await saveCustomerFavourite('customer-a','restaurant-a','item-a');
    const write = queries.find(q => q.action === 'upsert')!;
    expect(write.payload).toEqual({ restaurant_id: 'restaurant-a', customer_id: 'customer-a', menu_item_id: 'item-a' });
    expect(write.options).toEqual({ onConflict: 'restaurant_id,customer_id,menu_item_id', ignoreDuplicates: true });
    expect(queries[0].filters.is_archived).toBe(false);
    expect(queries[0].filters).not.toHaveProperty('is_available');
  });
  it('removes only a matching customer, tenant and dish, even after archiving', async () => {
    await removeCustomerFavourite('customer-a','restaurant-a','item-a');
    expect(queries[0].action).toBe('delete');
    expect(queries[0].filters).toEqual({
      restaurant_id: 'restaurant-a', customer_id: 'customer-a', menu_item_id: 'item-a',
    });
  });
});
