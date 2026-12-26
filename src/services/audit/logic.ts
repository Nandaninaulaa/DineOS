const STRING_KEYS = new Set([
  'role',
  'slug',
  'restaurantName',
  'tableNumber',
  'from',
  'to',
  'alertType',
  'status',
  'section',
  'department',
  'assignedSection',
  'fullName',
  'name',
  'unit',
  'invitationId',
  'tableId',
  'fromTableId',
  'toTableId',
  'toTableNumber',
  'orderId',
  'menuItemId',
  'nextStatus',
  'relatedEntityId',
]);

const NUMBER_KEYS = new Set([
  'capacity',
  'orderNumber',
  'amountPaise',
  'orderCount',
  'signedDelta',
  'balanceAfter',
  'ingredientCount',
  'attempts',
  'pricePaise',
  'displayOrder',
]);

const BOOLEAN_KEYS = new Set(['isAvailable', 'isActive']);

// Explicitly rejected even if a future allowlist edit makes a mistake.
const SENSITIVE_KEYS = new Set([
  'pin_hash',
  'pinHash',
  'invitation_token_hash',
  'token',
  'tokenHash',
  'password',
  'secret',
  'razorpayKeySecretEncrypted',
  'email',
  'phone',
  'deviceId',
  'ipAddress',
  'ip_address',
  'notes',
  'reason',
]);

const MAX_STRING_LENGTH = 120;
const MAX_PERMISSION_LENGTH = 64;
const MAX_PERMISSIONS = 32;

export interface AuditLogDateRange {
  fromIso?: string;
  toExclusiveIso?: string;
}

export interface AuditLogRange {
  offset: number;
  from: number;
  to: number;
}

export interface AuditLogActorOption {
  userId: string;
  name: string;
}

export interface AuditLogFilterOptions {
  actions: string[];
  actors: AuditLogActorOption[];
}

export interface StaffAuditLogItem {
  id: string;
  createdAt: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
}

/**
 * Strict allowlist for operational audit metadata. Unknown keys, nested
 * objects, overlong strings, free-text fields and sensitive/PII keys are
 * dropped so the viewer can never echo secrets, contact details or notes.
 */
export function sanitizeAuditLogMetadata(metadata: unknown): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {};
  }

  const safe: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(metadata as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.has(key)) continue;

    if (key === 'permissions') {
      if (!Array.isArray(value) || value.length > MAX_PERMISSIONS) continue;
      const valid = value.every(
        (item) =>
          typeof item === 'string' &&
          item.trim().length > 0 &&
          item.trim().length <= MAX_PERMISSION_LENGTH
      );
      if (!valid) continue;
      safe[key] = value.map((item) => (item as string).trim());
      continue;
    }

    if (STRING_KEYS.has(key)) {
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > MAX_STRING_LENGTH) continue;
      safe[key] = trimmed;
      continue;
    }

    if (NUMBER_KEYS.has(key)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      safe[key] = value;
      continue;
    }

    if (BOOLEAN_KEYS.has(key)) {
      if (typeof value !== 'boolean') continue;
      safe[key] = value;
    }
  }

  return safe;
}

export function auditLogDateRange(query: { from?: string; to?: string }): AuditLogDateRange {
  const range: AuditLogDateRange = {};
  if (query.from) {
    range.fromIso = `${query.from}T00:00:00.000Z`;
  }
  if (query.to) {
    const [year, month, day] = query.to.split('-').map(Number);
    range.toExclusiveIso = new Date(Date.UTC(year, month - 1, day + 1)).toISOString();
  }
  return range;
}

export function auditLogRange(page: number, pageSize: number): AuditLogRange {
  const offset = (page - 1) * pageSize;
  return { offset, from: offset, to: offset + pageSize - 1 };
}

export function auditLogTotalPages(total: number, pageSize: number): number {
  if (total <= 0) return 1;
  return Math.ceil(total / pageSize);
}

export function resolveAuditActorName(
  profileName?: string | null,
  userId?: string | null,
  memberId?: string | null
): string {
  const clean = typeof profileName === 'string' ? profileName.trim().slice(0, MAX_STRING_LENGTH) : '';
  if (clean) return clean;
  if (userId) return 'Former staff';
  if (memberId) return 'Staff member';
  return 'System';
}
