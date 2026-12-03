import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  hasPermission,
  messengerCanReply,
  Permission,
  type FbPageDto,
  type FbPageInput,
  type InboxConversationDetail,
  type InboxConversationDto,
  type InboxMessageDto,
} from '@crm/shared';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { loadConfig } from '../config/config';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { ZaloAccountsService } from '../zalo/zalo-accounts.service';

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

async function rows<T extends Row = Row>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)).rows as T[];
}

export const messengerEndpoint = (pageId: string, psid: string) => `fb:${pageId}:${psid}`;

/** X-Hub-Signature-256: "sha256=" + HMAC-SHA256(app secret, raw body). */
export function verifyHubSignature(header: string | undefined, rawBody: string, appSecret: string): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const got = Buffer.from(header.slice(7).toLowerCase());
  const want = Buffer.from(createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex'));
  return got.length === want.length && timingSafeEqual(got, want);
}

export interface MessengerEvent {
  kind: 'message' | 'echo';
  pageId: string;
  psid: string;
  mid: string | null;
  text: string | null;
  attachments: { type: string; url: string | null; name: string | null; thumbnail: string | null }[];
  at: Date;
}

interface RawWebhook {
  object?: string;
  entry?: {
    id?: string;
    messaging?: {
      sender?: { id?: string };
      recipient?: { id?: string };
      timestamp?: number;
      message?: { mid?: string; text?: string; is_echo?: boolean; attachments?: { type?: string; payload?: { url?: string; title?: string } }[] };
    }[];
  }[];
}

/** Messages (and echoes of page replies) of a page webhook delivery; everything else is ignored. */
export function parseMessengerWebhook(body: RawWebhook): MessengerEvent[] {
  if (body.object !== 'page') return [];
  const out: MessengerEvent[] = [];
  for (const e of body.entry ?? []) {
    for (const m of e.messaging ?? []) {
      if (!m.message) continue;
      const echo = !!m.message.is_echo;
      const psid = echo ? m.recipient?.id : m.sender?.id;
      const pageId = echo ? m.sender?.id : m.recipient?.id;
      if (!psid || !pageId) continue;
      out.push({
        kind: echo ? 'echo' : 'message',
        pageId,
        psid,
        mid: m.message.mid ?? null,
        text: m.message.text ?? null,
        attachments: (m.message.attachments ?? []).map((a) => ({
          type: a.type ?? 'file',
          url: a.payload?.url ?? null,
          name: a.payload?.title ?? null,
          thumbnail: null,
        })),
        at: new Date(m.timestamp ?? Date.now()),
      });
    }
  }
  return out;
}

const CONVERSATION_SELECT = sql`
  select i.id, i.state, i.started_at, i.agent_user_id, i.customer_id, i.simulated,
         coalesce(ag.display_name, ag.email) as agent_name, c.full_name as customer_name,
         fp.id as account_id, fp.name as account_name,
         fu.psid, fu.display_name, fu.last_inbound_at,
         lm.body as last_body, lm.created_at as last_at, lm.attachments as last_attachments,
         (select count(*) from messages m where m.interaction_id = i.id and m.direction = 'in'
            and m.created_at > coalesce((select max(o.created_at) from messages o
                                          where o.interaction_id = i.id and o.direction = 'out'), '-infinity')) as unanswered
    from interactions i
    join fb_pages fp on fp.id = (i.attributes->>'fbPageId')::uuid
    join fb_users fu on fu.fb_page_id = fp.id and fu.psid = i.attributes->>'psid'
    left join users ag on ag.id = i.agent_user_id
    left join customers c on c.id = i.customer_id
    left join lateral (select body, created_at, attachments from messages m
                        where m.interaction_id = i.id order by created_at desc limit 1) lm on true`;

function toConversation(r: Row): InboxConversationDto {
  const atts = (r.last_attachments as { type: string }[] | null) ?? [];
  return {
    interactionId: String(r.id),
    channel: 'MESSENGER',
    accountId: String(r.account_id),
    accountName: String(r.account_name),
    externalUserId: String(r.psid),
    displayName: (r.display_name as string) ?? null,
    customer: r.customer_id ? { id: String(r.customer_id), name: String(r.customer_name ?? '—') } : null,
    state: r.state as InboxConversationDto['state'],
    agent: r.agent_user_id ? { id: String(r.agent_user_id), name: String(r.agent_name ?? '—') } : null,
    startedAt: iso(r.started_at)!,
    lastMessageAt: iso(r.last_at),
    lastMessage: (r.last_body as string) || (atts.length ? `[${atts[0].type}]` : null),
    lastInboundAt: iso(r.last_inbound_at),
    unanswered: Number(r.unanswered ?? 0),
    canReply: messengerCanReply(iso(r.last_inbound_at)),
    simulated: Boolean(r.simulated),
  };
}

interface PageRow {
  id: string;
  tenant_id: string;
  name: string;
  page_id: string;
  app_secret_enc: string | null;
  page_token_enc: string | null;
  verify_token: string;
  simulated: boolean;
  status: string;
}

/**
 * Facebook Messenger for a page: configuration, webhook intake, and the same agent inbox
 * as Zalo (conversation = interaction with channel MESSENGER).
 */
@Injectable()
export class MessengerService {
  private readonly logger = new Logger(MessengerService.name);
  private readonly cfg = loadConfig();

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly zalo: ZaloAccountsService,
  ) {}

  private get box() {
    return this.zalo.box;
  }

  // ------------------------------------------------------------------ pages

  async pages(): Promise<FbPageDto[]> {
    return this.tenantDb.run(async (tx) => (await rows(tx, sql`select * from fb_pages order by name`)).map((r) => this.toPage(r)));
  }

  async createPage(input: FbPageInput): Promise<FbPageDto> {
    const p = requirePrincipal();
    if (input.simulated && !this.cfg.CRM_ENABLE_CCP_SIMULATOR) throw new BadRequestException('Chế độ giả lập đang tắt trên máy chủ');
    if (!input.simulated && (!input.appSecret || !input.pageToken)) {
      throw new BadRequestException('Nhập App secret và Page access token');
    }
    const enc = (v: string | null | undefined) => (v ? this.box.seal(v) : null);
    try {
      return await this.tenantDb.run(async (tx) => {
        const [r] = await rows(
          tx,
          sql`insert into fb_pages (tenant_id, name, page_id, app_id, app_secret_enc, page_token_enc, verify_token, webhook_token, simulated)
              values (${p.tenant.id}, ${input.name}, ${input.pageId}, ${input.appId ?? null}, ${enc(input.appSecret)}, ${enc(input.pageToken)},
                      ${randomBytes(18).toString('base64url')}, ${randomBytes(24).toString('base64url')}, ${!!input.simulated})
              returning *`,
        );
        return this.toPage(r);
      });
    } catch (e) {
      const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
      if (code === '23505') throw new ConflictException('Trang này đã được khai báo');
      throw e;
    }
  }

  async updatePage(id: string, input: FbPageInput): Promise<FbPageDto> {
    const enc = (v: string | null | undefined) => (v ? this.box.seal(v) : null);
    return this.tenantDb.run(async (tx) => {
      const [r] = await rows(
        tx,
        sql`update fb_pages set name = ${input.name}, page_id = ${input.pageId}, app_id = ${input.appId ?? null},
                   app_secret_enc = coalesce(${enc(input.appSecret)}, app_secret_enc),
                   page_token_enc = coalesce(${enc(input.pageToken)}, page_token_enc),
                   status = case when status = 'error' and ${!!input.pageToken} then 'active' else status end,
                   updated_at = now()
             where id = ${id}::uuid returning *`,
      );
      if (!r) throw new NotFoundException('Không tìm thấy trang');
      return this.toPage(r);
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<FbPageDto> {
    return this.tenantDb.run(async (tx) => {
      const [r] = await rows(
        tx,
        sql`update fb_pages set status = ${enabled ? 'active' : 'disabled'}, updated_at = now() where id = ${id}::uuid returning *`,
      );
      if (!r) throw new NotFoundException('Không tìm thấy trang');
      return this.toPage(r);
    });
  }

  async removePage(id: string): Promise<{ id: string }> {
    return this.tenantDb.run(async (tx) => {
      const r = await rows(tx, sql`delete from fb_pages where id = ${id}::uuid returning id`);
      if (!r.length) throw new NotFoundException('Không tìm thấy trang');
      return { id };
    });
  }

  // ------------------------------------------------------------------ webhook (public)

  /** GET verification: returns hub.challenge when the verify token matches. */
  async verify(token: string, mode: string | undefined, verifyToken: string | undefined): Promise<boolean> {
    if (mode !== 'subscribe' || !verifyToken) return false;
    return this.tenantDb.runAsPlatform(async (tx) => {
      const [r] = await rows(tx, sql`select verify_token from fb_pages where webhook_token = ${token}`);
      if (!r) return false;
      const a = Buffer.from(String(r.verify_token));
      const b = Buffer.from(verifyToken);
      return a.length === b.length && timingSafeEqual(a, b);
    });
  }

  /** POST delivery: 'ok' | 'unknown' | 'bad-signature'. */
  async receive(token: string, rawBody: string, signature: string | undefined, body: unknown): Promise<string> {
    return this.tenantDb.runAsPlatform(async (tx) => {
      const [page] = await rows<PageRow & Row>(tx, sql`select * from fb_pages where webhook_token = ${token}`);
      if (!page || page.simulated || !page.app_secret_enc) return 'unknown';
      if (!verifyHubSignature(signature, rawBody, this.box.open(page.app_secret_enc))) return 'bad-signature';
      if (page.status === 'disabled') return 'ok';
      for (const ev of parseMessengerWebhook(body as RawWebhook)) {
        if (ev.pageId !== page.page_id) continue;
        if (ev.kind === 'echo') await this.recordEcho(tx, page, ev);
        else await this.store(tx, page, ev, null);
      }
      return 'ok';
    });
  }

  private async store(tx: Tx, page: PageRow, ev: MessengerEvent, displayName: string | null): Promise<string> {
    if (ev.mid) {
      const [dup] = await rows(tx, sql`select interaction_id from messages where tenant_id = ${page.tenant_id}::uuid and external_id = ${ev.mid}`);
      if (dup) return String(dup.interaction_id);
    }
    const [fu] = await rows(
      tx,
      sql`insert into fb_users (tenant_id, fb_page_id, psid, display_name, last_inbound_at)
          values (${page.tenant_id}::uuid, ${page.id}::uuid, ${ev.psid}, ${displayName}, ${ev.at})
          on conflict (fb_page_id, psid) do update set
            last_inbound_at = greatest(fb_users.last_inbound_at, excluded.last_inbound_at),
            display_name = coalesce(excluded.display_name, fb_users.display_name)
          returning customer_id`,
    );
    const endpoint = messengerEndpoint(page.id, ev.psid);
    const [open] = await rows(
      tx,
      sql`select id from interactions where tenant_id = ${page.tenant_id}::uuid and channel = 'MESSENGER'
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
            values (${page.tenant_id}::uuid, ${`fb-${randomUUID()}`}, 'MESSENGER', 'INBOUND', ${(fu.customer_id as string) ?? null},
                    ${endpoint}, ${page.name}, 'incoming', ${ev.at}, ${page.simulated},
                    ${JSON.stringify({ fbPageId: page.id, psid: ev.psid })}::jsonb)
            returning id`,
      );
      interactionId = String(i.id);
    }
    await tx.execute(sql`
      insert into messages (tenant_id, interaction_id, direction, body, attachments, external_id, status, created_at)
      values (${page.tenant_id}::uuid, ${interactionId}::uuid, 'in', ${ev.text}, ${JSON.stringify(ev.attachments)}::jsonb,
              ${ev.mid}, 'received', ${ev.at})
      on conflict do nothing`);
    await tx.execute(sql`update fb_pages set last_event_at = now() where id = ${page.id}::uuid`);
    return interactionId;
  }

  private async recordEcho(tx: Tx, page: PageRow, ev: MessengerEvent): Promise<void> {
    if (ev.mid) {
      const [dup] = await rows(tx, sql`select 1 from messages where tenant_id = ${page.tenant_id}::uuid and external_id = ${ev.mid}`);
      if (dup) return;
    }
    const [open] = await rows(
      tx,
      sql`select id from interactions where tenant_id = ${page.tenant_id}::uuid and channel = 'MESSENGER'
            and customer_endpoint = ${messengerEndpoint(page.id, ev.psid)} and state in ('incoming', 'connected')
          order by started_at desc limit 1`,
    );
    if (!open) return;
    await tx.execute(sql`
      insert into messages (tenant_id, interaction_id, direction, body, external_id, status, created_at)
      values (${page.tenant_id}::uuid, ${open.id as string}::uuid, 'out', ${ev.text}, ${ev.mid}, 'sent', ${ev.at})
      on conflict do nothing`);
  }

  // ------------------------------------------------------------------ inbox

  async list(view: 'waiting' | 'mine' | 'open' | 'recent', accountId?: string): Promise<InboxConversationDto[]> {
    const p = requirePrincipal();
    const where: SQL[] = [sql`i.channel = 'MESSENGER'`];
    if (view === 'waiting') where.push(sql`i.state = 'incoming'`);
    else if (view === 'mine') where.push(sql`i.state in ('incoming', 'connected') and i.agent_user_id = ${p.userId}::uuid`);
    else if (view === 'open') where.push(sql`i.state in ('incoming', 'connected')`);
    else where.push(sql`i.state in ('ended', 'missed') and i.updated_at > now() - interval '7 days'`);
    if (accountId) where.push(sql`fp.id = ${accountId}::uuid`);
    return this.tenantDb.run(async (tx) =>
      (await rows(tx, sql`${CONVERSATION_SELECT} where ${sql.join(where, sql` and `)} order by coalesce(lm.created_at, i.started_at) desc limit 200`)).map(
        toConversation,
      ),
    );
  }

  async get(id: string): Promise<InboxConversationDetail> {
    return this.tenantDb.run((tx) => this.getTx(tx, id));
  }

  async claim(id: string): Promise<InboxConversationDetail> {
    return this.tenantDb.run(async (tx) => {
      await this.lockOwned(tx, id, false);
      await tx.execute(sql`
        update interactions set agent_user_id = ${requirePrincipal().userId}::uuid, state = 'connected',
               connected_at = coalesce(connected_at, now()), updated_at = now()
         where id = ${id}::uuid`);
      return this.getTx(tx, id);
    });
  }

  async reply(id: string, text: string): Promise<InboxConversationDetail> {
    const p = requirePrincipal();
    const ctx = await this.tenantDb.run(async (tx) => {
      const i = await this.lockOwned(tx, id, false);
      const attrs = i.attributes as { fbPageId: string; psid: string };
      const [page] = await rows<PageRow & Row>(tx, sql`select * from fb_pages where id = ${attrs.fbPageId}::uuid`);
      const [fu] = await rows(tx, sql`select last_inbound_at from fb_users where fb_page_id = ${attrs.fbPageId}::uuid and psid = ${attrs.psid}`);
      if (!page || page.status === 'disabled') throw new BadRequestException('Trang đã bị tắt');
      if (!messengerCanReply(iso(fu?.last_inbound_at))) {
        throw new BadRequestException('Quá 24 giờ từ tin nhắn cuối của khách: Messenger không cho trang trả lời');
      }
      await tx.execute(sql`
        update interactions set agent_user_id = coalesce(agent_user_id, ${p.userId}::uuid), state = 'connected',
               connected_at = coalesce(connected_at, now()), updated_at = now()
         where id = ${id}::uuid`);
      return { page, psid: attrs.psid };
    });

    let status: 'sent' | 'failed' | 'simulated' = 'simulated';
    let externalId: string | null = null;
    let error: string | null = null;
    if (!ctx.page.simulated) {
      try {
        externalId = await this.send(ctx.page, ctx.psid, text);
        status = 'sent';
      } catch (err) {
        status = 'failed';
        error = (err as Error).message.slice(0, 500);
        this.logger.warn(`Messenger send failed (${id}): ${error}`);
      }
    }
    return this.tenantDb.run(async (tx) => {
      await tx.execute(sql`
        insert into messages (tenant_id, interaction_id, direction, body, external_id, status, error, sender_user_id)
        values (${p.tenant.id}, ${id}::uuid, 'out', ${text}, ${externalId}, ${status}, ${error}, ${p.userId})`);
      await tx.execute(sql`update interactions set updated_at = now() where id = ${id}::uuid`);
      return this.getTx(tx, id);
    });
  }

  async end(id: string): Promise<InboxConversationDetail> {
    return this.tenantDb.run(async (tx) => {
      const i = await this.lockOwned(tx, id, true, true);
      if (i.state === 'ended' || i.state === 'missed') return this.getTx(tx, id);
      await tx.execute(sql`
        update interactions set state = case when connected_at is null then 'missed' else 'ended' end,
               agent_user_id = coalesce(agent_user_id, ${requirePrincipal().userId}::uuid),
               ended_at = now(), duration_sec = extract(epoch from now() - coalesce(connected_at, started_at))::int, updated_at = now()
         where id = ${id}::uuid`);
      return this.getTx(tx, id);
    });
  }

  async linkCustomer(id: string, customerId: string): Promise<InboxConversationDetail> {
    return this.tenantDb.run(async (tx) => {
      const [i] = await rows(tx, sql`select * from interactions where id = ${id}::uuid and channel = 'MESSENGER' for update`);
      if (!i) throw new NotFoundException('Không tìm thấy hội thoại');
      const [c] = await rows(tx, sql`select id from customers where id = ${customerId}::uuid`);
      if (!c) throw new NotFoundException('Không tìm thấy khách hàng');
      const attrs = i.attributes as { fbPageId: string; psid: string };
      await tx.execute(sql`update fb_users set customer_id = ${customerId}::uuid where fb_page_id = ${attrs.fbPageId}::uuid and psid = ${attrs.psid}`);
      await tx.execute(sql`
        update interactions set customer_id = ${customerId}::uuid, updated_at = now()
         where channel = 'MESSENGER' and customer_endpoint = ${messengerEndpoint(attrs.fbPageId, attrs.psid)}
           and (customer_id is null or id = ${id}::uuid)`);
      return this.getTx(tx, id);
    });
  }

  async simulate(pageId: string, text: string, displayName?: string): Promise<InboxConversationDetail> {
    return this.tenantDb.run(async (tx) => {
      const [page] = await rows<PageRow & Row>(tx, sql`select * from fb_pages where id = ${pageId}::uuid`);
      if (!page) throw new NotFoundException('Không tìm thấy trang');
      if (!page.simulated) throw new BadRequestException('Chỉ giả lập được với trang giả lập');
      const id = await this.store(
        tx,
        page,
        {
          kind: 'message',
          pageId: page.page_id,
          psid: `${Date.now()}${Math.floor(Math.random() * 1e4)}`,
          mid: `sim-${randomUUID()}`,
          text,
          attachments: [],
          at: new Date(),
        },
        displayName ?? null,
      );
      return this.getTx(tx, id);
    });
  }

  // ------------------------------------------------------------------

  private async send(page: PageRow, psid: string, text: string): Promise<string> {
    if (!page.page_token_enc) throw new Error('Chưa có Page access token');
    const url = `${this.cfg.FACEBOOK_GRAPH_URL.replace(/\/$/, '')}/me/messages`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.box.open(page.page_token_enc)}` },
      body: JSON.stringify({ recipient: { id: psid }, messaging_type: 'RESPONSE', message: { text } }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string; code?: number } };
    if (!res.ok || body.error) {
      const msg = `Facebook ${body.error?.code ?? res.status}: ${body.error?.message ?? 'lỗi không rõ'}`;
      if (body.error?.code === 190) {
        await this.tenantDb.runAsPlatform((tx) =>
          tx.execute(sql`update fb_pages set status = 'error', last_error = ${'Page access token hết hạn hoặc bị thu hồi'} where id = ${page.id}::uuid`),
        );
      }
      throw new Error(msg);
    }
    return body.message_id ?? '';
  }

  private async lockOwned(tx: Tx, id: string, allowEnded: boolean, endAction = false): Promise<Row> {
    const p = requirePrincipal();
    const [i] = await rows(tx, sql`select * from interactions where id = ${id}::uuid and channel = 'MESSENGER' for update`);
    if (!i) throw new NotFoundException('Không tìm thấy hội thoại');
    const open = i.state === 'incoming' || i.state === 'connected';
    if (!open && !(allowEnded && endAction)) throw new BadRequestException('Hội thoại đã kết thúc');
    if (open && i.agent_user_id && i.agent_user_id !== p.userId && !hasPermission(p.roles, Permission.CaseSupervise)) {
      throw new ForbiddenException('Hội thoại đang do người khác xử lý');
    }
    return i;
  }

  private async getTx(tx: Tx, id: string): Promise<InboxConversationDetail> {
    const [r] = await rows(tx, sql`${CONVERSATION_SELECT} where i.id = ${id}::uuid and i.channel = 'MESSENGER'`);
    if (!r) throw new NotFoundException('Không tìm thấy hội thoại');
    const msgs = await rows(
      tx,
      sql`select m.*, coalesce(u.display_name, u.email) as sender_name from messages m
            left join users u on u.id = m.sender_user_id where m.interaction_id = ${id}::uuid order by m.created_at, m.id`,
    );
    return {
      ...toConversation(r),
      messages: msgs.map(
        (m): InboxMessageDto => ({
          id: String(m.id),
          direction: m.direction as 'in' | 'out',
          body: (m.body as string) ?? null,
          attachments: (m.attachments as InboxMessageDto['attachments']) ?? [],
          status: m.status as InboxMessageDto['status'],
          error: (m.error as string) ?? null,
          sender: m.sender_user_id ? { id: String(m.sender_user_id), name: String(m.sender_name ?? '—') } : null,
          createdAt: iso(m.created_at)!,
        }),
      ),
    };
  }

  toPage(r: Row): FbPageDto {
    return {
      id: String(r.id),
      name: String(r.name),
      pageId: String(r.page_id),
      appId: (r.app_id as string) ?? null,
      simulated: Boolean(r.simulated),
      status: r.status as FbPageDto['status'],
      lastError: (r.last_error as string) ?? null,
      lastEventAt: iso(r.last_event_at),
      hasAppSecret: !!r.app_secret_enc,
      hasPageToken: !!r.page_token_enc,
      webhookUrl: `${this.cfg.publicUrl}/api/webhooks/messenger/${String(r.webhook_token)}`,
      verifyToken: String(r.verify_token),
      createdAt: iso(r.created_at)!,
    };
  }
}
