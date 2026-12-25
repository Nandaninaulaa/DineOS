export type MemberRole = 'OWNER' | 'MANAGER' | 'WAITER' | 'KITCHEN' | 'CUSTOMER';

export const PERMISSIONS = {
  SETTINGS_MANAGE: 'SETTINGS_MANAGE',
  PRICING_MANAGE: 'PRICING_MANAGE',
  STAFF_MANAGE_OWNERS: 'STAFF_MANAGE_OWNERS',
  STAFF_MANAGE_MANAGERS: 'STAFF_MANAGE_MANAGERS',
  STAFF_MANAGE_FLOOR: 'STAFF_MANAGE_FLOOR',
  MENU_MANAGE: 'MENU_MANAGE',
  TABLES_MANAGE: 'TABLES_MANAGE',
  QR_MANAGE: 'QR_MANAGE',
  ORDERS_VIEW: 'ORDERS_VIEW',
  ORDERS_KITCHEN_UPDATE: 'ORDERS_KITCHEN_UPDATE',
  ORDERS_WAITER_UPDATE: 'ORDERS_WAITER_UPDATE',
  ORDERS_CANCEL: 'ORDERS_CANCEL',
  PAYMENTS_VIEW: 'PAYMENTS_VIEW',
  PAYMENTS_CONFIRM_CASH: 'PAYMENTS_CONFIRM_CASH',
  PAYMENTS_REFUND: 'PAYMENTS_REFUND',
  INVENTORY_VIEW: 'INVENTORY_VIEW',
  INVENTORY_MANAGE: 'INVENTORY_MANAGE',
  RECEIPTS_VIEW: 'RECEIPTS_VIEW',
  FEEDBACK_VIEW: 'FEEDBACK_VIEW',
  ALERTS_MANAGE: 'ALERTS_MANAGE',
  ANALYTICS_VIEW: 'ANALYTICS_VIEW',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: Permission[] = Object.values(PERMISSIONS);

export const ROLE_DEFAULT_PERMISSIONS: Record<MemberRole, readonly Permission[]> = {
  OWNER: ALL_PERMISSIONS,
  MANAGER: [
    PERMISSIONS.STAFF_MANAGE_FLOOR,
    PERMISSIONS.PRICING_MANAGE,
    PERMISSIONS.MENU_MANAGE,
    PERMISSIONS.TABLES_MANAGE,
    PERMISSIONS.QR_MANAGE,
    PERMISSIONS.ORDERS_VIEW,
    PERMISSIONS.ORDERS_KITCHEN_UPDATE,
    PERMISSIONS.ORDERS_WAITER_UPDATE,
    PERMISSIONS.ORDERS_CANCEL,
    PERMISSIONS.PAYMENTS_VIEW,
    PERMISSIONS.PAYMENTS_CONFIRM_CASH,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.INVENTORY_MANAGE,
    PERMISSIONS.RECEIPTS_VIEW,
    PERMISSIONS.FEEDBACK_VIEW,
    PERMISSIONS.ALERTS_MANAGE,
    PERMISSIONS.ANALYTICS_VIEW,
  ],
  KITCHEN: [
    PERMISSIONS.ORDERS_VIEW,
    PERMISSIONS.ORDERS_KITCHEN_UPDATE,
    PERMISSIONS.INVENTORY_VIEW,
  ],
  WAITER: [
    PERMISSIONS.ORDERS_VIEW,
    PERMISSIONS.ORDERS_WAITER_UPDATE,
    PERMISSIONS.PAYMENTS_CONFIRM_CASH,
    PERMISSIONS.ALERTS_MANAGE,
  ],
  CUSTOMER: [],
};

export const ROLE_PORTAL_ROUTES: Record<MemberRole, string> = {
  OWNER: '/admin',
  MANAGER: '/admin',
  KITCHEN: '/kitchen',
  WAITER: '/staff',
  CUSTOMER: '/customer',
};

export const ROLE_LABELS: Record<MemberRole, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  KITCHEN: 'Kitchen',
  WAITER: 'Floor Staff',
  CUSTOMER: 'Customer',
};

export function getPortalRouteForRole(role: MemberRole): string {
  return ROLE_PORTAL_ROUTES[role] || '/customer';
}

export function getEffectivePermissions(role: MemberRole, explicitPermissions: string[] = []): Permission[] {
  const defaults = ROLE_DEFAULT_PERMISSIONS[role] ?? [];
  const allowedSet = new Set<Permission>(defaults);
  // Explicit overrides can only grant permissions that exist in ALL_PERMISSIONS,
  // and non-OWNER roles can never hold OWNER-exclusive permissions.
  for (const p of explicitPermissions) {
    if (!ALL_PERMISSIONS.includes(p as Permission)) continue;
    if (role !== 'OWNER' && (p === PERMISSIONS.SETTINGS_MANAGE || p === PERMISSIONS.STAFF_MANAGE_OWNERS)) {
      continue;
    }
    allowedSet.add(p as Permission);
  }
  return Array.from(allowedSet);
}

export function hasPermission(
  role: MemberRole,
  explicitPermissions: string[] | undefined,
  required: Permission
): boolean {
  if (role === 'OWNER') return true;
  const effective = getEffectivePermissions(role, explicitPermissions ?? []);
  return effective.includes(required);
}

export function canInviteRole(inviterRole: MemberRole, targetRole: MemberRole): boolean {
  if (targetRole === 'CUSTOMER') return false;
  if (inviterRole === 'OWNER') {
    return targetRole === 'OWNER' || targetRole === 'MANAGER' || targetRole === 'WAITER' || targetRole === 'KITCHEN';
  }
  if (inviterRole === 'MANAGER') {
    return targetRole === 'WAITER' || targetRole === 'KITCHEN';
  }
  return false;
}

export function canManageMember(
  actorRole: MemberRole,
  targetRole: MemberRole
): boolean {
  if (actorRole === 'OWNER') return true;
  if (actorRole === 'MANAGER') {
    return targetRole === 'WAITER' || targetRole === 'KITCHEN';
  }
  return false;
}

export function canAssignPermissions(
  actorRole: MemberRole,
  actorExplicitPermissions: string[],
  requestedPermissions: string[]
): boolean {
  if (actorRole === 'OWNER') {
    return requestedPermissions.every((p) => ALL_PERMISSIONS.includes(p as Permission));
  }
  const actorPerms = new Set(getEffectivePermissions(actorRole, actorExplicitPermissions));
  return requestedPermissions.every((p) => actorPerms.has(p as Permission));
}
