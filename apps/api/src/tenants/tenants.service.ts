import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DB, type Database } from '../db/db.tokens';
import { tenants } from '../db/schema';

export interface TenantRecord {
  id: string;
  slug: string;
  name: string;
  status: string;
  defaultCountry: string;
  timezone: string;
}

const CACHE_TTL_MS = 60_000;

/** The tenants table is the tenant registry itself, so it is not under RLS. */
@Injectable()
export class TenantsService {
  private readonly cache = new Map<string, { value: TenantRecord | null; expires: number }>();

  constructor(@Inject(DB) private readonly db: Database) {}

  invalidate(slug: string): void {
    this.cache.delete(slug);
  }

  async findActiveBySlug(slug: string): Promise<TenantRecord | null> {
    const hit = this.cache.get(slug);
    if (hit && hit.expires > Date.now()) return hit.value;

    const [row] = await this.db
      .select({
        id: tenants.id,
        slug: tenants.slug,
        name: tenants.name,
        status: tenants.status,
        defaultCountry: tenants.defaultCountry,
        timezone: tenants.timezone,
      })
      .from(tenants)
      .where(eq(tenants.slug, slug))
      .limit(1);
    const value = row && row.status === 'active' ? row : null;
    this.cache.set(slug, { value, expires: Date.now() + CACHE_TTL_MS });
    return value;
  }
}
