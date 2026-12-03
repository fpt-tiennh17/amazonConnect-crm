import { describe, expect, it } from 'vitest';
import { explainAwsError } from '../connect-instances/connectivity.service';
import { slaSettingsInput } from '../cases/case.schema';
import { adminUserCreateInput, adminUserUpdateInput, tenantCreateInput } from './admin.schema';
import { temporaryPassword } from './keycloak-admin.client';

describe('admin schemas', () => {
  it('never lets a tenant admin grant platform_admin', () => {
    const base = { username: 'agent.01', email: 'A@Example.com', roles: ['agent'] };
    const ok = adminUserCreateInput.safeParse(base);
    expect(ok.success).toBe(true);
    expect(ok.data?.email).toBe('a@example.com');
    expect(adminUserCreateInput.safeParse({ ...base, roles: ['platform_admin'] }).success).toBe(false);
    expect(adminUserCreateInput.safeParse({ ...base, roles: [] }).success).toBe(false);
    expect(adminUserUpdateInput.safeParse({ roles: ['platform_admin'] }).success).toBe(false);
    expect(adminUserUpdateInput.safeParse({}).success).toBe(false);
  });

  it('validates tenant slug, time zone and first admin', () => {
    const t = {
      slug: 'abc-retail',
      name: 'ABC',
      timezone: 'Asia/Ho_Chi_Minh',
      defaultCountry: 'vn',
      admin: { username: 'abc.admin', email: 'admin@abc.vn' },
    };
    const r = tenantCreateInput.safeParse(t);
    expect(r.success).toBe(true);
    expect(r.data?.defaultCountry).toBe('VN');
    expect(tenantCreateInput.safeParse({ ...t, slug: 'ABC retail' }).success).toBe(false);
    expect(tenantCreateInput.safeParse({ ...t, timezone: 'Mars/Base' }).success).toBe(false);
  });
});

describe('temporaryPassword', () => {
  it('meets the realm password policy', () => {
    for (let i = 0; i < 50; i++) {
      const p = temporaryPassword();
      expect(p.length).toBeGreaterThanOrEqual(12);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/\d/);
    }
  });
});

describe('SLA settings input', () => {
  const base = {
    mode: 'business',
    pauseWhenPending: true,
    hours: { week: { '1': [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:30' }] }, holidays: ['2027-01-01', '2027-01-01'] },
  };
  it('accepts a working week and de-duplicates holidays', () => {
    const r = slaSettingsInput.safeParse(base);
    expect(r.success).toBe(true);
    expect(r.data?.hours.holidays).toEqual(['2027-01-01']);
  });
  it('rejects overlapping or inverted ranges and a business mode without working days', () => {
    expect(
      slaSettingsInput.safeParse({ ...base, hours: { ...base.hours, week: { '1': [{ start: '08:00', end: '13:00' }, { start: '12:00', end: '17:00' }] } } })
        .success,
    ).toBe(false);
    expect(slaSettingsInput.safeParse({ ...base, hours: { ...base.hours, week: { '1': [{ start: '17:00', end: '08:00' }] } } }).success).toBe(false);
    expect(slaSettingsInput.safeParse({ ...base, hours: { week: {}, holidays: [] } }).success).toBe(false);
    expect(slaSettingsInput.safeParse({ ...base, mode: 'calendar', hours: { week: {}, holidays: [] } }).success).toBe(true);
  });
});

describe('explainAwsError', () => {
  it('names the missing IAM action on AccessDenied', () => {
    const r = explainAwsError({ name: 'AccessDeniedException', message: 'not authorized', $metadata: { httpStatusCode: 403 } }, 'connect:ListQueues');
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('connect:ListQueues');
  });
  it('reports invalid keys as such, not as a missing permission (both are HTTP 403)', () => {
    const r = explainAwsError(
      { name: 'InvalidClientTokenId', message: 'The security token included in the request is invalid.', $metadata: { httpStatusCode: 403 } },
      'sts:GetCallerIdentity',
    );
    expect(r.detail).toMatch(/không hợp lệ/);
    expect(r.detail).not.toMatch(/Thiếu quyền/);
  });
  it('recognises missing credentials and missing resources', () => {
    expect(explainAwsError({ name: 'CredentialsProviderError', message: 'Could not load credentials from any providers' }, null).detail).toMatch(
      /credentials/,
    );
    expect(explainAwsError({ name: 'ResourceNotFoundException', message: 'Stream x not found' }, null).detail).toMatch(/Không tìm thấy/);
  });
});
