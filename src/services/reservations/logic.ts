import { z } from 'zod';

export const bookingStatuses = ['PENDING', 'CONFIRMED', 'WAITING', 'SEATED', 'CANCELLED', 'NO_SHOW'] as const;
export type BookingStatus = typeof bookingStatuses[number];
export type BookingKind = 'RESERVATION' | 'WAITLIST';
export const bookingActions = ['CONFIRM', 'CANCEL', 'NO_SHOW', 'SEAT', 'NOTIFY'] as const;

export const localDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Invalid date');

const localStartSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/)
  .refine(value => localDateSchema.safeParse(value.slice(0, 10)).success, 'Invalid local date');
const details = z.object({
  guestName: z.string().trim().min(1).max(120),
  contact: z.string().trim().max(200).optional().default(''),
  notes: z.string().trim().max(1000).optional().default(''),
  partySize: z.number().int().min(1).max(40),
  durationMinutes: z.number().int().min(15).max(720),
});
export const bookingInputSchema = z.discriminatedUnion('kind', [
  details.extend({ kind: z.literal('RESERVATION'), tableId: z.string().uuid(), localStart: localStartSchema }),
  details.extend({ kind: z.literal('WAITLIST') }),
]);
export const bookingActionSchema = z.object({
  action: z.enum(bookingActions),
  tableId: z.string().uuid().optional(),
});
export const bookingFilterSchema = z.object({
  date: localDateSchema.optional(),
  status: z.enum(bookingStatuses).optional(),
});
export const bookingIdSchema = z.string().uuid();

export function restaurantDate(instant: string | Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function restaurantLocalInput(instant: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

// Query a superset, then group by the actual local date, including DST days.
export function dateQueryBounds(date: string) {
  const midnight = new Date(date + 'T00:00:00Z').getTime();
  return {
    from: new Date(midnight - 86400000).toISOString(),
    until: new Date(midnight + 2 * 86400000).toISOString(),
  };
}
