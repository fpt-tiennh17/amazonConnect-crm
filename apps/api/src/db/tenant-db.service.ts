import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import { DB, type Database, type Tx } from './db.tokens';

/**
 * Runs queries inside a transaction with `app.tenant_id` set, so Postgres
 * Row-Level Security only exposes rows of that tenant. Application code must use
 * this service (not the raw DB handle) for every tenant-owned table.
 */
@Injectable()
export class TenantDb {
  constructor(@Inject(DB) private readonly db: Database) {}

  /** Uses the tenant of the authenticated request. */
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.runForTenant(requirePrincipal().tenant.id, fn);
  }

  runForTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      return fn(tx);
    });
  }

  /** Cross-tenant access for platform operations only (migrations, platform admin). */
  runAsPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.bypass_rls', 'on', true)`);
      return fn(tx);
    });
  }
}
