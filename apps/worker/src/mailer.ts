import nodemailer, { type Transporter } from 'nodemailer';
import type { Pool } from 'pg';
import { withPlatform } from './ctr-consumer';

interface Pending {
  id: string;
  title: string;
  body: string | null;
  link: string | null;
  email: string | null;
  notify_email: boolean;
  tenant_name: string;
}

export interface MailerOptions {
  /** smtp://user:pass@host:587 or smtps://...; empty disables e-mail. */
  smtpUrl: string | undefined;
  from: string;
  publicUrl: string | undefined;
  intervalMs?: number;
}

export function renderEmail(n: Pick<Pending, 'title' | 'body' | 'link' | 'tenant_name'>, publicUrl: string | undefined) {
  const url = n.link && publicUrl ? `${publicUrl.replace(/\/$/, '')}${n.link}` : null;
  const text = [n.body, url ? `Mở trong CRM: ${url}` : null, '', `— ${n.tenant_name} CRM (thư tự động, vui lòng không trả lời)`]
    .filter((l) => l !== null)
    .join('\n');
  return { subject: `[CRM] ${n.title}`, text };
}

/**
 * E-mails in-app notifications. Without SMTP (or with e-mail turned off for the tenant,
 * or a user without address) notifications are marked "skipped" so they do not pile up.
 */
export class Mailer {
  private readonly transport: Transporter | null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private sent = 0;
  private failed = 0;
  private lastRunAt: Date | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly options: MailerOptions,
  ) {
    this.transport = options.smtpUrl ? nodemailer.createTransport(options.smtpUrl) : null;
  }

  get configured(): boolean {
    return this.transport !== null;
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs ?? 15_000);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.transport?.close();
  }

  status() {
    return {
      ok: this.lastError === null,
      configured: this.configured,
      intervalSec: Math.round((this.options.intervalMs ?? 15_000) / 1000),
      lastRunAt: this.lastRunAt,
      sent: this.sent,
      failed: this.failed,
      lastError: this.lastError,
    };
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    let tickError: string | null = null;
    try {
      await withPlatform(this.pool, async (c) => {
        const r = await c.query<Pending>(
          `select n.id, n.title, n.body, n.link, u.email, t.notify_email, t.name as tenant_name
             from notifications n
             join users u on u.id = n.user_id
             join tenants t on t.id = n.tenant_id
            where n.email_status = 'pending'
            order by n.created_at
            limit 50
              for update of n skip locked`,
        );
        for (const n of r.rows) {
          if (!this.transport || !n.notify_email || !n.email) {
            await c.query(`update notifications set email_status = 'skipped' where id = $1`, [n.id]);
            continue;
          }
          try {
            await this.transport.sendMail({ from: this.options.from, to: n.email, ...renderEmail(n, this.options.publicUrl) });
            await c.query(`update notifications set email_status = 'sent' where id = $1`, [n.id]);
            this.sent++;
          } catch (err) {
            const msg = (err as Error).message.slice(0, 500);
            await c.query(`update notifications set email_status = 'failed', email_error = $2 where id = $1`, [n.id, msg]);
            this.failed++;
            tickError = msg;
          }
        }
      });
      this.lastError = tickError;
    } catch (err) {
      this.lastError = (err as Error).message;
      console.error(`[mailer] ${this.lastError}`);
    } finally {
      this.lastRunAt = new Date();
      this.running = false;
    }
  }
}
