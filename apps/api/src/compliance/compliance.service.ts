import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  CONSENT_CHANNELS,
  marketingAllowed,
  normalizePhone,
  type ComplianceSettings,
  type ConsentChannel,
  type ConsentEvent,
  type ConsentImportRow,
  type ConsentInput,
  type ConsentSource,
  type ConsentStatus,
  type DncSyncRun,
  type PhoneConsent,
} from '@crm/shared';
import { sql, type SQL } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

async function rows<T extends Row = Row>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)).rows as T[];
}

const pgTextArray = (a: string[]) => `{${a.map((x) => `"${x.replace(/["\\]/g, '\\$&')}"`).join(',')}}`;

function toEvent(r: Row): ConsentEvent {
  return {
    id: String(r.id),
    phone: String(r.phone_e164),
    channel: r.channel as ConsentChannel,
    status: r.status as ConsentStatus,
    source: r.source as ConsentSource,
    note: (r.note as string) ?? null,
    interactionId: (r.interaction_id as string) ?? null,
    recordedBy: (r.recorded_by_name as string) ?? null,
    recordedAt: iso(r.recorded_at)!,
  };
}

function toRun(r: Row): DncSyncRun {
  return {
    id: String(r.id),
    fileName: (r.file_name as string) ?? null,
    status: r.status as DncSyncRun['status'],
    received: Number(r.received),
    invalid: Number(r.invalid),
    added: Number(r.added),
    removed: Number(r.removed),
    total: r.total == null ? null : Number(r.total),
    createdBy: (r.created_by_name as string) ?? null,
    startedAt: iso(r.started_at)!,
    finishedAt: iso(r.finished_at),
  };
}

/**
 * Decree 91/2020 compliance beyond the calling window: prior consent for advertising
 * (per phone number and channel, append-only history) and the national DNC list.
 */
@Injectable()
export class ComplianceService {
  constructor(private readonly tenantDb: TenantDb) {}

  // ------------------------------------------------------------------ settings

  async settings(): Promise<ComplianceSettings> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [t] = await rows(tx, sql`select require_marketing_consent from tenants where id = ${p.tenant.id}`);
      return { requireMarketingConsent: Boolean(t?.require_marketing_consent) };
    });
  }

  async setSettings(s: ComplianceSettings): Promise<ComplianceSettings> {
    const p = requirePrincipal();
    await this.tenantDb.run(async (tx) => {
      await tx.execute(sql`update tenants set require_marketing_consent = ${s.requireMarketingConsent} where id = ${p.tenant.id}`);
      // Turning the requirement off gives "no record" contacts back to their campaigns.
      if (!s.requireMarketingConsent) {
        await tx.execute(sql`
          update campaign_contacts cc set status = 'pending', updated_at = now()
           where cc.status = 'no_consent' and crm_consent(cc.tenant_id, cc.phone_e164, 'voice') is null`);
      }
    });
    return this.settings();
  }

  // ------------------------------------------------------------------ consent

  /** Current consent and DNC state of each number. */
  async forPhones(raw: string[]): Promise<PhoneConsent[]> {
    const p = requirePrincipal();
    const phones = [...new Set(raw.map((x) => normalizePhone(x, p.tenant.defaultCountry)).filter((x): x is string => !!x))];
    if (!phones.length) return [];
    return this.tenantDb.run(async (tx) => {
      const latest = await rows(
        tx,
        sql`select distinct on (phone_e164, channel) phone_e164, channel, status, source, recorded_at
              from marketing_consents where phone_e164 = any(${pgTextArray(phones)}::text[])
             order by phone_e164, channel, recorded_at desc`,
      );
      const dnc = await rows(tx, sql`select phone_e164 from dnc_numbers where phone_e164 = any(${pgTextArray(phones)}::text[])`);
      return phones.map((phone) => {
        const channels = Object.fromEntries(
          CONSENT_CHANNELS.map((ch) => {
            const r = latest.find((x) => x.phone_e164 === phone && x.channel === ch);
            return [ch, r ? { status: r.status as ConsentStatus, source: r.source as ConsentSource, recordedAt: iso(r.recorded_at)! } : null];
          }),
        ) as PhoneConsent['channels'];
        return { phone, dnc: dnc.some((d) => d.phone_e164 === phone), channels };
      });
    });
  }

  async forCustomer(customerId: string): Promise<PhoneConsent[]> {
    const phones = await this.tenantDb.run(async (tx) => {
      const [c] = await rows(tx, sql`select id from customers where id = ${customerId}::uuid`);
      if (!c) throw new NotFoundException('Không tìm thấy khách hàng');
      return rows(tx, sql`select phone_e164 from customer_phones where customer_id = ${customerId}::uuid order by is_primary desc, phone_e164`);
    });
    return this.forPhones(phones.map((r) => String(r.phone_e164)));
  }

  async history(rawPhone: string): Promise<ConsentEvent[]> {
    const p = requirePrincipal();
    const phone = normalizePhone(rawPhone, p.tenant.defaultCountry);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ');
    return this.tenantDb.run(async (tx) =>
      (
        await rows(
          tx,
          sql`select m.*, coalesce(u.display_name, u.email) as recorded_by_name from marketing_consents m
                left join users u on u.id = m.recorded_by
               where m.phone_e164 = ${phone} order by m.recorded_at desc limit 200`,
        )
      ).map(toEvent),
    );
  }

  async recent(offset: number): Promise<{ items: ConsentEvent[]; total: number }> {
    return this.tenantDb.run(async (tx) => {
      const items = await rows(
        tx,
        sql`select m.*, coalesce(u.display_name, u.email) as recorded_by_name from marketing_consents m
              left join users u on u.id = m.recorded_by
             order by m.recorded_at desc limit 100 offset ${offset}`,
      );
      const [{ n }] = await rows(tx, sql`select count(*) as n from marketing_consents`);
      return { items: items.map(toEvent), total: Number(n) };
    });
  }

  async record(input: ConsentInput): Promise<PhoneConsent> {
    const p = requirePrincipal();
    const phone = normalizePhone(input.phone, p.tenant.defaultCountry);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ');
    await this.tenantDb.run(async (tx) => {
      await this.insertTx(tx, [{ phone, channel: input.channel, status: input.status }], input.source, input.note ?? null, {
        customerId: input.customerId ?? null,
        interactionId: input.interactionId ?? null,
      });
    });
    return (await this.forPhones([phone]))[0];
  }

  /** Bulk import (e.g. consents collected on paper or a web form). */
  async import(list: ConsentImportRow[], note: string | null): Promise<{ added: number; invalid: string[] }> {
    const p = requirePrincipal();
    const ok: ConsentImportRow[] = [];
    const invalid: string[] = [];
    for (const r of list) {
      const phone = normalizePhone(r.phone, p.tenant.defaultCountry);
      if (phone) ok.push({ ...r, phone });
      else if (invalid.length < 200) invalid.push(r.phone);
    }
    const added = await this.tenantDb.run((tx) => this.insertTx(tx, ok, 'import', note, {}));
    return { added, invalid };
  }

  /** Whether an advertising message/call may go to a number on a channel. */
  async allowedTx(tx: Tx, phone: string, channel: ConsentChannel): Promise<{ allowed: boolean; reason: string | null }> {
    const p = requirePrincipal();
    const [r] = await rows(
      tx,
      sql`select exists (select 1 from dnc_numbers where phone_e164 = ${phone}) as dnc,
                 crm_consent(${p.tenant.id}::uuid, ${phone}, ${channel}) as consent,
                 (select require_marketing_consent from tenants where id = ${p.tenant.id}) as req`,
    );
    const dnc = Boolean(r.dnc);
    const consent = r.consent == null ? null : Boolean(r.consent);
    if (marketingAllowed(dnc, consent, Boolean(r.req))) return { allowed: true, reason: null };
    return {
      allowed: false,
      reason: dnc
        ? 'Số nằm trong danh sách không liên hệ (DNC)'
        : consent === false
          ? 'Khách đã rút lại đồng ý nhận quảng cáo qua kênh này'
          : 'Chưa có đồng ý nhận quảng cáo của khách qua kênh này',
    };
  }

  private async insertTx(
    tx: Tx,
    list: { phone: string; channel: ConsentChannel; status: ConsentStatus }[],
    source: ConsentSource,
    note: string | null,
    link: { customerId?: string | null; interactionId?: string | null },
  ): Promise<number> {
    const p = requirePrincipal();
    if (!list.length) return 0;
    const res = await rows(
      tx,
      sql`insert into marketing_consents (tenant_id, phone_e164, channel, status, source, note, customer_id, interaction_id, recorded_by)
          select ${p.tenant.id}, x.phone, x.channel, x.status, ${source}, ${note},
                 coalesce(${link.customerId ?? null}::uuid,
                          (select cp.customer_id from customer_phones cp where cp.phone_e164 = x.phone limit 1)),
                 ${link.interactionId ?? null}::uuid, ${p.userId}
            from jsonb_to_recordset(${JSON.stringify(list)}::jsonb) as x(phone text, channel text, status text)
          returning phone_e164, channel, status`,
    );
    // Contacts parked for missing consent go back to their campaigns once voice consent is granted.
    const granted = res.filter((r) => r.channel === 'voice' && r.status === 'granted').map((r) => String(r.phone_e164));
    if (granted.length) {
      await tx.execute(sql`
        update campaign_contacts set status = 'pending', updated_at = now()
         where status = 'no_consent' and phone_e164 = any(${pgTextArray(granted)}::text[])`);
    }
    const withdrawn = res.filter((r) => r.channel === 'voice' && r.status === 'withdrawn').map((r) => String(r.phone_e164));
    if (withdrawn.length) {
      await tx.execute(sql`
        update campaign_contacts cc set status = 'no_consent', reserved_by = null, updated_at = now()
          from campaigns c
         where c.id = cc.campaign_id and c.purpose = 'advertising' and cc.status in ('pending', 'reserved')
           and cc.phone_e164 = any(${pgTextArray(withdrawn)}::text[])`);
    }
    return res.length;
  }

  // ------------------------------------------------------------------ national DNC

  async syncRuns(): Promise<DncSyncRun[]> {
    return this.tenantDb.run(async (tx) =>
      (
        await rows(
          tx,
          sql`select r.*, coalesce(u.display_name, u.email) as created_by_name from dnc_sync_runs r
                left join users u on u.id = r.created_by order by r.started_at desc limit 20`,
        )
      ).map(toRun),
    );
  }

  async startSync(fileName: string | null): Promise<DncSyncRun> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      // Only one sync at a time; a stale one (browser closed) is abandoned after 1 hour.
      await tx.execute(sql`update dnc_sync_runs set status = 'abandoned', finished_at = now()
                            where status = 'running' and started_at < now() - interval '1 hour'`);
      const [busy] = await rows(tx, sql`select 1 from dnc_sync_runs where status = 'running'`);
      if (busy) throw new ConflictException('Đang có một lần đồng bộ DNC quốc gia chạy dở');
      const [r] = await rows(
        tx,
        sql`insert into dnc_sync_runs (tenant_id, file_name, created_by) values (${p.tenant.id}, ${fileName}, ${p.userId}) returning *`,
      );
      return toRun(r);
    });
  }

  async syncChunk(runId: string, list: string[]): Promise<DncSyncRun> {
    const p = requirePrincipal();
    const phones = new Set<string>();
    let invalid = 0;
    for (const raw of list) {
      const phone = normalizePhone(raw, p.tenant.defaultCountry);
      if (phone) phones.add(phone);
      else if (raw.trim()) invalid++;
    }
    return this.tenantDb.run(async (tx) => {
      const run = await this.runningTx(tx, runId);
      const res = await rows(
        tx,
        sql`insert into dnc_numbers (tenant_id, phone_e164, source, reason, created_by, sync_run_id)
            select ${p.tenant.id}, x, 'national', 'Danh sách DNC quốc gia', ${p.userId}, ${runId}::uuid
              from unnest(${pgTextArray([...phones])}::text[]) as x
            on conflict (tenant_id, phone_e164) do update
               set sync_run_id = case when dnc_numbers.source = 'national' then excluded.sync_run_id else dnc_numbers.sync_run_id end
            returning (xmax = 0) as inserted`,
      );
      const added = res.filter((r) => r.inserted).length;
      const [r] = await rows(
        tx,
        sql`update dnc_sync_runs set received = received + ${list.length}, invalid = invalid + ${invalid}, added = added + ${added}
             where id = ${run.id}::uuid returning *`,
      );
      return toRun(r);
    });
  }

  /** Removes national numbers not in this run (they left the registry) and retires campaign contacts. */
  async finishSync(runId: string): Promise<DncSyncRun> {
    return this.tenantDb.run(async (tx) => {
      const run = await this.runningTx(tx, runId);
      if (run.received === 0) throw new BadRequestException('Chưa nhận số nào: tệp rỗng thì không đồng bộ (tránh xóa cả danh sách)');
      const removed = await rows(
        tx,
        sql`delete from dnc_numbers where source = 'national' and sync_run_id is distinct from ${runId}::uuid returning 1`,
      );
      await tx.execute(sql`
        update campaign_contacts cc set status = 'dnc', reserved_by = null, updated_at = now()
         where cc.status in ('pending', 'reserved', 'no_consent')
           and exists (select 1 from dnc_numbers d where d.phone_e164 = cc.phone_e164)`);
      const [{ n }] = await rows(tx, sql`select count(*) as n from dnc_numbers where source = 'national'`);
      const [r] = await rows(
        tx,
        sql`update dnc_sync_runs set status = 'done', removed = ${removed.length}, total = ${Number(n)}, finished_at = now()
             where id = ${runId}::uuid returning *`,
      );
      return toRun(r);
    });
  }

  async abandonSync(runId: string): Promise<DncSyncRun> {
    return this.tenantDb.run(async (tx) => {
      await this.runningTx(tx, runId);
      // Rows already written keep the new run id; they stay (they are on the new list).
      const [r] = await rows(
        tx,
        sql`update dnc_sync_runs set status = 'abandoned', finished_at = now() where id = ${runId}::uuid returning *`,
      );
      return toRun(r);
    });
  }

  private async runningTx(tx: Tx, runId: string): Promise<DncSyncRun> {
    const [r] = await rows(tx, sql`select * from dnc_sync_runs where id = ${runId}::uuid for update`);
    if (!r) throw new NotFoundException('Không tìm thấy lần đồng bộ');
    if (r.status !== 'running') throw new ConflictException('Lần đồng bộ này đã kết thúc');
    return toRun(r);
  }
}
