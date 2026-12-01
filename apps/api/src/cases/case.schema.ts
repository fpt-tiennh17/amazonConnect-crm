import { CASE_PRIORITIES, CASE_SOURCES, CASE_STATUSES, SLA_MODES } from '@crm/shared';
import { z } from 'zod';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const caseCreateInput = z.object({
  subject: z.string().trim().min(1, 'Bắt buộc').max(200),
  description: optionalText(10_000),
  customerId: z.string().uuid().nullish().transform((v) => v ?? null),
  category: optionalText(100),
  priority: z.enum(CASE_PRIORITIES).default('normal'),
  source: z.enum(CASE_SOURCES).default('manual'),
  assigneeUserId: z.string().uuid().nullish().transform((v) => v ?? null),
  interactionId: z.string().uuid().nullish().transform((v) => v ?? null),
});
export type CaseCreateParsed = z.infer<typeof caseCreateInput>;

/** Every field optional; `undefined` means "leave as is", `null` clears. */
export const caseUpdateInput = z
  .object({
    subject: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(10_000).nullable().optional(),
    customerId: z.string().uuid().nullable().optional(),
    category: z.string().trim().max(100).nullable().optional(),
    priority: z.enum(CASE_PRIORITIES).optional(),
    status: z.enum(CASE_STATUSES).optional(),
    assigneeUserId: z.string().uuid().nullable().optional(),
    comment: z.string().trim().max(10_000).optional(),
  })
  .refine((v) => Object.entries(v).some(([k, x]) => x !== undefined && (k !== 'comment' || !!x)), {
    message: 'Không có thay đổi',
  });
export type CaseUpdateParsed = z.infer<typeof caseUpdateInput>;

export const caseCommentInput = z.object({ body: z.string().trim().min(1, 'Bắt buộc').max(10_000) });

export const caseLinkInput = z.object({ interactionId: z.string().uuid() });

const csv = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []))
    .pipe(z.array(z.enum(values)));

export const caseListQuery = z.object({
  status: csv(CASE_STATUSES),
  priority: z.enum(CASE_PRIORITIES).optional(),
  assignee: z.union([z.enum(['me', 'unassigned']), z.string().uuid()]).optional(),
  customerId: z.string().uuid().optional(),
  overdue: z
    .enum(['1', '0', 'true', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  q: z.string().trim().max(200).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type CaseListParsed = z.infer<typeof caseListQuery>;

export const slaPoliciesInput = z
  .array(
    z.object({
      priority: z.enum(CASE_PRIORITIES),
      firstResponseMinutes: z.number().int().min(1).max(60 * 24 * 90),
      resolutionMinutes: z.number().int().min(1).max(60 * 24 * 365),
    }),
  )
  .min(1)
  .max(CASE_PRIORITIES.length)
  .refine((a) => new Set(a.map((p) => p.priority)).size === a.length, 'Mỗi mức ưu tiên chỉ một dòng')
  .refine((a) => a.every((p) => p.firstResponseMinutes <= p.resolutionMinutes), 'Phản hồi đầu phải trước hạn xử lý');

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Giờ dạng HH:MM');
const ranges = z
  .array(z.object({ start: hhmm, end: hhmm }).refine((r) => r.start < r.end, 'Giờ kết thúc phải sau giờ bắt đầu'))
  .max(4)
  .refine(
    (rs) => [...rs].sort((a, b) => a.start.localeCompare(b.start)).every((r, i, a) => i === 0 || a[i - 1].end <= r.start),
    'Các khoảng giờ trong ngày không được chồng nhau',
  );

export const slaSettingsInput = z.object({
  mode: z.enum(SLA_MODES),
  pauseWhenPending: z.boolean(),
  hours: z.object({
    week: z.object({
      '1': ranges.optional(),
      '2': ranges.optional(),
      '3': ranges.optional(),
      '4': ranges.optional(),
      '5': ranges.optional(),
      '6': ranges.optional(),
      '7': ranges.optional(),
    }),
    holidays: z
      .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD'))
      .max(400)
      .transform((a) => [...new Set(a)].sort()),
  }),
}).refine(
  (s) => s.mode === 'calendar' || Object.values(s.hours.week).some((r) => r && r.length > 0),
  'Chế độ giờ làm việc cần ít nhất một ngày làm việc',
);
