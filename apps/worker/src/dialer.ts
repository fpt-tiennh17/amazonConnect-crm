/**
 * Self-built progressive dialer for outbound campaigns.
 *
 * Every tick, for each running progressive campaign inside its calling window:
 *   capacity = floor(available agents x dial ratio) - calls already in flight
 * then claims that many contacts (FOR UPDATE SKIP LOCKED, so several workers are
 * safe) and places each call with Amazon Connect StartOutboundVoiceContact. The call
 * runs the campaign's contact flow and is queued to the campaign queue, where the
 * next free agent takes it; the attempt id travels as a contact attribute so the
 * agent's CRM pops the campaign context.
 *
 * In-flight attempts are followed with DescribeContact (no dependency on Kinesis).
 * Outcomes without an agent (no answer, busy, failed, abandoned) are settled here;
 * connected calls are settled by the agent's disposition in the API.
 *
 * Compliance: tenant DNC list, Decree 91/2020 for advertising campaigns (calling
 * window enforced at campaign level, at most one advertising call per number per 24h).
 *
 * Without an Amazon Connect instance (simulator), calls are "offered" to an agent
 * whose CRM softphone reports Available; a share of calls is treated as unanswered.
 *
 * IAM: connect:StartOutboundVoiceContact, connect:DescribeContact, connect:GetCurrentMetricData.
 */
import { randomUUID } from 'node:crypto';
import {
  ConnectClient,
  DescribeContactCommand,
  GetCurrentMetricDataCommand,
  StartOutboundVoiceContactCommand,
} from '@aws-sdk/client-connect';
import {
  ADVERTISING_MIN_GAP_HOURS,
  ATTEMPT_ATTRIBUTE,
  CAMPAIGN_ATTRIBUTE,
  classifyContact,
  CUSTOMER_ID_ATTRIBUTE,
  inCallingWindow,
  nextContactState,
  PRESENCE_TTL_SEC,
  type AttemptResult,
} from '@crm/shared';
import type { Pool, PoolClient } from 'pg';
import { withPlatform } from './ctr-consumer';
import { instanceIdFromArn } from './queue-metrics';

export interface DialerOptions {
  intervalMs: number;
  /** Simulator: share of calls that are not answered (0..1). */
  simNoAnswerRate: number;
  simulatorEnabled: boolean;
}

interface CampaignRow {
  id: string;
  tenant_id: string;
  name: string;
  purpose: string;
  window_start: string;
  window_end: string;
  call_days: number[];
  dial_ratio: string;
  queue_id: string | null;
  contact_flow_id: string | null;
  source_phone: string | null;
  timezone: string;
  instance_id: string | null;
  region: string | null;
  instance_arn: string | null;
  in_flight: string;
}

interface ClaimedContact {
  id: string;
  phone_e164: string;
  customer_id: string | null;
  attempts: number;
}

/** Calls to place now. Never negative, never more than `maxBatch`. */
export function dialCapacity(available: number, inFlight: number, ratio: number, maxBatch = 20): number {
  return Math.max(0, Math.min(maxBatch, Math.floor(available * ratio) - inFlight));
}

/** Errors caused by campaign or IAM configuration: retrying the next number would fail the same way. */
export function isConfigError(err: unknown): boolean {
  const name = (err as { name?: string })?.name ?? '';
  return [
    'AccessDeniedException',
    'ResourceNotFoundException',
    'InvalidParameterException',
    'InvalidRequestException',
    'UnrecognizedClientException',
    'InvalidSignatureException',
    'CredentialsProviderError',
  ].includes(name);
}

const SIM_RING_MS = 5_000;
const OFFER_TIMEOUT_SEC = 30;
const RESERVATION_TTL_MIN = 15;
/** A dialling attempt nobody could follow up (lost contact id, API outage). */
const STALE_DIALING_MIN = 30;
/** Connected but the agent never set a disposition. */
const STALE_CONNECTED_HOURS = 4;
const AVAILABLE_CACHE_MS = 3_000;
const DESCRIBE_PER_TICK = 25;

export class Dialer {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private lastRunAt: Date | null = null;
  private lastError: string | null = null;
  private placed = 0;
  private readonly clients = new Map<string, ConnectClient>();
  private readonly available = new Map<string, { at: number; n: number }>();

  constructor(
    private readonly pool: Pool,
    private readonly options: DialerOptions,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  status() {
    return { lastRunAt: this.lastRunAt, callsPlaced: this.placed, lastError: this.lastError };
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.housekeeping();
      await this.followUp();
      const campaigns = await withPlatform(this.pool, async (c) => {
        const r = await c.query<CampaignRow>(
          `select c.id, c.tenant_id, c.name, c.purpose, c.window_start, c.window_end, c.call_days, c.dial_ratio,
                  c.queue_id, c.contact_flow_id, c.source_phone, t.timezone,
                  ci.id as instance_id, ci.region, ci.instance_arn,
                  (select count(*) from campaign_attempts a where a.campaign_id = c.id
                     and a.result in ('dialing', 'offered')) as in_flight
             from campaigns c join tenants t on t.id = c.tenant_id
             left join connect_instances ci on ci.id = c.connect_instance_id
            where c.status = 'running' and c.mode = 'progressive' and t.status = 'active'`,
        );
        return r.rows;
      });
      for (const camp of campaigns) {
        try {
          await this.runCampaign(camp);
        } catch (err) {
          console.error(`[dialer] campaign ${camp.id}: ${(err as Error).message}`);
        }
      }
      await this.completeFinished();
      this.lastRunAt = new Date();
      this.lastError = null;
    } catch (err) {
      this.lastError = (err as Error).message;
      console.error(`[dialer] tick failed: ${this.lastError}`);
    } finally {
      this.running = false;
    }
  }

  private async runCampaign(camp: CampaignRow): Promise<void> {
    const window = { windowStart: camp.window_start, windowEnd: camp.window_end, callDays: camp.call_days.map(Number) };
    if (!inCallingWindow(window, new Date(), camp.timezone)) return;
    const real = !!camp.instance_id;
    if (!real && !this.options.simulatorEnabled) return;

    let available: number;
    let simAgents: string[] = [];
    if (real) {
      available = await this.availableAgents(camp);
    } else {
      simAgents = await this.simAvailableAgents(camp.tenant_id);
      available = simAgents.length;
    }
    const capacity = dialCapacity(available, Number(camp.in_flight), Number(camp.dial_ratio));
    if (capacity <= 0) return;

    const claimed = await this.claim(camp, capacity);
    for (const contact of claimed) {
      if (real) await this.placeReal(camp, contact);
      else await this.placeSim(contact, simAgents);
    }
  }

  /** Claims callable contacts and creates their attempts in one transaction. */
  private async claim(camp: CampaignRow, n: number): Promise<(ClaimedContact & { attempt_id: string })[]> {
    const gap = camp.purpose === 'advertising' ? ADVERTISING_MIN_GAP_HOURS : 0;
    return withPlatform(this.pool, async (c) => {
      await c.query(
        `update campaign_contacts cc set status = 'dnc', updated_at = now()
          where cc.campaign_id = $1 and cc.status = 'pending'
            and exists (select 1 from dnc_numbers d where d.tenant_id = cc.tenant_id and d.phone_e164 = cc.phone_e164)`,
        [camp.id],
      );
      // Advertising needs consent: withdrawn always blocks; missing blocks when the tenant requires it.
      if (camp.purpose === 'advertising') {
        await c.query(
          `update campaign_contacts cc set status = 'no_consent', updated_at = now()
             from tenants t
            where t.id = cc.tenant_id and cc.campaign_id = $1 and cc.status = 'pending'
              and (crm_consent(cc.tenant_id, cc.phone_e164, 'voice') is false
                   or (t.require_marketing_consent and crm_consent(cc.tenant_id, cc.phone_e164, 'voice') is null))`,
          [camp.id],
        );
      }
      // A materialized CTE runs the LIMIT exactly once. "where id in (select ... limit n for update
      // skip locked)" may be re-evaluated by the planner and claim more rows than asked for.
      const r = await c.query<ClaimedContact>(
        `with picked as materialized (
           select cc.id from campaign_contacts cc
            where cc.campaign_id = $1 and cc.status = 'pending'
              and (cc.next_attempt_at is null or cc.next_attempt_at <= now())
              and ($3::int = 0 or not exists (
                    select 1 from campaign_attempts a where a.tenant_id = cc.tenant_id and a.phone_e164 = cc.phone_e164
                       and a.purpose = 'advertising' and a.started_at > now() - make_interval(hours => $3::int)))
            order by cc.next_attempt_at nulls first, cc.created_at, cc.id
            limit $2 for update skip locked)
         update campaign_contacts cc set status = 'dialing', attempts = attempts + 1, last_attempt_at = now(), updated_at = now()
           from picked where cc.id = picked.id
         returning cc.id, cc.phone_e164, cc.customer_id, cc.attempts`,
        [camp.id, n, gap],
      );
      const out: (ClaimedContact & { attempt_id: string })[] = [];
      for (const cc of r.rows) {
        const a = await c.query<{ id: string }>(
          `insert into campaign_attempts (tenant_id, campaign_id, campaign_contact_id, phone_e164, attempt_no, purpose, simulated)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [camp.tenant_id, camp.id, cc.id, cc.phone_e164, cc.attempts, camp.purpose, !camp.instance_id],
        );
        out.push({ ...cc, attempt_id: a.rows[0].id });
      }
      return out;
    });
  }

  private async placeReal(camp: CampaignRow, contact: ClaimedContact & { attempt_id: string }): Promise<void> {
    try {
      const out = await this.client(camp.region!).send(
        new StartOutboundVoiceContactCommand({
          InstanceId: instanceIdFromArn(camp.instance_arn!),
          ContactFlowId: camp.contact_flow_id!,
          QueueId: camp.queue_id ?? undefined,
          SourcePhoneNumber: camp.source_phone ?? undefined,
          DestinationPhoneNumber: contact.phone_e164,
          // Idempotent: a retried request does not place a second call.
          ClientToken: contact.attempt_id,
          Attributes: {
            [CAMPAIGN_ATTRIBUTE]: camp.id,
            [ATTEMPT_ATTRIBUTE]: contact.attempt_id,
            ...(contact.customer_id ? { [CUSTOMER_ID_ATTRIBUTE]: contact.customer_id } : {}),
          },
        }),
      );
      await withPlatform(this.pool, (c) =>
        c.query('update campaign_attempts set contact_id = $2 where id = $1', [contact.attempt_id, out.ContactId]),
      );
      this.placed++;
    } catch (err) {
      const msg = `${(err as Error).name}: ${(err as Error).message}`.slice(0, 500);
      console.error(`[dialer] campaign ${camp.id} call failed: ${msg}`);
      await withPlatform(this.pool, async (c) => {
        if (isConfigError(err)) {
          // Not the number's fault: give the attempt back and stop the campaign for a human to fix.
          await c.query('delete from campaign_attempts where id = $1', [contact.attempt_id]);
          await c.query(
            `update campaign_contacts set status = 'pending', attempts = greatest(0, attempts - 1), updated_at = now()
              where id = $1`,
            [contact.id],
          );
          await c.query(`update campaigns set status = 'paused', last_error = $2, updated_at = now() where id = $1`, [
            camp.id,
            msg,
          ]);
          // Tell whoever created the campaign (and supervisors) that it stopped.
          await c.query(
            `insert into notifications (tenant_id, user_id, kind, title, body, link)
             select $1, u.id, 'campaign_paused', 'Chiến dịch "' || $3 || '" đã tự tạm dừng', $4, '/campaigns/' || $2
               from users u
              where u.tenant_id = $1
                and (u.id = (select created_by from campaigns where id = $2::uuid)
                     or u.roles && array['supervisor', 'tenant_admin']::text[])`,
            [camp.tenant_id, camp.id, camp.name, msg],
          );
        } else {
          await c.query('update campaign_attempts set error = $2 where id = $1', [contact.attempt_id, msg]);
          await settleAttempt(c, contact.attempt_id, 'failed');
        }
      });
    }
  }

  private async placeSim(contact: ClaimedContact & { attempt_id: string }, agents: string[]): Promise<void> {
    const contactId = `sim-${randomUUID()}`;
    const answered = Math.random() >= this.options.simNoAnswerRate && agents.length > 0;
    const agent = answered ? agents.shift()! : null;
    await withPlatform(this.pool, (c) =>
      c.query(
        `update campaign_attempts set contact_id = $2, result = $3, offered_user_id = $4 where id = $1`,
        [contact.attempt_id, contactId, agent ? 'offered' : 'dialing', agent],
      ),
    );
    this.placed++;
  }

  /** Agents in the campaign queue who are Available right now (Amazon Connect). */
  private async availableAgents(camp: CampaignRow): Promise<number> {
    const key = `${camp.instance_id}|${camp.queue_id}`;
    const hit = this.available.get(key);
    if (hit && Date.now() - hit.at < AVAILABLE_CACHE_MS) return hit.n;
    const out = await this.client(camp.region!).send(
      new GetCurrentMetricDataCommand({
        InstanceId: instanceIdFromArn(camp.instance_arn!),
        Filters: { Queues: [camp.queue_id!], Channels: ['VOICE'] },
        CurrentMetrics: [{ Name: 'AGENTS_AVAILABLE', Unit: 'COUNT' }],
      }),
    );
    const value = out.MetricResults?.[0]?.Collections?.find((x) => x.Metric?.Name === 'AGENTS_AVAILABLE')?.Value ?? 0;
    const n = Math.max(0, Math.floor(value));
    this.available.set(key, { at: Date.now(), n });
    return n;
  }

  /** Simulator: CRM users whose softphone reports Available and who have nothing ringing or live. */
  private async simAvailableAgents(tenantId: string): Promise<string[]> {
    return withPlatform(this.pool, async (c) => {
      const r = await c.query<{ user_id: string }>(
        `select ap.user_id from agent_presence ap
          where ap.tenant_id = $1 and ap.state = 'Available'
            and ap.updated_at > now() - make_interval(secs => $2)
            and not exists (select 1 from campaign_attempts a where a.offered_user_id = ap.user_id and a.result = 'offered')
            and not exists (select 1 from interactions i where i.agent_user_id = ap.user_id
                             and i.state in ('incoming', 'connected') and i.started_at > now() - interval '4 hours')
          order by ap.state_since`,
        [tenantId, PRESENCE_TTL_SEC],
      );
      return r.rows.map((x) => x.user_id);
    });
  }

  /** Follows calls in flight until they reach an agent or end. */
  private async followUp(): Promise<void> {
    await withPlatform(this.pool, async (c) => {
      // Simulator: unanswered calls ring out after a few seconds; offers nobody picked up are abandoned.
      const sim = await c.query<{ id: string; result: string }>(
        `select id, result from campaign_attempts
          where simulated and settled_at is null and interaction_id is null
            and ((result = 'dialing' and started_at < now() - make_interval(secs => $1))
              or (result = 'offered' and started_at < now() - make_interval(secs => $2)))`,
        [SIM_RING_MS / 1000, OFFER_TIMEOUT_SEC],
      );
      for (const a of sim.rows) await settleAttempt(c, a.id, a.result === 'offered' ? 'abandoned' : 'no_answer');
    });

    const inflight = await withPlatform(this.pool, async (c) => {
      const r = await c.query<{ id: string; contact_id: string; region: string; instance_arn: string; result: string }>(
        `select a.id, a.contact_id, ci.region, ci.instance_arn, a.result
           from campaign_attempts a join campaigns cm on cm.id = a.campaign_id
           join connect_instances ci on ci.id = cm.connect_instance_id
          where not a.simulated and a.contact_id is not null and a.settled_at is null
            and a.result in ('dialing', 'connected') and a.interaction_id is null
          order by a.started_at limit $1`,
        [DESCRIBE_PER_TICK],
      );
      return r.rows;
    });
    for (const a of inflight) {
      try {
        const out = await this.client(a.region).send(
          new DescribeContactCommand({ InstanceId: instanceIdFromArn(a.instance_arn), ContactId: a.contact_id }),
        );
        const ct = out.Contact;
        const result = classifyContact({
          disconnected: !!ct?.DisconnectTimestamp,
          agentConnected: !!ct?.AgentInfo?.ConnectedToAgentTimestamp,
          enqueued: !!ct?.QueueInfo?.EnqueueTimestamp,
          disconnectReason: ct?.DisconnectReason ?? null,
        });
        if (!result) continue;
        await withPlatform(this.pool, async (c) => {
          if (result === 'connected') {
            // The agent's disposition (API) settles it; the agent may use a CCP outside the CRM.
            await c.query(
              `update campaign_attempts set result = 'connected',
                 connected_at = coalesce(connected_at, $2), ended_at = coalesce(ended_at, $3) where id = $1`,
              [a.id, ct?.AgentInfo?.ConnectedToAgentTimestamp ?? new Date(), ct?.DisconnectTimestamp ?? null],
            );
          } else {
            await settleAttempt(c, a.id, result);
          }
        });
      } catch (err) {
        if ((err as Error).name === 'ResourceNotFoundException') {
          await withPlatform(this.pool, (c) => settleAttempt(c, a.id, 'unknown'));
        } else {
          console.error(`[dialer] DescribeContact ${a.contact_id}: ${(err as Error).message}`);
        }
      }
    }
  }

  private async housekeeping(): Promise<void> {
    await withPlatform(this.pool, async (c) => {
      await c.query(
        `update campaign_contacts set status = 'pending', reserved_by = null, reserved_at = null, updated_at = now()
          where status = 'reserved' and reserved_at < now() - make_interval(mins => $1)`,
        [RESERVATION_TTL_MIN],
      );
      const stale = await c.query<{ id: string; result: string }>(
        `select id, result from campaign_attempts
          where settled_at is null
            and ((result in ('dialing', 'offered') and started_at < now() - make_interval(mins => $1))
              or (result = 'connected' and started_at < now() - make_interval(hours => $2)))`,
        [STALE_DIALING_MIN, STALE_CONNECTED_HOURS],
      );
      for (const a of stale.rows) await settleAttempt(c, a.id, a.result === 'connected' ? 'connected' : 'unknown');
    });
  }

  /** A running campaign with nothing left to call or in flight is complete. */
  private async completeFinished(): Promise<void> {
    await withPlatform(this.pool, (c) =>
      c.query(
        `update campaigns c set status = 'completed', completed_at = now(), updated_at = now()
          where c.status = 'running'
            and not exists (select 1 from campaign_contacts cc where cc.campaign_id = c.id
                             and cc.status in ('pending', 'reserved', 'dialing'))`,
      ),
    );
  }

  private client(region: string): ConnectClient {
    let c = this.clients.get(region);
    if (!c) this.clients.set(region, (c = new ConnectClient({ region, maxAttempts: 2 })));
    return c;
  }
}

/** Records a result without an agent disposition and moves the campaign contact on. */
export async function settleAttempt(c: PoolClient, attemptId: string, result: AttemptResult): Promise<void> {
  const r = await c.query(
    `select a.campaign_contact_id, a.disposition_code, cc.attempts, c.max_attempts, c.retry_delay_minutes,
            c.retry_disposition_codes, c.status as campaign_status
       from campaign_attempts a
       join campaign_contacts cc on cc.id = a.campaign_contact_id
       join campaigns c on c.id = a.campaign_id
      where a.id = $1 and a.settled_at is null for update of a`,
    [attemptId],
  );
  const a = r.rows[0];
  if (!a) return;
  const next = nextContactState(
    {
      maxAttempts: a.max_attempts,
      retryDelayMinutes: a.retry_delay_minutes,
      retryDispositionCodes: a.retry_disposition_codes ?? [],
    },
    a.attempts,
    { result, dispositionCode: a.disposition_code },
    new Date(),
  );
  const status = a.campaign_status === 'completed' && next.status === 'pending' ? 'cancelled' : next.status;
  await c.query(
    `update campaign_attempts set result = $2, ended_at = coalesce(ended_at, now()), settled_at = now(),
       offered_user_id = null where id = $1`,
    [attemptId, result],
  );
  await c.query(
    `update campaign_contacts set status = $2, next_attempt_at = $3, last_result = $4, updated_at = now() where id = $1`,
    [a.campaign_contact_id, status, next.nextAttemptAt, result],
  );
}
