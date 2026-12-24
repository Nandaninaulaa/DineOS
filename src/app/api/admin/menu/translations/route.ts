import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { menuTranslationUpdateSchema } from '@/lib/validations/schemas';

/** Dedicated translation mutation; never changes prices, names or kitchen snapshots. */
export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.MENU_MANAGE);
    const body = menuTranslationUpdateSchema.safeParse(await request.json());
    if (!body.success) {
      throw new DomainError(body.error.issues[0]?.message || 'Invalid translations', 400);
    }
    const table = {
      category: 'menu_categories',
      item: 'menu_items',
      customization: 'menu_item_customizations',
    } as const;
    const { id, kind, translations } = body.data;
    const db = requireSupabaseDb();
    const row = unwrapMaybe(
      await db.from(table[kind])
        .update({ translations })
        .eq('id', id)
        .eq('restaurant_id', actor.restaurantId)
        .select('id')
        .maybeSingle<{ id: string }>(),
      'updateMenuTranslations'
    );
    if (!row) throw new DomainError('Menu record not found in this restaurant', 404);
    return NextResponse.json({ ok: true, id });
  } catch (error) {
    return jsonError(error);
  }
}
