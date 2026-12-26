import { z } from 'zod';

const quantity = z.number().positive().max(999999999.999)
  .refine(n => Math.abs(n * 1000 - Math.round(n * 1000)) < 0.0001, 'Use at most three decimal places.');
export const supplierSchema = z.object({
  name: z.string().trim().min(2).max(120),
  contact: z.string().trim().max(200).default(''),
  address: z.string().trim().max(300).default(''),
  notes: z.string().trim().max(1000).default(''),
  isActive: z.boolean().default(true),
});
export const orderSchema = z.object({
  supplierId: z.string().uuid(),
  expectedDate: z.iso.date().nullable().optional().default(null),
  notes: z.string().trim().max(1000).default(''),
  lines: z.array(z.object({
    ingredientId: z.string().uuid(), quantity,
    unitCostPaise: z.number().int().min(0).max(2147483647),
  })).min(1).max(100),
}).refine(order => new Set(order.lines.map(l => l.ingredientId)).size === order.lines.length, 'Duplicate ingredients.');
export const orderActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('SUBMIT') }),
  z.object({ action: z.literal('CANCEL') }),
  z.object({
    action: z.literal('RECEIVE'), requestId: z.string().uuid(), notes: z.string().trim().max(1000).default(''),
    items: z.array(z.object({
      lineId: z.string().uuid(), quantity,
      lotReference: z.string().trim().max(120).nullable().optional(),
      expiresOn: z.iso.date().nullable().optional(),
    })).min(1).max(100),
  }).refine(receipt => new Set(receipt.items.map(i => i.lineId)).size === receipt.items.length, 'Duplicate receipt lines.'),
]);
export const idSchema = z.string().uuid();
