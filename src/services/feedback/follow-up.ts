import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { DomainError } from '@/lib/errors';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { getEffectivePermissions, type MemberRole } from '@/lib/permissions/rbac';
import { canTransitionFeedbackFollowUp, isFeedbackFollowUpStatus, type FeedbackFollowUpStatus } from '@/services/feedback/follow-up-logic';

type TableDefinition<Row> = {
  // Supabase's generic schema expects object records. Mapping the interface
  // properties into an object type preserves the row shape and satisfies that
  // constraint without weakening the client to an untyped schema.
  Row: { [Key in keyof Row]: Row[Key] };
  Insert: Partial<{ [Key in keyof Row]: Row[Key] }>;
  Update: Partial<{ [Key in keyof Row]: Row[Key] }>;
  Relationships: [];
};

interface FeedbackFollowUpRow {
  id: string;
  restaurant_id: string;
  feedback_id: string;
  status: FeedbackFollowUpStatus;
  assignee_member_id: string | null;
  created_by_member_id: string;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

interface FeedbackFollowUpEventRow {
  id: string;
  restaurant_id: string;
  follow_up_id: string;
  actor_member_id: string;
  event_type: 'CREATED' | 'STATUS_CHANGED' | 'ASSIGNEE_CHANGED' | 'NOTE_ADDED';
  from_value: string | null;
  to_value: string | null;
  created_at: string;
}

interface FeedbackFollowUpNoteRow {
  id: string;
  restaurant_id: string;
  follow_up_id: string;
  author_member_id: string;
  note: string;
  created_at: string;
}

interface FollowUpDatabase {
  public: {
    Tables: {
      feedback: TableDefinition<{ id: string; restaurant_id: string }>;
      restaurant_members: TableDefinition<{
        id: string;
        restaurant_id: string;
        role: MemberRole;
        status: string;
        permissions: string[];
      }>;
      feedback_follow_ups: TableDefinition<FeedbackFollowUpRow>;
      feedback_follow_up_events: TableDefinition<FeedbackFollowUpEventRow>;
      feedback_follow_up_notes: TableDefinition<FeedbackFollowUpNoteRow>;
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

function assertStatus(value: unknown): asserts value is FeedbackFollowUpStatus {
  if (!isFeedbackFollowUpStatus(value)) {
    throw new DomainError('Invalid follow-up status.', 400);
  }
}

function canManage(role: MemberRole, permissions: string[]) {
  return role === 'OWNER' || (role === 'MANAGER' && getEffectivePermissions(role, permissions).includes('FEEDBACK_VIEW'));
}

export async function listFeedbackFollowUps(restaurantId: string, filters: {
  status?: string | null; assigneeMemberId?: string | null;
}) {
  const db = requireSupabaseDb() as unknown as SupabaseClient<FollowUpDatabase>;
  let query = db.from('feedback_follow_ups').select('*').eq('restaurant_id', restaurantId);
  if (filters.status) { assertStatus(filters.status); query = query.eq('status', filters.status); }
  if (filters.assigneeMemberId) query = query.eq('assignee_member_id', filters.assigneeMemberId);
  return unwrapList(await query.order('updated_at', { ascending: false }).limit(200), 'listFeedbackFollowUps');
}

export async function getFeedbackFollowUp(restaurantId: string, feedbackId: string) {
  const db = requireSupabaseDb() as unknown as SupabaseClient<FollowUpDatabase>;
  const followUp = unwrapMaybe(await db.from('feedback_follow_ups').select('*')
    .eq('restaurant_id', restaurantId).eq('feedback_id', feedbackId).maybeSingle(), 'getFeedbackFollowUp');
  if (!followUp) return null;
  const [events, notes] = await Promise.all([
    unwrapList(await db.from('feedback_follow_up_events').select('*').eq('restaurant_id', restaurantId)
      .eq('follow_up_id', followUp.id).order('created_at', { ascending: true }), 'followUpEvents'),
    unwrapList(await db.from('feedback_follow_up_notes').select('*').eq('restaurant_id', restaurantId)
      .eq('follow_up_id', followUp.id).order('created_at', { ascending: true }), 'followUpNotes'),
  ]);
  return { ...followUp, events, notes };
}

export async function updateFeedbackFollowUp(actor: {
  restaurantId: string; memberId: string; role: MemberRole; permissions: string[];
}, feedbackId: string, input: { status?: unknown; assigneeMemberId?: unknown }) {
  if (!canManage(actor.role, actor.permissions)) throw new DomainError('Feedback follow-up permission required.', 403);
  const db = requireSupabaseDb() as unknown as SupabaseClient<FollowUpDatabase>;
  const feedback = unwrapMaybe(await db.from('feedback').select('id').eq('id', feedbackId)
    .eq('restaurant_id', actor.restaurantId).maybeSingle(), 'findFollowUpFeedback');
  if (!feedback) throw new DomainError('Feedback not found.', 404);

  let followUp = unwrapMaybe(await db.from('feedback_follow_ups').select('*')
    .eq('restaurant_id', actor.restaurantId).eq('feedback_id', feedbackId).maybeSingle(), 'findFollowUp');
  let wasCreated = false;
  if (!followUp) {
    followUp = unwrapData(await db.from('feedback_follow_ups').insert({
      restaurant_id: actor.restaurantId, feedback_id: feedbackId, created_by_member_id: actor.memberId,
    }).select('*').single(), 'createFollowUp');
    wasCreated = true;
  }
  // Keep the value narrowed for all subsequent audit and update operations.
  if (!followUp) throw new DomainError('Unable to create feedback follow-up.', 500);
  if (wasCreated) {
    unwrapData(await db.from('feedback_follow_up_events').insert({
      restaurant_id: actor.restaurantId, follow_up_id: followUp.id, actor_member_id: actor.memberId,
      event_type: 'CREATED', to_value: 'OPEN',
    }).select('id').single(), 'auditFollowUpCreate');
  }

  if (input.assigneeMemberId !== undefined) {
    const assigneeId = input.assigneeMemberId === null || input.assigneeMemberId === '' ? null : String(input.assigneeMemberId);
    if (assigneeId) {
      const member = unwrapMaybe(await db.from('restaurant_members').select('id,role,status,permissions')
        .eq('restaurant_id', actor.restaurantId).eq('id', assigneeId).eq('status', 'ACTIVE')
        .maybeSingle(), 'validateFeedbackAssignee');
      if (!member) throw new DomainError('Assignee must be active staff in this restaurant.', 400);
      const perms = getEffectivePermissions(member.role, Array.isArray(member.permissions) ? member.permissions : []);
      if (!perms.includes('FEEDBACK_VIEW')) throw new DomainError('Assignee does not have feedback follow-up permission.', 400);
    }
    if (followUp.assignee_member_id !== assigneeId) {
      unwrapData(await db.from('feedback_follow_ups').update({ assignee_member_id: assigneeId, updated_at: new Date().toISOString() })
        .eq('id', followUp.id).eq('restaurant_id', actor.restaurantId).select('*').single(), 'assignFeedbackFollowUp');
      unwrapData(await db.from('feedback_follow_up_events').insert({
        restaurant_id: actor.restaurantId, follow_up_id: followUp.id, actor_member_id: actor.memberId,
        event_type: 'ASSIGNEE_CHANGED', from_value: followUp.assignee_member_id, to_value: assigneeId,
      }).select('id').single(), 'auditFeedbackAssignee');
    }
  }

  if (input.status !== undefined) {
    assertStatus(input.status);
    if (input.status !== followUp.status) {
      if (!canTransitionFeedbackFollowUp(followUp.status, input.status)) {
        throw new DomainError(`Cannot move feedback follow-up from ${followUp.status} to ${input.status}.`, 409);
      }
      const resolvedAt = input.status === 'RESOLVED' ? new Date().toISOString() : null;
      unwrapData(await db.from('feedback_follow_ups').update({
        status: input.status, resolved_at: resolvedAt, updated_at: new Date().toISOString(),
      }).eq('id', followUp.id).eq('restaurant_id', actor.restaurantId).select('*').single(), 'changeFeedbackFollowUpStatus');
      unwrapData(await db.from('feedback_follow_up_events').insert({
        restaurant_id: actor.restaurantId, follow_up_id: followUp.id, actor_member_id: actor.memberId,
        event_type: 'STATUS_CHANGED', from_value: followUp.status, to_value: input.status,
      }).select('id').single(), 'auditFeedbackStatus');
    }
  }
  return getFeedbackFollowUp(actor.restaurantId, feedbackId);
}

export async function addFeedbackFollowUpNote(actor: {
  restaurantId: string; memberId: string; role: MemberRole; permissions: string[];
}, feedbackId: string, rawNote: unknown) {
  if (!canManage(actor.role, actor.permissions)) throw new DomainError('Feedback follow-up permission required.', 403);
  if (typeof rawNote !== 'string' || !rawNote.trim() || rawNote.trim().length > 2000) {
    throw new DomainError('Internal note must contain 1 to 2000 characters.', 400);
  }
  const db = requireSupabaseDb() as unknown as SupabaseClient<FollowUpDatabase>;
  const followUp = unwrapMaybe(await db.from('feedback_follow_ups').select('id')
    .eq('restaurant_id', actor.restaurantId).eq('feedback_id', feedbackId).maybeSingle(), 'findNoteFollowUp');
  if (!followUp) throw new DomainError('Create a follow-up before adding internal notes.', 409);
  unwrapData(await db.from('feedback_follow_up_notes').insert({
    restaurant_id: actor.restaurantId, follow_up_id: followUp.id, author_member_id: actor.memberId, note: rawNote.trim(),
  }).select('id').single(), 'insertFeedbackInternalNote');
  unwrapData(await db.from('feedback_follow_up_events').insert({
    restaurant_id: actor.restaurantId, follow_up_id: followUp.id, actor_member_id: actor.memberId,
    event_type: 'NOTE_ADDED',
  }).select('id').single(), 'auditFeedbackNote');
  return getFeedbackFollowUp(actor.restaurantId, feedbackId);
}
