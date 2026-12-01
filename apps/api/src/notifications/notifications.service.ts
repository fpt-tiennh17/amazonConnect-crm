import { Injectable, NotFoundException } from '@nestjs/common';
import type { NotificationDto, NotificationKind, NotificationPage, NotificationSettings } from '@crm/shared';
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { notifications, systemComponents, tenants } from '../db/schema';

export interface NewNotification {
  kind: NotificationKind;
  title: string;
  body?: string | null;
  link?: string | null;
}

type Row = typeof notifications.$inferSelect;

function toDto(r: Row): NotificationDto {
  return {
    id: r.id,
    kind: r.kind as NotificationKind,
    title: r.title,
    body: r.body,
    link: r.link,
    readAt: r.readAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

function encodeCursor(r: Row): string {
  return Buffer.from(`${r.createdAt.toISOString()}|${r.id}`).toString('base64url');
}

/**
 * In-app notifications of the current user. The worker e-mails them (if SMTP is set up)
 * and raises SLA notifications; the API raises the ones caused by a user action.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly tenantDb: TenantDb) {}

  /** Inside the caller's transaction, so the notification exists only if the change commits. */
  async notifyTx(tx: Tx, userIds: (string | null | undefined)[], n: NewNotification): Promise<void> {
    const p = requirePrincipal();
    const targets = [...new Set(userIds.filter((u): u is string => !!u && u !== p.userId))];
    if (!targets.length) return;
    await tx.insert(notifications).values(
      targets.map((userId) => ({
        tenantId: p.tenant.id,
        userId,
        kind: n.kind,
        title: n.title,
        body: n.body ?? null,
        link: n.link ?? null,
      })),
    );
  }

  async list(cursor: string | undefined, limit: number, unreadOnly: boolean): Promise<NotificationPage> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const where = [eq(notifications.userId, p.userId)];
      if (unreadOnly) where.push(isNull(notifications.readAt));
      if (cursor) {
        const [ts, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
        const at = new Date(ts);
        if (id && !Number.isNaN(at.getTime())) {
          where.push(or(lt(notifications.createdAt, at), and(eq(notifications.createdAt, at), lt(notifications.id, id)))!);
        }
      }
      const rows = await tx
        .select()
        .from(notifications)
        .where(and(...where))
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: page.map(toDto),
        unread: await this.unreadTx(tx, p.userId),
        nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null,
      };
    });
  }

  async unread(): Promise<{ unread: number }> {
    const p = requirePrincipal();
    return { unread: await this.tenantDb.run((tx) => this.unreadTx(tx, p.userId)) };
  }

  async markRead(ids: string[] | 'all'): Promise<{ unread: number }> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const where = [eq(notifications.userId, p.userId), isNull(notifications.readAt)];
      if (ids !== 'all') where.push(inArray(notifications.id, ids));
      const updated = await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(...where))
        .returning({ id: notifications.id });
      if (ids !== 'all' && ids.length === 1 && !updated.length) {
        const [own] = await tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(and(eq(notifications.id, ids[0]), eq(notifications.userId, p.userId)))
          .limit(1);
        if (!own) throw new NotFoundException('Không tìm thấy thông báo');
      }
      return { unread: await this.unreadTx(tx, p.userId) };
    });
  }

  async settings(): Promise<NotificationSettings> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [t] = await tx.select({ notifyEmail: tenants.notifyEmail }).from(tenants).where(eq(tenants.id, p.tenant.id));
      const [m] = await tx.select().from(systemComponents).where(eq(systemComponents.component, 'mailer'));
      return { notifyEmail: t?.notifyEmail ?? true, smtpConfigured: m?.detail?.configured === true };
    });
  }

  async setSettings(input: { notifyEmail: boolean }): Promise<NotificationSettings> {
    const p = requirePrincipal();
    await this.tenantDb.run((tx) =>
      tx.update(tenants).set({ notifyEmail: input.notifyEmail }).where(eq(tenants.id, p.tenant.id)),
    );
    return this.settings();
  }

  private async unreadTx(tx: Tx, userId: string): Promise<number> {
    const [r] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    return r?.n ?? 0;
  }
}
