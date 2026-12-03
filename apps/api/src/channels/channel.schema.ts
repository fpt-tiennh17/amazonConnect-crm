import { z } from 'zod';

const optionalUuid = z.string().uuid().nullish().transform((v) => v ?? null);

export const smsSendInput = z.object({
  phone: z.string().trim().min(1).max(40),
  /** About 10 UCS-2 segments: enough for a service message, not for bulk content. */
  body: z.string().trim().min(1).max(670),
  purpose: z.enum(['service', 'marketing']).default('service'),
  customerId: optionalUuid,
  caseId: optionalUuid,
});
export type SmsSendParsed = z.infer<typeof smsSendInput>;

export const taskCreateInput = z.object({
  /** StartTaskContact limits: name 512, description 4096 characters. */
  name: z.string().trim().min(1).max(512),
  description: z
    .string()
    .trim()
    .max(4096)
    .nullish()
    .transform((v) => v || null),
  customerId: optionalUuid,
  caseId: optionalUuid,
});
export type TaskCreateParsed = z.infer<typeof taskCreateInput>;
