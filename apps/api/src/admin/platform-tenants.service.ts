import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  DEFAULT_QA_FORM,
  DEFAULT_SLA_POLICIES,
  Role,
  TENANT_GROUP_PREFIX,
  type TenantCreateResult,
  type TenantDto,
  type TenantStatus,
} from '@crm/shared';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { DEFAULT_DISPOSITIONS } from '../dispositions/defaults';
import { TenantsService } from '../tenants/tenants.service';
import type { TenantCreateParsed, TenantUpdateParsed } from './admin.schema';
import { KeycloakAdminClient, KeycloakError, temporaryPassword } from './keycloak-admin.client';

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  default_country: string;
  timezone: string;
  user_count: number;
  created_at: Date | string;
}

function toDto(r: TenantRow): TenantDto {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    status: r.status as TenantStatus,
    defaultCountry: r.default_country,
    timezone: r.timezone,
    userCount: Number(r.user_count),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** Platform administration: tenants (CRM rows + Keycloak groups) and their first admin. */
@Injectable()
export class PlatformTenantsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly tenants: TenantsService,
    private readonly kc: KeycloakAdminClient,
  ) {}

  async list(): Promise<TenantDto[]> {
    return this.tenantDb.runAsPlatform(async (tx) => {
      const res = await tx.execute(sql`
        select t.id, t.slug, t.name, t.status, t.default_country, t.timezone, t.created_at,
               (select count(*) from users u where u.tenant_id = t.id)::int as user_count
        from tenants t order by t.created_at`);
      return (res.rows as unknown as TenantRow[]).map(toDto);
    });
  }

  /**
   * The CRM row is written in a transaction that commits only after Keycloak accepted
   * the group and the first admin, so a Keycloak failure leaves no half-created tenant
   * in the CRM (an orphan Keycloak group is reused on the next attempt).
   */
  async create(input: TenantCreateParsed): Promise<TenantCreateResult> {
    const password = temporaryPassword();
    return this.tenantDb.runAsPlatform(async (tx) => {
      const exists = await tx.execute(sql`select 1 from tenants where slug = ${input.slug}`);
      if (exists.rows.length) throw new ConflictException(`Mã tenant "${input.slug}" đã tồn tại`);
      const ins = await tx.execute(sql`
        insert into tenants (slug, name, default_country, timezone)
        values (${input.slug}, ${input.name}, ${input.defaultCountry}, ${input.timezone})
        returning id`);
      const tenantId = (ins.rows[0] as { id: string }).id;
      await this.seed(tx, tenantId);

      await this.kc.ensureTenantGroup(input.slug);
      let userId: string;
      try {
        userId = await this.kc.createUser({
          ...input.admin,
          groups: [`${TENANT_GROUP_PREFIX}${input.slug}`],
          password,
        });
      } catch (e) {
        if (e instanceof KeycloakError && e.status === 409) {
          throw new ConflictException('Tên đăng nhập hoặc email của quản trị viên đã được dùng');
        }
        throw e;
      }
      await this.kc.setRealmRoles(userId, [Role.TenantAdmin], []);
      const tenant = await this.getTx(tx, tenantId);
      return { tenant, admin: { userId, username: input.admin.username, temporaryPassword: password } };
    });
  }

  async update(id: string, input: TenantUpdateParsed): Promise<TenantDto> {
    const dto = await this.tenantDb.runAsPlatform(async (tx) => {
      const res = await tx.execute(sql`
        update tenants set
          name = coalesce(${input.name ?? null}, name),
          status = coalesce(${input.status ?? null}, status),
          default_country = coalesce(${input.defaultCountry ?? null}, default_country),
          timezone = coalesce(${input.timezone ?? null}, timezone)
        where id = ${id}::uuid returning id`);
      if (!res.rows.length) throw new NotFoundException('Không tìm thấy tenant');
      return this.getTx(tx, id);
    });
    // Suspension takes effect at once on this replica (others within the cache TTL).
    this.tenants.invalidate(dto.slug);
    return dto;
  }

  private async getTx(tx: Tx, id: string): Promise<TenantDto> {
    const res = await tx.execute(sql`
      select t.id, t.slug, t.name, t.status, t.default_country, t.timezone, t.created_at,
             (select count(*) from users u where u.tenant_id = t.id)::int as user_count
      from tenants t where t.id = ${id}::uuid`);
    const row = res.rows[0] as unknown as TenantRow | undefined;
    if (!row) throw new NotFoundException('Không tìm thấy tenant');
    return toDto(row);
  }

  /** Same defaults the bootstrap tenant gets at migration time. */
  private async seed(tx: Tx, tenantId: string): Promise<void> {
    for (const d of DEFAULT_DISPOSITIONS) {
      await tx.execute(sql`
        insert into dispositions (tenant_id, code, label, requires_note, sort_order)
        values (${tenantId}::uuid, ${d.code}, ${d.label}, ${d.requiresNote}, ${d.sortOrder})`);
    }
    for (const p of DEFAULT_SLA_POLICIES) {
      await tx.execute(sql`
        insert into case_sla_policies (tenant_id, priority, first_response_minutes, resolution_minutes)
        values (${tenantId}::uuid, ${p.priority}, ${p.firstResponseMinutes}, ${p.resolutionMinutes})`);
    }
    await tx.execute(sql`
      insert into qa_forms (tenant_id, name, description, sections)
      values (${tenantId}::uuid, ${DEFAULT_QA_FORM.name}, ${DEFAULT_QA_FORM.description ?? null},
              ${JSON.stringify(DEFAULT_QA_FORM.sections)}::jsonb)`);
  }
}
