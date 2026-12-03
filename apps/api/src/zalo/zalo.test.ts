import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecretBox } from '../common/secret-box';
import { analysisPrefixes, parseContactLens } from '../qa/contact-lens.service';
import { qaFormInput } from '../qa/qa.schema';
import { pkceChallenge, verifyZaloSignature, zaloSignature } from './zalo-api';
import { parseZaloEvent } from './zalo-events';

describe('Zalo webhook signature', () => {
  const body = '{"app_id":"123","event_name":"user_send_text","timestamp":"1764547200000"}';
  it('is sha256(appId + body + timestamp + OA secret key)', () => {
    const want = createHash('sha256').update(`123${body}1764547200000secret`).digest('hex');
    expect(zaloSignature('123', body, '1764547200000', 'secret')).toBe(want);
    expect(verifyZaloSignature(`mac=${want}`, '123', body, '1764547200000', 'secret')).toBe(true);
  });
  it('rejects a wrong key, a changed body or a missing header', () => {
    const mac = `mac=${zaloSignature('123', body, '1764547200000', 'secret')}`;
    expect(verifyZaloSignature(mac, '123', body, '1764547200000', 'other')).toBe(false);
    expect(verifyZaloSignature(mac, '123', body.replace('text', 'image'), '1764547200000', 'secret')).toBe(false);
    expect(verifyZaloSignature(undefined, '123', body, '1764547200000', 'secret')).toBe(false);
  });
});

describe('PKCE', () => {
  it('uses the RFC 7636 S256 challenge', () => {
    // RFC 7636 appendix B example
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('parseZaloEvent', () => {
  it('reads text and attachment messages from users', () => {
    const t = parseZaloEvent({
      event_name: 'user_send_text',
      timestamp: '1764547200000',
      sender: { id: '8001' },
      recipient: { id: '4001' },
      message: { msg_id: 'm1', text: 'Xin chào' },
    });
    expect(t).toMatchObject({ kind: 'message', userId: '8001', oaId: '4001', text: 'Xin chào', msgId: 'm1' });
    expect(t.kind === 'message' && t.at.toISOString()).toBe('2025-12-01T00:00:00.000Z');
    const img = parseZaloEvent({
      event_name: 'user_send_image',
      sender: { id: '8001' },
      message: { msg_id: 'm2', attachments: [{ type: 'image', payload: { url: 'https://x/y.jpg', thumbnail: 'https://x/t.jpg' } }] },
    });
    expect(img).toMatchObject({ kind: 'message', attachments: [{ type: 'image', url: 'https://x/y.jpg', thumbnail: 'https://x/t.jpg' }] });
  });

  it('reads OA echoes, follows and ignores the rest', () => {
    expect(parseZaloEvent({ event_name: 'oa_send_text', sender: { id: '4001' }, recipient: { id: '8001' }, message: { text: 'hi', msg_id: 'm3' } })).toMatchObject({
      kind: 'echo',
      userId: '8001',
    });
    expect(parseZaloEvent({ event_name: 'follow', follower: { id: '8001' }, oa_id: '4001' })).toMatchObject({ kind: 'follow', userId: '8001' });
    expect(parseZaloEvent({ event_name: 'user_received_message' })).toEqual({ kind: 'ignore', event: 'user_received_message' });
  });
});

describe('SecretBox', () => {
  it('round-trips and detects tampering', () => {
    const box = new SecretBox('x'.repeat(40));
    const sealed = box.seal('app-secret-value');
    expect(sealed).not.toContain('app-secret-value');
    expect(box.open(sealed)).toBe('app-secret-value');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => box.open(parts.join('.'))).toThrow();
    expect(() => new SecretBox('y'.repeat(40)).open(sealed)).toThrow();
  });
});

describe('Contact Lens', () => {
  it('maps participants, sentiment, talk time and transcript', () => {
    const a = parseContactLens(
      {
        Participants: [
          { ParticipantId: 'AGENT', ParticipantRole: 'AGENT' },
          { ParticipantId: 'CUSTOMER', ParticipantRole: 'CUSTOMER' },
        ],
        Transcript: [
          { ParticipantId: 'AGENT', Content: 'Xin chào', BeginOffsetMillis: 0, EndOffsetMillis: 900, Sentiment: 'NEUTRAL' },
          { ParticipantId: 'CUSTOMER', Content: 'Thẻ tôi bị khóa', BeginOffsetMillis: 1200, EndOffsetMillis: 3000, Sentiment: 'NEGATIVE' },
        ],
        ConversationCharacteristics: {
          Sentiment: { OverallSentiment: { AGENT: 2.1, CUSTOMER: -1.4 } },
          TalkTime: { TotalTimeMillis: 2700, DetailsByParticipant: { AGENT: { TotalTimeMillis: 900 }, CUSTOMER: { TotalTimeMillis: 1800 } } },
          NonTalkTime: { TotalTimeMillis: 300 },
          Interruptions: { TotalCount: 1 },
        },
        Categories: { MatchedCategories: ['Khiếu nại'] },
      },
      true,
    );
    expect(a.overallSentiment).toEqual({ agent: 2.1, customer: -1.4 });
    expect(a.talkTime).toEqual({ agentMs: 900, customerMs: 1800, totalMs: 2700 });
    expect(a.transcript[1]).toEqual({ participant: 'CUSTOMER', content: 'Thẻ tôi bị khóa', beginMs: 1200, endMs: 3000, sentiment: 'NEGATIVE' });
    expect(a.categories).toEqual(['Khiếu nại']);
    expect(a.redacted).toBe(true);
  });

  it('looks next to the recordings, redacted first, on the call date and the day after', () => {
    const p = analysisPrefixes('abc', new Date('2026-12-01T23:50:00Z'), 'connect/demo/CallRecordings/2026/12/01/abc.wav');
    expect(p[0]).toEqual({ prefix: 'Analysis/Voice/Redacted/2026/12/01/abc_analysis_redacted_', redacted: true });
    expect(p.map((x) => x.prefix)).toContain('connect/demo/Analysis/Voice/2026/12/02/abc_analysis_');
  });
});

describe('qaFormInput', () => {
  const form = {
    name: 'Phiếu',
    sections: [{ id: 's1', title: 'A', criteria: [{ id: 'c1', label: 'x', kind: 'scale', weight: 10, critical: true }] }],
  };
  it('drops "critical" on scale criteria and rejects duplicate ids', () => {
    const r = qaFormInput.safeParse(form);
    expect(r.success).toBe(true);
    expect(r.data?.sections[0].criteria[0].critical).toBe(false);
    const dup = { ...form, sections: [form.sections[0], { ...form.sections[0], id: 's2' }] };
    expect(qaFormInput.safeParse(dup).success).toBe(false);
  });
});
