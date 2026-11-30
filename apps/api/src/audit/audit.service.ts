import { Injectable, Logger } from '@nestjs/common';
import type { AuditLogDto, Page } from '@crm/shared';
import { desc, lt } from 'drizzle-orm';
import { currentContext } from '../context/request-context';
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
