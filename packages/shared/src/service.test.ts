import { describe, expect, it } from 'vitest';
import { formatCaseNumber, parseCaseNumber, slaState } from './service';

describe('case numbers', () => {
  it('formats with padding', () => {
    expect(formatCaseNumber(123)).toBe('CASE-000123');
    expect(formatCaseNumber(1234567)).toBe('CASE-1234567');
  });
  it('parses the forms people type', () => {
    expect(parseCaseNumber('CASE-000123')).toBe(123);
    expect(parseCaseNumber('case-42')).toBe(42);
    expect(parseCaseNumber(' 7 ')).toBe(7);
    expect(parseCaseNumber('0')).toBeNull();
    expect(parseCaseNumber('CASE-abc')).toBeNull();
    expect(parseCaseNumber('thẻ tín dụng')).toBeNull();
  });
});

describe('slaState', () => {
  const start = new Date('2026-11-30T08:00:00Z');
  const due = new Date('2026-11-30T12:00:00Z'); // 4h window -> at risk in the last 48 min

  it('none without a target', () => {
    expect(slaState(null, null, start)).toBe('none');
  });
  it('on track, at risk, breached while running', () => {
    expect(slaState(due, null, start, new Date('2026-11-30T09:00:00Z'))).toBe('on_track');
    expect(slaState(due, null, start, new Date('2026-11-30T11:30:00Z'))).toBe('at_risk');
    expect(slaState(due, null, start, new Date('2026-11-30T12:00:01Z'))).toBe('breached');
  });
  it('freezes once done', () => {
    expect(slaState(due, new Date('2026-11-30T11:59:00Z'), start, new Date('2026-12-05T00:00:00Z'))).toBe('met');
    expect(slaState(due, new Date('2026-11-30T12:30:00Z'), start, new Date('2026-11-30T12:31:00Z'))).toBe('breached');
  });
  it('caps the at-risk margin at one hour for long windows', () => {
    const longDue = new Date('2026-12-03T08:00:00Z'); // 72h window
    expect(slaState(longDue, null, start, new Date('2026-12-03T06:30:00Z'))).toBe('on_track');
    expect(slaState(longDue, null, start, new Date('2026-12-03T07:30:00Z'))).toBe('at_risk');
  });
});
