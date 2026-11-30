import { describe, expect, it } from 'vitest';
import { hasPermission, knownRoles, Permission, permissionsFor, tenantSlugsFromGroups } from './index';

describe('tenantSlugsFromGroups', () => {
  it('extracts tenant slugs from Keycloak group paths', () => {
    expect(tenantSlugsFromGroups(['/tenants/demo', '/other/x', '/tenants/bank-a/agents'])).toEqual(['demo', 'bank-a']);
  });

  it('ignores invalid or duplicate slugs', () => {
    expect(tenantSlugsFromGroups(['/tenants/Bad Slug', '/tenants/', '/tenants/demo', '/tenants/demo'])).toEqual(['demo']);
  });

  it('handles a missing claim', () => {
    expect(tenantSlugsFromGroups(undefined)).toEqual([]);
  });
});

describe('roles and permissions', () => {
  it('drops roles unknown to the product', () => {
    expect(knownRoles(['agent', 'offline_access', 'default-roles-crm'])).toEqual(['agent']);
  });

  it('grants audit access to tenant admins but not agents', () => {
    expect(hasPermission(['tenant_admin'], Permission.AuditRead)).toBe(true);
    expect(hasPermission(['agent'], Permission.AuditRead)).toBe(false);
  });

  it('merges permissions across roles without duplicates', () => {
    const perms = permissionsFor(['agent', 'supervisor']);
    expect(new Set(perms).size).toBe(perms.length);
    expect(perms).toContain(Permission.ConnectInstanceRead);
  });
});
