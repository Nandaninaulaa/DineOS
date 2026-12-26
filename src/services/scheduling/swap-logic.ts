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
