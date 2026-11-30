import { Injectable } from '@nestjs/common';
import type { Role } from '@crm/shared';
import { TenantDb } from '../db/tenant-db.service';
import { users } from '../db/schema';

export interface TokenIdentity {
  sub: string;
  email: string | null;
  displayName: string | null;
  roles: Role[];
}

const SYNC_INTERVAL_MS = 5 * 60_000;

/**
 * Just-in-time provisioning: Keycloak is the source of truth for identities, the CRM
 * keeps a per-tenant user row so other records (cases, interactions, audit) can reference it.
 */
@Injectable()
export class UsersService {
  private readonly recent = new Map<string, { id: string; fingerprint: string; at: number }>();

  constructor(private readonly tenantDb: TenantDb) {}

  async syncFromToken(tenantId: string, identity: TokenIdentity): Promise<string> {
    const key = `${tenantId}:${identity.sub}`;
    const fingerprint = JSON.stringify([identity.email, identity.displayName, [...identity.roles].sort()]);
    const cached = this.recent.get(key);
    if (cached && cached.fingerprint === fingerprint && Date.now() - cached.at < SYNC_INTERVAL_MS) {
      return cached.id;
    }

    const [row] = await this.tenantDb.runForTenant(tenantId, (tx) =>
      tx
        .insert(users)
        .values({
          tenantId,
          keycloakSub: identity.sub,
          email: identity.email,
          displayName: identity.displayName,
          roles: identity.roles,
        })
        .onConflictDoUpdate({
          target: [users.tenantId, users.keycloakSub],
          set: {
            email: identity.email,
            displayName: identity.displayName,
            roles: identity.roles,
            lastSeenAt: new Date(),
          },
        })
        .returning({ id: users.id }),
    );

    this.recent.set(key, { id: row.id, fingerprint, at: Date.now() });
    return row.id;
  }
}
