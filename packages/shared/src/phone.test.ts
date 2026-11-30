import { describe, expect, it } from 'vitest';
import { formatPhone, maskPhone, normalizePhone } from './phone';

describe('normalizePhone', () => {
  it('reads Vietnamese national numbers with the default country', () => {
    expect(normalizePhone('0901 234 567')).toBe('+84901234567');
    expect(normalizePhone('090-123-4567')).toBe('+84901234567');
  });

  it('keeps international numbers and tel: URIs', () => {
    expect(normalizePhone('+84901234567')).toBe('+84901234567');
    expect(normalizePhone('tel:+6591234567')).toBe('+6591234567');
  });

  it('uses another default country when the tenant is elsewhere', () => {
    expect(normalizePhone('9123 4567', 'SG')).toBe('+6591234567');
  });

  it('rejects junk', () => {
    expect(normalizePhone('abc')).toBeNull();
    expect(normalizePhone('12')).toBeNull();
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
  });
});

describe('formatPhone / maskPhone', () => {
  it('formats domestic numbers nationally', () => {
    expect(formatPhone('+84901234567')).toBe('0901 234 567');
    expect(formatPhone('+6591234567')).toBe('+65 9123 4567');
  });

  it('masks all but the last three digits', () => {
    expect(maskPhone('+84901234567')).toBe('+••••••••567');
  });
});
