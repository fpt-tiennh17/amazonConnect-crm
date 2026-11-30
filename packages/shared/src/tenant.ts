/**
 * Tenants are modelled as Keycloak groups under `/tenants/<slug>`.
 * The `groups` claim (full path) is added to tokens by a protocol mapper on the crm-web client.
 */
export const TENANT_GROUP_PREFIX = '/tenants/';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

export function isValidTenantSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

/** Returns every tenant slug the user belongs to, in token order. */
export function tenantSlugsFromGroups(groups: readonly string[] | undefined): string[] {
  if (!groups) return [];
  const slugs: string[] = [];
  for (const g of groups) {
    if (!g.startsWith(TENANT_GROUP_PREFIX)) continue;
    const slug = g.slice(TENANT_GROUP_PREFIX.length).split('/')[0];
    if (slug && isValidTenantSlug(slug) && !slugs.includes(slug)) slugs.push(slug);
  }
  return slugs;
}

/** HTTP header a multi-tenant user sends to pick the active tenant. */
export const TENANT_HEADER = 'x-tenant';
