import { z } from 'zod';

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const customerInput = z.object({
  kind: z.enum(['individual', 'business']).default('individual'),
  fullName: z.string().trim().min(1).max(200),
  email: z
    .string()
    .trim()
    .max(254)
    .nullish()
    .transform((v) => (v ? v.toLowerCase() : null))
    .refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Email không hợp lệ'),
  segment: optional(60),
  externalRef: optional(80),
  notes: optional(4000),
  phones: z
    .array(z.object({ phone: z.string().trim().min(1).max(40), label: optional(40) }))
    .max(10)
    .default([]),
});

export type CustomerInputParsed = z.infer<typeof customerInput>;

export const customerSearchQuery = z.object({
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const phoneLookupQuery = z.object({
  phone: z.string().trim().min(1).max(40),
});
