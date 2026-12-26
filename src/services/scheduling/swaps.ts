import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { z } from 'zod';

const uuid = z.string().uuid();
export const swapCreateSchema = z.object({
  requesterShiftId: uuid, invitedShiftId: uuid, invitedMemberId: uuid,
});
export const swapDecisionSchema = z.object({
  requestId: uuid,
  action: z.enum(['ACCEPT','DECLINE','APPROVE','REJECT','CANCEL']),
  reason: z.string().max(500).optional(),
});

type Swap = {
  id: string; restaurant_id: string; requester_member_id: string; invited_member_id: string;
  requester_shift_id: string; invited_shift_id: string; status: string;
  expires_at: string; requested_at: string; updated_at: string; reason: string | null;
};
type SwapEvent = { id: string; request_id: string; status: string; note: string | null; created_at: string };
type Shift = {
  id: string; member_id: string; starts_at: string; ends_at: string;
  shift_role: string; status: string; version: number;
};
type Member = { id: string; user_id: string; role: string; status: string };

function isManager(actor: ActiveMembershipContext) {
  return ['OWNER', 'MANAGER'].includes(actor.role) && actor.permissions.includes('STAFF_MANAGE_FLOOR');
}

export async function listSwapWorkspace(actor: ActiveMembershipContext) {
  const db = requireSupabaseDb();
  // Opportunistic expiration also persists audit history and in-app notifications.
  unwrapData(await db.rpc('rpc_staff_shift_swap', {
    p_restaurant_id: actor.restaurantId, p_actor_member_id: actor.memberId, p_action: 'EXPIRE',
  }), 'expireShiftSwaps');
  const manager = isManager(actor);
  let requestsQuery = db.from('staff_shift_swap_requests').select('*')
    .eq('restaurant_id', actor.restaurantId);
  if (!manager) {
    requestsQuery = requestsQuery.or(
      `requester_member_id.eq.${actor.memberId},invited_member_id.eq.${actor.memberId}`
    );
  }
  const requests = unwrapList(await requestsQuery
    .order('requested_at', { ascending: false }).limit(100).returns<Swap[]>(), 'listShiftSwaps');
  const ids = requests.map(r => r.id);
  const events = ids.length ? unwrapList(await db.from('staff_shift_swap_events')
    .select('id,request_id,status,note,created_at').eq('restaurant_id', actor.restaurantId)
    .in('request_id', ids).order('created_at', { ascending: true })
    .returns<SwapEvent[]>(), 'listShiftSwapHistory') : [];
  const members = unwrapList(await db.from('restaurant_members')
    .select('id,user_id,role,status').eq('restaurant_id', actor.restaurantId)
    .eq('status', 'ACTIVE').neq('role','CUSTOMER').returns<Member[]>(), 'swapMembers');
  const people = members.length ? unwrapList(await db.from('profiles').select('id,full_name')
    .in('id', members.map(m => m.user_id))
    .returns<Array<{id:string; full_name:string|null}>>(), 'swapPeople') : [];
  const names = new Map(people.map(p => [p.id, p.full_name]));
  const shifts = unwrapList(await db.from('staff_shifts')
    .select('id,member_id,starts_at,ends_at,shift_role,status,version')
    .eq('restaurant_id', actor.restaurantId).eq('status','PUBLISHED')
    .gt('starts_at',new Date().toISOString()).order('starts_at',{ascending:true}).limit(300)
    .returns<Shift[]>(), 'swapCandidateShifts');
  const staff = members.map(m => ({ id:m.id, role:m.role, name:names.get(m.user_id) || m.role }));
  const memberRole = new Map(members.map(m=>[m.id,m.role]));
  return {
    manager, memberId: actor.memberId,
    requests, events, staff,
    shifts: shifts.filter(s => manager || s.member_id === actor.memberId ||
      (memberRole.get(s.member_id) === actor.role)),
  };
}

export async function changeShiftSwap(actor: ActiveMembershipContext, input: unknown) {
  const db = requireSupabaseDb();
  if (!input || typeof input !== 'object') throw new DomainError('Invalid swap request.', 400);
  const body = input as Record<string, unknown>;
  if (body.action === 'CREATE') {
    const parsed = swapCreateSchema.safeParse(body);
    if (!parsed.success) throw new DomainError('Invalid shift swap request.', 400);
    return unwrapData(await db.rpc('rpc_staff_shift_swap', {
      p_restaurant_id: actor.restaurantId, p_actor_member_id: actor.memberId, p_action:'CREATE',
      p_requester_shift_id: parsed.data.requesterShiftId,
      p_invited_shift_id: parsed.data.invitedShiftId,
      p_invited_member_id: parsed.data.invitedMemberId,
    }), 'createShiftSwap');
  }
  const parsed = swapDecisionSchema.safeParse(body);
  if (!parsed.success) throw new DomainError('Invalid swap decision.', 400);
  if (['APPROVE','REJECT'].includes(parsed.data.action) && !isManager(actor)) {
    throw new DomainError('Manager scheduling permission required.', 403);
  }
  return unwrapData(await db.rpc('rpc_staff_shift_swap', {
    p_restaurant_id: actor.restaurantId,p_actor_member_id:actor.memberId,
    p_action:parsed.data.action,p_request_id:parsed.data.requestId,
    p_reason:parsed.data.reason ?? null,
  }), 'decideShiftSwap');
}
