/**
 * Minimal forward-only SQL migrator.
 * Applies migrations/*.sql in name order, each in its own transaction, under an
 * advisory lock so several API replicas can start at once. Then provisions the
 * bootstrap tenant if CRM_BOOTSTRAP_TENANT_SLUG is set.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SLA_POLICIES, isValidTenantSlug } from '@crm/shared';
import { Client } from 'pg';
import { loadConfig } from './config/config';
import { DEFAULT_DISPOSITIONS } from './dispositions/defaults';

const LOCK_ID = 727_001;
const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

async function main(): Promise<void> {
  const config = loadConfig();
  const client = new Client({ connectionString: config.DATABASE_URL });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`
      create table if not exists schema_migrations (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )`);

    const applied = new Map<string, string>(
      (await client.query<{ name: string; checksum: string }>('select name, checksum from schema_migrations')).rows.map(
        (r) => [r.name, r.checksum],
      ),
    );

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const sqlText = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      const checksum = createHash('sha256').update(sqlText).digest('hex');
      const previous = applied.get(file);
      if (previous) {
        if (previous !== checksum) throw new Error(`Migration ${file} was modified after it was applied`);
        continue;
      }
      console.log(`[migrate] applying ${file}`);
      await client.query('begin');
      try {
        await client.query(`select set_config('app.bypass_rls', 'on', true)`);
        await client.query(sqlText);
        await client.query('insert into schema_migrations (name, checksum) values ($1, $2)', [file, checksum]);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw err;
      }
    }

    const slug = config.CRM_BOOTSTRAP_TENANT_SLUG?.trim();
    if (slug) {
      if (!isValidTenantSlug(slug)) throw new Error(`CRM_BOOTSTRAP_TENANT_SLUG "${slug}" is not a valid slug`);
      const res = await client.query(
        'insert into tenants (slug, name) values ($1, $2) on conflict (slug) do nothing',
        [slug, config.CRM_BOOTSTRAP_TENANT_NAME?.trim() || slug],
      );
      if (res.rowCount) console.log(`[migrate] created bootstrap tenant "${slug}"`);
      await seedDispositions(client, slug);
      await seedSlaPolicies(client, slug);
    }
    console.log('[migrate] database is up to date');
  } finally {
    await client.query('select pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    await client.end();
  }
}

/** Gives a tenant the default call outcomes, once (only when it has none). */
async function seedDispositions(client: Client, slug: string): Promise<void> {
  await client.query('begin');
  try {
    await client.query(`select set_config('app.bypass_rls', 'on', true)`);
    const { rows } = await client.query<{ id: string; n: string }>(
      'select t.id, (select count(*) from dispositions d where d.tenant_id = t.id) as n from tenants t where t.slug = $1',
      [slug],
    );
    const tenant = rows[0];
    if (tenant && Number(tenant.n) === 0) {
      for (const d of DEFAULT_DISPOSITIONS) {
        await client.query(
          'insert into dispositions (tenant_id, code, label, requires_note, sort_order) values ($1, $2, $3, $4, $5)',
          [tenant.id, d.code, d.label, d.requiresNote, d.sortOrder],
        );
      }
      console.log(`[migrate] seeded ${DEFAULT_DISPOSITIONS.length} default dispositions for "${slug}"`);
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  }
}

/** Default case SLA targets; existing rows (edited by the tenant) are kept. */
async function seedSlaPolicies(client: Client, slug: string): Promise<void> {
  await client.query('begin');
  try {
    await client.query(`select set_config('app.bypass_rls', 'on', true)`);
    for (const p of DEFAULT_SLA_POLICIES) {
      await client.query(
        `insert into case_sla_policies (tenant_id, priority, first_response_minutes, resolution_minutes)
         select id, $2, $3, $4 from tenants where slug = $1
         on conflict (tenant_id, priority) do nothing`,
        [slug, p.priority, p.firstResponseMinutes, p.resolutionMinutes],
      );
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  }
}

main().catch((err) => {
  console.error('[migrate] failed:', err);
  process.exit(1);
});
