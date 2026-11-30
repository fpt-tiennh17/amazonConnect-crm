import { describe, expect, it } from 'vitest';
import { mapCtr, regionFromStreamArn, type CtrRecord } from './ctr';

const answered: CtrRecord = {
  ContactId: '11111111-2222-3333-4444-555555555555',
  InitialContactId: null,
  Channel: 'VOICE',
  InitiationMethod: 'INBOUND',
  InitiationTimestamp: '2026-11-30T03:00:00Z',
  DisconnectTimestamp: '2026-11-30T03:05:10Z',
  CustomerEndpoint: { Address: '+84901234567', Type: 'TELEPHONE_NUMBER' },
  Queue: { Name: 'Retail Support' },
  Agent: {
    Username: 'agent1@bank.vn',
    ConnectedToAgentTimestamp: '2026-11-30T03:00:40Z',
    AgentInteractionDuration: 270,
  },
  Recording: { Location: 'connect-recordings/2026/11/30/abc.wav' },
  Attributes: { crmCustomerId: 'x', intent: 'card_block' },
};

describe('mapCtr', () => {
  it('maps an answered inbound call', () => {
    const m = mapCtr(answered, 'VN')!;
    expect(m).toMatchObject({
      contactId: answered.ContactId,
      channel: 'VOICE',
      direction: 'INBOUND',
      customerEndpoint: '+84901234567',
      queueName: 'Retail Support',
      agentLogin: 'agent1@bank.vn',
      state: 'ended',
      durationSec: 270,
      recordingLocation: 'connect-recordings/2026/11/30/abc.wav',
    });
    expect(m.connectedAt?.toISOString()).toBe('2026-11-30T03:00:40.000Z');
    expect(m.attributes.intent).toBe('card_block');
  });

  it('marks contacts never connected to an agent as missed', () => {
    const m = mapCtr({ ...answered, Agent: null, Recording: null }, 'VN')!;
    expect(m.state).toBe('missed');
    expect(m.durationSec).toBeNull();
    expect(m.recordingLocation).toBeNull();
  });

  it('normalises national-format caller numbers and maps transfer methods', () => {
    const m = mapCtr(
      { ...answered, InitiationMethod: 'QUEUE_TRANSFER', CustomerEndpoint: { Address: '0901234567', Type: 'TELEPHONE_NUMBER' } },
      'VN',
    )!;
    expect(m.customerEndpoint).toBe('+84901234567');
    expect(m.direction).toBe('TRANSFER');
  });

  it('computes duration from timestamps when the agent duration is absent', () => {
    const m = mapCtr({ ...answered, Agent: { ...answered.Agent, AgentInteractionDuration: null } }, 'VN')!;
    expect(m.durationSec).toBe(270);
  });

  it('skips unknown channels and malformed records', () => {
    expect(mapCtr({ ...answered, Channel: 'VIDEO' }, 'VN')).toBeNull();
    expect(mapCtr({ ...answered, InitiationTimestamp: 'nope' }, 'VN')).toBeNull();
    expect(mapCtr({} as CtrRecord, 'VN')).toBeNull();
  });
});

describe('regionFromStreamArn', () => {
  it('extracts the region', () => {
    expect(regionFromStreamArn('arn:aws:kinesis:ap-southeast-1:123456789012:stream/connect-ctr')).toBe('ap-southeast-1');
    expect(regionFromStreamArn('connect-ctr')).toBeNull();
  });
});
