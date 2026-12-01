import { describe, expect, it } from 'vitest';
import { dialCapacity, isConfigError } from './dialer';
import { mapCtr } from './ctr';

describe('dialCapacity', () => {
  it('places one call per free agent at ratio 1', () => {
    expect(dialCapacity(3, 0, 1)).toBe(3);
    expect(dialCapacity(3, 2, 1)).toBe(1);
  });
  it('never goes negative and respects the batch cap', () => {
    expect(dialCapacity(1, 4, 1)).toBe(0);
    expect(dialCapacity(50, 0, 2, 20)).toBe(20);
  });
  it('over-dials with a higher ratio', () => {
    expect(dialCapacity(2, 1, 1.5)).toBe(2);
  });
});

describe('isConfigError', () => {
  it('pauses on configuration problems, not on per-number failures', () => {
    expect(isConfigError({ name: 'AccessDeniedException' })).toBe(true);
    expect(isConfigError({ name: 'ResourceNotFoundException' })).toBe(true);
    expect(isConfigError({ name: 'DestinationNotAllowedException' })).toBe(false);
    expect(isConfigError({ name: 'LimitExceededException' })).toBe(false);
  });
});

describe('mapCtr omnichannel', () => {
  const base = { ContactId: 'c1', InitiationTimestamp: '2026-12-01T01:00:00Z', InitiationMethod: 'INBOUND' };
  it('maps SMS conversations to the SMS channel', () => {
    const m = mapCtr(
      {
        ...base,
        Channel: 'CHAT',
        SegmentAttributes: { 'connect:Subtype': { ValueString: 'connect:SMS' } },
        CustomerEndpoint: { Address: '+84901234567', Type: 'TELEPHONE_NUMBER' },
      },
      'VN',
    );
    expect(m?.channel).toBe('SMS');
    expect(m?.customerEndpoint).toBe('+84901234567');
  });
  it('lower-cases e-mail endpoints', () => {
    const m = mapCtr({ ...base, Channel: 'EMAIL', CustomerEndpoint: { Address: 'An.Nguyen@Example.com', Type: 'EMAIL_ADDRESS' } }, 'VN');
    expect(m?.channel).toBe('EMAIL');
    expect(m?.customerEndpoint).toBe('an.nguyen@example.com');
  });
});
