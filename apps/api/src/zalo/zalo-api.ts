import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Zalo Official Account Open API v3 / OAuth v4.
 * Docs: developers.zalo.me/docs/official-account
 */

export interface ZaloTokens {
  accessToken: string;
  refreshToken: string;
  /** seconds */
  expiresIn: number;
}

export class ZaloApiError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }

  /** Access token invalid or expired: refresh and retry. */
  get tokenProblem(): boolean {
    return this.code === -216 || this.code === -124 || this.code === -14014;
  }
}

/** Webhook signature: "mac=" + sha256(appId + rawBody + timestamp + oaSecretKey). */
export function zaloSignature(appId: string, rawBody: string, timestamp: string, oaSecretKey: string): string {
  return createHash('sha256').update(`${appId}${rawBody}${timestamp}${oaSecretKey}`, 'utf8').digest('hex');
}

export function verifyZaloSignature(
  header: string | undefined,
  appId: string,
  rawBody: string,
  timestamp: string,
  oaSecretKey: string,
): boolean {
  if (!header) return false;
  const got = header.replace(/^mac=/i, '').trim().toLowerCase();
  const want = zaloSignature(appId, rawBody, timestamp, oaSecretKey);
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

/** PKCE S256 challenge for a verifier. */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export class ZaloApi {
  constructor(
    private readonly openApiUrl: string,
    private readonly oauthUrl: string,
  ) {}

  permissionUrl(appId: string, redirectUri: string, challenge: string, state: string): string {
    const u = new URL('/v4/oa/permission', this.oauthUrl);
    u.searchParams.set('app_id', appId);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('state', state);
    return u.toString();
  }

  exchangeCode(appId: string, appSecret: string, code: string, verifier: string): Promise<ZaloTokens> {
    return this.token(appSecret, { app_id: appId, code, grant_type: 'authorization_code', code_verifier: verifier });
  }

  /** Refresh tokens are single-use: the response carries the next one. */
  refresh(appId: string, appSecret: string, refreshToken: string): Promise<ZaloTokens> {
    return this.token(appSecret, { app_id: appId, refresh_token: refreshToken, grant_type: 'refresh_token' });
  }

  async sendText(accessToken: string, userId: string, text: string): Promise<{ messageId: string }> {
    const body = await this.call(accessToken, 'POST', '/v3.0/oa/message/cs', {
      recipient: { user_id: userId },
      message: { text },
    });
    const data = body.data as { message_id?: string } | undefined;
    return { messageId: data?.message_id ?? '' };
  }

  async userProfile(accessToken: string, userId: string): Promise<{ displayName: string | null }> {
    const q = encodeURIComponent(JSON.stringify({ user_id: userId }));
    const body = await this.call(accessToken, 'GET', `/v3.0/oa/user/detail?data=${q}`);
    const data = body.data as { display_name?: string } | undefined;
    return { displayName: data?.display_name ?? null };
  }

  private async call(accessToken: string, method: string, path: string, json?: unknown): Promise<Record<string, unknown>> {
    const res = await fetch(new URL(path, this.openApiUrl), {
      method,
      headers: { access_token: accessToken, ...(json ? { 'content-type': 'application/json' } : {}) },
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const code = Number(body.error ?? (res.ok ? 0 : -1));
    if (code !== 0) throw new ZaloApiError(code, String(body.message ?? `HTTP ${res.status}`));
    return body;
  }

  private async token(appSecret: string, form: Record<string, string>): Promise<ZaloTokens> {
    const res = await fetch(new URL('/v4/oa/access_token', this.oauthUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', secret_key: appSecret },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!body.access_token || !body.refresh_token) {
      const code = Number(body.error ?? -1);
      throw new ZaloApiError(code, String(body.error_description ?? body.message ?? body.error_name ?? `HTTP ${res.status}`));
    }
    return {
      accessToken: String(body.access_token),
      refreshToken: String(body.refresh_token),
      expiresIn: Number(body.expires_in ?? 90000),
    };
  }
}
