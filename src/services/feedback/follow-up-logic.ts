export type FeedbackFollowUpStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'DISMISSED';

const transitions: Record<FeedbackFollowUpStatus, readonly FeedbackFollowUpStatus[]> = {
  OPEN: ['IN_PROGRESS', 'DISMISSED'],
  IN_PROGRESS: ['OPEN', 'RESOLVED', 'DISMISSED'],
  RESOLVED: ['OPEN'],
  DISMISSED: ['OPEN'],
};

export function isFeedbackFollowUpStatus(value: unknown): value is FeedbackFollowUpStatus {
  return value === 'OPEN' || value === 'IN_PROGRESS' || value === 'RESOLVED' || value === 'DISMISSED';
}

export function canTransitionFeedbackFollowUp(from: FeedbackFollowUpStatus, to: FeedbackFollowUpStatus) {
  return from === to || transitions[from].includes(to);
}
