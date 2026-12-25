import 'server-only';
import { requireSupabaseDb, throwSupabaseError, unwrapList } from '@/lib/db';
import type { StaffAuditLogQuery } from '@/lib/validations/schemas';
import type {
  DbProfileRow,
  DbRestaurantMemberRow,
  DbStaffAuditLogRow,
} from '@/types/database';
import {
  auditLogDateRange,
  auditLogRange,
  resolveAuditActorName,
  sanitizeAuditLogMetadata,
  type AuditLogFilterOptions,
  type StaffAuditLogItem,
} from './logic';

type SupabaseDb = ReturnType<typeof requireSupabaseDb>;

// Explicit safe columns: ip_address is never selected or returned.
const AUDIT_LOG_LIST_COLUMNS =
  'id, restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, created_at';

type ProfileNameRow = Pick<DbProfileRow, 'id' | 'full_name'>;
type MemberUserRow = Pick<DbRestaurantMemberRow, 'user_id'>;

async function loadProfileNames(
  db: SupabaseDb,
  userIds: string[]
): Promise<Map<string, string | null>> {
  if (userIds.length === 0) return new Map();
  const rows = unwrapList(
    await db
      .from('profiles')
      .select('id, full_name')
      .in('id', userIds)
      .returns<ProfileNameRow[]>(),
    'listRestaurantAuditLogsProfiles'
  );
  return new Map(rows.map((row) => [row.id, row.full_name]));
}

async function loadAuditFilterOptions(
  db: SupabaseDb,
  restaurantId: string
): Promise<AuditLogFilterOptions> {
  const [actionRows, memberRows] = await Promise.all([
    (async () =>
      unwrapList(
        await db
          .from('staff_audit_logs')
          .select('action')
          .eq('restaurant_id', restaurantId)
          .order('action', { ascending: true })
          .returns<Array<Pick<DbStaffAuditLogRow, 'action'>>>(),
        'listRestaurantAuditLogsActions'
      ))(),
    (async () =>
      unwrapList(
        await db
          .from('restaurant_members')
          .select('user_id')
          .eq('restaurant_id', restaurantId)
          .returns<MemberUserRow[]>(),
        'listRestaurantAuditLogsMembers'
      ))(),
  ]);

  const actions = Array.from(
    new Set(actionRows.map((row) => row.action).filter((action): action is string => Boolean(action)))
  ).sort();

  const userIds = Array.from(
    new Set(memberRows.map((row) => row.user_id).filter((id): id is string => Boolean(id)))
  );
  const profileNames = await loadProfileNames(db, userIds);
  const actors = userIds
    .map((userId) => ({
      userId,
      name: resolveAuditActorName(profileNames.get(userId), userId, null),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));

  return { actions, actors };
}

export async function listRestaurantAuditLogs(
  restaurantId: string,
  query: StaffAuditLogQuery
): Promise<{
  logs: StaffAuditLogItem[];
  total: number;
  page: number;
  pageSize: number;
  filterOptions: AuditLogFilterOptions;
}> {
  const db = requireSupabaseDb();
  const { fromIso, toExclusiveIso } = auditLogDateRange(query);
  const { from, to } = auditLogRange(query.page, query.pageSize);

  let listQuery = db
    .from('staff_audit_logs')
    .select(AUDIT_LOG_LIST_COLUMNS, { count: 'exact' })
    .eq('restaurant_id', restaurantId);
  if (query.action) listQuery = listQuery.eq('action', query.action);
  if (query.actorUserId) listQuery = listQuery.eq('actor_user_id', query.actorUserId);
  if (fromIso) listQuery = listQuery.gte('created_at', fromIso);
  if (toExclusiveIso) listQuery = listQuery.lt('created_at', toExclusiveIso);

  const listResult = await listQuery
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to)
    .returns<DbStaffAuditLogRow[]>();

  if (listResult.error) {
    if ((listResult.error as { code?: string }).code === 'PGRST103') {
      let countQuery = db
        .from('staff_audit_logs')
        .select('id', { count: 'exact', head: true })
        .eq('restaurant_id', restaurantId);
      if (query.action) countQuery = countQuery.eq('action', query.action);
      if (query.actorUserId) countQuery = countQuery.eq('actor_user_id', query.actorUserId);
      if (fromIso) countQuery = countQuery.gte('created_at', fromIso);
      if (toExclusiveIso) countQuery = countQuery.lt('created_at', toExclusiveIso);

      const countResult = await countQuery;
      if (countResult.error) throwSupabaseError(countResult.error, 'listRestaurantAuditLogs');

      return {
        logs: [],
        total: countResult.count ?? 0,
        page: query.page,
        pageSize: query.pageSize,
        filterOptions: await loadAuditFilterOptions(db, restaurantId),
      };
    }
    throwSupabaseError(listResult.error, 'listRestaurantAuditLogs');
  }

  const rows = listResult.data ?? [];
  const total = listResult.count ?? rows.length;

  const [profileNames, filterOptions] = await Promise.all([
    loadProfileNames(
      db,
      Array.from(
        new Set(
          rows
            .map((row) => row.actor_user_id)
            .filter((id): id is string => Boolean(id))
        )
      )
    ),
    loadAuditFilterOptions(db, restaurantId),
  ]);

  const logs: StaffAuditLogItem[] = rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    actorName: resolveAuditActorName(
      row.actor_user_id ? profileNames.get(row.actor_user_id) : null,
      row.actor_user_id,
      row.actor_member_id
    ),
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    metadata: sanitizeAuditLogMetadata(row.metadata),
  }));

  return {
    logs,
    total,
    page: query.page,
    pageSize: query.pageSize,
    filterOptions,
  };
}
