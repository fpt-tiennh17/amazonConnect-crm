import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ADVERTISING_MIN_GAP_HOURS,
  CAMPAIGN_CONTACT_STATUSES,
  inCallingWindow,
  nextContactState,
  normalizePhone,
  type AttemptResult,
  type CampaignCallContext,
  type CampaignContactDto,
  type CampaignContactStatus,
  type CampaignDto,
  type CampaignImportResult,
  type CampaignStats,
  type DialMode,
  type DncEntry,
  type Page,
} from '@crm/shared';
import { sql } from 'drizzle-orm';
import { loadConfig } from '../config/config';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import type { CampaignContactsQuery, CampaignImportParsed, CampaignInputParsed } from './campaign.schema';

type Row = Record<string, unknown>;
const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());
const num = (v: unknown): number => (v == null ? 0 : Number(v));

async function rows<T = Row>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)).rows as T[];
}

/** Preview reservations not dialled within this time go back to the pool (worker). */
export const RESERVATION_TTL_MIN = 15;

const CAMPAIGN_COLUMNS = sql`c.*, ci.name as connect_instance_name,
  coalesce(u.display_name, u.email) as created_by_name`;

function toCampaign(r: Row, stats: CampaignStats): CampaignDto {
  return {
    id: String(r.id),
    name: String(r.name),
    purpose: r.purpose as CampaignDto['purpose'],
    mode: r.mode as DialMode,
    status: r.status as CampaignDto['status'],
    description: (r.description as string | null) ?? null,
    script: (r.script as string | null) ?? null,
    connectInstanceId: (r.connect_instance_id as string | null) ?? null,
    connectInstanceName: (r.connect_instance_name as string | null) ?? null,
    queueId: (r.queue_id as string | null) ?? null,
    contactFlowId: (r.contact_flow_id as string | null) ?? null,
    sourcePhone: (r.source_phone as string | null) ?? null,
    windowStart: String(r.window_start),
    windowEnd: String(r.window_end),
    callDays: (r.call_days as number[]).map(Number),
    maxAttempts: num(r.max_attempts),
    retryDelayMinutes: num(r.retry_delay_minutes),
    retryDispositionCodes: (r.retry_disposition_codes as string[]) ?? [],
    dialRatio: Number(r.dial_ratio),
    lastError: (r.last_error as string | null) ?? null,
    createdByName: (r.created_by_name as string | null) ?? null,
    startedAt: iso(r.started_at),
    completedAt: iso(r.completed_at),
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
    stats,
  };
}

export function toContact(r: Row): CampaignContactDto {
  return {
    id: String(r.id),
    campaignId: String(r.campaign_id),
    phone: String(r.phone_e164),
    name: (r.name as string | null) ?? null,
    customerId: (r.customer_id as string | null) ?? null,
    customerName: (r.customer_name as string | null) ?? null,
    data: (r.data as Record<string, string>) ?? {},
    status: r.status as CampaignContactStatus,
    attempts: num(r.attempts),
    lastAttemptAt: iso(r.last_attempt_at),
    nextAttemptAt: iso(r.next_attempt_at),
    lastResult: (r.last_result as AttemptResult | null) ?? null,
    lastDisposition: ((r.last_disposition_label ?? r.last_disposition) as string | null) ?? null,
  };
}

const CONTACT_COLUMNS = sql`cc.*, cu.full_name as customer_name,
  (select d.label from dispositions d where d.code = cc.last_disposition limit 1) as last_disposition_label`;

function emptyStats(): CampaignStats {
  return {
    total: 0,
    byStatus: Object.fromEntries(CAMPAIGN_CONTACT_STATUSES.map((s) => [s, 0])) as CampaignStats['byStatus'],
    attempts: 0,
    connected: 0,
    byResult: {},
    byDisposition: [],
  };
}

@Injectable()
export class CampaignsService {
  constructor(private readonly tenantDb: TenantDb) {}

  // ---- Campaign CRUD ------------------------------------------------------

  async list(): Promise<CampaignDto[]> {
    return this.tenantDb.run(async (tx) => {
      const list = await rows(
        tx,
        sql`select ${CAMPAIGN_COLUMNS} from campaigns c
              left join connect_instances ci on ci.id = c.connect_instance_id
              left join users u on u.id = c.created_by
             order by (c.status = 'running') desc, c.created_at desc limit 500`,
      );
      const counts = await rows(
        tx,
        sql`select campaign_id, status, count(*) as n from campaign_contacts group by campaign_id, status`,
      );
      const stats = new Map<string, CampaignStats>();
      for (const c of counts) {
        const s = stats.get(String(c.campaign_id)) ?? emptyStats();
        s.byStatus[c.status as CampaignContactStatus] = num(c.n);
        s.total += num(c.n);
        stats.set(String(c.campaign_id), s);
      }
      return list.map((r) => toCampaign(r, stats.get(String(r.id)) ?? emptyStats()));
    });
  }

  async get(id: string): Promise<CampaignDto> {
    return this.tenantDb.run((tx) => this.getTx(tx, id));
  }

  private async getTx(tx: Tx, id: string): Promise<CampaignDto> {
    const [r] = await rows(
      tx,
      sql`select ${CAMPAIGN_COLUMNS} from campaigns c
            left join connect_instances ci on ci.id = c.connect_instance_id
            left join users u on u.id = c.created_by
           where c.id = ${id}`,
    );
    if (!r) throw new NotFoundException('Không tìm thấy chiến dịch');
    return toCampaign(r, await this.stats(tx, id));
  }

  private async stats(tx: Tx, id: string): Promise<CampaignStats> {
    const s = emptyStats();
    for (const r of await rows(tx, sql`select status, count(*) as n from campaign_contacts where campaign_id = ${id} group by status`)) {
      s.byStatus[r.status as CampaignContactStatus] = num(r.n);
      s.total += num(r.n);
    }
    for (const r of await rows(tx, sql`select result, count(*) as n from campaign_attempts where campaign_id = ${id} group by result`)) {
      s.byResult[r.result as AttemptResult] = num(r.n);
      s.attempts += num(r.n);
    }
    s.connected = s.byResult.connected ?? 0;
    s.byDisposition = (
      await rows(
        tx,
        sql`select coalesce(d.label, a.disposition_code) as label, count(*) as n
              from campaign_attempts a left join dispositions d on d.code = a.disposition_code
             where a.campaign_id = ${id} and a.disposition_code is not null
             group by 1 order by 2 desc`,
      )
    ).map((r) => ({ label: String(r.label), count: num(r.n) }));
    return s;
  }

  async create(input: CampaignInputParsed): Promise<CampaignDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      await this.checkInstance(tx, input.connectInstanceId);
      const [r] = await rows<{ id: string }>(
        tx,
        sql`insert into campaigns (tenant_id, name, purpose, mode, description, script, connect_instance_id, queue_id,
              contact_flow_id, source_phone, window_start, window_end, call_days, max_attempts, retry_delay_minutes,
              retry_disposition_codes, dial_ratio, created_by)
            values (${p.tenant.id}, ${input.name}, ${input.purpose}, ${input.mode}, ${input.description}, ${input.script},
              ${input.connectInstanceId}, ${input.queueId}, ${input.contactFlowId}, ${input.sourcePhone},
              ${input.windowStart}, ${input.windowEnd}, ${pgIntArray(input.callDays)}, ${input.maxAttempts},
              ${input.retryDelayMinutes}, ${pgTextArray(input.retryDispositionCodes)}, ${input.dialRatio}, ${p.userId})
            returning id`,
      );
      return this.getTx(tx, r.id);
    });
  }

  async update(id: string, input: CampaignInputParsed): Promise<CampaignDto> {
    return this.tenantDb.run(async (tx) => {
      const current = await this.lockCampaign(tx, id);
      if (current.status === 'running') throw new ConflictException('Tạm dừng chiến dịch trước khi sửa');
      if (current.status === 'completed') throw new ConflictException('Chiến dịch đã kết thúc');
      await this.checkInstance(tx, input.connectInstanceId);
      await tx.execute(
        sql`update campaigns set name = ${input.name}, purpose = ${input.purpose}, mode = ${input.mode},
              description = ${input.description}, script = ${input.script},
              connect_instance_id = ${input.connectInstanceId}, queue_id = ${input.queueId},
              contact_flow_id = ${input.contactFlowId}, source_phone = ${input.sourcePhone},
              window_start = ${input.windowStart}, window_end = ${input.windowEnd},
              call_days = ${pgIntArray(input.callDays)}, max_attempts = ${input.maxAttempts},
              retry_delay_minutes = ${input.retryDelayMinutes},
              retry_disposition_codes = ${pgTextArray(input.retryDispositionCodes)},
              dial_ratio = ${input.dialRatio}, updated_at = now()
            where id = ${id}`,
      );
      return this.getTx(tx, id);
    });
  }

  async remove(id: string): Promise<{ id: string }> {
    return this.tenantDb.run(async (tx) => {
      const c = await this.lockCampaign(tx, id);
      if (c.status !== 'draft') throw new ConflictException('Chỉ xóa được chiến dịch nháp. Chiến dịch đã chạy thì kết thúc nó.');
      await tx.execute(sql`delete from campaigns where id = ${id}`);
      return { id };
    });
  }

  async setStatus(id: string, action: 'start' | 'pause' | 'complete'): Promise<CampaignDto> {
    return this.tenantDb.run(async (tx) => {
      const c = await this.lockCampaign(tx, id);
      if (action === 'start') {
        if (c.status === 'running') return this.getTx(tx, id);
        if (c.status === 'completed') throw new ConflictException('Chiến dịch đã kết thúc');
        if (c.mode === 'progressive') {
          const real = !!c.connect_instance_id;
          if (!real && !loadConfig().CRM_ENABLE_CCP_SIMULATOR) {
            throw new BadRequestException('Chiến dịch tự động cần chọn instance Amazon Connect');
          }
          if (real && (!c.queue_id || !c.contact_flow_id || !c.source_phone)) {
            throw new BadRequestException('Chiến dịch tự động cần Queue ID, Contact flow ID và số gọi ra');
          }
        }
        const [{ n }] = await rows(tx, sql`select count(*) as n from campaign_contacts where campaign_id = ${id} and status = 'pending'`);
        if (!num(n)) throw new BadRequestException('Chiến dịch chưa có khách hàng nào để gọi');
        await tx.execute(
          sql`update campaigns set status = 'running', started_at = coalesce(started_at, now()), last_error = null,
                updated_at = now() where id = ${id}`,
        );
      } else if (action === 'pause') {
        if (c.status !== 'running') throw new ConflictException('Chiến dịch không chạy');
        await tx.execute(sql`update campaigns set status = 'paused', updated_at = now() where id = ${id}`);
        // Agents holding a preview contact give it back.
        await tx.execute(
          sql`update campaign_contacts set status = 'pending', reserved_by = null, reserved_at = null, updated_at = now()
               where campaign_id = ${id} and status = 'reserved'`,
        );
      } else {
        if (c.status === 'completed') return this.getTx(tx, id);
        await tx.execute(
          sql`update campaigns set status = 'completed', completed_at = now(), updated_at = now() where id = ${id}`,
        );
        await tx.execute(
          sql`update campaign_contacts set status = 'cancelled', reserved_by = null, updated_at = now()
               where campaign_id = ${id} and status in ('pending', 'reserved')`,
        );
      }
      return this.getTx(tx, id);
    });
  }

  private async lockCampaign(tx: Tx, id: string): Promise<Row> {
    const [c] = await rows(tx, sql`select * from campaigns where id = ${id} for update`);
    if (!c) throw new NotFoundException('Không tìm thấy chiến dịch');
    return c;
  }

  private async checkInstance(tx: Tx, instanceId: string | null): Promise<void> {
    if (!instanceId) return;
    const [r] = await rows(tx, sql`select 1 from connect_instances where id = ${instanceId}`);
    if (!r) throw new BadRequestException('Instance Amazon Connect không tồn tại');
  }

  // ---- Contacts -----------------------------------------------------------

  async importRows(id: string, input: CampaignImportParsed): Promise<CampaignImportResult> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const c = await this.lockCampaign(tx, id);
      if (c.status === 'completed') throw new ConflictException('Chiến dịch đã kết thúc');
      const result: CampaignImportResult = { added: 0, duplicates: 0, invalid: [], dnc: 0 };
      const seen = new Set<string>();
      const valid: { phone: string; name: string | null; data: Record<string, string> }[] = [];
      input.rows.forEach((r, i) => {
        const phone = normalizePhone(r.phone, p.tenant.defaultCountry);
        if (!phone) {
          if (result.invalid.length < 200) result.invalid.push({ row: i + 1, phone: r.phone, reason: 'Số điện thoại không hợp lệ' });
          return;
        }
        if (seen.has(phone)) {
          result.duplicates++;
          return;
        }
        seen.add(phone);
        valid.push({ phone, name: r.name, data: r.data });
      });
      const added = await this.insertContacts(tx, id, p.tenant.id, valid);
      result.added = added.added;
      result.dnc = added.dnc;
      result.duplicates += valid.length - added.added;
      return result;
    });
  }

  async importSegment(id: string, segment: string): Promise<CampaignImportResult> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const c = await this.lockCampaign(tx, id);
      if (c.status === 'completed') throw new ConflictException('Chiến dịch đã kết thúc');
      const list = await rows<{ phone: string; name: string }>(
        tx,
        sql`select distinct on (cu.id) cp.phone_e164 as phone, cu.full_name as name
              from customers cu join customer_phones cp on cp.customer_id = cu.id
             where lower(cu.segment) = lower(${segment})
             order by cu.id, cp.is_primary desc, cp.created_at`,
      );
      const unique = [...new Map(list.map((r) => [r.phone, r])).values()];
      const added = await this.insertContacts(
        tx,
        id,
        p.tenant.id,
        unique.map((r) => ({ phone: r.phone, name: r.name, data: {} })),
      );
      return { added: added.added, duplicates: list.length - added.added, invalid: [], dnc: added.dnc };
    });
  }

  /** Inserts in chunks; links a customer when exactly one has the number; DNC numbers are stored as "dnc". */
  private async insertContacts(
    tx: Tx,
    campaignId: string,
    tenantId: string,
    list: { phone: string; name: string | null; data: Record<string, string> }[],
  ): Promise<{ added: number; dnc: number }> {
    let added = 0;
    let dnc = 0;
    for (let i = 0; i < list.length; i += 500) {
      const chunk = list.slice(i, i + 500);
      const inserted = await rows<{ status: string }>(
        tx,
        sql`insert into campaign_contacts (tenant_id, campaign_id, phone_e164, name, data, customer_id, status)
            select ${tenantId}, ${campaignId}, x.phone, x.name, x.data,
                   (select min(cp.customer_id::text)::uuid from customer_phones cp where cp.phone_e164 = x.phone
                     having count(distinct cp.customer_id) = 1),
                   case when exists (select 1 from dnc_numbers d where d.phone_e164 = x.phone) then 'dnc' else 'pending' end
              from jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb) as x(phone text, name text, data jsonb)
            on conflict (campaign_id, phone_e164) do nothing
            returning status`,
      );
      added += inserted.length;
      dnc += inserted.filter((r) => r.status === 'dnc').length;
    }
    return { added, dnc };
  }

  async contacts(id: string, q: CampaignContactsQuery): Promise<Page<CampaignContactDto> & { total: number }> {
    return this.tenantDb.run(async (tx) => {
      const where = sql`cc.campaign_id = ${id}
        ${q.status ? sql`and cc.status = ${q.status}` : sql``}
        ${q.q ? sql`and (cc.phone_e164 like ${'%' + q.q.replace(/[%_\\]/g, '') + '%'} or cc.name ilike ${'%' + q.q.replace(/[%_\\]/g, '') + '%'})` : sql``}`;
      const list = await rows(
        tx,
        sql`select ${CONTACT_COLUMNS} from campaign_contacts cc left join customers cu on cu.id = cc.customer_id
             where ${where} order by cc.created_at, cc.id offset ${q.offset} limit ${q.limit}`,
      );
      const [{ n }] = await rows(tx, sql`select count(*) as n from campaign_contacts cc where ${where}`);
      return { items: list.map(toContact), nextCursor: null, total: num(n) };
    });
  }

  async cancelContact(contactId: string): Promise<CampaignContactDto> {
    return this.tenantDb.run(async (tx) => {
      const [r] = await rows(
        tx,
        sql`update campaign_contacts set status = 'cancelled', reserved_by = null, updated_at = now()
             where id = ${contactId} and status in ('pending', 'reserved') returning id`,
      );
      if (!r) throw new ConflictException('Chỉ hủy được khách đang chờ gọi');
      return this.contactTx(tx, contactId);
    });
  }

  private async contactTx(tx: Tx, contactId: string): Promise<CampaignContactDto> {
    const [r] = await rows(
      tx,
      sql`select ${CONTACT_COLUMNS} from campaign_contacts cc left join customers cu on cu.id = cc.customer_id
           where cc.id = ${contactId}`,
    );
    if (!r) throw new NotFoundException('Không tìm thấy khách trong chiến dịch');
    return toContact(r);
  }

  // ---- Preview dialling (agent) ------------------------------------------

  async retryCodes(id: string): Promise<{ retryDispositionCodes: string[] }> {
    const [r] = await this.tenantDb.run((tx) =>
      rows<{ retry_disposition_codes: string[] }>(tx, sql`select retry_disposition_codes from campaigns where id = ${id}`),
    );
    if (!r) throw new NotFoundException('Không tìm thấy chiến dịch');
    return { retryDispositionCodes: r.retry_disposition_codes ?? [] };
  }

  /** Running preview campaigns the agent can work now, with how many contacts are ready. */
  async workList(): Promise<
    { id: string; name: string; purpose: string; inWindow: boolean; ready: number; mine: CampaignContactDto | null }[]
  > {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const tz = await this.timezone(tx);
      const list = await rows(
        tx,
        sql`select c.*, (select count(*) from campaign_contacts cc where cc.campaign_id = c.id and cc.status = 'pending'
                          and (cc.next_attempt_at is null or cc.next_attempt_at <= now())) as ready
              from campaigns c where c.status = 'running' and c.mode = 'preview' order by c.name`,
      );
      const out = [];
      for (const c of list) {
        const [mine] = await rows(
          tx,
          sql`select ${CONTACT_COLUMNS} from campaign_contacts cc left join customers cu on cu.id = cc.customer_id
               where cc.campaign_id = ${c.id} and cc.reserved_by = ${p.userId} and cc.status = 'reserved' limit 1`,
        );
        out.push({
          id: String(c.id),
          name: String(c.name),
          purpose: String(c.purpose),
          inWindow: inCallingWindow(windowOf(c), new Date(), tz),
          ready: num(c.ready),
          mine: mine ? toContact(mine) : null,
        });
      }
      return out;
    });
  }

  /** Reserves the next callable contact for this agent (or returns the one already held). */
  async next(campaignId: string): Promise<CampaignContactDto | null> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const c = await this.callableCampaign(tx, campaignId, 'preview');
      const [held] = await rows<{ id: string }>(
        tx,
        sql`select id from campaign_contacts where campaign_id = ${campaignId} and reserved_by = ${p.userId} and status = 'reserved'`,
      );
      if (held) return this.contactTx(tx, held.id);
      if (c.purpose === 'advertising') await this.parkWithoutConsent(tx, campaignId);
      const gap = c.purpose === 'advertising' ? ADVERTISING_MIN_GAP_HOURS : 0;
      const [r] = await rows<{ id: string }>(
        tx,
        sql`update campaign_contacts set status = 'reserved', reserved_by = ${p.userId}, reserved_at = now(), updated_at = now()
             where id = (
               select cc.id from campaign_contacts cc
                where cc.campaign_id = ${campaignId} and cc.status = 'pending'
                  and (cc.next_attempt_at is null or cc.next_attempt_at <= now())
                  and not exists (select 1 from dnc_numbers d where d.phone_e164 = cc.phone_e164)
                  and (${gap} = 0 or not exists (
                        select 1 from campaign_attempts a where a.phone_e164 = cc.phone_e164 and a.purpose = 'advertising'
                           and a.started_at > now() - make_interval(hours => ${gap})))
                order by cc.next_attempt_at nulls first, cc.created_at, cc.id
                limit 1 for update skip locked)
            returning id`,
      );
      // Numbers added to the DNC list after import are retired here.
      await tx.execute(
        sql`update campaign_contacts cc set status = 'dnc', updated_at = now()
             where cc.campaign_id = ${campaignId} and cc.status = 'pending'
               and exists (select 1 from dnc_numbers d where d.phone_e164 = cc.phone_e164)`,
      );
      return r ? this.contactTx(tx, r.id) : null;
    });
  }

  async skip(contactId: string): Promise<{ ok: true }> {
    const p = requirePrincipal();
    await this.tenantDb.run(async (tx) => {
      const [r] = await rows(
        tx,
        sql`update campaign_contacts set status = 'pending', reserved_by = null, reserved_at = null, updated_at = now()
             where id = ${contactId} and reserved_by = ${p.userId} and status = 'reserved' returning id`,
      );
      if (!r) throw new ConflictException('Bạn không giữ khách này');
    });
    return { ok: true };
  }

  /** Starts an attempt for a reserved contact; the browser then dials through the CCP. */
  async dial(contactId: string): Promise<CampaignCallContext> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [cc] = await rows(
        tx,
        sql`select * from campaign_contacts where id = ${contactId} for update`,
      );
      if (!cc || cc.reserved_by !== p.userId || cc.status !== 'reserved') {
        throw new ConflictException('Bạn không giữ khách này. Lấy khách tiếp theo.');
      }
      const c = await this.callableCampaign(tx, String(cc.campaign_id), 'preview');
      const [dnc] = await rows(tx, sql`select 1 from dnc_numbers where phone_e164 = ${cc.phone_e164}`);
      if (dnc) {
        await tx.execute(sql`update campaign_contacts set status = 'dnc', reserved_by = null, updated_at = now() where id = ${contactId}`);
        throw new ConflictException('Số này nằm trong danh sách không gọi (DNC)');
      }
      if (c.purpose === 'advertising' && (await this.parkWithoutConsent(tx, String(cc.campaign_id), contactId))) {
        throw new ConflictException('Khách chưa đồng ý (hoặc đã rút đồng ý) nhận cuộc gọi quảng cáo');
      }
      const [a] = await rows<{ id: string }>(
        tx,
        sql`insert into campaign_attempts (tenant_id, campaign_id, campaign_contact_id, phone_e164, attempt_no,
              agent_user_id, purpose)
            values (${p.tenant.id}, ${c.id}, ${contactId}, ${cc.phone_e164}, ${num(cc.attempts) + 1}, ${p.userId}, ${c.purpose})
            returning id`,
      );
      await tx.execute(
        sql`update campaign_contacts set status = 'dialing', attempts = attempts + 1, last_attempt_at = now(),
              reserved_by = null, reserved_at = null, updated_at = now() where id = ${contactId}`,
      );
      return this.callContextTx(tx, a.id);
    });
  }

  private async callableCampaign(tx: Tx, id: string, mode: DialMode): Promise<Row> {
    const [c] = await rows(tx, sql`select * from campaigns where id = ${id}`);
    if (!c) throw new NotFoundException('Không tìm thấy chiến dịch');
    if (c.status !== 'running') throw new ConflictException('Chiến dịch không chạy');
    if (c.mode !== mode) throw new BadRequestException('Chiến dịch này do hệ thống tự quay số');
    if (!inCallingWindow(windowOf(c), new Date(), await this.timezone(tx))) {
      throw new ConflictException(`Ngoài khung giờ gọi của chiến dịch (${c.window_start}–${c.window_end})`);
    }
    return c;
  }

  /**
   * Advertising campaigns: parks pending contacts whose voice consent was withdrawn, or
   * missing when the tenant requires consent. Returns how many were parked.
   */
  private async parkWithoutConsent(tx: Tx, campaignId: string, contactId?: string): Promise<number> {
    const r = await rows(
      tx,
      sql`update campaign_contacts cc set status = 'no_consent', reserved_by = null, updated_at = now()
            from tenants t
           where t.id = cc.tenant_id and cc.campaign_id = ${campaignId}::uuid and cc.status in ('pending', 'reserved')
             and ${contactId ? sql`cc.id = ${contactId}::uuid` : sql`true`}
             and (crm_consent(cc.tenant_id, cc.phone_e164, 'voice') is false
                  or (t.require_marketing_consent and crm_consent(cc.tenant_id, cc.phone_e164, 'voice') is null))
          returning cc.id`,
    );
    return r.length;
  }

  private async timezone(tx: Tx): Promise<string> {
    const [t] = await rows<{ timezone: string }>(tx, sql`select timezone from tenants where id = ${requirePrincipal().tenant.id}`);
    return t.timezone;
  }

  async callContextTx(tx: Tx, attemptId: string): Promise<CampaignCallContext> {
    const [a] = await rows(
      tx,
      sql`select a.id, a.campaign_id, a.campaign_contact_id, c.name as campaign_name, c.mode, c.script
            from campaign_attempts a join campaigns c on c.id = a.campaign_id where a.id = ${attemptId}`,
    );
    if (!a) throw new NotFoundException('Không tìm thấy lượt gọi');
    return {
      attemptId: String(a.id),
      campaignId: String(a.campaign_id),
      campaignName: String(a.campaign_name),
      mode: a.mode as DialMode,
      script: (a.script as string | null) ?? null,
      contact: await this.contactTx(tx, String(a.campaign_contact_id)),
    };
  }

  // ---- Call lifecycle (called from InteractionsService) --------------------

  /**
   * Ties a CCP contact event to its campaign attempt. Returns the call context, or
   * null when the attempt does not exist or belongs to another agent.
   */
  async onContactEvent(
    tx: Tx,
    attemptId: string,
    event: 'incoming' | 'connected' | 'ended',
    contactId: string,
    interactionId: string,
    userId: string,
  ): Promise<CampaignCallContext | null> {
    const [a] = await rows(tx, sql`select * from campaign_attempts where id = ${attemptId} for update`);
    if (!a) return null;
    if (a.agent_user_id && a.agent_user_id !== userId) return null;
    if (a.contact_id && a.contact_id !== contactId) return null;
    await tx.execute(
      sql`update campaign_attempts set contact_id = coalesce(contact_id, ${contactId}),
            interaction_id = coalesce(interaction_id, ${interactionId}::uuid),
            agent_user_id = coalesce(agent_user_id, ${userId}::uuid),
            offered_user_id = null,
            result = case when ${event} = 'connected' and result in ('dialing', 'offered') then 'connected' else result end,
            connected_at = case when ${event} = 'connected' then coalesce(connected_at, now()) else connected_at end,
            ended_at = case when ${event} = 'ended' then coalesce(ended_at, now()) else ended_at end
          where id = ${attemptId}`,
    );
    await tx.execute(
      sql`update interactions set attributes = attributes || jsonb_build_object('crmCampaignId', ${String(a.campaign_id)}::text,
            'crmAttemptId', ${attemptId}::text)
          where id = ${interactionId}`,
    );
    // Preview call that never connected: count it as no answer right away.
    if (event === 'ended' && !a.connected_at) {
      const [i] = await rows(tx, sql`select connected_at from interactions where id = ${interactionId}`);
      if (!i?.connected_at) await this.settle(tx, attemptId, { result: 'no_answer' });
    }
    return this.callContextTx(tx, attemptId);
  }

  /** Applies the agent's disposition to the campaign contact (retry, done, DNC). */
  async onDisposition(tx: Tx, interactionId: string, dispositionCode: string, callbackAt: Date | null): Promise<void> {
    const [a] = await rows<{ id: string }>(
      tx,
      sql`select id from campaign_attempts where interaction_id = ${interactionId} for update`,
    );
    if (!a) return;
    await this.settle(tx, a.id, { result: 'connected', dispositionCode, callbackAt });
  }

  /**
   * Records the attempt's outcome and moves the campaign contact on. A connected
   * attempt can be re-settled when the agent changes the disposition.
   */
  private async settle(
    tx: Tx,
    attemptId: string,
    outcome: { result: AttemptResult; dispositionCode?: string | null; callbackAt?: Date | null },
  ): Promise<void> {
    const [a] = await rows(
      tx,
      sql`select a.*, cc.attempts, cc.status as contact_status, c.max_attempts, c.retry_delay_minutes,
                 c.retry_disposition_codes, c.status as campaign_status
            from campaign_attempts a
            join campaign_contacts cc on cc.id = a.campaign_contact_id
            join campaigns c on c.id = a.campaign_id
           where a.id = ${attemptId}`,
    );
    if (!a) return;
    if (a.settled_at && outcome.result !== 'connected') return;
    const next = nextContactState(
      {
        maxAttempts: num(a.max_attempts),
        retryDelayMinutes: num(a.retry_delay_minutes),
        retryDispositionCodes: (a.retry_disposition_codes as string[]) ?? [],
      },
      num(a.attempts),
      outcome,
      new Date(),
    );
    // Contacts of a finished campaign stay finished.
    const status = a.campaign_status === 'completed' && next.status === 'pending' ? 'cancelled' : next.status;
    await tx.execute(
      sql`update campaign_attempts set result = case when result = 'connected' then result else ${outcome.result} end,
            disposition_code = ${outcome.dispositionCode ?? null}, ended_at = coalesce(ended_at, now()),
            settled_at = now()
          where id = ${attemptId}`,
    );
    await tx.execute(
      sql`update campaign_contacts set status = ${status}, next_attempt_at = ${next.nextAttemptAt?.toISOString() ?? null}::timestamptz,
            last_result = ${outcome.result}, last_disposition = ${outcome.dispositionCode ?? null}, updated_at = now()
          where id = ${a.campaign_contact_id}`,
    );
    if (status === 'dnc') await this.addDncTx(tx, String(a.phone_e164), 'Khách yêu cầu khi gọi chiến dịch', 'agent');
  }

  // ---- DNC ------------------------------------------------------------------

  async dncList(q: string | undefined, offset: number): Promise<{ items: DncEntry[]; total: number }> {
    return this.tenantDb.run(async (tx) => {
      const where = q ? sql`d.phone_e164 like ${'%' + q.replace(/[^0-9+]/g, '') + '%'}` : sql`true`;
      const list = await rows(
        tx,
        sql`select d.*, coalesce(u.display_name, u.email) as created_by_name from dnc_numbers d
              left join users u on u.id = d.created_by where ${where}
             order by d.created_at desc offset ${offset} limit 100`,
      );
      const [{ n }] = await rows(tx, sql`select count(*) as n from dnc_numbers d where ${where}`);
      return {
        total: num(n),
        items: list.map((r) => ({
          phone: String(r.phone_e164),
          reason: (r.reason as string | null) ?? null,
          source: r.source as DncEntry['source'],
          createdAt: iso(r.created_at)!,
          createdByName: (r.created_by_name as string | null) ?? null,
        })),
      };
    });
  }

  async addDnc(raw: string, reason: string | null): Promise<{ phone: string }> {
    const p = requirePrincipal();
    const phone = normalizePhone(raw, p.tenant.defaultCountry);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ');
    await this.tenantDb.run((tx) => this.addDncTx(tx, phone, reason, 'manual'));
    return { phone };
  }

  async importDnc(list: string[]): Promise<{ added: number; invalid: string[] }> {
    const p = requirePrincipal();
    const phones = new Set<string>();
    const invalid: string[] = [];
    for (const raw of list) {
      const phone = normalizePhone(raw, p.tenant.defaultCountry);
      if (phone) phones.add(phone);
      else if (invalid.length < 200) invalid.push(raw);
    }
    const added = await this.tenantDb.run(async (tx) => {
      const r = await rows(
        tx,
        sql`insert into dnc_numbers (tenant_id, phone_e164, source, created_by)
            select ${p.tenant.id}, x, 'import', ${p.userId} from unnest(${pgTextArray([...phones])}::text[]) as x
            on conflict do nothing returning phone_e164`,
      );
      await this.retireDncContacts(tx);
      return r.length;
    });
    return { added, invalid };
  }

  async removeDnc(raw: string): Promise<{ phone: string }> {
    const phone = normalizePhone(raw, requirePrincipal().tenant.defaultCountry);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ');
    const [r] = await this.tenantDb.run((tx) => rows(tx, sql`delete from dnc_numbers where phone_e164 = ${phone} returning phone_e164`));
    if (!r) throw new NotFoundException('Số này không có trong danh sách');
    return { phone };
  }

  private async addDncTx(tx: Tx, phone: string, reason: string | null, source: 'manual' | 'agent'): Promise<void> {
    const p = requirePrincipal();
    await tx.execute(
      sql`insert into dnc_numbers (tenant_id, phone_e164, reason, source, created_by)
          values (${p.tenant.id}, ${phone}, ${reason}, ${source}, ${p.userId}) on conflict do nothing`,
    );
    await this.retireDncContacts(tx, phone);
  }

  private async retireDncContacts(tx: Tx, phone?: string): Promise<void> {
    await tx.execute(
      sql`update campaign_contacts cc set status = 'dnc', reserved_by = null, updated_at = now()
           where cc.status in ('pending', 'reserved')
             and ${phone ? sql`cc.phone_e164 = ${phone}` : sql`exists (select 1 from dnc_numbers d where d.phone_e164 = cc.phone_e164)`}`,
    );
  }

  // ---- Simulator ---------------------------------------------------------------

  /** Simulator: claims a dialer call offered to this agent (progressive campaigns without Connect). */
  async takeSimOffer(): Promise<CampaignCallContext & { contactId: string } | null> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [a] = await rows<{ id: string; contact_id: string }>(
        tx,
        sql`select id, contact_id from campaign_attempts
             where offered_user_id = ${p.userId} and result = 'offered' and interaction_id is null
             order by started_at limit 1`,
      );
      if (!a) return null;
      return { ...(await this.callContextTx(tx, a.id)), contactId: a.contact_id };
    });
  }
}

function windowOf(c: Row) {
  return {
    windowStart: String(c.window_start),
    windowEnd: String(c.window_end),
    callDays: (c.call_days as number[]).map(Number),
  };
}

function pgIntArray(v: number[]) {
  return sql`${`{${v.join(',')}}`}::integer[]`;
}

function pgTextArray(v: string[]) {
  return sql`${`{${v.map((x) => `"${x.replace(/["\\]/g, '')}"`).join(',')}}`}::text[]`;
}
