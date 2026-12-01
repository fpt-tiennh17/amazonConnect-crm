import { describe, expect, it } from 'vitest';
import { renderEmail } from './mailer';
import { SLA_RULES, slaRuleSql } from './sla-watcher';

describe('SLA watcher rules', () => {
  it('flags each case once, skips paused cases and only open statuses', () => {
    for (const rule of SLA_RULES) {
      const q = slaRuleSql(rule);
      expect(q).toContain(`${rule.flag} is null`);
      expect(q).toContain('sla_paused_at is null');
      expect(q).toContain(`status in ('new', 'open', 'pending')`);
      expect(q).toContain(`'${rule.kind}'`);
    }
  });

  it('notifies supervisors on a breach even when the case has an owner', () => {
    const breach = SLA_RULES.find((r) => r.kind === 'case_sla_breached')!;
    expect(slaRuleSql(breach)).toMatch(/where true/);
    // and marks the warning as sent so the case does not also get "at risk"
    expect(slaRuleSql(breach)).toContain('sla_warned_at = coalesce(sla_warned_at, now())');
    const risk = SLA_RULES.find((r) => r.kind === 'case_sla_at_risk')!;
    expect(slaRuleSql(risk)).toContain('c.assignee_user_id is null');
  });
});

describe('notification e-mail', () => {
  it('links back to the CRM and names the tenant', () => {
    const m = renderEmail(
      { title: 'Bạn được giao CASE-000042', body: 'Khiếu nại thẻ', link: '/cases/abc', tenant_name: 'Demo' },
      'https://crm.example.com/',
    );
    expect(m.subject).toBe('[CRM] Bạn được giao CASE-000042');
    expect(m.text).toContain('Khiếu nại thẻ');
    expect(m.text).toContain('https://crm.example.com/cases/abc');
    expect(m.text).toContain('Demo CRM');
  });

  it('works without a link or public URL', () => {
    const m = renderEmail({ title: 'x', body: null, link: '/cases/1', tenant_name: 'T' }, undefined);
    expect(m.text).not.toContain('Mở trong CRM');
  });
});
