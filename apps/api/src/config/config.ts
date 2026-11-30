import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  /** Public issuer as it appears in tokens, e.g. https://crm.example.com/auth/realms/crm */
  OIDC_ISSUER: z.string().min(1),
  /** Where the API fetches signing keys. Defaults to <issuer>/protocol/openid-connect/certs. */
  OIDC_JWKS_URL: z.string().optional(),
  /** Comma-separated client ids (azp claim) whose tokens the API accepts. */
  OIDC_ALLOWED_CLIENTS: z.string().default('crm-web'),
  TRUST_PROXY: bool.default(true),
  /**
   * Lets agents generate simulated contacts from the softphone panel (demos, training,
   * testing without an Amazon Connect instance). Simulated records are flagged as such.
   */
  CRM_ENABLE_CCP_SIMULATOR: bool.default(false),
  CRM_BOOTSTRAP_TENANT_SLUG: z.string().optional(),
  CRM_BOOTSTRAP_TENANT_NAME: z.string().optional(),
});

export type AppConfig = z.infer<typeof schema> & {
  oidcJwksUrl: string;
  oidcAllowedClients: string[];
};

let cached: AppConfig | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (cached) return cached;
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const c = parsed.data;
  cached = {
    ...c,
    oidcJwksUrl: c.OIDC_JWKS_URL || `${c.OIDC_ISSUER.replace(/\/$/, '')}/protocol/openid-connect/certs`,
    oidcAllowedClients: c.OIDC_ALLOWED_CLIENTS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
  return cached;
}
