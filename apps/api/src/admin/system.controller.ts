import { Controller, Get, Inject } from '@nestjs/common';
import { Permission, type SystemComponentDto, type SystemStatus } from '@crm/shared';
import type { Pool } from 'pg';
import { RequirePermissions } from '../auth/decorators';
import { loadConfig } from '../config/config';
import { PG_POOL } from '../db/db.tokens';
import { KeycloakAdminClient } from './keycloak-admin.client';

/** A component that has not reported for this long (or 3 of its intervals) is shown as stale. */
const DEFAULT_STALE_SEC = 180;

@Controller('system')
export class SystemController {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly kc: KeycloakAdminClient,
  ) {}

  /** Platform-wide health; system_components and schema_migrations hold no tenant data. */
  @Get('status')
  @RequirePermissions(Permission.SystemView)
  async status(): Promise<SystemStatus> {
    const cfg = loadConfig();
    const now = Date.now();
    let database: SystemStatus['database'] = { ok: false, migrations: 0, lastMigration: null, sizeBytes: null };
    let components: SystemComponentDto[] = [];
    try {
      const m = await this.pool.query<{ n: number; last: string | null; size: string }>(
        `select count(*)::int as n, max(name) as last, pg_database_size(current_database())::text as size
         from schema_migrations`,
      );
      database = { ok: true, migrations: m.rows[0].n, lastMigration: m.rows[0].last, sizeBytes: Number(m.rows[0].size) };
      const c = await this.pool.query<{ component: string; ok: boolean; detail: Record<string, unknown>; updated_at: Date }>(
        'select component, ok, detail, updated_at from system_components order by component',
      );
      components = c.rows.map((r) => {
        const interval = Number(r.detail?.intervalSec) || 0;
        const staleSec = interval ? Math.max(interval * 3, 60) : DEFAULT_STALE_SEC;
        const stale = now - r.updated_at.getTime() > staleSec * 1000;
        return { component: r.component, ok: r.ok && !stale, stale, detail: r.detail ?? {}, updatedAt: r.updated_at.toISOString() };
      });
    } catch {
      /* database.ok stays false */
    }
    const mailer = components.find((c) => c.component === 'mailer');
    return {
      version: process.env.CRM_VERSION || process.env.npm_package_version || 'dev',
      checkedAt: new Date(now).toISOString(),
      database,
      components,
      config: {
        keycloakAdmin: this.kc.configured,
        smtp: mailer ? mailer.detail.configured === true : null,
        simulator: cfg.CRM_ENABLE_CCP_SIMULATOR,
      },
    };
  }
}
