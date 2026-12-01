import type { Pool } from 'pg';
import { withPlatform } from './ctr-consumer';
import { SecretBox } from './secret-box';

/** Refresh when the access token (about 25 h) has less than this left. */
const REFRESH_AHEAD = "interval '3 hours'";

interface AccountRow {
  id: string;
  app_id: string;
  app_secret_enc: string;
  refresh_token_enc: string;
}

/**
 * Keeps Zalo OA tokens alive. Refresh tokens are single-use and expire after about
 * three months, so an OA with no traffic still has to be refreshed regularly.
 * Rows are locked (SKIP LOCKED) so the API and several workers never use the same
 * refresh token twice.
 */
export class ZaloTokenRefresher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastRunAt: Date | null = null;
  private lastError: string | null = null;
  private refreshed = 0;
  private readonly box: SecretBox | null;

  constructor(
    private readonly pool: Pool,
    dataKey: string | undefined,
    private readonly oauthUrl = 'https://oauth.zaloapp.com',
    private readonly intervalMs = 10 * 60_000,
  ) {
    this.box = dataKey && dataKey.length >= 32 ? new SecretBox(dataKey) : null;
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  status() {
    return {
      ok: this.lastError === null,
      configured: this.box !== null,
      intervalSec: Math.round(this.intervalMs / 1000),
      lastRunAt: this.lastRunAt,
      refreshed: this.refreshed,
      lastError: this.lastError,
    };
  }

  async tick(): Promise<void> {
    if (this.running || !this.box) return;
    this.running = true;
    let tickError: string | null = null;
    try {
      for (;;) {
        // One account per transaction: the row lock is held only while refreshing it.
        const done = await withPlatform(this.pool, async (c) => {
          const r = await c.query<AccountRow>(
            `select id, app_id, app_secret_enc, refresh_token_enc from zalo_accounts
              where not simulated and status in ('active', 'pending')
                and refresh_token_enc is not null and app_secret_enc is not null
                and (token_expires_at is null or token_expires_at < now() + ${REFRESH_AHEAD})
              order by token_expires_at nulls first
              limit 1 for update skip locked`,
          );
          const acc = r.rows[0];
          if (!acc) return true;
          try {
            const t = await this.refresh(acc);
            await c.query(
              `update zalo_accounts set access_token_enc = $2, refresh_token_enc = $3,
                      token_expires_at = now() + make_interval(secs => $4), status = 'active', last_error = null, updated_at = now()
                where id = $1`,
              [acc.id, this.box!.seal(t.access), this.box!.seal(t.refresh), t.expiresIn],
            );
            this.refreshed++;
          } catch (err) {
            const msg = `Làm mới token thất bại: ${(err as Error).message}`.slice(0, 500);
            tickError = msg;
            await c.query(`update zalo_accounts set status = 'error', last_error = $2, updated_at = now() where id = $1`, [
              acc.id,
              msg,
            ]);
          }
          return false;
        });
        if (done) break;
      }
      this.lastError = tickError;
    } catch (err) {
      this.lastError = (err as Error).message;
      console.error(`[zalo] ${this.lastError}`);
    } finally {
      this.lastRunAt = new Date();
      this.running = false;
    }
  }

  private async refresh(acc: AccountRow): Promise<{ access: string; refresh: string; expiresIn: number }> {
    const res = await fetch(new URL('/v4/oa/access_token', this.oauthUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', secret_key: this.box!.open(acc.app_secret_enc) },
      body: new URLSearchParams({
        app_id: acc.app_id,
        refresh_token: this.box!.open(acc.refresh_token_enc),
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!body.access_token || !body.refresh_token) {
      throw new Error(String(body.error_description ?? body.message ?? body.error_name ?? `HTTP ${res.status}`));
    }
    return { access: String(body.access_token), refresh: String(body.refresh_token), expiresIn: Number(body.expires_in ?? 90000) };
  }
}
