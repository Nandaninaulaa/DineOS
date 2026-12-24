import { describe, expect, it } from 'vitest';
import { categoriesForWorkflow, newNotificationEvents, notificationDelivery, parseWorkflowPreferences,
  resolvePreferences, workflowForNotification } from '@/services/notifications/preferences';

describe('notification preferences', () => {
  it('uses kitchen preferences for kitchen events received by owners and managers', () => {
    const personal = {
      KITCHEN: { NEW_ORDER: { inApp: false }, OPERATIONAL: { inApp: false } },
      FLOOR: { NEW_ORDER: { inApp: true }, ORDER_READY: { inApp: true } },
    };
    for (const role of ['OWNER', 'MANAGER', 'KITCHEN']) {
      const workflow = workflowForNotification(role, 'NEW_ORDER');
      expect(workflow).toBe('KITCHEN');
      expect(notificationDelivery('NEW_ORDER', resolvePreferences(workflow, {}, personal)).inApp).toBe(false);
    }
    expect(workflowForNotification('MANAGER', 'LOW_STOCK')).toBe('KITCHEN');
    expect(workflowForNotification('OWNER', 'ORDER_READY')).toBe('FLOOR');
    expect(workflowForNotification('WAITER', 'NEW_ORDER')).toBe('FLOOR');
  });
  it('defaults to in-app delivery and keeps the kitchen chime off', () => {
    const prefs = resolvePreferences('KITCHEN', {}, {});
    expect(prefs.NEW_ORDER).toEqual({ inApp: true, sound: false });
    expect(prefs.OPERATIONAL.inApp).toBe(true);
    expect(categoriesForWorkflow('KITCHEN')).toEqual(['NEW_ORDER', 'OPERATIONAL']);
  });
  it('resolves personal overrides over restaurant defaults per workflow and channel', () => {
    const defaults = { KITCHEN: { NEW_ORDER: { inApp: false, sound: true } }, FLOOR: { ORDER_READY: { inApp: false } } };
    const personal = { KITCHEN: { NEW_ORDER: { inApp: true } } };
    expect(resolvePreferences('KITCHEN', defaults, personal).NEW_ORDER).toEqual({ inApp: true, sound: true });
    expect(resolvePreferences('FLOOR', defaults, personal).ORDER_READY.inApp).toBe(false);
  });
  it('ignores unsupported channels and keeps critical alerts enabled', () => {
    const parsed = parseWorkflowPreferences({ FLOOR: { NEW_ORDER: { inApp: false, sound: true } } });
    expect(parsed.FLOOR?.NEW_ORDER).toEqual({ inApp: false });
    const prefs = resolvePreferences('FLOOR', {}, parsed);
    expect(notificationDelivery('NEW_ORDER', prefs).inApp).toBe(false);
    expect(notificationDelivery('PAYMENT_FAILED', prefs).inApp).toBe(true);
    expect(notificationDelivery('ORDER_DELAYED', prefs).inApp).toBe(true);
  });
  it('delivers the same new events through either refresh path without replaying the initial feed', () => {
    const prefs = resolvePreferences('FLOOR', {}, { FLOOR: { NEW_ORDER: { inApp: false } } });
    const events = [{ id: '1', type: 'NEW_ORDER', title: 'New' }, { id: '2', type: 'CALL_WAITER', title: 'Call' }];
    expect(newNotificationEvents(null, events, prefs)).toEqual([]);
    const realtime = newNotificationEvents(new Set(['1']), events, prefs);
    const polling = newNotificationEvents(new Set(['1']), events, prefs);
    expect(realtime).toEqual(polling);
    expect(realtime.map(e => e.id)).toEqual(['2']);
  });
});
