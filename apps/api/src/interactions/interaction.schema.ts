import { CHANNELS, CONTACT_EVENTS, DIRECTIONS } from '@crm/shared';
import { z } from 'zod';

/** Amazon Connect contact ids are UUIDs; simulated ones are "sim-<uuid>". */
const CONTACT_ID_RE = /^(sim-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const contactEventInput = z.object({
  event: z.enum(CONTACT_EVENTS),
  contactId: z.string().trim().regex(CONTACT_ID_RE, 'contactId không hợp lệ'),
  initialContactId: z.string().trim().regex(CONTACT_ID_RE).nullish(),
  channel: z.enum(CHANNELS).exclude(['ZALO']).default('VOICE'),
  direction: z.enum(DIRECTIONS).default('INBOUND'),
  customerEndpoint: z.string().trim().max(320).nullish(),
  queueName: z.string().trim().max(200).nullish(),
  attributes: z
    .record(z.string().max(128), z.string().max(1024))
    .refine((a) => Object.keys(a).length <= 50, 'Tối đa 50 thuộc tính')
    .default({}),
  connectInstanceId: z.string().uuid().nullish(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  simulated: z.boolean().default(false),
  campaignAttemptId: z.string().uuid().nullish(),
});
export type ContactEventParsed = z.infer<typeof contactEventInput>;

export const dispositionSubmit = z.object({
  dispositionId: z.string().uuid(),
  note: z
    .string()
    .trim()
    .max(4000)
    .nullish()
    .transform((v) => v || null),
  /** Campaign calls: when to call the customer again (retry dispositions only). */
  callbackAt: z
    .string()
    .datetime({ offset: true })
    .nullish()
    .transform((v) => (v ? new Date(v) : null)),
});
export type DispositionSubmitParsed = z.infer<typeof dispositionSubmit>;

export const linkCustomerInput = z.object({ customerId: z.string().uuid() });

export const interactionListQuery = z.object({
  customerId: z.string().uuid().optional(),
  caseId: z.string().uuid().optional(),
  campaignId: z.string().uuid().optional(),
  channel: z.enum(CHANNELS).optional(),
  mine: z
    .enum(['1', '0', 'true', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type InteractionListQuery = z.infer<typeof interactionListQuery>;
