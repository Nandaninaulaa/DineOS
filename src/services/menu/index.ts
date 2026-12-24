import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { mapCategory, mapCustomization, mapMenuItem } from '@/lib/supabase/mappers';
import { getMenuAvailability } from '@/services/menu/availability';
import {
  menuCategorySchema,
  menuItemSchema,
  reorderCategoriesSchema,
} from '@/lib/validations/schemas';
import type {
  DbMenuCategoryRow,
  DbMenuItemCustomizationRow,
  DbMenuItemRow,
  MenuItemCustomizationModel,
} from '@/types/database';

export async function getCustomerMenuCatalog(restaurantId: string) {
  const db = requireSupabaseDb();

  const [categoryRows, itemRows] = await Promise.all([
    unwrapList(
      await db
        .from('menu_categories')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('is_active', true)
        .is('archived_at', null)
        .order('display_order', { ascending: true })
        .order('name', { ascending: true })
        .returns<DbMenuCategoryRow[]>(),
      'getCustomerMenuCategories'
    ),
    unwrapList(
      await db
        .from('menu_items')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('is_archived', false)
        .order('name', { ascending: true })
        .returns<DbMenuItemRow[]>(),
      'getCustomerMenuItems'
    ),
  ]);

  const itemIds = itemRows.map((i) => i.id);
  const custRows =
    itemIds.length > 0
      ? unwrapList(
          await db
            .from('menu_item_customizations')
            .select('*')
            .eq('restaurant_id', restaurantId)
            .in('menu_item_id', itemIds)
            .order('display_order', { ascending: true })
            .order('name', { ascending: true })
            .returns<DbMenuItemCustomizationRow[]>(),
          'getCustomerMenuCustomizations'
        )
      : [];

  const restaurantRow = unwrapMaybe(
    await db.from('restaurants').select('timezone').eq('id', restaurantId)
      .maybeSingle<{ timezone: string }>(),
    'customerMenuTimezone'
  );
  const restaurantTimezone = restaurantRow?.timezone ?? 'UTC';
  const evaluatedAt = new Date();

  const custByItem = new Map<string, MenuItemCustomizationModel[]>();
  for (const row of custRows) {
    const mapped = mapCustomization(row);
    const arr = custByItem.get(mapped.menuItemId) ?? [];
    arr.push(mapped);
    custByItem.set(mapped.menuItemId, arr);
  }

  return {
    categories: categoryRows.map(mapCategory),
    items: itemRows.map((row) => {
      const item = mapMenuItem(row);
      const availability = getMenuAvailability({
        isArchived: item.isArchived,
        isAvailable: item.isAvailable,
        schedule: item.availabilityWindows,
        timeZone: restaurantTimezone,
        now: evaluatedAt,
      });
      return {
        ...item,
        isAvailable: availability.available,
        availabilityReason: availability.reason,
        customizations: custByItem.get(item.id) ?? [],
      };
    }),
  };
}

export async function listAdminMenuAndCategories(restaurantId: string) {
  const db = requireSupabaseDb();

  const [categoryRows, itemRows] = await Promise.all([
    unwrapList(
      await db
        .from('menu_categories')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .is('archived_at', null)
        .order('display_order', { ascending: true })
        .order('name', { ascending: true })
        .returns<DbMenuCategoryRow[]>(),
      'listAdminCategories'
    ),
    unwrapList(
      await db
        .from('menu_items')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('is_archived', false)
        .order('name', { ascending: true })
        .returns<DbMenuItemRow[]>(),
      'listAdminMenuItems'
    ),
  ]);

  const itemIds = itemRows.map((i) => i.id);
  const custRows =
    itemIds.length > 0
      ? unwrapList(
          await db
            .from('menu_item_customizations')
            .select('*')
            .eq('restaurant_id', restaurantId)
            .in('menu_item_id', itemIds)
            .order('display_order', { ascending: true })
            .order('name', { ascending: true })
            .returns<DbMenuItemCustomizationRow[]>(),
          'listAdminMenuCustomizations'
        )
      : [];

  const custByItem = new Map<string, MenuItemCustomizationModel[]>();
  for (const row of custRows) {
    const mapped = mapCustomization(row);
    const arr = custByItem.get(mapped.menuItemId) ?? [];
    arr.push(mapped);
    custByItem.set(mapped.menuItemId, arr);
  }

  return {
    categories: categoryRows.map(mapCategory),
    items: itemRows.map((row) => {
      const item = mapMenuItem(row);
      return {
        ...item,
        customizations: custByItem.get(item.id) ?? [],
      };
    }),
  };
}

export async function createMenuCategory(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = menuCategorySchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid category data', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const createdRow = unwrapData<DbMenuCategoryRow>(
    await db
      .from('menu_categories')
      .insert({
        restaurant_id: actor.restaurantId,
        name: input.name,
        description: input.description || null,
        display_order: input.displayOrder,
        is_active: input.isActive,
      })
      .select('*')
      .single<DbMenuCategoryRow>(),
    'createMenuCategory'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'MENU_CATEGORY_CREATED',
      entity_type: 'menu_category',
      entity_id: createdRow.id,
      metadata: { name: createdRow.name },
      ip_address: ipAddress ?? null,
    }),
    'createMenuCategoryAudit'
  );

  return mapCategory(createdRow);
}

export async function updateMenuCategory(
  actor: ActiveMembershipContext,
  categoryId: string,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = menuCategorySchema.partial().safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid category update', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('menu_categories')
      .select('*')
      .eq('id', categoryId)
      .eq('restaurant_id', actor.restaurantId)
      .is('archived_at', null)
      .maybeSingle<DbMenuCategoryRow>(),
    'findCategoryForUpdate'
  );

  if (!existing) {
    throw new DomainError('Category not found.', 404);
  }

  const updatedRow = unwrapData<DbMenuCategoryRow>(
    await db
      .from('menu_categories')
      .update({
        name: input.name ?? existing.name,
        description:
          input.description !== undefined ? input.description || null : existing.description,
        display_order: input.displayOrder ?? existing.display_order,
        is_active: input.isActive ?? existing.is_active,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .select('*')
      .single<DbMenuCategoryRow>(),
    'updateMenuCategory'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'MENU_CATEGORY_UPDATED',
      entity_type: 'menu_category',
      entity_id: existing.id,
      metadata: input as Record<string, unknown>,
      ip_address: ipAddress ?? null,
    }),
    'updateMenuCategoryAudit'
  );

  return mapCategory(updatedRow);
}

export async function reorderMenuCategories(
  actor: ActiveMembershipContext,
  rawInput: unknown
) {
  const parsed = reorderCategoriesSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid category order', 400);
  }
  const db = requireSupabaseDb();

  unwrapVoid(
    await db.rpc('rpc_reorder_menu_categories', {
      p_restaurant_id: actor.restaurantId,
      p_ordered_ids: parsed.data.orderedIds,
    }),
    'rpc_reorder_menu_categories'
  );
}

export async function archiveMenuCategory(
  actor: ActiveMembershipContext,
  categoryId: string,
  ipAddress?: string | null
) {
  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('menu_categories')
      .select('*')
      .eq('id', categoryId)
      .eq('restaurant_id', actor.restaurantId)
      .is('archived_at', null)
      .maybeSingle<DbMenuCategoryRow>(),
    'findCategoryToArchive'
  );

  if (!existing) {
    throw new DomainError('Category not found.', 404);
  }

  const activeItems = unwrapList(
    await db
      .from('menu_items')
      .select('id')
      .eq('category_id', existing.id)
      .eq('restaurant_id', actor.restaurantId)
      .eq('is_archived', false)
      .limit(1)
      .returns<Array<{ id: string }>>(),
    'checkCategoryActiveItems'
  );

  if (activeItems.length > 0) {
    throw new DomainError(
      'Move or archive all active dishes in this category before archiving it.',
      409
    );
  }

  const nowIso = new Date().toISOString();
  const archivedRow = unwrapData<DbMenuCategoryRow>(
    await db
      .from('menu_categories')
      .update({ is_active: false, archived_at: nowIso, updated_at: nowIso })
      .eq('id', existing.id)
      .select('*')
      .single<DbMenuCategoryRow>(),
    'archiveMenuCategory'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'MENU_CATEGORY_ARCHIVED',
      entity_type: 'menu_category',
      entity_id: existing.id,
      ip_address: ipAddress ?? null,
    }),
    'archiveMenuCategoryAudit'
  );

  return mapCategory(archivedRow);
}

export async function createMenuItem(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = menuItemSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid menu item data', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const rpcRes = unwrapData<{
    item: DbMenuItemRow;
    customizations: DbMenuItemCustomizationRow[];
  }>(
    await db.rpc('rpc_create_menu_item', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_category_id: input.categoryId,
      p_name: input.name,
      p_description: input.description || null,
      p_price_paise: input.pricePaise,
      p_image_url: input.imageUrl || null,
      p_dietary_type: input.dietaryType,
      p_prep_time_minutes: input.prepTimeMinutes,
      // Fail closed while the separate schedule write is pending. If it fails,
      // the new dish remains unavailable instead of becoming unrestricted.
      p_is_available: input.availabilityWindows !== undefined ? false : input.isAvailable,
      p_is_popular: input.isPopular,
      p_is_recommended: input.isRecommended,
      p_customizations: input.customizations ?? [],
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_create_menu_item'
  );

  if (input.availabilityWindows !== undefined) {
    unwrapData(
      await db.from('menu_items').update({
        availability_windows: input.availabilityWindows,
        is_available: input.isAvailable,
      })
        .eq('restaurant_id', actor.restaurantId).eq('id', rpcRes.item.id)
        .select('id').single(),
      'setCreatedMenuAvailability'
    );
  }

  return {
    ...mapMenuItem({
      ...rpcRes.item,
      is_available: input.isAvailable,
      availability_windows: input.availabilityWindows ?? null,
    }),
    customizations: (rpcRes.customizations ?? []).map(mapCustomization),
  };
}

export async function updateMenuItem(
  actor: ActiveMembershipContext,
  itemId: string,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = menuItemSchema.partial().safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid menu item update', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const rpcRes = unwrapData<{
    item: DbMenuItemRow;
    customizations: DbMenuItemCustomizationRow[];
  }>(
    await db.rpc('rpc_update_menu_item', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_item_id: itemId,
      p_category_id: input.categoryId ?? null,
      p_name: input.name ?? null,
      p_description: input.description !== undefined ? input.description || null : null,
      p_update_description: input.description !== undefined,
      p_price_paise: input.pricePaise ?? null,
      p_image_url: input.imageUrl !== undefined ? input.imageUrl || null : null,
      p_update_image_url: input.imageUrl !== undefined,
      p_dietary_type: input.dietaryType ?? null,
      p_prep_time_minutes: input.prepTimeMinutes ?? null,
      p_is_available: input.isAvailable ?? null,
      p_is_popular: input.isPopular ?? null,
      p_is_recommended: input.isRecommended ?? null,
      p_replace_customizations: input.customizations !== undefined,
      p_customizations: input.customizations ?? [],
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_update_menu_item'
  );

  let availabilityWindows = rpcRes.item.availability_windows ?? null;
  if (input.availabilityWindows !== undefined) {
    const updated = unwrapData<Pick<DbMenuItemRow, 'availability_windows'>>(
      await db.from('menu_items').update({ availability_windows: input.availabilityWindows })
        .eq('restaurant_id', actor.restaurantId).eq('id', itemId).eq('is_archived', false)
        .select('availability_windows').single<Pick<DbMenuItemRow, 'availability_windows'>>(),
      'updateMenuAvailability'
    );
    availabilityWindows = updated.availability_windows ?? null;
  }

  return {
    ...mapMenuItem({ ...rpcRes.item, availability_windows: availabilityWindows }),
    customizations: (rpcRes.customizations ?? []).map(mapCustomization),
  };
}

export async function archiveMenuItem(
  actor: ActiveMembershipContext,
  itemId: string,
  ipAddress?: string | null
) {
  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('menu_items')
      .select('*')
      .eq('id', itemId)
      .eq('restaurant_id', actor.restaurantId)
      .eq('is_archived', false)
      .maybeSingle<DbMenuItemRow>(),
    'findMenuItemToArchive'
  );

  if (!existing) {
    throw new DomainError('Menu item not found.', 404);
  }

  const archivedRow = unwrapData<DbMenuItemRow>(
    await db
      .from('menu_items')
      .update({ is_archived: true, is_available: false, updated_at: new Date().toISOString() })
      .eq('id', existing.id)
      .select('*')
      .single<DbMenuItemRow>(),
    'archiveMenuItem'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'MENU_ITEM_ARCHIVED',
      entity_type: 'menu_item',
      entity_id: existing.id,
      ip_address: ipAddress ?? null,
    }),
    'archiveMenuItemAudit'
  );

  return mapMenuItem(archivedRow);
}
