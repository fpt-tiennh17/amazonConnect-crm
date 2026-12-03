import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConnectClient, StartTaskContactCommand } from '@aws-sdk/client-connect';
import { PinpointSMSVoiceV2Client, SendTextMessageCommand } from '@aws-sdk/client-pinpoint-sms-voice-v2';
import {
  CASE_ATTRIBUTE,
  CUSTOMER_ID_ATTRIBUTE,
  formatCaseNumber,
  normalizePhone,
  type ChannelSettings,
  type InteractionDto,
} from '@crm/shared';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { ComplianceService } from '../compliance/compliance.service';
import { loadConfig } from '../config/config';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { InteractionsService } from '../interactions/interactions.service';
import type { SmsSendParsed, TaskCreateParsed } from './channel.schema';

interface InstanceRow {
  id: string;
  region: string;
  instance_arn: string;
  task_flow_id: string | null;
  sms_origination_identity: string | null;
  sms_configuration_set: string | null;
}

const instanceIdFromArn = (arn: string) => /instance\/([^/]+)$/.exec(arn)?.[1] ?? arn;

function awsError(err: unknown): string {
  const e = err as { name?: string; message?: string };
  return `${e.name ?? 'Error'}: ${e.message ?? String(err)}`.slice(0, 300);
}

/**
 * Outbound messages and work items started from the CRM:
 * - SMS through AWS End User Messaging (SendTextMessage). Replies come back as
 *   Amazon Connect chat contacts with subtype connect:SMS.
 * - Tasks through Amazon Connect StartTaskContact, routed by a contact flow.
 * Without an instance configured for the channel, the simulator records the item locally.
 */
@Injectable()
export class ChannelsService {
  private readonly connectClients = new Map<string, ConnectClient>();
  private readonly smsClients = new Map<string, PinpointSMSVoiceV2Client>();

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly interactions: InteractionsService,
    private readonly compliance: ComplianceService,
  ) {}

  async settings(): Promise<ChannelSettings> {
    const [sms, task] = await this.tenantDb.run((tx) => Promise.all([this.instance(tx, 'sms'), this.instance(tx, 'task')]));
    const sim = loadConfig().CRM_ENABLE_CCP_SIMULATOR;
    return { smsEnabled: !!sms || sim, taskEnabled: !!task || sim, simulated: (!sms || !task) && sim };
  }

  async sendSms(input: SmsSendParsed): Promise<InteractionDto> {
    const p = requirePrincipal();
    const phone = normalizePhone(input.phone, p.tenant.defaultCountry);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ');
    if (input.purpose === 'marketing') {
      const gate = await this.tenantDb.run((tx) => this.compliance.allowedTx(tx, phone, 'sms'));
      if (!gate.allowed) throw new ForbiddenException(`Không gửi SMS quảng cáo: ${gate.reason}`);
    }
    const inst = await this.tenantDb.run((tx) => this.instance(tx, 'sms'));
    let contactId: string;
    let simulated = false;
    if (inst) {
      try {
        const out = await this.sms(inst.region).send(
          new SendTextMessageCommand({
            DestinationPhoneNumber: phone,
            OriginationIdentity: inst.sms_origination_identity!,
            ConfigurationSetName: inst.sms_configuration_set ?? undefined,
            MessageBody: input.body,
            MessageType: input.purpose === 'marketing' ? 'PROMOTIONAL' : 'TRANSACTIONAL',
            Context: { crmTenant: p.tenant.slug, ...(input.customerId ? { crmCustomerId: input.customerId } : {}) },
          }),
        );
        contactId = `sms-${out.MessageId ?? randomUUID()}`;
      } catch (err) {
        throw new BadGatewayException(`Không gửi được SMS: ${awsError(err)}`);
      }
    } else if (loadConfig().CRM_ENABLE_CCP_SIMULATOR) {
      contactId = `sim-sms-${randomUUID()}`;
      simulated = true;
    } else {
      throw new ServiceUnavailableException('Chưa cấu hình gửi SMS cho instance Amazon Connect');
    }
    return this.record({
      contactId,
      channel: 'SMS',
      direction: 'OUTBOUND',
      endpoint: phone,
      customerId: input.customerId,
      caseId: input.caseId,
      summary: input.body,
      state: 'ended',
      agentUserId: p.userId,
      connectInstanceId: inst?.id ?? null,
      simulated,
    });
  }

  async createTask(input: TaskCreateParsed): Promise<InteractionDto> {
    const p = requirePrincipal();
    const { inst, caseNumber } = await this.tenantDb.run(async (tx) => {
      if (input.customerId) {
        const [c] = (await tx.execute(sql`select 1 from customers where id = ${input.customerId}`)).rows;
        if (!c) throw new NotFoundException('Không tìm thấy khách hàng');
      }
      let caseNumber: number | null = null;
      if (input.caseId) {
        const [c] = (await tx.execute(sql`select number from cases where id = ${input.caseId}`)).rows as { number: number }[];
        if (!c) throw new NotFoundException('Không tìm thấy case');
        caseNumber = Number(c.number);
      }
      return { inst: await this.instance(tx, 'task'), caseNumber };
    });

    let contactId: string;
    let simulated = false;
    if (inst) {
      const base = loadConfig().publicUrl;
      const references: Record<string, { Type: 'URL'; Value: string }> = {};
      if (input.caseId && caseNumber) references[formatCaseNumber(caseNumber)] = { Type: 'URL', Value: `${base}/cases/${input.caseId}` };
      if (input.customerId) references['Khách hàng'] = { Type: 'URL', Value: `${base}/customers/${input.customerId}` };
      try {
        const out = await this.connect(inst.region).send(
          new StartTaskContactCommand({
            InstanceId: instanceIdFromArn(inst.instance_arn),
            ContactFlowId: inst.task_flow_id!,
            Name: input.name,
            Description: input.description ?? undefined,
            References: Object.keys(references).length ? references : undefined,
            Attributes: {
              ...(input.caseId ? { [CASE_ATTRIBUTE]: input.caseId } : {}),
              ...(input.customerId ? { [CUSTOMER_ID_ATTRIBUTE]: input.customerId } : {}),
            },
            ClientToken: randomUUID(),
          }),
        );
        if (!out.ContactId) throw new Error('StartTaskContact returned no ContactId');
        contactId = out.ContactId;
      } catch (err) {
        throw new BadGatewayException(`Không tạo được Task trên Amazon Connect: ${awsError(err)}`);
      }
    } else if (loadConfig().CRM_ENABLE_CCP_SIMULATOR) {
      contactId = `sim-${randomUUID()}`;
      simulated = true;
    } else {
      throw new ServiceUnavailableException('Chưa cấu hình contact flow cho Task trên instance Amazon Connect');
    }
    // Routed to whichever agent Amazon Connect picks; their CCP fills in the agent.
    return this.record({
      contactId,
      channel: 'TASK',
      direction: 'API',
      endpoint: null,
      customerId: input.customerId,
      caseId: input.caseId,
      summary: input.description ? `${input.name}\n${input.description}` : input.name,
      state: 'incoming',
      agentUserId: null,
      connectInstanceId: inst?.id ?? null,
      simulated,
      attributes: {
        ...(input.caseId ? { [CASE_ATTRIBUTE]: input.caseId } : {}),
        ...(input.customerId ? { [CUSTOMER_ID_ATTRIBUTE]: input.customerId } : {}),
      },
    });
  }

  private async record(r: {
    contactId: string;
    channel: 'SMS' | 'TASK';
    direction: 'OUTBOUND' | 'API';
    endpoint: string | null;
    customerId: string | null;
    caseId: string | null;
    summary: string;
    state: 'ended' | 'incoming';
    agentUserId: string | null;
    connectInstanceId: string | null;
    simulated: boolean;
    attributes?: Record<string, string>;
  }): Promise<InteractionDto> {
    const p = requirePrincipal();
    const id = await this.tenantDb.run(async (tx) => {
      let customerId = r.customerId;
      if (!customerId && r.endpoint) {
        const found = (
          await tx.execute(sql`select distinct customer_id from customer_phones where phone_e164 = ${r.endpoint} limit 2`)
        ).rows as { customer_id: string }[];
        if (found.length === 1) customerId = found[0].customer_id;
      }
      const [row] = (
        await tx.execute(
          sql`insert into interactions (tenant_id, connect_instance_id, contact_id, channel, direction, customer_id,
                customer_endpoint, agent_user_id, agent_login, state, started_at, connected_at, ended_at, duration_sec,
                simulated, attributes, summary)
              values (${p.tenant.id}, ${r.connectInstanceId}, ${r.contactId}, ${r.channel}, ${r.direction}, ${customerId},
                ${r.endpoint}, ${r.agentUserId}, ${r.agentUserId ? p.email : null}, ${r.state}, now(),
                ${r.state === 'ended' ? sql`now()` : null}, ${r.state === 'ended' ? sql`now()` : null},
                ${r.state === 'ended' ? 0 : null}, ${r.simulated}, ${JSON.stringify(r.attributes ?? {})}::jsonb, ${r.summary})
              returning id`,
        )
      ).rows as { id: string }[];
      if (r.caseId) await this.linkCase(tx, r.caseId, row.id);
      return row.id;
    });
    return this.interactions.get(id);
  }

  private async linkCase(tx: Tx, caseId: string, interactionId: string): Promise<void> {
    const p = requirePrincipal();
    await tx.execute(
      sql`insert into case_interactions (tenant_id, case_id, interaction_id, linked_by)
          select ${p.tenant.id}, id, ${interactionId}, ${p.userId} from cases where id = ${caseId}
          on conflict do nothing`,
    );
  }

  /** First instance (by name) configured for the channel. */
  private async instance(tx: Tx, channel: 'sms' | 'task'): Promise<InstanceRow | null> {
    const cond = channel === 'sms' ? sql`sms_origination_identity is not null` : sql`task_flow_id is not null`;
    const [r] = (
      await tx.execute(
        sql`select id, region, instance_arn, task_flow_id, sms_origination_identity, sms_configuration_set
              from connect_instances where ${cond} order by name limit 1`,
      )
    ).rows as unknown as InstanceRow[];
    return r ?? null;
  }

  private connect(region: string): ConnectClient {
    let c = this.connectClients.get(region);
    if (!c) this.connectClients.set(region, (c = new ConnectClient({ region, maxAttempts: 2 })));
    return c;
  }

  private sms(region: string): PinpointSMSVoiceV2Client {
    let c = this.smsClients.get(region);
    if (!c) this.smsClients.set(region, (c = new PinpointSMSVoiceV2Client({ region, maxAttempts: 2 })));
    return c;
  }
}
