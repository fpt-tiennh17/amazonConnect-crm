import { describe, expect, it } from 'vitest';
import {
  advertisingWindowIssues,
  classifyContact,
  inCallingWindow,
  localClock,
  nextContactState,
  smsSegments,
} from './outbound';

const TZ = 'Asia/Ho_Chi_Minh'; // UTC+7, no DST

describe('calling window', () => {
  const w = { windowStart: '08:00', windowEnd: '17:00', callDays: [1, 2, 3, 4, 5] };
  it('uses the tenant time zone', () => {
    // Tue 2026-12-01 01:00Z = 08:00 in Hanoi
    expect(localClock(new Date('2026-12-01T01:00:00Z'), TZ)).toEqual({ minutes: 480, weekday: 2 });
    expect(inCallingWindow(w, new Date('2026-12-01T01:00:00Z'), TZ)).toBe(true);
    expect(inCallingWindow(w, new Date('2026-12-01T00:59:00Z'), TZ)).toBe(false);
  });
  it('excludes the end minute and other days', () => {
    expect(inCallingWindow(w, new Date('2026-12-01T09:59:00Z'), TZ)).toBe(true); // 16:59
    expect(inCallingWindow(w, new Date('2026-12-01T10:00:00Z'), TZ)).toBe(false); // 17:00
    expect(inCallingWindow(w, new Date('2026-12-06T03:00:00Z'), TZ)).toBe(false); // Sunday
  });
  it('rejects advertising windows outside 08:00-17:00', () => {
    expect(advertisingWindowIssues(w)).toEqual([]);
    expect(advertisingWindowIssues({ ...w, windowEnd: '18:00' })).toHaveLength(1);
    expect(advertisingWindowIssues({ ...w, windowStart: '07:30' })).toHaveLength(1);
  });
});

describe('nextContactState', () => {
  const policy = { maxAttempts: 3, retryDelayMinutes: 60, retryDispositionCodes: ['NO_ANSWER', 'FOLLOW_UP'] };
  const now = new Date('2026-12-01T03:00:00Z');
  it('finishes on a final disposition', () => {
    expect(nextContactState(policy, 1, { result: 'connected', dispositionCode: 'RESOLVED' }, now).status).toBe('done');
  });
  it('moves to DNC when the customer asks', () => {
    expect(nextContactState(policy, 1, { result: 'connected', dispositionCode: 'DO_NOT_CALL' }, now).status).toBe('dnc');
  });
  it('retries no-answer after the delay', () => {
    const s = nextContactState(policy, 1, { result: 'no_answer' }, now);
    expect(s).toEqual({ status: 'pending', nextAttemptAt: new Date('2026-12-01T04:00:00Z') });
  });
  it('honours a requested callback time', () => {
    const at = new Date('2026-12-02T02:00:00Z');
    const s = nextContactState(policy, 1, { result: 'connected', dispositionCode: 'FOLLOW_UP', callbackAt: at }, now);
    expect(s).toEqual({ status: 'pending', nextAttemptAt: at });
  });
  it('stops after max attempts', () => {
    expect(nextContactState(policy, 3, { result: 'busy' }, now).status).toBe('exhausted');
  });
});

describe('classifyContact', () => {
  it('maps Connect facts to results', () => {
    expect(classifyContact({ disconnected: false, agentConnected: false, enqueued: true })).toBeNull();
    expect(classifyContact({ disconnected: false, agentConnected: true, enqueued: true })).toBe('connected');
    expect(classifyContact({ disconnected: true, agentConnected: false, enqueued: true })).toBe('abandoned');
    expect(classifyContact({ disconnected: true, agentConnected: false, enqueued: false })).toBe('no_answer');
    expect(
      classifyContact({ disconnected: true, agentConnected: false, enqueued: false, disconnectReason: 'OUTBOUND_DESTINATION_ENDPOINT_ERROR' }),
    ).toBe('failed');
  });
});

describe('smsSegments', () => {
  it('counts GSM and Vietnamese (UCS-2) segments', () => {
    expect(smsSegments('Hello')).toEqual({ encoding: 'GSM', segments: 1 });
    expect(smsSegments('a'.repeat(161))).toEqual({ encoding: 'GSM', segments: 2 });
    expect(smsSegments('Xin chào quý khách')).toEqual({ encoding: 'UCS2', segments: 1 });
    expect(smsSegments('ă'.repeat(71))).toEqual({ encoding: 'UCS2', segments: 2 });
  });
});
