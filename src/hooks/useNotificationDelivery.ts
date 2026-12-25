'use client';

import { useCallback, useRef } from 'react';
import { useToast } from '@/components/ui/Toast';
import { newNotificationEvents, notificationCategory, type EffectivePreferences } from '@/services/notifications/preferences';

export function useNotificationDelivery(playSound?: () => void) {
  const { toast } = useToast();
  const seen = useRef<Set<string> | null>(null);
  return useCallback((events: Array<{ id: string; type: string; title: string }>, preferences: EffectivePreferences) => {
    const fresh = newNotificationEvents(seen.current, events, preferences);
    if (!seen.current) seen.current = new Set();
    for (const event of events) seen.current.add(event.id);
    for (const event of fresh) {
      if (event.delivery.inApp) toast({ title: event.title, kind: notificationCategory(event.type) === 'CRITICAL' ? 'error' : 'info' });
    }
    if (fresh.some(event => event.delivery.sound)) playSound?.();
    // Keep the current feed and recent IDs to avoid duplicate alerts during polling.
    if (seen.current.size > 1000) seen.current = new Set(events.map(event => event.id));
  }, [toast, playSound]);
}
