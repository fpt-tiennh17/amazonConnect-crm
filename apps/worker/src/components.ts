import type { Pool } from 'pg';

export interface ComponentReport {
  ok: boolean;
  detail: Record<string, unknown>;
}

/**
 * Publishes the worker's component health to system_components every 30 s, so the CRM's
 * "System" page can show it (and spot a dead worker by stale timestamps).
 */
export class ComponentReporter {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly collect: () => Record<string, ComponentReport>,
    private readonly intervalMs = 30_000,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.report(), this.intervalMs);
    void this.report();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async report(): Promise<void> {
    try {
      const entries = Object.entries(this.collect());
      for (const [component, r] of entries) {
        await this.pool.query(
          `insert into system_components (component, ok, detail, updated_at) values ($1, $2, $3, now())
           on conflict (component) do update set ok = excluded.ok, detail = excluded.detail, updated_at = now()`,
          [component, r.ok, JSON.stringify(r.detail)],
        );
      }
    } catch (err) {
      console.error(`[worker] component report failed: ${(err as Error).message}`);
    }
  }
}
