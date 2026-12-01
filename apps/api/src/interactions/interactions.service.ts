import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ATTEMPT_ATTRIBUTE,
  CAMPAIGN_ATTRIBUTE,
  CASE_ATTRIBUTE,
  CUSTOMER_ID_ATTRIBUTE,
  normalizePhone,
  type CampaignCallContext,
  Role,
  type ContactEventResponse,
  type CustomerSummary,
  type InteractionDto,
  type Page,
} from '@crm/shared';
import { and, desc, eq, lt, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { loadConfig } from '../config/config';
import { requirePrincipal, type Principal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { caseInteractions, customers, dispositions, interactions, users } from '../db/schema';
import { CampaignsService } from '../campaigns/campaigns.service';
import { CustomersService } from '../customers/customers.service';
import type {
  ContactEventParsed,
  DispositionSubmitParsed,
  InteractionListQuery,
} from './interaction.schema';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Client clocks may drift; beyond this we trust the server clock. */
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

const agents = alias(users, 'agent');

const selection = {
  i: interactions,
  customerName: customers.fullName,
  agentName: sql<string | null>`coalesce(${agents.displayName}, ${agents.email}, ${interactions.agentLogin})`,
  dispositionCode: dispositions.code,
  dispositionLabel: dispositions.label,
};

type Joined = {
  i: typeof interactions.$inferSelect;
  customerName: string | null;
  agentName: string | null;
  dispositionCode: string | null;
  dispositionLabel: string | null;
};

function toDto(r: Joined): InteractionDto {
  const i = r.i;
  return {
    id: i.id,
    contactId: i.contactId,
    channel: i.channel as InteractionDto['channel'],
    direction: i.direction as InteractionDto['direction'],
    state: i.state as InteractionDto['state'],
    customerId: i.customerId,
    customerName: r.customerName,
    customerEndpoint: i.customerEndpoint,
    queueName: i.queueName,
    agentUserId: i.agentUserId,
    agentName: r.agentName,
    startedAt: i.startedAt.toISOString(),
    connectedAt: i.connectedAt?.toISOString() ?? null,
    endedAt: i.endedAt?.toISOString() ?? null,
    durationSec: i.durationSec,
    disposition:
      i.dispositionId && r.dispositionCode
        ? { id: i.dispositionId, code: r.dispositionCode, label: r.dispositionLabel ?? r.dispositionCode }
        : null,
    dispositionNote: i.dispositionNote,
    disposedAt: i.disposedAt?.toISOString() ?? null,
    hasRecording: !!i.recordingLocation,
    simulated: i.simulated,
    summary: i.summary,
    campaignId: UUID_RE.test(i.attributes?.[CAMPAIGN_ATTRIBUTE] ?? '') ? i.attributes[CAMPAIGN_ATTRIBUTE] : null,
  };
}

function encodeCursor(i: { startedAt: Date; id: string }): string {
  return Buffer.from(`${i.startedAt.toISOString()}|${i.id}`).toString('base64url');
}

function decodeCursor(cursor: string): { startedAt: Date; id: string } {
  const [ts, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const startedAt = new Date(ts);
  if (!id || !UUID_RE.test(id) || Number.isNaN(startedAt.getTime())) throw new BadRequestException('cursor không hợp lệ');
  return { startedAt, id };
}

/** Phone numbers in E.164, e-mail addresses lower-cased, anything else as given. */
function endpointOf(input: ContactEventParsed, country: string): string | null {
  const raw = input.customerEndpoint?.trim() || null;
  const fromAttrs = input.attributes.customerPhone ?? input.attributes.phone ?? input.attributes.email ?? null;
  const value = raw ?? (input.channel === 'CHAT' || input.channel === 'TASK' ? fromAttrs : null);
  if (!value) return null;
  if (value.includes('@')) return value.toLowerCase();
  return normalizePhone(value, country) ?? value;
}

/** Supervisors may act on any interaction of the tenant; agents only on their own. */
function canActOnOthers(p: Principal): boolean {
  return p.roles.includes(Role.Supervisor) || p.roles.includes(Role.PlatformAdmin);
}

@Injectable()
export class InteractionsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly customers: CustomersService,
    private readonly campaigns: CampaignsService,
  ) {}

  /**
   * Records a contact lifecycle event reported by the agent's embedded CCP and,
   * on "incoming", returns screen-pop candidates. Idempotent per (tenant, contactId):
   * events may arrive more than once or out of order, and the CTR consumer may have
   * created the row first.
   */
  async recordEvent(input: ContactEventParsed): Promise<ContactEventResponse> {
    const p = requirePrincipal();
    const simulated = input.simulated || input.contactId.startsWith('sim-');
    if (simulated && !loadConfig().CRM_ENABLE_CCP_SIMULATOR) {
      throw new ForbiddenException('Chế độ giả lập cuộc gọi đang tắt');
    }
    if (simulated !== input.contactId.startsWith('sim-')) {
      throw new BadRequestException('Contact giả lập phải có contactId bắt đầu bằng "sim-"');
    }

    const now = Date.now();
    const claimed = input.occurredAt ? Date.parse(input.occurredAt) : NaN;
    const ts = new Date(Math.abs(claimed - now) <= MAX_CLOCK_SKEW_MS ? claimed : now);
    const tsSql = sql`${ts.toISOString()}::timestamptz`;
    const endpoint = endpointOf(input, p.tenant.defaultCountry);
    const attemptId = input.campaignAttemptId ?? input.attributes[ATTEMPT_ATTRIBUTE] ?? null;
    const caseAttr = input.attributes[CASE_ATTRIBUTE];

    return this.tenantDb.run(async (tx) => {
      // 1. Which customer is this? Contact Flow attribute first, then the caller's number.
      let customerId: string | null = null;
      let matches: CustomerSummary[] = [];
      const attrCustomer = input.attributes[CUSTOMER_ID_ATTRIBUTE];
      if (attrCustomer && UUID_RE.test(attrCustomer) && (await this.customers.exists(tx, attrCustomer))) {
        customerId = attrCustomer;
      } else if (endpoint?.startsWith('+')) {
        matches = await this.customers.lookupByPhoneTx(tx, endpoint);
        if (matches.length === 1) customerId = matches[0].id;
      } else if (endpoint?.includes('@')) {
        matches = await this.customers.lookupByEmailTx(tx, endpoint);
        if (matches.length === 1) customerId = matches[0].id;
      }

      // 2. Upsert, guarded so an agent cannot take over another agent's contact.
      const insertState = input.event === 'incoming' ? 'incoming' : input.event === 'connected' ? 'connected' : 'missed';
      const update: Record<string, SQL | Date> = {
        updatedAt: new Date(),
        customerId: sql`coalesce(${interactions.customerId}, ${customerId}::uuid)`,
        agentUserId: sql`coalesce(${interactions.agentUserId}, ${p.userId}::uuid)`,
        queueName: sql`coalesce(${interactions.queueName}, ${input.queueName ?? null})`,
      };
      if (input.event === 'connected') {
        update.connectedAt = sql`coalesce(${interactions.connectedAt}, ${tsSql})`;
        update.state = sql`case when ${interactions.state} in ('ended', 'missed') then ${interactions.state} else 'connected' end`;
      } else if (input.event === 'ended') {
        update.endedAt = sql`coalesce(${interactions.endedAt}, ${tsSql})`;
        update.state = sql`case when ${interactions.connectedAt} is not null then 'ended' else 'missed' end`;
        update.durationSec = sql`coalesce(${interactions.durationSec},
          case when ${interactions.connectedAt} is not null
            then greatest(0, extract(epoch from (${tsSql} - ${interactions.connectedAt}))::int) end)`;
      }

      const [row] = await tx
        .insert(interactions)
        .values({
          tenantId: p.tenant.id,
          connectInstanceId: input.connectInstanceId ?? null,
          contactId: input.contactId,
          initialContactId: input.initialContactId ?? null,
          channel: input.channel,
          direction: input.direction,
          customerId,
          customerEndpoint: endpoint,
          queueName: input.queueName ?? null,
          agentUserId: p.userId,
          agentLogin: p.email,
          state: insertState,
          startedAt: ts,
          connectedAt: input.event === 'connected' ? ts : null,
          endedAt: input.event === 'ended' ? ts : null,
          simulated,
          attributes: input.attributes,
        })
        .onConflictDoUpdate({
          target: [interactions.tenantId, interactions.contactId],
          set: update,
          setWhere: or(
            sql`${interactions.agentUserId} is null`,
            eq(interactions.agentUserId, p.userId),
            canActOnOthers(p) ? sql`true` : sql`false`,
          ),
        })
        .returning({ id: interactions.id });

      if (!row) throw new ConflictException('Contact này thuộc về agent khác');

      // Outbound campaign call (preview: id from the browser; dialer: Connect contact attribute).
      let campaign: CampaignCallContext | null = null;
      if (attemptId && UUID_RE.test(attemptId)) {
        campaign = await this.campaigns.onContactEvent(tx, attemptId, input.event, input.contactId, row.id, p.userId);
        if (campaign?.contact.customerId) {
          await tx
            .update(interactions)
            .set({ customerId: sql`coalesce(${interactions.customerId}, ${campaign.contact.customerId}::uuid)` })
            .where(eq(interactions.id, row.id));
        }
      }
      // Task created for a case: link it so it shows on the case.
      let caseId: string | null = null;
      if (caseAttr && UUID_RE.test(caseAttr)) {
        const linked = await tx.execute(
          sql`insert into case_interactions (tenant_id, case_id, interaction_id, linked_by)
              select ${p.tenant.id}, c.id, ${row.id}, ${p.userId} from cases c where c.id = ${caseAttr}
              on conflict do nothing returning case_id`,
        );
        const exists = linked.rows.length || (await tx.execute(sql`select 1 from cases where id = ${caseAttr}`)).rows.length;
        if (exists) caseId = caseAttr;
      }

      const dto = await this.getTx(tx, row.id);
      if (input.event !== 'incoming') return { interaction: dto, matches: [], campaign, caseId };
      // The row may already have been linked (earlier event, CTR, or manual link).
      const linked = dto.customerId ?? customerId;
      if (linked && !matches.some((m) => m.id === linked)) {
        const summary = await this.customers.summaryTx(tx, linked);
        matches = summary ? [summary] : matches;
      }
      return { interaction: dto, matches, campaign, caseId };
    });
  }

  async list(q: InteractionListQuery): Promise<Page<InteractionDto>> {
    const p = requirePrincipal();
    const conditions: SQL[] = [];
    if (q.customerId) conditions.push(eq(interactions.customerId, q.customerId));
    if (q.caseId) {
      conditions.push(
        sql`exists (select 1 from ${caseInteractions} ci where ci.interaction_id = ${interactions.id} and ci.case_id = ${q.caseId})`,
      );
    }
    if (q.mine) conditions.push(eq(interactions.agentUserId, p.userId));
    if (q.channel) conditions.push(eq(interactions.channel, q.channel));
    if (q.campaignId) conditions.push(sql`${interactions.attributes}->>${CAMPAIGN_ATTRIBUTE} = ${q.campaignId}`);
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      conditions.push(
        or(
          lt(interactions.startedAt, c.startedAt),
          and(eq(interactions.startedAt, c.startedAt), lt(interactions.id, c.id)),
        )!,
      );
    }
    const rows = await this.tenantDb.run((tx) =>
      this.baseQuery(tx)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(interactions.startedAt), desc(interactions.id))
        .limit(q.limit + 1),
    );
    const page = rows.slice(0, q.limit);
    return {
      items: page.map(toDto),
      nextCursor: rows.length > q.limit ? encodeCursor(page[page.length - 1].i) : null,
    };
  }

  async get(id: string): Promise<InteractionDto> {
    return this.tenantDb.run((tx) => this.getTx(tx, id));
  }

  async setDisposition(id: string, input: DispositionSubmitParsed): Promise<InteractionDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const current = await this.loadForWrite(tx, id, p);
      if (current.state === 'incoming') throw new BadRequestException('Chưa thể phân loại khi cuộc gọi chưa kết nối');
      const [d] = await tx
        .select()
        .from(dispositions)
        .where(and(eq(dispositions.id, input.dispositionId), eq(dispositions.active, true)))
        .limit(1);
      if (!d) throw new BadRequestException('Kết quả cuộc gọi không hợp lệ');
      if (d.requiresNote && !input.note) throw new BadRequestException(`"${d.label}" bắt buộc nhập ghi chú`);
      await tx
        .update(interactions)
        .set({
          dispositionId: d.id,
          dispositionNote: input.note,
          disposedAt: new Date(),
          disposedBy: p.userId,
          updatedAt: new Date(),
        })
        .where(eq(interactions.id, id));
      await this.campaigns.onDisposition(tx, id, d.code, input.callbackAt);
      return this.getTx(tx, id);
    });
  }

  async linkCustomer(id: string, customerId: string): Promise<InteractionDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      await this.loadForWrite(tx, id, p);
      if (!(await this.customers.exists(tx, customerId))) throw new NotFoundException('Không tìm thấy khách hàng');
      await tx.update(interactions).set({ customerId, updatedAt: new Date() }).where(eq(interactions.id, id));
      return this.getTx(tx, id);
    });
  }

  private async loadForWrite(tx: Tx, id: string, p: Principal) {
    const [row] = await tx.select().from(interactions).where(eq(interactions.id, id)).limit(1);
    if (!row) throw new NotFoundException('Không tìm thấy tương tác');
    const own = row.agentUserId === null || row.agentUserId === p.userId;
    if (!own && !canActOnOthers(p)) {
      throw new ForbiddenException('Tương tác này thuộc về agent khác');
    }
    return row;
  }

  private baseQuery(tx: Tx) {
    return tx
      .select(selection)
      .from(interactions)
      .leftJoin(customers, eq(customers.id, interactions.customerId))
      .leftJoin(agents, eq(agents.id, interactions.agentUserId))
      .leftJoin(dispositions, eq(dispositions.id, interactions.dispositionId));
  }

  private async getTx(tx: Tx, id: string): Promise<InteractionDto> {
    const [row] = await this.baseQuery(tx).where(eq(interactions.id, id)).limit(1);
    if (!row) throw new NotFoundException('Không tìm thấy tương tác');
    return toDto(row);
  }
}
