/**
 * Background worker.
 * - BullMQ "system" queue with a heartbeat job.
 * - CTR consumer: Amazon Connect Contact Trace Records from Kinesis -> call history.
 * - Queue metrics poller: Amazon Connect real-time queue metrics -> supervisor dashboard.
 * - Dialer: progressive outbound campaigns (Amazon Connect StartOutboundVoiceContact).
 * - SLA watcher: case SLA notifications. Mailer: e-mails notifications (SMTP).
 * - Component reporter: health of all of the above -> system_components (System page).
 */
import { createServer } from 'node:http';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { Pool } from 'pg';
import { ComponentReporter, type ComponentReport } from './components';
import { CtrConsumer } from './ctr-consumer';
import { Dialer } from './dialer';
import { Mailer } from './mailer';
import { QueueMetricsPoller } from './queue-metrics';
import { SlaWatcher } from './sla-watcher';
import { ZaloTokenRefresher } from './zalo-tokens';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const DATABASE_URL = process.env.DATABASE_URL;
const CTR_ENABLED = (process.env.CTR_CONSUMER_ENABLED ?? 'true') === 'true';
const METRICS_ENABLED = (process.env.QUEUE_METRICS_ENABLED ?? 'true') === 'true';
const METRICS_INTERVAL_MS = Math.max(5_000, Number(process.env.QUEUE_METRICS_INTERVAL_MS ?? 15_000));
const DIALER_ENABLED = (process.env.DIALER_ENABLED ?? 'true') === 'true';
const DIALER_INTERVAL_MS = Math.max(1_000, Number(process.env.DIALER_INTERVAL_MS ?? 2_000));
const SIMULATOR = (process.env.CRM_ENABLE_CCP_SIMULATOR ?? 'false') === 'true';
const SIM_NO_ANSWER = Math.min(1, Math.max(0, Number(process.env.DIALER_SIM_NO_ANSWER_RATE ?? 0.3)));
const SLA_WATCHER_ENABLED = (process.env.SLA_WATCHER_ENABLED ?? 'true') === 'true';
const SMTP_URL = process.env.SMTP_URL?.trim() || undefined;
const SMTP_FROM = process.env.SMTP_FROM?.trim() || 'CRM <no-reply@localhost>';
const PUBLIC_URL = process.env.CRM_PUBLIC_URL?.trim() || undefined;
const DATA_KEY = process.env.CRM_DATA_KEY?.trim() || undefined;
const ZALO_OAUTH_URL = process.env.ZALO_OAUTH_URL?.trim() || 'https://oauth.zaloapp.com';
const HEALTH_PORT = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
const SYSTEM_QUEUE = 'system';

const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
const pool = DATABASE_URL ? new Pool({ connectionString: DATABASE_URL, max: 5 }) : null;
const ctr = pool && CTR_ENABLED ? new CtrConsumer(pool, connection) : null;
const metrics = pool && METRICS_ENABLED ? new QueueMetricsPoller(pool, METRICS_INTERVAL_MS) : null;
const dialer =
  pool && DIALER_ENABLED
    ? new Dialer(pool, { intervalMs: DIALER_INTERVAL_MS, simulatorEnabled: SIMULATOR, simNoAnswerRate: SIM_NO_ANSWER })
    : null;
const slaWatcher = pool && SLA_WATCHER_ENABLED ? new SlaWatcher(pool) : null;
const mailer = pool ? new Mailer(pool, { smtpUrl: SMTP_URL, from: SMTP_FROM, publicUrl: PUBLIC_URL }) : null;
let lastHeartbeat: Date | null = null;
const zaloTokens = pool ? new ZaloTokenRefresher(pool, DATA_KEY, ZALO_OAUTH_URL) : null;

function componentReports(): Record<string, ComponentReport> {
  const out: Record<string, ComponentReport> = {
    worker: {
      ok: connection.status === 'ready',
      detail: { intervalSec: 30, redis: connection.status, lastHeartbeat, pid: process.pid },
    },
  };
  if (dialer) {
    const s = dialer.status();
    out.dialer = { ok: true, detail: { intervalSec: Math.max(30, DIALER_INTERVAL_MS / 1000), ...s } };
  }
  if (metrics) {
    const s = metrics.status();
    out['queue-metrics'] = { ok: Object.keys(s.errors).length === 0, detail: { intervalSec: 30, ...s } };
  }
  if (ctr) {
    const streams = ctr.status();
    out['ctr-consumer'] = { ok: true, detail: { intervalSec: 30, streams } };
  }
  if (slaWatcher) {
    const s = slaWatcher.status();
    out['sla-watcher'] = { ok: s.ok, detail: { ...s, intervalSec: Math.max(30, s.intervalSec) } };
  }
  if (mailer) {
    const s = mailer.status();
    out.mailer = { ok: s.ok, detail: { ...s, intervalSec: 30 } };
  }
  if (zaloTokens) {
    const s = zaloTokens.status();
    out['zalo-tokens'] = { ok: s.ok, detail: { ...s, intervalSec: 30 } };
  }
  return out;
}

const reporter = pool ? new ComponentReporter(pool, componentReports) : null;

const queue = new Queue(SYSTEM_QUEUE, { connection });

const worker = new Worker(
  SYSTEM_QUEUE,
  async (job) => {
    if (job.name === 'heartbeat') {
      lastHeartbeat = new Date();
      return { at: lastHeartbeat.toISOString() };
    }
    throw new Error(`Unknown job ${job.name}`);
  },
  { connection, concurrency: 1 },
);

worker.on('failed', (job, err) => console.error(`[worker] job ${job?.name} failed: ${err.message}`));

async function start(): Promise<void> {
  // Idempotent: the scheduler is keyed by id, so restarts do not duplicate it.
  await queue.upsertJobScheduler('heartbeat', { every: 60_000 }, { name: 'heartbeat' });
  if (ctr) await ctr.start();
  else console.log('[worker] CTR consumer disabled (no DATABASE_URL or CTR_CONSUMER_ENABLED=false)');
  if (metrics) metrics.start();
  else console.log('[worker] queue metrics disabled (no DATABASE_URL or QUEUE_METRICS_ENABLED=false)');
  if (dialer) dialer.start();
  else console.log('[worker] dialer disabled (no DATABASE_URL or DIALER_ENABLED=false)');
  if (slaWatcher) slaWatcher.start();
  if (mailer) {
    mailer.start();
    if (!mailer.configured) console.log('[worker] SMTP_URL not set: notifications are in-app only');
  }
  zaloTokens?.start();
  reporter?.start();

  createServer((req, res) => {
    if (req.url === '/health') {
      const ok = connection.status === 'ready';
      res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          status: ok ? 'ok' : 'error',
          redis: connection.status,
          lastHeartbeat,
          ctrStreams: ctr?.status() ?? null,
          queueMetrics: metrics?.status() ?? null,
          dialer: dialer?.status() ?? null,
          slaWatcher: slaWatcher?.status() ?? null,
          mailer: mailer?.status() ?? null,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  }).listen(HEALTH_PORT, '0.0.0.0', () => console.log(`[worker] health on :${HEALTH_PORT}`));
  console.log('[worker] started');
}

async function shutdown(signal: string): Promise<void> {
  console.log(`[worker] ${signal} received, shutting down`);
  await ctr?.stop();
  metrics?.stop();
  dialer?.stop();
  slaWatcher?.stop();
  mailer?.stop();
  reporter?.stop();
  zaloTokens?.stop();
  await worker.close();
  await queue.close();
  await pool?.end();
  await connection.quit();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

start().catch((err) => {
  console.error('[worker] failed to start', err);
  process.exit(1);
});
