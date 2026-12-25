import { requirePortalPageAccess } from '@/lib/auth/session';
import { canManageNotificationDefaults, canUseWorkflow } from '@/services/notifications/preferences-data';
import { NotificationPreferencesEditor } from './editor';
import type { Workflow } from '@/services/notifications/preferences';

export const dynamic = 'force-dynamic';
export default async function NotificationPreferencesPage() {
  const actor = await requirePortalPageAccess(['KITCHEN', 'WAITER', 'MANAGER', 'OWNER'], '/notification-preferences');
  const workflows = (['KITCHEN', 'FLOOR'] as Workflow[]).filter(w => canUseWorkflow(actor.role, w));
  const back = actor.role === 'KITCHEN' ? '/kitchen' : actor.role === 'WAITER' ? '/staff' : '/admin';
  return <NotificationPreferencesEditor workflows={workflows} manage={canManageNotificationDefaults(actor)} back={back} />;
}
