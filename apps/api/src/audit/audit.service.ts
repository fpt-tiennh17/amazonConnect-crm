import { Injectable, Logger } from '@nestjs/common';
import type { AuditLogDto, AuditVerifyResult, Page } from '@crm/shared';
import { desc, lt, sql } from 'drizzle-orm';
import { currentContext, requirePrincipal } from '../context/request-context';
import { TenantDb } from '../db/tenant-db.service';
import { auditLogs } from '../db/schema';

export interface AuditEntry {
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  statusCode?: number | null;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly tenantDb: TenantDb) {}

  /**
   * Appends an event for the current principal. Never throws: a failed audit write is
   * logged at error level so monitoring can alert on it.
   */
  async record(entry: AuditEntry): Promise<void> {
    const ctx = currentContext();
    const principal = ctx?.principal;
    if (!principal) {
      this.logger.warn(`Audit event "${entry.action}" dropped: no authenticated principal`);
      return;
    }
    try {
      await this.tenantDb.runForTenant(principal.tenant.id, (tx) =>
        tx.insert(auditLogs).values({
          tenantId: principal.tenant.id,
          actorUserId: principal.userId,
          actorLabel: principal.email ?? principal.displayName ?? principal.sub,
          action: entry.action,
          targetType: entry.targetType ?? null,
          targetId: entry.targetId ?? null,
          statusCode: entry.statusCode ?? null,
          ip: ctx.ip,
          userAgent: ctx.userAgent,
          requestId: ctx.requestId,
          metadata: entry.metadata ?? {},
        }),
      );
    } catch (err) {
      this.logger.error(`AUDIT WRITE FAILED for "${entry.action}": ${(err as Error).message}`);
    }
  }

  /**
   * Recomputes the tenant's hash chain. Detects edited, deleted, inserted or reordered
   * rows; deleting the newest rows is caught by comparing with the chain head, and by
   * comparing an exported head with a later one.
   */
  async verify(): Promise<AuditVerifyResult> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`
        with c as (
          select a.id, a.chain_seq, a.prev_hash, a.hash,
                 crm_audit_hash(a.prev_hash, a) as expected,
                 lag(a.hash) over (order by a.chain_seq) as prev_actual,
                 lag(a.chain_seq) over (order by a.chain_seq) as prev_seq
          from audit_logs a
          where a.tenant_id = ${p.tenant.id}
        ), bad as (
          select id, chain_seq,
                 case
                   when hash <> expected then 'Nội dung bản ghi đã bị thay đổi'
                   when chain_seq <> coalesce(prev_seq, 0) + 1 then 'Thiếu bản ghi trong chuỗi (đã bị xóa)'
                   when prev_hash is distinct from prev_actual then 'Liên kết với bản ghi trước không khớp'
                 end as reason
          from c
        )
        select (select count(*) from c)::int as checked,
               (select json_build_object('id', id::text, 'seq', chain_seq, 'reason', reason)
                  from bad where reason is not null order by chain_seq limit 1) as broken,
               (select json_build_object('seq', a.chain_seq, 'hash', a.hash, 'occurredAt', a.occurred_at)
                  from audit_logs a where a.tenant_id = ${p.tenant.id} order by a.chain_seq desc limit 1) as last,
               (select json_build_object('seq', h.seq, 'hash', h.hash)
                  from audit_chain_heads h where h.chain_key = ${p.tenant.id}::uuid) as head`);
      const r = res.rows[0] as {
        checked: number;
        broken: { id: string; seq: number; reason: string } | null;
        last: { seq: number; hash: string; occurredAt: string } | null;
        head: { seq: number; hash: string } | null;
      };
      let firstBroken = r.broken;
      if (!firstBroken && r.head && r.head.seq > 0 && (r.last?.seq !== r.head.seq || r.last?.hash !== r.head.hash)) {
        firstBroken = {
          id: '',
          seq: r.last?.seq ?? 0,
          reason: `Các bản ghi mới nhất đã bị xóa (chuỗi dừng ở #${r.last?.seq ?? 0}, đầu chuỗi là #${r.head.seq})`,
        };
      }
      return {
        ok: !firstBroken,
        checked: r.checked,
        head: r.last ? { seq: Number(r.last.seq), hash: r.last.hash, occurredAt: new Date(r.last.occurredAt).toISOString() } : null,
        firstBroken: firstBroken ? { ...firstBroken, seq: Number(firstBroken.seq) } : null,
        verifiedAt: new Date().toISOString(),
      };
    });
  }

  async list(cursor: number | undefined, limit: number): Promise<Page<AuditLogDto>> {
    const rows = await this.tenantDb.run((tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(cursor ? lt(auditLogs.id, cursor) : undefined)
        .orderBy(desc(auditLogs.id))
        .limit(limit + 1),
    );
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({
        id: String(r.id),
        occurredAt: r.occurredAt.toISOString(),
        actorUserId: r.actorUserId,
        actorLabel: r.actorLabel,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        statusCode: r.statusCode,
        ip: r.ip,
        metadata: r.metadata,
      })),
      nextCursor: rows.length > limit ? String(page[page.length - 1].id) : null,
    };
  }
}
