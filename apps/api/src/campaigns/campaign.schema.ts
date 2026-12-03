import { advertisingWindowIssues, CAMPAIGN_CONTACT_STATUSES, CAMPAIGN_PURPOSES, DIAL_MODES, parseHhmm } from '@crm/shared';
import { z } from 'zod';

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ phải có dạng HH:MM');

export const campaignInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    purpose: z.enum(CAMPAIGN_PURPOSES),
    mode: z.enum(DIAL_MODES),
    description: nullableText(2000),
    script: nullableText(10_000),
    connectInstanceId: z.string().uuid().nullish().transform((v) => v ?? null),
    queueId: nullableText(200).refine((v) => v === null || /^[A-Za-z0-9:/_-]+$/.test(v), 'Queue ID không hợp lệ'),
    contactFlowId: nullableText(200).refine((v) => v === null || /^[0-9a-f-]{36}$/.test(v), 'Contact flow ID phải là UUID'),
    sourcePhone: nullableText(20).refine((v) => v === null || /^\+[1-9]\d{6,14}$/.test(v), 'Số gọi ra phải ở dạng E.164'),
    windowStart: hhmm,
    windowEnd: hhmm,
    callDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).transform((d) => [...new Set(d)].sort()),
    maxAttempts: z.number().int().min(1).max(10),
    retryDelayMinutes: z.number().int().min(5).max(10_080),
    retryDispositionCodes: z.array(z.string().regex(/^[A-Z0-9_]{2,40}$/)).max(20),
    dialRatio: z.number().min(1).max(3).multipleOf(0.1),
  })
  .superRefine((c, ctx) => {
    if (parseHhmm(c.windowStart)! >= parseHhmm(c.windowEnd)!) {
      ctx.addIssue({ code: 'custom', path: ['windowEnd'], message: 'Giờ kết thúc phải sau giờ bắt đầu' });
    }
    if (c.purpose === 'advertising') {
      for (const message of advertisingWindowIssues(c)) ctx.addIssue({ code: 'custom', path: ['windowStart'], message });
    }
  });
export type CampaignInputParsed = z.infer<typeof campaignInput>;

export const campaignImport = z.object({
  rows: z
    .array(
      z.object({
        phone: z.string().trim().min(1).max(40),
        name: nullableText(200),
        data: z.record(z.string().max(64), z.string().max(500)).optional().default({}),
      }),
    )
    .min(1)
    .max(5000),
});
export type CampaignImportParsed = z.infer<typeof campaignImport>;

export const campaignSegmentImport = z.object({ segment: z.string().trim().min(1).max(100) });

export const campaignContactsQuery = z.object({
  status: z.enum(CAMPAIGN_CONTACT_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type CampaignContactsQuery = z.infer<typeof campaignContactsQuery>;

export const dncInput = z.object({
  phone: z.string().trim().min(1).max(40),
  reason: nullableText(500),
});

export const dncImport = z.object({ phones: z.array(z.string().trim().min(1).max(40)).min(1).max(10_000) });

export const callbackInput = z.object({
  callbackAt: z.string().datetime({ offset: true }).nullish(),
});
