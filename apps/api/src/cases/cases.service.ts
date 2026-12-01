import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  DEFAULT_SLA_POLICIES,
  formatCaseNumber,
  OPEN_CASE_STATUSES,
  parseCaseNumber,
  Permission,
  hasPermission,
  normalizeSlaSettings,
  slaDueAt,
  slaMinutesBetween,
  type CaseActivityDto,
  type CaseDto,
  type CasePriority,
  type CaseStatus,
  type CaseSummaryDto,
  type Page,
  type SlaPolicy,
  type SlaSettings,
  type UserRef,
} from '@crm/shared';
import { and, asc, desc, eq, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { requirePrincipal, type Principal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import {
  caseActivities,
  caseCounters,
  caseInteractions,
  cases,
  caseSlaPolicies,
  customers,
  interactions,
  tenants,
  users,
} from '../db/schema';
import { CustomersService } from '../customers/customers.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { CaseCreateParsed, CaseListParsed, CaseUpdateParsed } from './case.schema';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assignee = alias(users, 'assignee');
const actor = alias(users, 'actor');
const userName = (u: { displayName: AnyPgColumn; email: AnyPgColumn }) =>
  sql<string | null>`coalesce(${u.displayName}, ${u.email})`;

const summarySelection = {
  c: cases,
  customerName: customers.fullName,
  assigneeName: userName(assignee),
};

type SummaryRow = { c: typeof cases.$inferSelect; customerName: string | null; assigneeName: string | null };

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

function toSummary(r: SummaryRow): CaseSummaryDto {
  const c = r.c;
  return {
    id: c.id,
    number: c.number,
    subject: c.subject,
    category: c.category,
    priority: c.priority as CasePriority,
    status: c.status as CaseStatus,
    source: c.source as CaseSummaryDto['source'],
    customer: c.customerId ? { id: c.customerId, name: r.customerName ?? '—' } : null,
    assignee: c.assigneeUserId ? { id: c.assigneeUserId, name: r.assigneeName ?? '—' } : null,
    firstResponseDueAt: iso(c.firstResponseDueAt),
    firstRespondedAt: iso(c.firstRespondedAt),
    resolutionDueAt: iso(c.resolutionDueAt),
    resolvedAt: iso(c.resolvedAt),
    slaPausedAt: iso(c.slaPausedAt),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

function encodeCursor(c: { updatedAt: Date; id: string }): string {
  return Buffer.from(`${c.updatedAt.toISOString()}|${c.id}`).toString('base64url');
}

function decodeCursor(cursor: string): { updatedAt: Date; id: string } {
  const [ts, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const updatedAt = new Date(ts);
  if (!id || !UUID_RE.test(id) || Number.isNaN(updatedAt.getTime())) throw new BadRequestException('cursor không hợp lệ');
  return { updatedAt, id };
}

const supervises = (p: Principal) => hasPermission(p.roles, Permission.CaseSupervise);

/** Agents work cases that are theirs, unassigned, or that they opened; supervisors work any. */
function canEdit(p: Principal, c: typeof cases.$inferSelect): boolean {
  if (supervises(p)) return true;
  if (c.status === 'closed') return false;
  return c.assigneeUserId === null || c.assigneeUserId === p.userId || c.createdBy === p.userId;
}

type ActivityKind = CaseActivityDto['kind'];

@Injectable()
export class CasesService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly customers: CustomersService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(q: CaseListParsed): Promise<Page<CaseSummaryDto>> {
    const p = requirePrincipal();
    const where: SQL[] = [];
    if (q.status.length) where.push(inArray(cases.status, q.status));
    if (q.priority) where.push(eq(cases.priority, q.priority));
    if (q.assignee === 'me') where.push(eq(cases.assigneeUserId, p.userId));
    else if (q.assignee === 'unassigned') where.push(isNull(cases.assigneeUserId));
    else if (q.assignee) where.push(eq(cases.assigneeUserId, q.assignee));
    if (q.customerId) where.push(eq(cases.customerId, q.customerId));
    if (q.overdue) {
      where.push(
        inArray(cases.status, [...OPEN_CASE_STATUSES]),
        isNull(cases.slaPausedAt),
        lt(cases.resolutionDueAt, sql`now()`),
      );
    }
    if (q.q) {
      const n = parseCaseNumber(q.q);
      const like = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      where.push(
        n !== null
          ? or(eq(cases.number, n), ilike(cases.subject, like))!
          : or(ilike(cases.subject, like), ilike(customers.fullName, like))!,
      );
    }
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      where.push(
        or(lt(cases.updatedAt, c.updatedAt), and(eq(cases.updatedAt, c.updatedAt), lt(cases.id, c.id)))!,
      );
    }
    const rows = await this.tenantDb.run((tx) =>
      this.summaryQuery(tx)
        .where(where.length ? and(...where) : undefined)
        .orderBy(desc(cases.updatedAt), desc(cases.id))
        .limit(q.limit + 1),
    );
    const page = rows.slice(0, q.limit);
    return {
      items: page.map(toSummary),
      nextCursor: rows.length > q.limit ? encodeCursor(page[page.length - 1].c) : null,
    };
  }

  async get(id: string): Promise<CaseDto> {
    return this.tenantDb.run((tx) => this.getTx(tx, id));
  }

  async create(input: CaseCreateParsed): Promise<CaseDto> {
    const p = requirePrincipal();
    if (input.assigneeUserId && input.assigneeUserId !== p.userId && !supervises(p)) {
      throw new ForbiddenException('Chỉ giám sát viên được giao case cho người khác');
    }
    return this.tenantDb.run(async (tx) => {
      let customerId = input.customerId;
      if (customerId && !(await this.customers.exists(tx, customerId))) {
        throw new BadRequestException('Không tìm thấy khách hàng');
      }
      if (input.assigneeUserId) await this.requireUser(tx, input.assigneeUserId);
      if (input.interactionId) {
        const [i] = await tx
          .select({ customerId: interactions.customerId })
          .from(interactions)
          .where(eq(interactions.id, input.interactionId))
          .limit(1);
        if (!i) throw new BadRequestException('Không tìm thấy tương tác');
        customerId ??= i.customerId;
      }

      const [counter] = await tx
        .insert(caseCounters)
        .values({ tenantId: p.tenant.id, lastNumber: 1 })
        .onConflictDoUpdate({ target: caseCounters.tenantId, set: { lastNumber: sql`${caseCounters.lastNumber} + 1` } })
        .returning({ n: caseCounters.lastNumber });

      const now = new Date();
      const sla = await this.policy(tx, input.priority);
      const clock = await this.slaClock(tx);
      // A case opened while talking to the customer has had its first response already.
      const respondedLive = input.source === 'phone' && !!input.interactionId;
      const [row] = await tx
        .insert(cases)
        .values({
          tenantId: p.tenant.id,
          number: counter.n,
          subject: input.subject,
          description: input.description,
          customerId,
          category: input.category,
          priority: input.priority,
          status: input.assigneeUserId ? 'open' : 'new',
          source: input.source,
          assigneeUserId: input.assigneeUserId,
          createdBy: p.userId,
          firstResponseDueAt: clock.due(now, sla.firstResponseMinutes),
          firstRespondedAt: respondedLive ? now : null,
          resolutionDueAt: clock.due(now, sla.resolutionMinutes),
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: cases.id });

      await this.log(tx, row.id, 'created', null, {
        priority: input.priority,
        source: input.source,
        assigneeName: await this.nameOf(tx, input.assigneeUserId),
      });
      if (input.interactionId) await this.linkTx(tx, row.id, input.interactionId);
      await this.notifications.notifyTx(tx, [input.assigneeUserId], {
        kind: 'case_assigned',
        title: `Bạn được giao ${formatCaseNumber(counter.n)}`,
        body: input.subject,
        link: `/cases/${row.id}`,
      });
      return this.getTx(tx, row.id);
    });
  }

  async update(id: string, input: CaseUpdateParsed): Promise<CaseDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const c = await this.lock(tx, id);
      if (!canEdit(p, c)) {
        throw new ForbiddenException(
          c.status === 'closed' ? 'Case đã đóng. Chỉ giám sát viên mở lại được' : 'Case này đang do người khác xử lý',
        );
      }
      const now = new Date();
      const set: Partial<typeof cases.$inferInsert> = { updatedAt: now };
      let commentUsed = false;

      // Assignee
      if (input.assigneeUserId !== undefined && input.assigneeUserId !== c.assigneeUserId) {
        const to = input.assigneeUserId;
        if (!supervises(p) && to !== null && to !== p.userId) {
          throw new ForbiddenException('Chỉ giám sát viên được giao case cho người khác');
        }
        if (!supervises(p) && to === null && c.assigneeUserId !== p.userId) {
          throw new ForbiddenException('Chỉ trả lại được case của chính mình');
        }
        if (to) await this.requireUser(tx, to);
        set.assigneeUserId = to;
        await this.notifications.notifyTx(tx, [to], {
          kind: 'case_assigned',
          title: `Bạn được giao ${formatCaseNumber(c.number)}`,
          body: input.subject ?? c.subject,
          link: `/cases/${id}`,
        });
        await this.log(tx, id, 'assignee', null, {
          from: c.assigneeUserId,
          to,
          fromName: await this.nameOf(tx, c.assigneeUserId),
          toName: await this.nameOf(tx, to),
        });
        // Someone now owns a new case: it is being worked (not yet a response to the customer).
        if (to && c.status === 'new' && !input.status) {
          set.status = 'open';
          await this.log(tx, id, 'status', null, { from: 'new', to: 'open' });
        }
      }

      const clock = await this.slaClock(tx);
      let pausedMinutes = c.slaPausedMinutes;
      let recomputeResolution = false;

      // Priority: SLA targets are recomputed from the creation time.
      if (input.priority && input.priority !== c.priority) {
        const sla = await this.policy(tx, input.priority);
        set.priority = input.priority;
        if (!c.firstRespondedAt) {
          set.firstResponseDueAt = clock.due(c.createdAt, sla.firstResponseMinutes);
          set.firstResponseBreachNotifiedAt = null;
        }
        if (!c.resolvedAt) recomputeResolution = true;
        await this.log(tx, id, 'priority', null, { from: c.priority, to: input.priority });
      }

      // Status
      if (input.status && input.status !== c.status) {
        const to = input.status;
        if (to === 'new') throw new BadRequestException('Không thể chuyển case về trạng thái "Mới"');
        if (c.status === 'closed' && !supervises(p)) throw new ForbiddenException('Chỉ giám sát viên mở lại được case đã đóng');
        if ((to === 'resolved' || to === 'closed') && c.status !== 'resolved' && !input.comment) {
          throw new BadRequestException('Nhập ghi chú xử lý khi giải quyết hoặc đóng case');
        }
        set.status = to;
        if (to === 'resolved' || to === 'closed') set.resolvedAt = c.resolvedAt ?? now;
        else set.resolvedAt = null;
        set.closedAt = to === 'closed' ? now : null;
        if (!c.firstRespondedAt) set.firstRespondedAt = now;
        const slaData: Record<string, unknown> = {};
        // Waiting on the customer stops the resolution clock (if the tenant wants that).
        if (to === 'pending' && clock.settings.pauseWhenPending && !c.slaPausedAt) {
          set.slaPausedAt = now;
          slaData.slaPaused = true;
        }
        if (to !== 'pending' && c.slaPausedAt) {
          const m = clock.minutesBetween(c.slaPausedAt, now);
          pausedMinutes += m;
          set.slaPausedAt = null;
          set.slaPausedMinutes = pausedMinutes;
          recomputeResolution = true;
          slaData.slaResumed = true;
          slaData.pausedMinutes = m;
        }
        await this.log(tx, id, 'status', input.comment ?? null, { from: c.status, to, ...slaData });
        commentUsed = true;
      }

      // Plain fields
      const changed: string[] = [];
      if (input.subject !== undefined && input.subject !== c.subject) (set.subject = input.subject), changed.push('subject');
      if (input.description !== undefined && (input.description || null) !== c.description) {
        set.description = input.description || null;
        changed.push('description');
      }
      if (input.category !== undefined && (input.category || null) !== c.category) {
        set.category = input.category || null;
        changed.push('category');
      }
      if (input.customerId !== undefined && input.customerId !== c.customerId) {
        if (input.customerId && !(await this.customers.exists(tx, input.customerId))) {
          throw new BadRequestException('Không tìm thấy khách hàng');
        }
        set.customerId = input.customerId;
        changed.push('customer');
      }
      if (changed.length) await this.log(tx, id, 'update', null, { fields: changed });

      if (recomputeResolution) {
        const sla = await this.policy(tx, (set.priority ?? c.priority) as CasePriority);
        set.resolutionDueAt = clock.due(c.createdAt, sla.resolutionMinutes + pausedMinutes);
        set.slaWarnedAt = null;
        set.slaBreachNotifiedAt = null;
      }

      if (input.comment && !commentUsed) {
        await this.log(tx, id, 'comment', input.comment, {});
        if (!c.firstRespondedAt) set.firstRespondedAt = now;
      }

      await tx.update(cases).set(set).where(eq(cases.id, id));
      return this.getTx(tx, id);
    });
  }

  /** Internal notes are open to anyone who can work cases (collaboration), except on closed cases. */
  async comment(id: string, body: string): Promise<CaseDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const c = await this.lock(tx, id);
      if (c.status === 'closed' && !supervises(p)) throw new ForbiddenException('Case đã đóng');
      await this.log(tx, id, 'comment', body, {});
      const now = new Date();
      await tx
        .update(cases)
        .set({ updatedAt: now, firstRespondedAt: c.firstRespondedAt ?? now })
        .where(eq(cases.id, id));
      return this.getTx(tx, id);
    });
  }

  async link(id: string, interactionId: string): Promise<CaseDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const c = await this.lock(tx, id);
      if (!canEdit(p, c)) throw new ForbiddenException('Case này đang do người khác xử lý');
      const [i] = await tx.select({ id: interactions.id }).from(interactions).where(eq(interactions.id, interactionId)).limit(1);
      if (!i) throw new BadRequestException('Không tìm thấy tương tác');
      if (await this.linkTx(tx, id, interactionId)) {
        await tx.update(cases).set({ updatedAt: new Date() }).where(eq(cases.id, id));
      }
      return this.getTx(tx, id);
    });
  }

  /** People a case can be assigned to. */
  async assignees(): Promise<UserRef[]> {
    const rows = await this.tenantDb.run((tx) =>
      tx
        .select({ id: users.id, name: userName(users) })
        .from(users)
        .where(sql`${users.roles} && array['agent', 'supervisor', 'tenant_admin']::text[]`)
        .orderBy(asc(userName(users))),
    );
    return rows.map((r) => ({ id: r.id, name: r.name ?? r.id }));
  }

  async slaPolicies(): Promise<SlaPolicy[]> {
    return this.tenantDb.run(async (tx) => {
      const rows = await tx.select().from(caseSlaPolicies);
      return DEFAULT_SLA_POLICIES.map((d) => {
        const r = rows.find((x) => x.priority === d.priority);
        return r ? { priority: d.priority, firstResponseMinutes: r.firstResponseMinutes, resolutionMinutes: r.resolutionMinutes } : d;
      });
    });
  }

  /** Applies to cases created (or re-prioritised) from now on. */
  async setSlaPolicies(input: SlaPolicy[]): Promise<SlaPolicy[]> {
    const p = requirePrincipal();
    await this.tenantDb.run(async (tx) => {
      for (const x of input) {
        await tx
          .insert(caseSlaPolicies)
          .values({ tenantId: p.tenant.id, ...x })
          .onConflictDoUpdate({
            target: [caseSlaPolicies.tenantId, caseSlaPolicies.priority],
            set: { firstResponseMinutes: x.firstResponseMinutes, resolutionMinutes: x.resolutionMinutes, updatedAt: new Date() },
          });
      }
    });
    return this.slaPolicies();
  }

  // -------------------------------------------------------------------------

  private summaryQuery(tx: Tx) {
    return tx
      .select(summarySelection)
      .from(cases)
      .leftJoin(customers, eq(customers.id, cases.customerId))
      .leftJoin(assignee, eq(assignee.id, cases.assigneeUserId));
  }

  private async getTx(tx: Tx, id: string): Promise<CaseDto> {
    const p = requirePrincipal();
    const [row] = await this.summaryQuery(tx).where(eq(cases.id, id)).limit(1);
    if (!row) throw new NotFoundException('Không tìm thấy case');
    const c = row.c;

    const [creator] = c.createdBy
      ? await tx.select({ id: users.id, name: userName(users) }).from(users).where(eq(users.id, c.createdBy)).limit(1)
      : [];
    const links = await tx
      .select({ id: caseInteractions.interactionId })
      .from(caseInteractions)
      .where(eq(caseInteractions.caseId, id))
      .orderBy(desc(caseInteractions.linkedAt));
    const acts = await tx
      .select({ a: caseActivities, actorName: userName(actor) })
      .from(caseActivities)
      .leftJoin(actor, eq(actor.id, caseActivities.actorUserId))
      .where(eq(caseActivities.caseId, id))
      .orderBy(asc(caseActivities.createdAt), asc(caseActivities.id));

    return {
      ...toSummary(row),
      description: c.description,
      createdBy: creator ? { id: creator.id, name: creator.name ?? '—' } : null,
      closedAt: iso(c.closedAt),
      interactionIds: links.map((l) => l.id),
      activities: acts.map(({ a, actorName }) => ({
        id: a.id,
        kind: a.kind as ActivityKind,
        body: a.body,
        data: a.data,
        actor: a.actorUserId ? { id: a.actorUserId, name: actorName ?? '—' } : null,
        createdAt: a.createdAt.toISOString(),
      })),
      can: {
        edit: canEdit(p, c),
        reassign: supervises(p),
        reopen: supervises(p) && c.status === 'closed',
      },
    };
  }

  private async lock(tx: Tx, id: string) {
    const [c] = await tx.select().from(cases).where(eq(cases.id, id)).for('update').limit(1);
    if (!c) throw new NotFoundException('Không tìm thấy case');
    return c;
  }

  private async requireUser(tx: Tx, userId: string): Promise<void> {
    const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u) throw new BadRequestException('Người được giao không thuộc tenant này');
  }

  /** Names are copied into the timeline so it still reads right if the user is renamed or removed. */
  private async nameOf(tx: Tx, userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const [u] = await tx.select({ name: userName(users) }).from(users).where(eq(users.id, userId)).limit(1);
    return u?.name ?? null;
  }

  async slaSettings(): Promise<SlaSettings> {
    return this.tenantDb.run(async (tx) => (await this.slaClock(tx)).settings);
  }

  /**
   * Applies to cases created, re-prioritised or resumed from now on; due times of
   * existing cases are not rewritten.
   */
  async setSlaSettings(input: SlaSettings): Promise<SlaSettings> {
    const p = requirePrincipal();
    await this.tenantDb.run((tx) =>
      tx.update(tenants).set({ slaSettings: input as unknown as Record<string, unknown> }).where(eq(tenants.id, p.tenant.id)),
    );
    return this.slaSettings();
  }

  /** The tenant's SLA clock: calendar or business minutes in the tenant's time zone. */
  private async slaClock(tx: Tx) {
    const p = requirePrincipal();
    const [t] = await tx
      .select({ settings: tenants.slaSettings, timezone: tenants.timezone })
      .from(tenants)
      .where(eq(tenants.id, p.tenant.id))
      .limit(1);
    const settings = normalizeSlaSettings(t?.settings);
    const tz = t?.timezone ?? 'Asia/Ho_Chi_Minh';
    return {
      settings,
      due: (start: Date, minutes: number) => slaDueAt(start, minutes, settings, tz),
      minutesBetween: (a: Date, b: Date) => slaMinutesBetween(a, b, settings, tz),
    };
  }

  private async policy(tx: Tx, priority: CasePriority): Promise<SlaPolicy> {
    const [r] = await tx.select().from(caseSlaPolicies).where(eq(caseSlaPolicies.priority, priority)).limit(1);
    return r
      ? { priority, firstResponseMinutes: r.firstResponseMinutes, resolutionMinutes: r.resolutionMinutes }
      : DEFAULT_SLA_POLICIES.find((d) => d.priority === priority)!;
  }

  /** Returns false if the interaction was already linked. */
  private async linkTx(tx: Tx, caseId: string, interactionId: string): Promise<boolean> {
    const p = requirePrincipal();
    const inserted = await tx
      .insert(caseInteractions)
      .values({ tenantId: p.tenant.id, caseId, interactionId, linkedBy: p.userId })
      .onConflictDoNothing()
      .returning({ id: caseInteractions.interactionId });
    if (inserted.length) await this.log(tx, caseId, 'link_interaction', null, { interactionId });
    return inserted.length > 0;
  }

  private async log(tx: Tx, caseId: string, kind: ActivityKind, body: string | null, data: Record<string, unknown>) {
    const p = requirePrincipal();
    await tx.insert(caseActivities).values({ tenantId: p.tenant.id, caseId, kind, body, data, actorUserId: p.userId });
  }
}
