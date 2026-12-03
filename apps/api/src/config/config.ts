import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

/** Compose passes unset variables as empty strings. */
const blankAsUnset = <T extends z.ZodType>(t: T) => z.preprocess((v) => (v === '' ? undefined : v), t.optional());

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
  /**
   * Signs short-lived recording playback links. Required with more than one API
   * replica; otherwise a random per-process key is used.
   */
  CRM_RECORDING_TICKET_SECRET: blankAsUnset(z.string().min(32)),
  /** Fallback region for recordings whose Connect instance is unknown. */
  AWS_REGION: blankAsUnset(z.string()),
  /** S3-compatible endpoint override (MinIO, testing). Leave empty for AWS. */
  CRM_S3_ENDPOINT: blankAsUnset(z.string().url()),
  CRM_S3_FORCE_PATH_STYLE: bool.default(false),
  /** Base URL of the CRM for links sent to Amazon Connect (Task references). Defaults to the OIDC issuer's origin. */
  CRM_PUBLIC_URL: blankAsUnset(z.string().url()),
  /**
   * Keycloak Admin API (user and tenant management from the CRM). Internal base URL incl.
   * the relative path, e.g. http://keycloak:8080/auth. Disabled when the secret is unset.
   */
  KEYCLOAK_ADMIN_URL: blankAsUnset(z.string().url()),
  KEYCLOAK_REALM: z.string().default('crm'),
  KEYCLOAK_ADMIN_CLIENT_ID: z.string().default('crm-admin'),
  CRM_KEYCLOAK_ADMIN_SECRET: blankAsUnset(z.string().min(16)),
  /**
   * Encrypts channel secrets and tokens stored in the database (Zalo OA). Any string of
   * 32+ characters (openssl rand -base64 32). Must be the same for API and worker.
   */
  CRM_DATA_KEY: blankAsUnset(z.string().min(32)),
  /** Overridable for tests; defaults are Zalo's production endpoints. */
  ZALO_OPENAPI_URL: z.string().url().default('https://openapi.zalo.me'),
  ZALO_OAUTH_URL: z.string().url().default('https://oauth.zaloapp.com'),
  /** Zalo Notification Service (template messages). */
  ZALO_BUSINESS_URL: z.string().url().default('https://business.openapi.zalo.me'),
  /** Facebook Graph API (Messenger). */
  FACEBOOK_GRAPH_URL: z.string().url().default('https://graph.facebook.com/v21.0'),
  CRM_BOOTSTRAP_TENANT_SLUG: z.string().optional(),
  CRM_BOOTSTRAP_TENANT_NAME: z.string().optional(),
});

export type AppConfig = z.infer<typeof schema> & {
  publicUrl: string;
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
    publicUrl: (c.CRM_PUBLIC_URL ?? new URL(c.OIDC_ISSUER, 'http://localhost').origin).replace(/\/$/, ''),
    oidcJwksUrl: c.OIDC_JWKS_URL || `${c.OIDC_ISSUER.replace(/\/$/, '')}/protocol/openid-connect/certs`,
    oidcAllowedClients: c.OIDC_ALLOWED_CLIENTS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
  return cached;
}
