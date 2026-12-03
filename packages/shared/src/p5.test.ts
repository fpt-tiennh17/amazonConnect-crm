import { describe, expect, it } from 'vitest';
import { computeQaScore, localDateString, rangeDays, zaloCanReply, type QaSection } from './p5';

const form: QaSection[] = [
  {
    id: 's1',
    title: 'A',
    criteria: [
      { id: 'greet', label: 'Chào', kind: 'yes_no', weight: 10, critical: false },
      { id: 'verify', label: 'Xác thực', kind: 'yes_no', weight: 10, critical: true },
      { id: 'quality', label: 'Chất lượng', kind: 'scale', weight: 20, critical: false },
    ],
  },
];

describe('computeQaScore', () => {
  it('weights yes/no and 1-5 scale answers', () => {
    // greet yes (10/10), verify yes (10/10), quality 3 -> 0.5 * 20 = 10 => 30/40
    expect(computeQaScore(form, { greet: { value: 'yes' }, verify: { value: 'yes' }, quality: { value: 3 } })).toEqual({
      score: 75,
      criticalFailed: false,
      unanswered: [],
    });
  });

  it('leaves "not applicable" out and lists unanswered criteria', () => {
    const r = computeQaScore(form, { greet: { value: 'na' }, verify: { value: 'yes' } });
    expect(r.score).toBe(100);
    expect(r.unanswered).toEqual(['quality']);
  });

  it('scores 0 when a critical criterion fails', () => {
    const r = computeQaScore(form, { greet: { value: 'yes' }, verify: { value: 'no' }, quality: { value: 5 } });
    expect(r).toMatchObject({ score: 0, criticalFailed: true });
  });

  it('rejects out-of-range values as unanswered', () => {
    const r = computeQaScore(form, { greet: { value: 'yes' }, verify: { value: 'yes' }, quality: { value: 7 } });
    expect(r.unanswered).toEqual(['quality']);
    expect(computeQaScore(form, {}).score).toBeNull();
  });
});

describe('report helpers', () => {
  it('counts days inclusively and formats local dates', () => {
    expect(rangeDays({ from: '2026-12-01', to: '2026-12-01' })).toBe(1);
    expect(rangeDays({ from: '2026-11-01', to: '2026-11-30' })).toBe(30);
    // 2026-11-30T20:00Z is already 1 December in Hanoi
    expect(localDateString(new Date('2026-11-30T20:00:00Z'), 'Asia/Ho_Chi_Minh')).toBe('2026-12-01');
  });
});

describe('zaloCanReply', () => {
  it('allows replies for 7 days after the last user message', () => {
    const now = new Date('2026-12-08T00:00:00Z');
    expect(zaloCanReply('2026-12-01T00:00:00Z', now)).toBe(true);
    expect(zaloCanReply('2026-11-30T23:59:00Z', now)).toBe(false);
    expect(zaloCanReply(null, now)).toBe(false);
  });
});
