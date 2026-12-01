import { describe, expect, it } from 'vitest';
import { campaignInput } from './campaign.schema';

const base = {
  name: 'Bán thẻ',
  purpose: 'advertising',
  mode: 'preview',
  windowStart: '08:00',
  windowEnd: '17:00',
  callDays: [5, 1, 1, 2],
  maxAttempts: 3,
  retryDelayMinutes: 120,
  retryDispositionCodes: ['NO_ANSWER'],
  dialRatio: 1,
};

describe('campaignInput', () => {
  it('accepts an advertising campaign inside 08:00-17:00 and normalises days', () => {
    const r = campaignInput.safeParse(base);
    expect(r.success).toBe(true);
    expect(r.data?.callDays).toEqual([1, 2, 5]);
  });

  it('rejects advertising calls after 17:00 or before 08:00 (Decree 91/2020)', () => {
    expect(campaignInput.safeParse({ ...base, windowEnd: '18:00' }).success).toBe(false);
    expect(campaignInput.safeParse({ ...base, windowStart: '07:00' }).success).toBe(false);
  });

  it('lets service campaigns choose their own window', () => {
    expect(campaignInput.safeParse({ ...base, purpose: 'service', windowEnd: '20:00' }).success).toBe(true);
  });

  it('rejects an empty or inverted window and bad Connect ids', () => {
    expect(campaignInput.safeParse({ ...base, windowStart: '12:00', windowEnd: '09:00' }).success).toBe(false);
    expect(campaignInput.safeParse({ ...base, contactFlowId: 'not-a-uuid' }).success).toBe(false);
    expect(campaignInput.safeParse({ ...base, sourcePhone: '0901234567' }).success).toBe(false);
  });
});
