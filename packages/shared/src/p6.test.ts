import { describe, expect, it } from 'vitest';
import { foldVietnamese, marketingAllowed, messengerCanReply, searchTerms } from './p6';

describe('marketingAllowed', () => {
  it('DNC and withdrawn consent always block', () => {
    expect(marketingAllowed(true, true, false)).toBe(false);
    expect(marketingAllowed(false, false, false)).toBe(false);
  });
  it('missing consent blocks only when the tenant requires consent', () => {
    expect(marketingAllowed(false, null, false)).toBe(true);
    expect(marketingAllowed(false, null, true)).toBe(false);
    expect(marketingAllowed(false, true, true)).toBe(true);
  });
});

describe('Vietnamese search helpers', () => {
  it('folds accents and đ', () => {
    expect(foldVietnamese('Khóa THẺ tín dụng – Đà Nẵng')).toBe('khoa the tin dung – da nang');
  });
  it('keeps meaningful terms only', () => {
    expect(searchTerms('Chào em, anh muốn khóa thẻ tín dụng gấp!')).toEqual(['chao', 'khoa', 'the', 'tin', 'dung', 'gap']);
    expect(searchTerms('')).toEqual([]);
  });
});

describe('messengerCanReply', () => {
  it('allows standard replies for 24 hours', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    expect(messengerCanReply('2026-12-02T12:30:00Z', now)).toBe(true);
    expect(messengerCanReply('2026-12-02T11:59:00Z', now)).toBe(false);
  });
});
