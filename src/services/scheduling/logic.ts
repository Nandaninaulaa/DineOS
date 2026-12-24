import { z } from 'zod';

export const dateSchema = z.iso.date();
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/)
  .refine(s => dateSchema.safeParse(s.slice(0, 10)).success, 'Invalid local date.');
export const ruleSchema = z.object({
  kind: z.enum(['AVAILABLE','UNAVAILABLE']), day: z.number().int().min(1).max(7),
  startMinute: z.number().int().min(0).max(1439), endMinute: z.number().int().min(1).max(1440),
}).refine(r => r.endMinute > r.startMinute, 'Availability must end after it starts.');
export const availabilitySchema = z.object({ version: z.number().int().min(0), rules: z.array(ruleSchema).max(100) });
export const shiftSchema = z.object({
  memberId: z.string().uuid(), localStart: localTime, localEnd: localTime,
  notes: z.string().trim().max(1000).default(''), weeks: z.number().int().min(1).max(12).default(1),
  version: z.number().int().positive().optional(),
});
export const scheduleActionSchema = z.discriminatedUnion('action', [
  shiftSchema.extend({ action: z.literal('CREATE') }),
  shiftSchema.extend({ action: z.literal('EDIT'), shiftId: z.string().uuid(), version: z.number().int().positive() }),
  z.object({ action: z.enum(['PUBLISH','CANCEL']), memberId: z.string().uuid(), shiftId: z.string().uuid(), version: z.number().int().positive() }),
  availabilitySchema.extend({ action: z.literal('AVAILABILITY'), memberId: z.string().uuid() }),
]);
export type AvailabilityRule = z.infer<typeof ruleSchema>;
export function addDays(date: string, count: number) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}
export function weekStart(date: string) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return addDays(date, -((day + 6) % 7));
}
export function localDate(instant: string | Date, zone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(instant));
  const part = (t: string) => parts.find(p => p.type === t)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function localInput(instant: string, zone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(instant));
  const p = (t: string) => parts.find(x => x.type === t)?.value;
  return `${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}`;
}
