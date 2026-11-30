/**
 * Background worker.
 * P0: wiring only — Redis-backed BullMQ queue, a heartbeat job and a health endpoint.
 * P1+: Kinesis consumers (CTR, agent events), self-built outbound dialer, scheduled jobs.
 */
import { createServer } from 'node:http';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const HEALTH_PORT = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
const SYSTEM_QUEUE = 'system';

const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
let lastHeartbeat: Date | null = null;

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

  createServer((req, res) => {
    if (req.url === '/health') {
      const ok = connection.status === 'ready';
      res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: ok ? 'ok' : 'error', redis: connection.status, lastHeartbeat }));
      return;
    }
    res.writeHead(404).end();
  }).listen(HEALTH_PORT, '0.0.0.0', () => console.log(`[worker] health on :${HEALTH_PORT}`));
  console.log('[worker] started');
}

async function shutdown(signal: string): Promise<void> {
  console.log(`[worker] ${signal} received, shutting down`);
  await worker.close();
  await queue.close();
  await connection.quit();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

start().catch((err) => {
  console.error('[worker] failed to start', err);
  process.exit(1);
});
