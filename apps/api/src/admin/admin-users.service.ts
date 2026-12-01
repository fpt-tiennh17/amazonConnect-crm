import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  knownRoles,
  Role,
  TENANT_ASSIGNABLE_ROLES,
  TENANT_GROUP_PREFIX,
  tenantSlugsFromGroups,
  type AdminUserDto,
  type TemporaryPassword,
} from '@crm/shared';
import { inArray } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import { TenantDb } from '../db/tenant-db.service';
import { users } from '../db/schema';
import type { AdminUserCreateParsed, AdminUserUpdateParsed } from './admin.schema';
import { KeycloakAdminClient, KeycloakError, temporaryPassword, type KcUser } from './keycloak-admin.client';

/** Runs `fn` over `items` with at most `n` in flight (keeps Keycloak load reasonable). */
async function mapLimit<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/**
 * Users of the current tenant = members of the Keycloak group /tenants/<slug>.
 * Keycloak stays the source of truth; the CRM only adds "last seen".
 *
 * Realm roles are shared by every tenant an account belongs to, so a tenant admin may
 * only change roles from TENANT_ASSIGNABLE_ROLES and never touches platform admins.
 */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly kc: KeycloakAdminClient,
    private readonly tenantDb: TenantDb,
  ) {}

  get configured(): boolean {
    return this.kc.configured;
  }

  async list(): Promise<AdminUserDto[]> {
    const p = requirePrincipal();
    const group = await this.kc.ensureTenantGroup(p.tenant.slug);
    const members = await this.kc.members(group.id);
    const details = await mapLimit(members, 8, async (u) => {
      const [roles, groups] = await Promise.all([this.kc.realmRolesOf(u.id), this.kc.userGroups(u.id)]);
      return { u, roles: knownRoles(roles.map((r) => r.name)), groups: groups.map((g) => g.path) };
    });
    const seen = members.length
      ? await this.tenantDb.run((tx) =>
          tx
            .select({ sub: users.keycloakSub, lastSeenAt: users.lastSeenAt })
            .from(users)
            .where(inArray(users.keycloakSub, members.map((m) => m.id))),
        )
      : [];
    return details
      .map(({ u, roles, groups }) => this.toDto(u, roles, groups, seen.find((s) => s.sub === u.id)?.lastSeenAt ?? null))
      .sort((a, b) => a.username.localeCompare(b.username));
  }

  async create(input: AdminUserCreateParsed): Promise<TemporaryPassword> {
    const p = requirePrincipal();
    await this.kc.ensureTenantGroup(p.tenant.slug);
    const password = temporaryPassword();
    let id: string;
    try {
      id = await this.kc.createUser({
        ...input,
        groups: [`${TENANT_GROUP_PREFIX}${p.tenant.slug}`],
        password,
      });
    } catch (e) {
      if (e instanceof KeycloakError && e.status === 409) {
        throw new ConflictException('Tên đăng nhập hoặc email đã được dùng cho một tài khoản khác');
      }
      if (e instanceof KeycloakError && e.status === 400) throw new BadRequestException(e.message);
      throw e;
    }
    await this.kc.setRealmRoles(id, input.roles, []);
    return { userId: id, username: input.username, temporaryPassword: password };
  }

  async update(id: string, input: AdminUserUpdateParsed): Promise<AdminUserDto> {
    const p = requirePrincipal();
    const { user, roles } = await this.requireMember(id);
    const self = user.id === p.sub;
    if (self && input.enabled === false) throw new BadRequestException('Không thể tự khóa tài khoản của mình');
    if (self && input.roles && !input.roles.includes(Role.TenantAdmin) && roles.includes(Role.TenantAdmin)) {
      throw new BadRequestException('Không thể tự bỏ vai trò quản trị của mình');
    }

    const patch: Partial<KcUser> = {};
    if (input.email !== undefined) patch.email = input.email;
    if (input.firstName !== undefined) patch.firstName = input.firstName ?? '';
    if (input.lastName !== undefined) patch.lastName = input.lastName ?? '';
    if (input.enabled !== undefined) patch.enabled = input.enabled;
    if (Object.keys(patch).length) {
      try {
        await this.kc.updateUser(id, patch);
      } catch (e) {
        if (e instanceof KeycloakError && e.status === 409) throw new ConflictException('Email đã được dùng cho tài khoản khác');
        if (e instanceof KeycloakError && e.status === 400) throw new BadRequestException(e.message);
        throw e;
      }
    }
    if (input.roles) {
      const managed = roles.filter((r) => TENANT_ASSIGNABLE_ROLES.includes(r));
      const add = input.roles.filter((r) => !managed.includes(r));
      const remove = managed.filter((r) => !input.roles!.includes(r));
      await this.kc.setRealmRoles(id, add, remove);
    }
    if (input.enabled === false) await this.kc.logout(id);
    return this.get(id);
  }

  async resetPassword(id: string): Promise<TemporaryPassword> {
    const { user } = await this.requireMember(id);
    const password = temporaryPassword();
    await this.kc.resetPassword(id, password);
    await this.kc.logout(id);
    return { userId: id, username: user.username, temporaryPassword: password };
  }

  private async get(id: string): Promise<AdminUserDto> {
    const { user, roles, groups } = await this.requireMember(id);
    const [seen] = await this.tenantDb.run((tx) =>
      tx.select({ lastSeenAt: users.lastSeenAt }).from(users).where(inArray(users.keycloakSub, [id])),
    );
    return this.toDto(user, roles, groups, seen?.lastSeenAt ?? null);
  }

  /** The account must belong to the current tenant, and only platform admins manage platform admins. */
  private async requireMember(id: string) {
    const p = requirePrincipal();
    let user: KcUser;
    try {
      user = await this.kc.user(id);
    } catch (e) {
      if (e instanceof KeycloakError && e.status === 404) throw new NotFoundException('Không tìm thấy người dùng');
      throw e;
    }
    const groups = (await this.kc.userGroups(id)).map((g) => g.path);
    if (!tenantSlugsFromGroups(groups).includes(p.tenant.slug)) throw new NotFoundException('Không tìm thấy người dùng');
    const roles = knownRoles((await this.kc.realmRolesOf(id)).map((r) => r.name));
    if (roles.includes(Role.PlatformAdmin) && !p.roles.includes(Role.PlatformAdmin)) {
      throw new ForbiddenException('Tài khoản quản trị nền tảng chỉ được quản lý bởi quản trị nền tảng');
    }
    return { user, roles, groups };
  }

  private toDto(u: KcUser, roles: Role[], groups: string[], lastSeenAt: Date | null): AdminUserDto {
    const p = requirePrincipal();
    return {
      id: u.id,
      username: u.username,
      email: u.email ?? null,
      firstName: u.firstName || null,
      lastName: u.lastName || null,
      enabled: u.enabled,
      roles,
      otherTenants: tenantSlugsFromGroups(groups).filter((s) => s !== p.tenant.slug),
      createdAt: u.createdTimestamp ? new Date(u.createdTimestamp).toISOString() : null,
      lastSeenAt: lastSeenAt?.toISOString() ?? null,
    };
  }
}
