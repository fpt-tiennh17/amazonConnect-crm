import { CHANNELS, QA_CRITERION_KINDS, QA_SCALE_MAX, QA_STATUSES } from '@crm/shared';
import { z } from 'zod';

const id = z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, 'Mã không hợp lệ');

const criterion = z
  .object({
    id,
    label: z.string().trim().min(1).max(300),
    description: z.string().trim().max(1000).nullish(),
    kind: z.enum(QA_CRITERION_KINDS),
    weight: z.number().int().min(1).max(100),
    critical: z.boolean().default(false),
  })
  .transform((c) => ({ ...c, critical: c.kind === 'yes_no' ? c.critical : false }));

export const qaFormInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).nullish(),
    active: z.boolean().default(true),
    sections: z
      .array(z.object({ id, title: z.string().trim().min(1).max(200), criteria: z.array(criterion).min(1).max(50) }))
      .min(1)
      .max(20),
  })
  .refine((f) => {
    const ids = f.sections.flatMap((s) => s.criteria.map((c) => c.id));
    return new Set(ids).size === ids.length && new Set(f.sections.map((s) => s.id)).size === f.sections.length;
  }, 'Mã tiêu chí / mục bị trùng');
export type QaFormParsed = z.infer<typeof qaFormInput>;

const answerValue = z.union([z.enum(['yes', 'no', 'na']), z.number().int().min(1).max(QA_SCALE_MAX)]);

export const qaEvaluationInput = z.object({
  answers: z.record(id, z.object({ value: answerValue, note: z.string().trim().max(1000).nullish() })),
  comment: z.string().trim().max(4000).nullish(),
  submit: z.boolean().default(false),
});
export type QaEvaluationParsed = z.infer<typeof qaEvaluationInput>;

export const qaCreateInput = z.object({
  interactionId: z.string().uuid(),
  formId: z.string().uuid(),
});

export const qaRespondInput = z
  .object({
    action: z.enum(['acknowledge', 'dispute']),
    comment: z.string().trim().max(4000).nullish(),
  })
  .refine((v) => v.action === 'acknowledge' || !!v.comment, 'Nêu lý do khi khiếu nại đánh giá');

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const bool = z
  .enum(['1', '0', 'true', 'false'])
  .optional()
  .transform((v) => v === '1' || v === 'true');

export const qaListQuery = z.object({
  status: z.enum(QA_STATUSES).optional(),
  agentId: z.string().uuid().optional(),
  mine: bool,
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type QaListParsed = z.infer<typeof qaListQuery>;

export const qaCandidatesQuery = z.object({
  from: date,
  to: date,
  agentId: z.string().uuid().optional(),
  channel: z.enum(CHANNELS).optional(),
  unevaluated: bool,
  random: bool,
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type QaCandidatesParsed = z.infer<typeof qaCandidatesQuery>;
