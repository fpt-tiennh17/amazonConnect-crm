import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ZaloAccountDto, ZaloAccountStatus } from '@crm/shared';
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { SecretBox } from '../common/secret-box';
import { loadConfig } from '../config/config';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import type { ZaloAccountParsed } from './zalo.schema';
import { pkceChallenge, ZaloApi, ZaloApiError } from './zalo-api';

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

/** Refresh the access token when it expires within this window. */
const REFRESH_MARGIN_MS = 10 * 60_000;
const OAUTH_TTL_MS = 15 * 60_000;

export interface ZaloAccountRow {
  id: string;
  tenant_id: string;
  name: string;
  oa_id: string;
  app_id: string;
  app_secret_enc: string | null;
  oa_secret_key_enc: string | null;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expires_at: Date | null;
  webhook_token: string;
  simulated: boolean;
  status: ZaloAccountStatus;
}

/**
 * Zalo OA connections: credentials (encrypted with CRM_DATA_KEY), OAuth v4 + PKCE,
 * and access tokens (refreshed here when needed and by the worker in the background).
 */
@Injectable()
export class ZaloAccountsService {
  private readonly logger = new Logger(ZaloAccountsService.name);
  private readonly cfg = loadConfig();
  readonly api = new ZaloApi(this.cfg.ZALO_OPENAPI_URL, this.cfg.ZALO_OAUTH_URL);
  private boxInstance: SecretBox | null = null;

  constructor(private readonly tenantDb: TenantDb) {}

  get box(): SecretBox {
    if (!this.cfg.CRM_DATA_KEY) {
      throw new ServiceUnavailableException('Máy chủ chưa đặt CRM_DATA_KEY (khóa mã hóa thông tin kênh)');
    }
    return (this.boxInstance ??= new SecretBox(this.cfg.CRM_DATA_KEY));
  }

  get simulatorEnabled(): boolean {
    return this.cfg.CRM_ENABLE_CCP_SIMULATOR;
  }

  get crmUrl(): string {
    return this.cfg.publicUrl;
  }

  webhookUrl(token: string): string {
    return `${this.cfg.publicUrl}/api/webhooks/zalo/${token}`;
  }

  get oauthCallbackUrl(): string {
    return `${this.cfg.publicUrl}/api/zalo/oauth/callback`;
  }

  async list(): Promise<ZaloAccountDto[]> {
    return this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`select * from zalo_accounts order by name`);
      return (res.rows as Row[]).map((r) => this.toDto(r));
    });
  }

  async create(input: ZaloAccountParsed): Promise<ZaloAccountDto> {
    const p = requirePrincipal();
    if (input.simulated && !this.simulatorEnabled) throw new BadRequestException('Chế độ giả lập đang tắt trên máy chủ');
    if (!input.simulated && (!input.appSecret || !input.oaSecretKey)) {
      throw new BadRequestException('Nhập App secret và OA secret key của ứng dụng Zalo');
    }
    const enc = (v: string | null | undefined) => (v ? this.box.seal(v) : null);
    try {
      return await this.tenantDb.run(async (tx) => {
        const res = await tx.execute(sql`
          insert into zalo_accounts (tenant_id, name, oa_id, app_id, app_secret_enc, oa_secret_key_enc, refresh_token_enc,
                                     token_expires_at, webhook_token, simulated, status)
          values (${p.tenant.id}, ${input.name}, ${input.oaId}, ${input.appId}, ${enc(input.appSecret)}, ${enc(input.oaSecretKey)},
                  ${enc(input.refreshToken)}, ${input.refreshToken ? new Date(0) : null}, ${randomBytes(24).toString('base64url')},
                  ${!!input.simulated}, ${input.simulated ? 'active' : 'pending'})
          returning *`);
        return this.toDto(res.rows[0] as Row);
      });
    } catch (e) {
      if ((e as { cause?: { code?: string }; code?: string }).cause?.code === '23505' || (e as { code?: string }).code === '23505') {
        throw new ConflictException('OA này đã được khai báo');
      }
      throw e;
    }
  }

  async update(id: string, input: ZaloAccountParsed): Promise<ZaloAccountDto> {
    const enc = (v: string | null | undefined) => (v ? this.box.seal(v) : null);
    return this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`
        update zalo_accounts set name = ${input.name}, oa_id = ${input.oaId}, app_id = ${input.appId},
               app_secret_enc = coalesce(${enc(input.appSecret)}, app_secret_enc),
               oa_secret_key_enc = coalesce(${enc(input.oaSecretKey)}, oa_secret_key_enc),
               refresh_token_enc = coalesce(${enc(input.refreshToken)}, refresh_token_enc),
               -- a new manual refresh token: force a refresh on next use
               token_expires_at = case when ${!!input.refreshToken} then 'epoch'::timestamptz else token_expires_at end,
               status = case when ${!!input.refreshToken} and not simulated then 'pending' else status end,
               updated_at = now()
         where id = ${id}::uuid returning *`);
      if (!res.rows.length) throw new NotFoundException('Không tìm thấy OA');
      return this.toDto(res.rows[0] as Row);
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<ZaloAccountDto> {
    return this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`
        update zalo_accounts set status = case when ${enabled} then (case when simulated or access_token_enc is not null
                                                                     then 'active' else 'pending' end)
                                               else 'disabled' end, updated_at = now()
         where id = ${id}::uuid returning *`);
      if (!res.rows.length) throw new NotFoundException('Không tìm thấy OA');
      return this.toDto(res.rows[0] as Row);
    });
  }

  async remove(id: string): Promise<{ id: string }> {
    return this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`delete from zalo_accounts where id = ${id}::uuid returning id`);
      if (!res.rows.length) throw new NotFoundException('Không tìm thấy OA');
      return { id };
    });
  }

  /** Starts "Kết nối Zalo OA": returns the Zalo permission URL (OAuth v4 + PKCE). */
  async oauthUrl(id: string): Promise<{ url: string; callbackUrl: string }> {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(24).toString('base64url');
    const acc = await this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`
        update zalo_accounts set oauth_state = ${state}, oauth_verifier_enc = ${this.box.seal(verifier)}, oauth_started_at = now()
         where id = ${id}::uuid and not simulated returning app_id`);
      return res.rows[0] as Row | undefined;
    });
    if (!acc) throw new NotFoundException('Không tìm thấy OA (OA giả lập không cần kết nối)');
    return {
      url: this.api.permissionUrl(String(acc.app_id), this.oauthCallbackUrl, pkceChallenge(verifier), state),
      callbackUrl: this.oauthCallbackUrl,
    };
  }

  /** Public OAuth callback: exchanges the code; returns where to send the browser. */
  async oauthCallback(state: string, code: string, oaId: string | undefined): Promise<string> {
    const back = (q: string) => `${this.cfg.publicUrl}/admin/channels?${q}`;
    return this.tenantDb.runAsPlatform(async (tx) => {
      const res = await tx.execute(sql`select * from zalo_accounts where oauth_state = ${state} for update`);
      const acc = res.rows[0] as unknown as (ZaloAccountRow & { oauth_verifier_enc: string; oauth_started_at: Date }) | undefined;
      if (!acc || !acc.oauth_started_at || Date.now() - new Date(acc.oauth_started_at).getTime() > OAUTH_TTL_MS) {
        return back('zalo=expired');
      }
      try {
        if (oaId && oaId !== acc.oa_id) throw new ZaloApiError(-1, `Đã cấp quyền cho OA ${oaId}, khác OA ${acc.oa_id} đã khai báo`);
        const t = await this.api.exchangeCode(
          acc.app_id,
          this.box.open(acc.app_secret_enc!),
          code,
          this.box.open(acc.oauth_verifier_enc),
        );
        await this.storeTokens(tx, acc.id, t.accessToken, t.refreshToken, t.expiresIn);
        await tx.execute(sql`update zalo_accounts set oauth_state = null, oauth_verifier_enc = null where id = ${acc.id}`);
        return back('zalo=connected');
      } catch (err) {
        const msg = (err as Error).message.slice(0, 500);
        await tx.execute(sql`
          update zalo_accounts set status = 'error', last_error = ${msg}, oauth_state = null, oauth_verifier_enc = null
           where id = ${acc.id}`);
        return back('zalo=error');
      }
    });
  }

  /**
   * A valid access token for the account, refreshing it under a row lock if it is about
   * to expire (refresh tokens are single-use, so concurrent refreshes must not race).
   */
  async accessToken(accountId: string, force = false): Promise<string> {
    return this.tenantDb.runAsPlatform(async (tx) => {
      const res = await tx.execute(sql`select * from zalo_accounts where id = ${accountId}::uuid for update`);
      const acc = res.rows[0] as unknown as ZaloAccountRow | undefined;
      if (!acc) throw new NotFoundException('Không tìm thấy OA');
      const valid = acc.access_token_enc && acc.token_expires_at && new Date(acc.token_expires_at).getTime() - Date.now() > REFRESH_MARGIN_MS;
      if (valid && !force) return this.box.open(acc.access_token_enc!);
      if (!acc.refresh_token_enc || !acc.app_secret_enc) {
        throw new BadRequestException('OA chưa được kết nối: bấm "Kết nối Zalo OA" trong cấu hình kênh');
      }
      try {
        const t = await this.api.refresh(acc.app_id, this.box.open(acc.app_secret_enc), this.box.open(acc.refresh_token_enc));
        await this.storeTokens(tx, acc.id, t.accessToken, t.refreshToken, t.expiresIn);
        return t.accessToken;
      } catch (err) {
        const msg = `Làm mới token thất bại: ${(err as Error).message}`.slice(0, 500);
        this.logger.warn(`Zalo account ${acc.id}: ${msg}`);
        await tx.execute(sql`update zalo_accounts set status = 'error', last_error = ${msg} where id = ${acc.id}`);
        throw new ServiceUnavailableException('Không làm mới được token Zalo OA: cần kết nối lại OA');
      }
    });
  }

  private async storeTokens(tx: Tx, id: string, access: string, refresh: string, expiresIn: number): Promise<void> {
    await tx.execute(sql`
      update zalo_accounts set access_token_enc = ${this.box.seal(access)}, refresh_token_enc = ${this.box.seal(refresh)},
             token_expires_at = now() + make_interval(secs => ${expiresIn}), status = 'active', last_error = null,
             updated_at = now()
       where id = ${id}::uuid`);
  }

  toDto(r: Row): ZaloAccountDto {
    return {
      id: String(r.id),
      name: String(r.name),
      oaId: String(r.oa_id),
      appId: String(r.app_id),
      simulated: Boolean(r.simulated),
      status: r.status as ZaloAccountStatus,
      lastError: (r.last_error as string) ?? null,
      lastEventAt: iso(r.last_event_at),
      tokenExpiresAt: iso(r.token_expires_at),
      hasAppSecret: !!r.app_secret_enc,
      hasOaSecretKey: !!r.oa_secret_key_enc,
      hasRefreshToken: !!r.refresh_token_enc,
      webhookUrl: this.webhookUrl(String(r.webhook_token)),
      oauthCallbackUrl: this.oauthCallbackUrl,
      createdAt: iso(r.created_at)!,
    };
  }
}
