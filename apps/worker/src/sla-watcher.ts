import type { Pool } from 'pg';
import { withPlatform } from './ctr-consumer';

/**
 * Raises case SLA notifications once per case and target:
 *  - resolution at risk (less than 20% of the window, at most 1h, left) -> assignee, or supervisors if unassigned;
 *  - resolution breached -> assignee and supervisors;
 *  - first response breached -> assignee, or supervisors if unassigned.
 * Paused cases (pending on the customer) are skipped. The API clears the flags when a due time moves.
 */
export const SLA_RULES = [
  {
    kind: 'case_sla_at_risk',
    flag: 'sla_warned_at',
    when: `resolution_due_at >= now()
           and resolution_due_at - now() <= least(interval '1 hour', (resolution_due_at - created_at) * 0.2)`,
    title: `' sắp trễ hạn xử lý'`,
    supervisorsAlways: false,
  },
  {
    kind: 'case_sla_breached',
    flag: 'sla_breach_notified_at',
    when: `resolution_due_at < now()`,
    title: `' đã trễ hạn xử lý'`,
    supervisorsAlways: true,
  },
  {
    kind: 'case_first_response_breached',
    flag: 'first_response_breach_notified_at',
    when: `first_responded_at is null and first_response_due_at < now()`,
    title: `' đã trễ hạn phản hồi đầu'`,
    supervisorsAlways: false,
  },
] as const;

export function slaRuleSql(rule: (typeof SLA_RULES)[number]): string {
  // A breach also counts as the warning, so a late case does not get both.
  const alsoWarn = rule.kind === 'case_sla_breached' ? ', sla_warned_at = coalesce(sla_warned_at, now())' : '';
  return `
    with c as (
      update cases set ${rule.flag} = now()${alsoWarn}
       where status in ('new', 'open', 'pending')
         and sla_paused_at is null
         and ${rule.flag} is null
         and ${rule.when}
      returning id, tenant_id, number, subject, assignee_user_id
    ), r as (
      select c.*, c.assignee_user_id as user_id from c where c.assignee_user_id is not null
      union
      select c.*, u.id as user_id
        from c join users u on u.tenant_id = c.tenant_id and u.roles && array['supervisor', 'tenant_admin']::text[]
       where ${rule.supervisorsAlways ? 'true' : 'c.assignee_user_id is null'}
    ), n as (
      insert into notifications (tenant_id, user_id, kind, title, body, link)
      select tenant_id, user_id, '${rule.kind}', 'CASE-' || lpad(number::text, 6, '0') || ${rule.title}, subject, '/cases/' || id
        from r
      returning 1
    )
    select (select count(*) from c)::int as cases, (select count(*) from n)::int as notified`;
}

export class SlaWatcher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastRunAt: Date | null = null;
  private lastError: string | null = null;
  private notified = 0;

  constructor(
    private readonly pool: Pool,
    private readonly intervalMs = 60_000,
  ) {}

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
      intervalSec: Math.round(this.intervalMs / 1000),
      lastRunAt: this.lastRunAt,
      notified: this.notified,
      lastError: this.lastError,
    };
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await withPlatform(this.pool, async (c) => {
        for (const rule of SLA_RULES) {
          const r = await c.query<{ cases: number; notified: number }>(slaRuleSql(rule));
          this.notified += r.rows[0]?.notified ?? 0;
        }
      });
      this.lastError = null;
    } catch (err) {
      this.lastError = (err as Error).message;
      console.error(`[sla] ${this.lastError}`);
    } finally {
      this.lastRunAt = new Date();
      this.running = false;
    }
  }
}
