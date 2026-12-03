import { BadGatewayException, BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizePhone, type ZnsSendInput, type ZnsSendResult, type ZnsTemplate, type ZnsTemplateTag } from '@crm/shared';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { ComplianceService } from '../compliance/compliance.service';
import { loadConfig } from '../config/config';
import { requirePrincipal } from '../context/request-context';
import { TenantDb } from '../db/tenant-db.service';
import { ZaloAccountsService } from './zalo-accounts.service';
import { ZaloApiError } from './zalo-api';

const CACHE_MS = 10 * 60_000;

/** Demo templates for simulated OAs. */
export const SIMULATED_TEMPLATES: ZnsTemplate[] = [
  {
    id: '100001',
    name: 'Xác nhận giao dịch thẻ',
    status: 'ENABLE',
    tag: 'transaction',
    params: [
      { name: 'customer_name', required: true, type: 'STRING', maxLength: 30 },
      { name: 'card_last4', required: true, type: 'STRING', maxLength: 4 },
      { name: 'amount', required: true, type: 'NUMBER', maxLength: 20 },
      { name: 'time', required: true, type: 'DATE', maxLength: 20 },
    ],
    preview: 'Chào {{customer_name}}, thẻ ****{{card_last4}} vừa giao dịch {{amount}} VND lúc {{time}}.',
  },
  {
    id: '100002',
    name: 'Nhắc lịch hẹn',
    status: 'ENABLE',
    tag: 'customer_care',
    params: [
      { name: 'customer_name', required: true, type: 'STRING', maxLength: 30 },
      { name: 'branch', required: true, type: 'STRING', maxLength: 80 },
      { name: 'time', required: true, type: 'DATE', maxLength: 20 },
    ],
    preview: 'Chào {{customer_name}}, bạn có lịch hẹn tại {{branch}} lúc {{time}}.',
  },
  {
    id: '100003',
    name: 'Ưu đãi thẻ tín dụng',
    status: 'ENABLE',
    tag: 'promotion',
    params: [{ name: 'customer_name', required: true, type: 'STRING', maxLength: 30 }],
    preview: 'Chào {{customer_name}}, mở thẻ tín dụng hôm nay nhận ưu đãi hoàn tiền 10%.',
  },
];

const TAGS: Record<string, ZnsTemplateTag> = {
  TRANSACTION: 'transaction',
  CUSTOMER_CARE: 'customer_care',
  PROMOTION: 'promotion',
  '1': 'transaction',
  '2': 'customer_care',
  '3': 'promotion',
};

/** Zalo wants 84xxxxxxxxx (no plus). */
export function znsPhone(e164: string): string {
  return e164.replace(/^\+/, '');
}

export function renderTemplate(preview: string | null, data: Record<string, string>, name: string): string {
  if (!preview) return `[ZNS] ${name}: ${Object.entries(data).map(([k, v]) => `${k}=${v}`).join(', ')}`;
  return preview.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) => data[k] ?? `{{${k}}}`);
}

/**
 * Zalo Notification Service: template messages to a phone number (OTP, transaction,
 * customer care; promotion needs the number's Zalo consent). Templates are approved by
 * Zalo and fetched with the OA's access token.
 */
@Injectable()
export class ZnsService {
  private readonly cfg = loadConfig();
  private readonly cache = new Map<string, { at: number; list: ZnsTemplate[] }>();

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly accounts: ZaloAccountsService,
    private readonly compliance: ComplianceService,
  ) {}

  /** OAs agents can send from (no secrets). */
  async senders(): Promise<{ id: string; name: string; simulated: boolean }[]> {
    return this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`select id, name, simulated from zalo_accounts where status = 'active' order by name`);
      return (res.rows as Record<string, unknown>[]).map((r) => ({ id: String(r.id), name: String(r.name), simulated: Boolean(r.simulated) }));
    });
  }

  async templates(accountId: string, refresh = false): Promise<ZnsTemplate[]> {
    const acc = await this.account(accountId);
    if (acc.simulated) return SIMULATED_TEMPLATES;
    const hit = this.cache.get(accountId);
    if (hit && !refresh && Date.now() - hit.at < CACHE_MS) return hit.list;
    const token = await this.accounts.accessToken(accountId);
    const list = await this.call<{ templateId: number | string; templateName: string; status: string }[]>(
      token,
      'GET',
      '/template/all?offset=0&limit=100&status=1',
    );
    const out: ZnsTemplate[] = [];
    for (const t of list.slice(0, 50)) {
      const info = await this.call<{
        templateId: number | string;
        templateName: string;
        status: string;
        templateTag?: string;
        listParams?: { name: string; require?: boolean; type?: string; maxLength?: number }[];
        previewUrl?: string;
      }>(token, 'GET', `/template/info/v2?template_id=${encodeURIComponent(String(t.templateId))}`);
      out.push({
        id: String(info.templateId),
        name: info.templateName,
        status: info.status,
        tag: TAGS[String(info.templateTag ?? '').toUpperCase()] ?? 'customer_care',
        params: (info.listParams ?? []).map((p) => ({
          name: p.name,
          required: p.require !== false,
          type: p.type ?? 'STRING',
          maxLength: p.maxLength ?? null,
        })),
        preview: null,
      });
    }
    this.cache.set(accountId, { at: Date.now(), list: out });
    return out;
  }

  async send(input: ZnsSendInput): Promise<ZnsSendResult> {
    const p = requirePrincipal();
    const phone = normalizePhone(input.phone, p.tenant.defaultCountry);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ');
    const acc = await this.account(input.accountId);
    const tpl = (await this.templates(input.accountId)).find((t) => t.id === input.templateId);
    if (!tpl) throw new BadRequestException('Mẫu ZNS không tồn tại hoặc chưa được duyệt');
    const data: Record<string, string> = {};
    for (const prm of tpl.params) {
      const v = (input.data[prm.name] ?? '').trim();
      if (!v && prm.required) throw new BadRequestException(`Thiếu giá trị "${prm.name}"`);
      if (prm.maxLength && v.length > prm.maxLength) throw new BadRequestException(`"${prm.name}" dài quá ${prm.maxLength} ký tự`);
      if (v) data[prm.name] = v;
    }
    if (tpl.tag === 'promotion') {
      const gate = await this.tenantDb.run((tx) => this.compliance.allowedTx(tx, phone, 'zalo'));
      if (!gate.allowed) throw new ForbiddenException(`Không gửi ZNS quảng cáo: ${gate.reason}`);
    }

    const trackingId = randomUUID();
    let messageId: string | null = null;
    if (!acc.simulated) {
      const token = await this.accounts.accessToken(input.accountId);
      try {
        const r = await this.call<{ msg_id?: string }>(token, 'POST', '/message/template', {
          phone: znsPhone(phone),
          template_id: tpl.id,
          template_data: data,
          tracking_id: trackingId,
        });
        messageId = r?.msg_id ?? null;
      } catch (err) {
        throw new BadGatewayException(`Zalo từ chối tin ZNS: ${(err as Error).message}`);
      }
    }

    const interactionId = await this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`
        insert into interactions (tenant_id, contact_id, channel, direction, customer_id, customer_endpoint, queue_name,
                                  agent_user_id, state, started_at, ended_at, duration_sec, simulated, summary, attributes)
        values (${p.tenant.id}, ${`zns-${messageId ?? trackingId}`}, 'ZALO', 'OUTBOUND',
                coalesce(${input.customerId ?? null}::uuid, (select customer_id from customer_phones where phone_e164 = ${phone} limit 1)),
                ${phone}, ${acc.name}, ${p.userId}, 'ended', now(), now(), 0, ${acc.simulated},
                ${renderTemplate(tpl.preview, data, tpl.name)},
                ${JSON.stringify({ zns: 'true', znsTemplateId: tpl.id, znsTemplate: tpl.name, znsTag: tpl.tag, zaloAccountId: acc.id })}::jsonb)
        returning id`);
      return String((res.rows[0] as { id: string }).id);
    });
    return { interactionId, status: acc.simulated ? 'simulated' : 'sent', messageId };
  }

  private async account(id: string): Promise<{ id: string; name: string; simulated: boolean }> {
    return this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`select id, name, simulated, status from zalo_accounts where id = ${id}::uuid`);
      const r = res.rows[0] as { id: string; name: string; simulated: boolean; status: string } | undefined;
      if (!r) throw new NotFoundException('Không tìm thấy OA');
      if (r.status !== 'active') throw new BadRequestException('OA chưa hoạt động (chưa kết nối hoặc đã tắt)');
      return r;
    });
  }

  private async call<T>(token: string, method: string, path: string, json?: unknown): Promise<T> {
    const res = await fetch(new URL(path, this.cfg.ZALO_BUSINESS_URL), {
      method,
      headers: { access_token: token, ...(json ? { 'content-type': 'application/json' } : {}) },
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: number; message?: string; data?: T };
    if (Number(body.error ?? (res.ok ? 0 : -1)) !== 0) throw new ZaloApiError(Number(body.error ?? -1), body.message ?? `HTTP ${res.status}`);
    return body.data as T;
  }
}
