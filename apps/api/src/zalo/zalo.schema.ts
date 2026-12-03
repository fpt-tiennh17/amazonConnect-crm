import { z } from 'zod';

const secret = z
  .string()
  .trim()
  .max(4000)
  .nullish()
  .transform((v) => v || null);

export const zaloAccountInput = z.object({
  name: z.string().trim().min(1).max(200),
  oaId: z.string().trim().regex(/^\d{3,40}$/, 'OA ID là dãy số'),
  appId: z.string().trim().regex(/^\d{3,40}$/, 'App ID là dãy số'),
  appSecret: secret,
  oaSecretKey: secret,
  refreshToken: secret,
  simulated: z.boolean().optional(),
});
export type ZaloAccountParsed = z.infer<typeof zaloAccountInput>;

export const zaloReplyInput = z.object({ text: z.string().trim().min(1).max(2000) });

export const zaloLinkInput = z.object({ customerId: z.string().uuid() });

export const zaloListQuery = z.object({
  view: z.enum(['waiting', 'mine', 'open', 'recent']).default('open'),
  accountId: z.string().uuid().optional(),
});

export const zaloSimulateInput = z.object({
  accountId: z.string().uuid(),
  zaloUserId: z
    .string()
    .trim()
    .regex(/^[0-9]{3,40}$/)
    .optional(),
  displayName: z.string().trim().max(100).optional(),
  text: z.string().trim().min(1).max(2000),
});
