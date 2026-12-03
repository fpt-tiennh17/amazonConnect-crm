import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  hasPermission,
  Permission,
  zaloCanReply,
  type ZaloConversationDetail,
  type ZaloConversationDto,
  type ZaloMessageDto,
} from '@crm/shared';
import { randomInt, randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { ZaloAccountsService, type ZaloAccountRow } from './zalo-accounts.service';
import { ZaloApiError } from './zalo-api';

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

async function rows<T extends Row = Row>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)).rows as T[];
}

/** Identifies a Zalo user of one OA in interactions.customer_endpoint. */
export const zaloEndpoint = (accountId: string, userId: string) => `zalo:${accountId}:${userId}`;

export interface InboundMessage {
  zaloUserId: string;
  text: string | null;
  attachments: { type: string; url?: string | null; name?: string | null; thumbnail?: string | null }[];
  externalId: string | null;
  at: Date;
  displayName?: string | null;
}

const CONVERSATION_SELECT = sql`
  select i.id, i.state, i.started_at, i.agent_user_id, i.customer_id, i.simulated, i.attributes,
         coalesce(ag.display_name, ag.email) as agent_name, c.full_name as customer_name,
         za.id as account_id, za.name as account_name,
         zu.zalo_user_id, zu.display_name, zu.last_inbound_at,
         lm.body as last_body, lm.created_at as last_at, lm.attachments as last_attachments,
         (select count(*) from messages m where m.interaction_id = i.id and m.direction = 'in'
            and m.created_at > coalesce((select max(o.created_at) from messages o
                                          where o.interaction_id = i.id and o.direction = 'out'), '-infinity')) as unanswered
    from interactions i
    join zalo_accounts za on za.id = (i.attributes->>'zaloAccountId')::uuid
    join zalo_users zu on zu.zalo_account_id = za.id and zu.zalo_user_id = i.attributes->>'zaloUserId'
    left join users ag on ag.id = i.agent_user_id
    left join customers c on c.id = i.customer_id
    left join lateral (select body, created_at, attachments from messages m
                        where m.interaction_id = i.id order by created_at desc limit 1) lm on true`;

function toConversation(r: Row): ZaloConversationDto {
  const atts = (r.last_attachments as { type: string }[] | null) ?? [];
  return {
    interactionId: String(r.id),
    channel: 'ZALO',
    accountId: String(r.account_id),
    accountName: String(r.account_name),
    externalUserId: String(r.zalo_user_id),
    displayName: (r.display_name as string) ?? null,
    customer: r.customer_id ? { id: String(r.customer_id), name: String(r.customer_name ?? '—') } : null,
    state: r.state as ZaloConversationDto['state'],
    agent: r.agent_user_id ? { id: String(r.agent_user_id), name: String(r.agent_name ?? '—') } : null,
    startedAt: iso(r.started_at)!,
    lastMessageAt: iso(r.last_at),
    lastMessage: (r.last_body as string) || (atts.length ? `[${atts[0].type}]` : null),
    lastInboundAt: iso(r.last_inbound_at),
    unanswered: Number(r.unanswered ?? 0),
    canReply: zaloCanReply(iso(r.last_inbound_at)),
    simulated: Boolean(r.simulated),
  };
}

/**
 * Zalo conversations. A conversation is an interaction (channel ZALO) that stays open
 * from the user's first message until an agent ends it; the next message opens a new one.
 */
@Injectable()
export class ZaloInboxService {
  private readonly logger = new Logger(ZaloInboxService.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly accounts: ZaloAccountsService,
  ) {}

  /**
   * Stores an inbound message (webhook or simulator) inside the caller's transaction,
   * which must be able to see the account's tenant. Duplicate deliveries are ignored.
   */
  async receive(tx: Tx, acc: ZaloAccountRow, m: InboundMessage): Promise<{ interactionId: string; duplicate: boolean }> {
    if (m.externalId) {
      const dup = await rows(
        tx,
        sql`select interaction_id from messages where tenant_id = ${acc.tenant_id}::uuid and external_id = ${m.externalId}`,
      );
      if (dup.length) return { interactionId: String(dup[0].interaction_id), duplicate: true };
    }
    const [zu] = await rows(
      tx,
      sql`insert into zalo_users (tenant_id, zalo_account_id, zalo_user_id, display_name, followed, last_inbound_at)
          values (${acc.tenant_id}::uuid, ${acc.id}::uuid, ${m.zaloUserId}, ${m.displayName ?? null}, true, ${m.at})
          on conflict (zalo_account_id, zalo_user_id) do update set
            last_inbound_at = greatest(zalo_users.last_inbound_at, excluded.last_inbound_at),
            display_name = coalesce(excluded.display_name, zalo_users.display_name)
          returning customer_id, display_name, (xmax = 0) as created`,
    );
    const endpoint = zaloEndpoint(acc.id, m.zaloUserId);
    const [open] = await rows(
      tx,
      sql`select id from interactions where tenant_id = ${acc.tenant_id}::uuid and channel = 'ZALO'
            and customer_endpoint = ${endpoint} and state in ('incoming', 'connected')
          order by started_at desc limit 1 for update`,
    );
    let interactionId: string;
    if (open) {
      interactionId = String(open.id);
      await tx.execute(sql`update interactions set updated_at = now() where id = ${interactionId}::uuid`);
    } else {
      const [i] = await rows(
        tx,
        sql`insert into interactions (tenant_id, contact_id, channel, direction, customer_id, customer_endpoint, queue_name,
                                      state, started_at, simulated, attributes)
            values (${acc.tenant_id}::uuid, ${`zalo-${randomUUID()}`}, 'ZALO', 'INBOUND', ${(zu.customer_id as string) ?? null},
                    ${endpoint}, ${acc.name}, 'incoming', ${m.at}, ${acc.simulated},
                    ${JSON.stringify({ zaloAccountId: acc.id, zaloUserId: m.zaloUserId })}::jsonb)
            returning id`,
      );
      interactionId = String(i.id);
    }
    await tx.execute(sql`
      insert into messages (tenant_id, interaction_id, direction, body, attachments, external_id, status, created_at)
      values (${acc.tenant_id}::uuid, ${interactionId}::uuid, 'in', ${m.text}, ${JSON.stringify(m.attachments)}::jsonb,
              ${m.externalId}, 'received', ${m.at})
      on conflict do nothing`);
    await tx.execute(sql`update zalo_accounts set last_event_at = now() where id = ${acc.id}::uuid`);
    return { interactionId, duplicate: false };
  }

  /** Messages sent from Zalo's own OA tools (not the CRM) are kept in the thread too. */
  async recordEcho(tx: Tx, acc: ZaloAccountRow, zaloUserId: string, text: string | null, externalId: string | null, at: Date) {
    if (externalId) {
      const dup = await rows(tx, sql`select 1 from messages where tenant_id = ${acc.tenant_id}::uuid and external_id = ${externalId}`);
      if (dup.length) return;
    }
    const [open] = await rows(
      tx,
      sql`select id from interactions where tenant_id = ${acc.tenant_id}::uuid and channel = 'ZALO'
            and customer_endpoint = ${zaloEndpoint(acc.id, zaloUserId)} and state in ('incoming', 'connected')
          order by started_at desc limit 1`,
    );
    if (!open) return;
    await tx.execute(sql`
      insert into messages (tenant_id, interaction_id, direction, body, external_id, status, created_at)
      values (${acc.tenant_id}::uuid, ${open.id as string}::uuid, 'out', ${text}, ${externalId}, 'sent', ${at})
      on conflict do nothing`);
  }

  async setFollow(tx: Tx, acc: ZaloAccountRow, zaloUserId: string, followed: boolean): Promise<void> {
    await tx.execute(sql`
      insert into zalo_users (tenant_id, zalo_account_id, zalo_user_id, followed)
      values (${acc.tenant_id}::uuid, ${acc.id}::uuid, ${zaloUserId}, ${followed})
      on conflict (zalo_account_id, zalo_user_id) do update set followed = excluded.followed`);
  }

  // ------------------------------------------------------------------ agent side

  async list(view: 'waiting' | 'mine' | 'open' | 'recent', accountId?: string): Promise<ZaloConversationDto[]> {
    const p = requirePrincipal();
    const where: SQL[] = [sql`i.channel = 'ZALO'`];
    if (view === 'waiting') where.push(sql`i.state = 'incoming'`);
    else if (view === 'mine') where.push(sql`i.state in ('incoming', 'connected') and i.agent_user_id = ${p.userId}::uuid`);
    else if (view === 'open') where.push(sql`i.state in ('incoming', 'connected')`);
    else where.push(sql`i.state in ('ended', 'missed') and i.updated_at > now() - interval '7 days'`);
    if (accountId) where.push(sql`za.id = ${accountId}::uuid`);
    return this.tenantDb.run(async (tx) =>
      (
        await rows(
          tx,
          sql`${CONVERSATION_SELECT} where ${sql.join(where, sql` and `)}
               order by coalesce(lm.created_at, i.started_at) desc limit 200`,
        )
      ).map(toConversation),
    );
  }

  async get(interactionId: string): Promise<ZaloConversationDetail> {
    return this.tenantDb.run((tx) => this.getTx(tx, interactionId));
  }

  /** Takes an unassigned conversation (or one of an agent who has left it). */
  async claim(interactionId: string): Promise<ZaloConversationDetail> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const i = await this.lock(tx, interactionId);
      if (i.state !== 'incoming' && i.state !== 'connected') throw new BadRequestException('Hội thoại đã kết thúc');
      if (i.agent_user_id && i.agent_user_id !== p.userId && !hasPermission(p.roles, Permission.CaseSupervise)) {
        throw new ForbiddenException('Hội thoại đang do người khác xử lý');
      }
      await tx.execute(sql`
        update interactions set agent_user_id = ${p.userId}::uuid, state = 'connected',
               connected_at = coalesce(connected_at, now()), updated_at = now()
         where id = ${interactionId}::uuid`);
      return this.getTx(tx, interactionId);
    });
  }

  async reply(interactionId: string, text: string): Promise<ZaloConversationDetail> {
    const p = requirePrincipal();
    // Validate and claim first (own transaction), then call Zalo, then store the result.
    const ctx = await this.tenantDb.run(async (tx) => {
      const i = await this.lock(tx, interactionId);
      if (i.state !== 'incoming' && i.state !== 'connected') throw new BadRequestException('Hội thoại đã kết thúc');
      if (i.agent_user_id && i.agent_user_id !== p.userId && !hasPermission(p.roles, Permission.CaseSupervise)) {
        throw new ForbiddenException('Hội thoại đang do người khác xử lý');
      }
      const attrs = i.attributes as { zaloAccountId: string; zaloUserId: string };
      const [acc] = await rows<ZaloAccountRow & Row>(tx, sql`select * from zalo_accounts where id = ${attrs.zaloAccountId}::uuid`);
      const [zu] = await rows(
        tx,
        sql`select last_inbound_at from zalo_users where zalo_account_id = ${attrs.zaloAccountId}::uuid
              and zalo_user_id = ${attrs.zaloUserId}`,
      );
      if (!acc || acc.status === 'disabled') throw new BadRequestException('OA đã bị tắt');
      if (!zaloCanReply(iso(zu?.last_inbound_at))) {
        throw new BadRequestException('Quá 7 ngày từ tin nhắn cuối của khách: Zalo không cho OA gửi tin tư vấn');
      }
      await tx.execute(sql`
        update interactions set agent_user_id = coalesce(agent_user_id, ${p.userId}::uuid), state = 'connected',
               connected_at = coalesce(connected_at, now()), updated_at = now()
         where id = ${interactionId}::uuid`);
      return { acc, userId: attrs.zaloUserId };
    });

    let status: 'sent' | 'failed' | 'simulated' = 'simulated';
    let externalId: string | null = null;
    let error: string | null = null;
    if (!ctx.acc.simulated) {
      try {
        externalId = (await this.send(ctx.acc.id, ctx.userId, text)) || null;
        status = 'sent';
      } catch (err) {
        status = 'failed';
        error = err instanceof ZaloApiError ? `Zalo ${err.code}: ${err.message}` : (err as Error).message;
        this.logger.warn(`Zalo send failed (${interactionId}): ${error}`);
      }
    }
    return this.tenantDb.run(async (tx) => {
      await tx.execute(sql`
        insert into messages (tenant_id, interaction_id, direction, body, external_id, status, error, sender_user_id)
        values (${p.tenant.id}, ${interactionId}::uuid, 'out', ${text}, ${externalId}, ${status}, ${error}, ${p.userId})`);
      await tx.execute(sql`update interactions set updated_at = now() where id = ${interactionId}::uuid`);
      // A failed send is kept (status "failed" + error) so the agent sees it in the thread.
      return this.getTx(tx, interactionId);
    });
  }

  async end(interactionId: string): Promise<ZaloConversationDetail> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const i = await this.lock(tx, interactionId);
      if (i.state === 'ended' || i.state === 'missed') return this.getTx(tx, interactionId);
      if (i.agent_user_id && i.agent_user_id !== p.userId && !hasPermission(p.roles, Permission.CaseSupervise)) {
        throw new ForbiddenException('Hội thoại đang do người khác xử lý');
      }
      await tx.execute(sql`
        update interactions set state = case when connected_at is null then 'missed' else 'ended' end,
               agent_user_id = coalesce(agent_user_id, ${p.userId}::uuid),
               ended_at = now(), duration_sec = extract(epoch from now() - coalesce(connected_at, started_at))::int,
               updated_at = now()
         where id = ${interactionId}::uuid`);
      return this.getTx(tx, interactionId);
    });
  }

  /** Links the Zalo user to a customer: this conversation and all future ones. */
  async linkCustomer(interactionId: string, customerId: string): Promise<ZaloConversationDetail> {
    return this.tenantDb.run(async (tx) => {
      const i = await this.lock(tx, interactionId);
      const [c] = await rows(tx, sql`select id from customers where id = ${customerId}::uuid`);
      if (!c) throw new NotFoundException('Không tìm thấy khách hàng');
      const attrs = i.attributes as { zaloAccountId: string; zaloUserId: string };
      await tx.execute(sql`
        update zalo_users set customer_id = ${customerId}::uuid
         where zalo_account_id = ${attrs.zaloAccountId}::uuid and zalo_user_id = ${attrs.zaloUserId}`);
      await tx.execute(sql`
        update interactions set customer_id = ${customerId}::uuid, updated_at = now()
         where channel = 'ZALO' and customer_endpoint = ${zaloEndpoint(attrs.zaloAccountId, attrs.zaloUserId)}
           and customer_id is null`);
      await tx.execute(sql`update interactions set customer_id = ${customerId}::uuid where id = ${interactionId}::uuid`);
      return this.getTx(tx, interactionId);
    });
  }

  /** Simulator: a message from a (fake) Zalo user to a simulated OA. */
  async simulate(accountId: string, text: string, zaloUserId?: string, displayName?: string) {
    return this.tenantDb.run(async (tx) => {
      const [acc] = await rows<ZaloAccountRow & Row>(tx, sql`select * from zalo_accounts where id = ${accountId}::uuid`);
      if (!acc) throw new NotFoundException('Không tìm thấy OA');
      if (!acc.simulated) throw new BadRequestException('Chỉ giả lập được với OA giả lập');
      // A 16-digit id like Zalo's (randomInt accepts ranges up to 2^48 only).
      const uid = zaloUserId ?? `${randomInt(1e7, 1e8)}${randomInt(1e7, 1e8)}`;
      const r = await this.receive(tx, acc, {
        zaloUserId: uid,
        text,
        attachments: [],
        externalId: `sim-${randomUUID()}`,
        at: new Date(),
        displayName: displayName ?? null,
      });
      return this.getTx(tx, r.interactionId);
    });
  }

  // ------------------------------------------------------------------

  private async send(accountId: string, userId: string, text: string): Promise<string> {
    let token = await this.accounts.accessToken(accountId);
    try {
      return (await this.accounts.api.sendText(token, userId, text)).messageId;
    } catch (err) {
      if (!(err instanceof ZaloApiError) || !err.tokenProblem) throw err;
      token = await this.accounts.accessToken(accountId, true);
      return (await this.accounts.api.sendText(token, userId, text)).messageId;
    }
  }

  private async lock(tx: Tx, interactionId: string): Promise<Row> {
    const [i] = await rows(
      tx,
      sql`select * from interactions where id = ${interactionId}::uuid and channel = 'ZALO' for update`,
    );
    if (!i) throw new NotFoundException('Không tìm thấy hội thoại');
    return i;
  }

  private async getTx(tx: Tx, interactionId: string): Promise<ZaloConversationDetail> {
    const [r] = await rows(tx, sql`${CONVERSATION_SELECT} where i.id = ${interactionId}::uuid and i.channel = 'ZALO'`);
    if (!r) throw new NotFoundException('Không tìm thấy hội thoại');
    const msgs = await rows(
      tx,
      sql`select m.*, coalesce(u.display_name, u.email) as sender_name from messages m
            left join users u on u.id = m.sender_user_id
           where m.interaction_id = ${interactionId}::uuid order by m.created_at, m.id`,
    );
    return {
      ...toConversation(r),
      messages: msgs.map(
        (m): ZaloMessageDto => ({
          id: String(m.id),
          direction: m.direction as 'in' | 'out',
          body: (m.body as string) ?? null,
          attachments: (m.attachments as ZaloMessageDto['attachments']) ?? [],
          status: m.status as ZaloMessageDto['status'],
          error: (m.error as string) ?? null,
          sender: m.sender_user_id ? { id: String(m.sender_user_id), name: String(m.sender_name ?? '—') } : null,
          createdAt: iso(m.created_at)!,
        }),
      ),
    };
  }
}
