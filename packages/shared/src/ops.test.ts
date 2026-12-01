import { describe, expect, it } from 'vitest';
import {
  addBusinessMinutes,
  businessMinutesBetween,
  DEFAULT_BUSINESS_HOURS,
  normalizeSlaSettings,
  slaDueAt,
  zonedTime,
  type BusinessHours,
} from './ops';

const TZ = 'Asia/Ho_Chi_Minh'; // UTC+7
const H = DEFAULT_BUSINESS_HOURS; // Mon-Fri 08-12, 13-17:30; Sat 08-12
const at = (s: string) => new Date(s);

describe('zonedTime', () => {
  it('converts local wall time to an instant, with and without DST', () => {
    expect(new Date(zonedTime({ y: 2026, m: 12, d: 1 }, 8 * 60, TZ)).toISOString()).toBe('2026-12-01T01:00:00.000Z');
    // New York: EST (UTC-5) in December, EDT (UTC-4) in July.
    expect(new Date(zonedTime({ y: 2026, m: 12, d: 1 }, 9 * 60, 'America/New_York')).toISOString()).toBe(
      '2026-12-01T14:00:00.000Z',
    );
    expect(new Date(zonedTime({ y: 2026, m: 7, d: 1 }, 9 * 60, 'America/New_York')).toISOString()).toBe(
      '2026-07-01T13:00:00.000Z',
    );
  });
});

describe('addBusinessMinutes', () => {
  it('stays inside the same interval', () => {
    // Tue 2026-12-01 09:00 local + 60 min = 10:00 local
    expect(addBusinessMinutes(at('2026-12-01T02:00:00Z'), 60, H, TZ).toISOString()).toBe('2026-12-01T03:00:00.000Z');
  });

  it('skips the lunch break', () => {
    // 11:30 + 60 min = 30 before lunch, 30 after -> 13:30 local
    expect(addBusinessMinutes(at('2026-12-01T04:30:00Z'), 60, H, TZ).toISOString()).toBe('2026-12-01T06:30:00.000Z');
  });

  it('starts counting at the next opening when created out of hours', () => {
    // Tue 20:00 local + 30 min -> Wed 08:30 local
    expect(addBusinessMinutes(at('2026-12-01T13:00:00Z'), 30, H, TZ).toISOString()).toBe('2026-12-02T01:30:00.000Z');
  });

  it('carries over the weekend and holidays', () => {
    // Sat 2026-12-05 11:00 local + 120 min: 60 on Saturday, Sunday off, 60 on Monday -> Mon 09:00
    expect(addBusinessMinutes(at('2026-12-05T04:00:00Z'), 120, H, TZ).toISOString()).toBe('2026-12-07T02:00:00.000Z');
    const withHoliday: BusinessHours = { ...H, holidays: ['2026-12-07'] };
    // Monday is a holiday -> Tue 09:00
    expect(addBusinessMinutes(at('2026-12-05T04:00:00Z'), 120, withHoliday, TZ).toISOString()).toBe(
      '2026-12-08T02:00:00.000Z',
    );
  });

  it('falls back to calendar time when there is no working time', () => {
    expect(addBusinessMinutes(at('2026-12-01T00:00:00Z'), 90, { week: {}, holidays: [] }, TZ).toISOString()).toBe(
      '2026-12-01T01:30:00.000Z',
    );
  });
});

describe('businessMinutesBetween', () => {
  it('counts only working time and is the inverse of addBusinessMinutes', () => {
    // Tue 11:00 -> Tue 14:00 local: 60 + 60 = 120
    expect(businessMinutesBetween(at('2026-12-01T04:00:00Z'), at('2026-12-01T07:00:00Z'), H, TZ)).toBe(120);
    // Fri 17:00 -> Mon 08:30 local: 30 (Fri) + 240 (Sat) + 30 (Mon)
    expect(businessMinutesBetween(at('2026-12-04T10:00:00Z'), at('2026-12-07T01:30:00Z'), H, TZ)).toBe(300);
    const start = at('2026-12-03T09:17:00Z');
    const due = addBusinessMinutes(start, 1000, H, TZ);
    expect(businessMinutesBetween(start, due, H, TZ)).toBe(1000);
    expect(businessMinutesBetween(due, start, H, TZ)).toBe(0);
  });
});

describe('SLA settings', () => {
  it('normalises stored settings and defaults to calendar time', () => {
    const s = normalizeSlaSettings({});
    expect(s.mode).toBe('calendar');
    expect(slaDueAt(at('2026-12-01T13:00:00Z'), 30, s, TZ).toISOString()).toBe('2026-12-01T13:30:00.000Z');
    const b = normalizeSlaSettings({ mode: 'business' });
    expect(slaDueAt(at('2026-12-01T13:00:00Z'), 30, b, TZ).toISOString()).toBe('2026-12-02T01:30:00.000Z');
  });
});
