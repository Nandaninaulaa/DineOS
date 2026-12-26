import { describe, expect, it } from 'vitest';
import { canTransitionFeedbackFollowUp, isFeedbackFollowUpStatus } from '@/services/feedback/follow-up-logic';

describe('feedback follow-up transitions', () => {
  it('accepts the supported statuses only', () => {
    for (const status of ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED']) {
      expect(isFeedbackFollowUpStatus(status)).toBe(true);
    }
    expect(isFeedbackFollowUpStatus('PENDING')).toBe(false);
  });

  it('allows only valid lifecycle transitions', () => {
    expect(canTransitionFeedbackFollowUp('OPEN', 'IN_PROGRESS')).toBe(true);
    expect(canTransitionFeedbackFollowUp('OPEN', 'DISMISSED')).toBe(true);
    expect(canTransitionFeedbackFollowUp('OPEN', 'RESOLVED')).toBe(false);
    expect(canTransitionFeedbackFollowUp('IN_PROGRESS', 'RESOLVED')).toBe(true);
    expect(canTransitionFeedbackFollowUp('RESOLVED', 'OPEN')).toBe(true);
    expect(canTransitionFeedbackFollowUp('DISMISSED', 'OPEN')).toBe(true);
    expect(canTransitionFeedbackFollowUp('DISMISSED', 'RESOLVED')).toBe(false);
  });
});
