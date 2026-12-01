import { HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes, randomInt } from 'node:crypto';
import { loadConfig } from '../config/config';

export interface KcUser {
  id: string;
  username: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  enabled: boolean;
  createdTimestamp?: number;
}

export interface KcGroup {
  id: string;
  name: string;
  path: string;
}

export interface KcRole {
  id: string;
  name: string;
}

/** Raised for 4xx answers of the Admin API, so callers can map e.g. 409 to a message. */
export class KeycloakError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Meets the realm's password policy (12+ chars, upper, lower, digit, not the username).
 * Shown once to the admin; Keycloak forces a change at first sign-in.
 */
export function temporaryPassword(): string {
  const pick = (set: string) => set[randomInt(set.length)];
  const body = randomBytes(12).toString('base64url').replace(/[-_]/g, 'x');
  return `${pick('ABCDEFGHJKLMNPQRSTUVWXYZ')}${pick('abcdefghijkmnpqrstuvwxyz')}${pick('23456789')}${body}`;
}

/** Thin client for the Keycloak Admin REST API with a client-credentials service account. */
@Injectable()
export class KeycloakAdminClient {
  private readonly logger = new Logger(KeycloakAdminClient.name);
  private readonly cfg = loadConfig();
  private token: { value: string; expires: number } | null = null;

  get configured(): boolean {
    return !!(this.cfg.KEYCLOAK_ADMIN_URL && this.cfg.CRM_KEYCLOAK_ADMIN_SECRET);
  }

  private get base(): string {
    return this.cfg.KEYCLOAK_ADMIN_URL!.replace(/\/$/, '');
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires > Date.now()) return this.token.value;
    let res: Response;
    try {
      res = await fetch(`${this.base}/realms/${this.cfg.KEYCLOAK_REALM}/protocol/openid-connect/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.cfg.KEYCLOAK_ADMIN_CLIENT_ID,
          client_secret: this.cfg.CRM_KEYCLOAK_ADMIN_SECRET!,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      this.logger.error(`Keycloak unreachable: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Không kết nối được Keycloak');
    }
    if (!res.ok) {
      this.logger.error(`Keycloak service-account login failed: HTTP ${res.status}`);
      throw new ServiceUnavailableException(
        'CRM không đăng nhập được Keycloak Admin API (kiểm tra client crm-admin và CRM_KEYCLOAK_ADMIN_SECRET)',
      );
    }
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, expires: Date.now() + Math.max(10, body.expires_in - 30) * 1000 };
    return body.access_token;
  }

  /** Calls /admin/realms/<realm><path>. Returns parsed JSON, or the new id for 201 Created. */
  async call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.configured) {
      throw new ServiceUnavailableException(
        'Chưa cấu hình quản trị người dùng (KEYCLOAK_ADMIN_URL, CRM_KEYCLOAK_ADMIN_SECRET)',
      );
    }
    const url = `${this.base}/admin/realms/${this.cfg.KEYCLOAK_REALM}${path}`;
    const send = async () =>
      fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${await this.accessToken()}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    let res = await send();
    if (res.status === 401) {
      this.token = null;
      res = await send();
    }
    if (res.status === 201) {
      const loc = res.headers.get('location') ?? '';
      return loc.slice(loc.lastIndexOf('/') + 1) as T;
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try {
        const j = JSON.parse(text) as { errorMessage?: string; error?: string; error_description?: string };
        msg = j.errorMessage ?? j.error_description ?? j.error ?? text;
      } catch {
        /* plain text */
      }
      if (res.status >= 500) {
        this.logger.error(`Keycloak ${method} ${path}: HTTP ${res.status} ${msg}`);
        throw new ServiceUnavailableException('Keycloak báo lỗi, thử lại sau');
      }
      if (res.status === 403) {
        this.logger.error(`Keycloak denied ${method} ${path}: service account lacks a realm-management role`);
        throw new HttpException('Service account crm-admin thiếu quyền realm-management trên Keycloak', 503);
      }
      throw new KeycloakError(res.status, msg);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async groupByPath(path: string): Promise<KcGroup | null> {
    const segs = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    try {
      return await this.call<KcGroup>('GET', `/group-by-path/${segs}`);
    } catch (e) {
      if (e instanceof KeycloakError && e.status === 404) return null;
      throw e;
    }
  }

  /** /tenants/<slug>, created under /tenants if missing. */
  async ensureTenantGroup(slug: string): Promise<KcGroup> {
    const existing = await this.groupByPath(`/tenants/${slug}`);
    if (existing) return existing;
    let parent = await this.groupByPath('/tenants');
    if (!parent) {
      await this.call('POST', '/groups', { name: 'tenants' });
      parent = await this.groupByPath('/tenants');
    }
    await this.call('POST', `/groups/${parent!.id}/children`, { name: slug });
    const created = await this.groupByPath(`/tenants/${slug}`);
    if (!created) throw new ServiceUnavailableException('Không tạo được nhóm tenant trên Keycloak');
    return created;
  }

  members(groupId: string): Promise<KcUser[]> {
    return this.call<KcUser[]>('GET', `/groups/${groupId}/members?first=0&max=2000&briefRepresentation=false`);
  }

  user(id: string): Promise<KcUser> {
    return this.call<KcUser>('GET', `/users/${encodeURIComponent(id)}`);
  }

  userGroups(id: string): Promise<KcGroup[]> {
    return this.call<KcGroup[]>('GET', `/users/${encodeURIComponent(id)}/groups?briefRepresentation=true`);
  }

  realmRolesOf(id: string): Promise<KcRole[]> {
    return this.call<KcRole[]>('GET', `/users/${encodeURIComponent(id)}/role-mappings/realm`);
  }

  role(name: string): Promise<KcRole> {
    return this.call<KcRole>('GET', `/roles/${encodeURIComponent(name)}`);
  }

  async setRealmRoles(id: string, add: string[], remove: string[]): Promise<void> {
    const path = `/users/${encodeURIComponent(id)}/role-mappings/realm`;
    if (add.length) {
      const roles = await Promise.all(add.map((r) => this.role(r)));
      await this.call('POST', path, roles.map((r) => ({ id: r.id, name: r.name })));
    }
    if (remove.length) {
      const roles = await Promise.all(remove.map((r) => this.role(r)));
      await this.call('DELETE', path, roles.map((r) => ({ id: r.id, name: r.name })));
    }
  }

  createUser(u: {
    username: string;
    email: string;
    firstName?: string | null;
    lastName?: string | null;
    groups: string[];
    password: string;
  }): Promise<string> {
    return this.call<string>('POST', '/users', {
      username: u.username,
      email: u.email,
      firstName: u.firstName ?? undefined,
      lastName: u.lastName ?? undefined,
      enabled: true,
      emailVerified: true,
      groups: u.groups,
      requiredActions: ['UPDATE_PASSWORD'],
      credentials: [{ type: 'password', value: u.password, temporary: true }],
    });
  }

  async updateUser(id: string, patch: Partial<Omit<KcUser, 'id' | 'username'>>): Promise<void> {
    const current = await this.user(id);
    await this.call('PUT', `/users/${encodeURIComponent(id)}`, { ...current, ...patch });
  }

  resetPassword(id: string, password: string): Promise<void> {
    return this.call('PUT', `/users/${encodeURIComponent(id)}/reset-password`, {
      type: 'password',
      value: password,
      temporary: true,
    });
  }

  /** Ends the user's Keycloak sessions (access tokens stay valid until they expire, max 5 min). */
  logout(id: string): Promise<void> {
    return this.call('POST', `/users/${encodeURIComponent(id)}/logout`);
  }
}
