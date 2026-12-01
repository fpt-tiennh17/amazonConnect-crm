/**
 * Reads Contact Trace Records from each tenant's Kinesis Data Stream and upserts
 * them into `interactions` (authoritative call history, including calls that never
 * reached the CRM: abandoned, IVR-only, other agents' desktops).
 *
 * Polling consumer: ListShards + GetRecords, one checkpoint per shard in Redis.
 * Upserts are idempotent per (tenant, contactId), so re-reading after a restart
 * is harmless. AWS credentials come from the default provider chain (IAM role,
 * environment variables, or ~/.aws on the VPS).
 */
import {
  ExpiredIteratorException,
  GetRecordsCommand,
  GetShardIteratorCommand,
  KinesisClient,
  ListShardsCommand,
  type Shard,
} from '@aws-sdk/client-kinesis';
import type IORedis from 'ioredis';
import type { Pool } from 'pg';
import { mapCtr, regionFromStreamArn, type CtrRecord, type MappedInteraction } from './ctr';

interface InstanceRow {
  id: string;
  tenant_id: string;
  ctr_stream_arn: string;
  default_country: string;
}

const REFRESH_MS = 60_000;
const POLL_MS = 1_000;
const IDLE_POLL_MS = 5_000;
const BATCH = 500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CtrConsumer {
  private readonly streams = new Map<string, StreamReader>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly pool: Pool,
    private readonly redis: IORedis,
  ) {}

  async start(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await Promise.all([...this.streams.values()].map((s) => s.stop()));
  }

  status() {
    return [...this.streams.values()].map((s) => s.status());
  }

  /** Starts a reader per configured stream and stops readers whose stream was removed. */
  private async refresh(): Promise<void> {
    if (this.stopped) return;
    let rows: InstanceRow[];
    try {
      rows = await withPlatform(this.pool, async (c) => {
        const res = await c.query<InstanceRow>(
          `select ci.id, ci.tenant_id, ci.ctr_stream_arn, t.default_country
             from connect_instances ci join tenants t on t.id = ci.tenant_id
            where ci.ctr_stream_arn is not null and t.status = 'active'`,
        );
        return res.rows;
      });
    } catch (err) {
      console.error(`[ctr] could not load stream configuration: ${(err as Error).message}`);
      return;
    }

    const wanted = new Map(rows.map((r) => [`${r.tenant_id}|${r.ctr_stream_arn}`, r]));
    for (const [key, reader] of this.streams) {
      if (!wanted.has(key)) {
        await reader.stop();
        this.streams.delete(key);
      }
    }
    for (const [key, row] of wanted) {
      if (this.streams.has(key)) continue;
      const region = regionFromStreamArn(row.ctr_stream_arn);
      if (!region) {
        console.error(`[ctr] invalid stream ARN for instance ${row.id}`);
        continue;
      }
      const reader = new StreamReader(this.pool, this.redis, row, region);
      this.streams.set(key, reader);
      reader.run();
    }
  }
}

class StreamReader {
  private readonly kinesis: KinesisClient;
  private readonly iterators = new Map<string, string>();
  private stopped = false;
  private loop: Promise<void> | undefined;
  private lastError: string | null = null;
  private records = 0;

  constructor(
    private readonly pool: Pool,
    private readonly redis: IORedis,
    private readonly instance: InstanceRow,
    region: string,
  ) {
    this.kinesis = new KinesisClient({ region });
  }

  status() {
    return {
      instanceId: this.instance.id,
      stream: this.instance.ctr_stream_arn,
      shards: this.iterators.size,
      records: this.records,
      lastError: this.lastError,
    };
  }

  run(): void {
    console.log(`[ctr] reading ${this.instance.ctr_stream_arn}`);
    this.loop = (async () => {
      while (!this.stopped) {
        try {
          const got = await this.pollOnce();
          this.lastError = null;
          await sleep(got ? POLL_MS : IDLE_POLL_MS);
        } catch (err) {
          this.lastError = (err as Error).message;
          console.error(`[ctr] ${this.instance.ctr_stream_arn}: ${this.lastError}`);
          await sleep(15_000);
        }
      }
    })();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.loop;
    this.kinesis.destroy();
  }

  private key(shardId: string): string {
    return `ctr:checkpoint:${this.instance.ctr_stream_arn}:${shardId}`;
  }

  /** One GetRecords round over every open shard. Returns the number of records read. */
  private async pollOnce(): Promise<number> {
    const shards = await this.listShards();
    let total = 0;
    for (const shard of shards) {
      const shardId = shard.ShardId!;
      if ((await this.redis.get(`${this.key(shardId)}:closed`)) === '1') continue;

      let iterator = this.iterators.get(shardId) ?? (await this.newIterator(shardId));
      let res;
      try {
        res = await this.kinesis.send(
          new GetRecordsCommand({ ShardIterator: iterator, Limit: BATCH, StreamARN: this.instance.ctr_stream_arn }),
        );
      } catch (err) {
        if (!(err instanceof ExpiredIteratorException)) throw err;
        iterator = await this.newIterator(shardId);
        res = await this.kinesis.send(
          new GetRecordsCommand({ ShardIterator: iterator, Limit: BATCH, StreamARN: this.instance.ctr_stream_arn }),
        );
      }

      const mapped: MappedInteraction[] = [];
      for (const record of res.Records ?? []) {
        try {
          const ctr = JSON.parse(Buffer.from(record.Data ?? new Uint8Array()).toString('utf8')) as CtrRecord;
          const m = mapCtr(ctr, this.instance.default_country);
          if (m) mapped.push(m);
        } catch {
          console.warn(`[ctr] skipped unparsable record ${record.SequenceNumber}`);
        }
      }
      if (mapped.length) await this.store(mapped);

      const last = res.Records?.at(-1)?.SequenceNumber;
      if (last) await this.redis.set(this.key(shardId), last);
      if (res.NextShardIterator) {
        this.iterators.set(shardId, res.NextShardIterator);
      } else {
        // Shard closed by resharding and fully read.
        this.iterators.delete(shardId);
        await this.redis.set(`${this.key(shardId)}:closed`, '1');
      }
      total += res.Records?.length ?? 0;
    }
    this.records += total;
    return total;
  }

  private async listShards(): Promise<Shard[]> {
    const shards: Shard[] = [];
    let token: string | undefined;
    do {
      const res = await this.kinesis.send(
        token
          ? new ListShardsCommand({ NextToken: token })
          : new ListShardsCommand({ StreamARN: this.instance.ctr_stream_arn }),
      );
      shards.push(...(res.Shards ?? []));
      token = res.NextToken;
    } while (token);
    return shards;
  }

  /** Resume after the checkpoint, or read the whole retention window the first time. */
  private async newIterator(shardId: string): Promise<string> {
    const checkpoint = await this.redis.get(this.key(shardId));
    const res = await this.kinesis.send(
      new GetShardIteratorCommand({
        StreamARN: this.instance.ctr_stream_arn,
        ShardId: shardId,
        ...(checkpoint
          ? { ShardIteratorType: 'AFTER_SEQUENCE_NUMBER', StartingSequenceNumber: checkpoint }
          : { ShardIteratorType: 'TRIM_HORIZON' }),
      }),
    );
    if (!res.ShardIterator) throw new Error(`No iterator for shard ${shardId}`);
    this.iterators.set(shardId, res.ShardIterator);
    return res.ShardIterator;
  }

  private async store(items: MappedInteraction[]): Promise<void> {
    const { tenant_id: tenantId, id: instanceId } = this.instance;
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      for (const m of items) await client.query(UPSERT_SQL, upsertParams(tenantId, instanceId, m));
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

/**
 * CTR is authoritative for timing, queue, recording; the CRM keeps what agents
 * entered (customer link, disposition) and never loses data already present.
 * The customer is linked only when exactly one customer has the caller's number.
 */
export const UPSERT_SQL = `
insert into interactions (
  tenant_id, connect_instance_id, contact_id, initial_contact_id, previous_contact_id,
  channel, direction, customer_id, customer_endpoint, queue_name, agent_user_id, agent_login,
  state, started_at, connected_at, ended_at, duration_sec, recording_location, ctr_received_at, attributes
) values (
  $1, $2, $3, $4, $5, $6, $7,
  (select min(cp.customer_id::text)::uuid from customer_phones cp
    where cp.phone_e164 = $8 having count(distinct cp.customer_id) = 1),
  $8, $9,
  (select u.id from users u where lower(u.email) = lower($10) limit 1),
  $10, $11, $12, $13, $14, $15, $16, now(), $17::jsonb
)
on conflict (tenant_id, contact_id) do update set
  connect_instance_id = coalesce(interactions.connect_instance_id, excluded.connect_instance_id),
  initial_contact_id  = coalesce(excluded.initial_contact_id, interactions.initial_contact_id),
  previous_contact_id = coalesce(excluded.previous_contact_id, interactions.previous_contact_id),
  channel             = excluded.channel,
  direction           = excluded.direction,
  customer_id         = coalesce(interactions.customer_id, excluded.customer_id),
  customer_endpoint   = coalesce(excluded.customer_endpoint, interactions.customer_endpoint),
  queue_name          = coalesce(excluded.queue_name, interactions.queue_name),
  agent_user_id       = coalesce(interactions.agent_user_id, excluded.agent_user_id),
  agent_login         = coalesce(excluded.agent_login, interactions.agent_login),
  state               = excluded.state,
  started_at          = least(interactions.started_at, excluded.started_at),
  connected_at        = coalesce(excluded.connected_at, interactions.connected_at),
  ended_at            = coalesce(excluded.ended_at, interactions.ended_at),
  duration_sec        = coalesce(excluded.duration_sec, interactions.duration_sec),
  recording_location  = coalesce(excluded.recording_location, interactions.recording_location),
  ctr_received_at     = now(),
  attributes          = interactions.attributes || excluded.attributes,
  updated_at          = now()
`;

export function upsertParams(tenantId: string, instanceId: string, m: MappedInteraction): unknown[] {
  return [
    tenantId,
    instanceId,
    m.contactId,
    m.initialContactId,
    m.previousContactId,
    m.channel,
    m.direction,
    m.customerEndpoint,
    m.queueName,
    m.agentLogin,
    m.state,
    m.startedAt,
    m.connectedAt,
    m.endedAt,
    m.durationSec,
    m.recordingLocation,
    JSON.stringify(m.attributes),
  ];
}

export async function withPlatform<T>(pool: Pool, fn: (c: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.bypass_rls', 'on', true)`);
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
