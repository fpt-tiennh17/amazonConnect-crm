/**
 * Polls Amazon Connect real-time queue metrics (GetCurrentMetricData) for every
 * configured instance and stores the latest snapshot in `connect_queue_metrics`,
 * which the supervisor dashboard reads.
 *
 * IAM: connect:ListQueues and connect:GetCurrentMetricData on the instance.
 */
import {
  ConnectClient,
  GetCurrentMetricDataCommand,
  ListQueuesCommand,
  type CurrentMetric,
  type CurrentMetricResult,
} from '@aws-sdk/client-connect';
import type { Pool } from 'pg';
import { withPlatform } from './ctr-consumer';

interface InstanceRow {
  id: string;
  tenant_id: string;
  region: string;
  instance_arn: string;
}

export interface QueueRef {
  id: string;
  name: string;
}

export interface QueueSnapshot {
  queueId: string;
  queueName: string;
  agentsOnline: number;
  agentsAvailable: number;
  agentsOnContact: number;
  agentsAfterContactWork: number;
  contactsInQueue: number;
  oldestContactAgeSec: number | null;
}

const QUEUE_CACHE_MS = 10 * 60_000;
/** GetCurrentMetricData accepts at most 100 queues per call. */
const QUEUE_BATCH = 100;

export const CURRENT_METRICS: CurrentMetric[] = [
  { Name: 'AGENTS_ONLINE', Unit: 'COUNT' },
  { Name: 'AGENTS_AVAILABLE', Unit: 'COUNT' },
  { Name: 'AGENTS_ON_CONTACT', Unit: 'COUNT' },
  { Name: 'AGENTS_AFTER_CONTACT_WORK', Unit: 'COUNT' },
  { Name: 'CONTACTS_IN_QUEUE', Unit: 'COUNT' },
  { Name: 'OLDEST_CONTACT_AGE', Unit: 'SECONDS' },
];

/** "arn:aws:connect:ap-southeast-1:123:instance/<id>" -> "<id>" (plain ids pass through). */
export function instanceIdFromArn(arn: string): string {
  const m = /instance\/([^/]+)$/.exec(arn);
  return m ? m[1] : arn;
}

/** Connect leaves out queues with no data; those get zeros. */
export function mapMetricResults(queues: QueueRef[], results: CurrentMetricResult[]): QueueSnapshot[] {
  const byQueue = new Map<string, Map<string, number>>();
  for (const r of results) {
    const id = r.Dimensions?.Queue?.Id;
    if (!id) continue;
    const values = new Map<string, number>();
    for (const c of r.Collections ?? []) {
      if (c.Metric?.Name && typeof c.Value === 'number') values.set(c.Metric.Name, c.Value);
    }
    byQueue.set(id, values);
  }
  return queues.map((q) => {
    const v = byQueue.get(q.id) ?? new Map<string, number>();
    const n = (k: string) => Math.round(v.get(k) ?? 0);
    const age = v.get('OLDEST_CONTACT_AGE');
    return {
      queueId: q.id,
      queueName: q.name,
      agentsOnline: n('AGENTS_ONLINE'),
      agentsAvailable: n('AGENTS_AVAILABLE'),
      agentsOnContact: n('AGENTS_ON_CONTACT'),
      agentsAfterContactWork: n('AGENTS_AFTER_CONTACT_WORK'),
      contactsInQueue: n('CONTACTS_IN_QUEUE'),
      oldestContactAgeSec: age && age > 0 ? Math.round(age) : null,
    };
  });
}

export class QueueMetricsPoller {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private readonly clients = new Map<string, ConnectClient>();
  private readonly queueCache = new Map<string, { at: number; queues: QueueRef[] }>();
  private readonly lastError = new Map<string, string>();
  private lastRunAt: Date | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  status() {
    return { lastRunAt: this.lastRunAt, errors: Object.fromEntries(this.lastError) };
  }

  private async tick(): Promise<void> {
    if (this.running) return; // never overlap slow polls
    this.running = true;
    try {
      const instances = await withPlatform(this.pool, async (c) => {
        const r = await c.query<InstanceRow>(
          `select ci.id, ci.tenant_id, ci.region, ci.instance_arn
             from connect_instances ci join tenants t on t.id = ci.tenant_id
            where t.status = 'active'`,
        );
        return r.rows;
      });
      await Promise.all(instances.map((i) => this.pollInstance(i)));
      this.lastRunAt = new Date();
    } catch (err) {
      console.error(`[metrics] poll failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async pollInstance(inst: InstanceRow): Promise<void> {
    try {
      const client = this.client(inst.region);
      const instanceId = instanceIdFromArn(inst.instance_arn);
      const queues = await this.queues(client, inst.id, instanceId);
      const results: CurrentMetricResult[] = [];
      for (let i = 0; i < queues.length; i += QUEUE_BATCH) {
        let next: string | undefined;
        do {
          const out = await client.send(
            new GetCurrentMetricDataCommand({
              InstanceId: instanceId,
              Filters: { Queues: queues.slice(i, i + QUEUE_BATCH).map((q) => q.id), Channels: ['VOICE', 'CHAT', 'TASK'] },
              Groupings: ['QUEUE'],
              CurrentMetrics: CURRENT_METRICS,
              NextToken: next,
            }),
          );
          results.push(...(out.MetricResults ?? []));
          next = out.NextToken;
        } while (next);
      }
      await this.store(inst, mapMetricResults(queues, results));
      if (this.lastError.delete(inst.id)) console.log(`[metrics] instance ${inst.id} recovered`);
    } catch (err) {
      const msg = `${(err as Error).name}: ${(err as Error).message}`.slice(0, 500);
      // Log once per distinct error, not every poll.
      if (this.lastError.get(inst.id) !== msg) console.error(`[metrics] instance ${inst.id}: ${msg}`);
      this.lastError.set(inst.id, msg);
      await withPlatform(this.pool, (c) =>
        c.query('update connect_instances set metrics_error = $2 where id = $1', [inst.id, msg]),
      ).catch(() => undefined);
    }
  }

  private async store(inst: InstanceRow, rows: QueueSnapshot[]): Promise<void> {
    await withPlatform(this.pool, async (c) => {
      await c.query(
        'delete from connect_queue_metrics where connect_instance_id = $1 and not (queue_id = any($2::text[]))',
        [inst.id, rows.map((r) => r.queueId)],
      );
      for (const r of rows) {
        await c.query(
          `insert into connect_queue_metrics (tenant_id, connect_instance_id, queue_id, queue_name, agents_online,
             agents_available, agents_on_contact, agents_after_contact_work, contacts_in_queue,
             oldest_contact_age_sec, collected_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
           on conflict (connect_instance_id, queue_id) do update set
             queue_name = excluded.queue_name, agents_online = excluded.agents_online,
             agents_available = excluded.agents_available, agents_on_contact = excluded.agents_on_contact,
             agents_after_contact_work = excluded.agents_after_contact_work,
             contacts_in_queue = excluded.contacts_in_queue,
             oldest_contact_age_sec = excluded.oldest_contact_age_sec, collected_at = excluded.collected_at`,
          [
            inst.tenant_id,
            inst.id,
            r.queueId,
            r.queueName,
            r.agentsOnline,
            r.agentsAvailable,
            r.agentsOnContact,
            r.agentsAfterContactWork,
            r.contactsInQueue,
            r.oldestContactAgeSec,
          ],
        );
      }
      await c.query('update connect_instances set metrics_collected_at = now(), metrics_error = null where id = $1', [
        inst.id,
      ]);
    });
  }

  private async queues(client: ConnectClient, cacheKey: string, instanceId: string): Promise<QueueRef[]> {
    const hit = this.queueCache.get(cacheKey);
    if (hit && Date.now() - hit.at < QUEUE_CACHE_MS) return hit.queues;
    const queues: QueueRef[] = [];
    let next: string | undefined;
    do {
      const out = await client.send(
        new ListQueuesCommand({ InstanceId: instanceId, QueueTypes: ['STANDARD'], NextToken: next, MaxResults: 1000 }),
      );
      for (const q of out.QueueSummaryList ?? []) if (q.Id) queues.push({ id: q.Id, name: q.Name ?? q.Id });
      next = out.NextToken;
    } while (next);
    this.queueCache.set(cacheKey, { at: Date.now(), queues });
    return queues;
  }

  private client(region: string): ConnectClient {
    let c = this.clients.get(region);
    if (!c) {
      c = new ConnectClient({ region, maxAttempts: 2 });
      this.clients.set(region, c);
    }
    return c;
  }
}
