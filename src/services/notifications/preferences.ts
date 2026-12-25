export const NOTIFICATION_CATEGORIES = ['NEW_ORDER', 'ORDER_READY', 'TABLE_REQUEST', 'OPERATIONAL'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
export type Workflow = 'KITCHEN' | 'FLOOR';
export type Channel = 'inApp' | 'sound';
export type Preference = Partial<Record<Channel, boolean>>;
export type Preferences = Partial<Record<NotificationCategory, Preference>>;
export type WorkflowPreferences = Partial<Record<Workflow, Preferences>>;
export type EffectivePreferences = Record<NotificationCategory, Record<Channel, boolean>>;

// Managers and owners participate in both workflows. Route kitchen events
// through kitchen preferences even when the recipient has a management role.
export function workflowForNotification(role: string, type: string): Workflow {
  if (role === 'KITCHEN') return 'KITCHEN';
  if ((role === 'OWNER' || role === 'MANAGER') &&
    ['NEW_ORDER', 'LOW_STOCK', 'ORDER_DELAYED'].includes(type)) return 'KITCHEN';
  return 'FLOOR';
}

export const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  NEW_ORDER: 'New orders', ORDER_READY: 'Order ready', TABLE_REQUEST: 'Table requests',
  OPERATIONAL: 'Operational alerts',
};
export function notificationCategory(type: string): NotificationCategory | 'CRITICAL' {
  if (type === 'NEW_ORDER') return 'NEW_ORDER';
  if (type === 'ORDER_READY') return 'ORDER_READY';
  if (type === 'CALL_WAITER' || type === 'BILL_REQUEST') return 'TABLE_REQUEST';
  if (type === 'PAYMENT_FAILED' || type === 'ORDER_DELAYED') return 'CRITICAL';
  return 'OPERATIONAL';
}
export function categoriesForWorkflow(workflow: Workflow): readonly NotificationCategory[] {
  return workflow === 'KITCHEN' ? ['NEW_ORDER', 'OPERATIONAL'] : NOTIFICATION_CATEGORIES;
}
export function supportsSound(workflow: Workflow, category: NotificationCategory) {
  return workflow === 'KITCHEN' && category === 'NEW_ORDER';
}
export function resolvePreferences(workflow: Workflow, defaults: WorkflowPreferences, personal: WorkflowPreferences): EffectivePreferences {
  return Object.fromEntries(NOTIFICATION_CATEGORIES.map(category => {
    const base = defaults[workflow]?.[category];
    const override = personal[workflow]?.[category];
    return [category, {
      inApp: override?.inApp ?? base?.inApp ?? true,
      sound: supportsSound(workflow, category) && (override?.sound ?? base?.sound ?? false),
    }];
  })) as EffectivePreferences;
}
export function notificationDelivery(type: string, preferences: EffectivePreferences) {
  const category = notificationCategory(type);
  return category === 'CRITICAL' ? { inApp: true, sound: false } : preferences[category];
}

/** Used by both realtime-triggered and polling-triggered board refreshes. */
export function newNotificationEvents(
  previous: Set<string> | null, events: Array<{ id: string; type: string; title: string }>,
  preferences: EffectivePreferences
) {
  if (!previous) return [];
  return events.filter(event => !previous.has(event.id))
    .map(event => ({ ...event, delivery: notificationDelivery(event.type, preferences) }))
    .filter(event => event.delivery.inApp || event.delivery.sound);
}
export function parseWorkflowPreferences(value: unknown): WorkflowPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: WorkflowPreferences = {};
  for (const workflow of ['KITCHEN', 'FLOOR'] as const) {
    const source = (value as Record<string, unknown>)[workflow];
    if (!source || typeof source !== 'object') continue;
    const prefs: Preferences = {};
    for (const category of categoriesForWorkflow(workflow)) {
      const raw = (source as Record<string, unknown>)[category];
      if (!raw || typeof raw !== 'object') continue;
      const fields = raw as Record<string, unknown>;
      const entry: Preference = {};
      if (typeof fields.inApp === 'boolean') entry.inApp = fields.inApp;
      if (supportsSound(workflow, category) && typeof fields.sound === 'boolean') entry.sound = fields.sound;
      prefs[category] = entry;
    }
    result[workflow] = prefs;
  }
  return result;
}

