import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildSearchText, excerpt } from '../kb/kb.service';
import { renderTemplate, znsPhone } from '../zalo/zns.service';
import { parseMessengerWebhook, verifyHubSignature } from './messenger.service';

describe('Messenger webhook', () => {
  const body = '{"object":"page","entry":[]}';
  it('checks X-Hub-Signature-256 with the app secret', () => {
    const sig = `sha256=${createHmac('sha256', 'app-secret').update(body).digest('hex')}`;
    expect(verifyHubSignature(sig, body, 'app-secret')).toBe(true);
    expect(verifyHubSignature(sig, body, 'other')).toBe(false);
    expect(verifyHubSignature(sig, `${body} `, 'app-secret')).toBe(false);
    expect(verifyHubSignature(undefined, body, 'app-secret')).toBe(false);
    expect(verifyHubSignature('sha1=abc', body, 'app-secret')).toBe(false);
  });

  it('reads messages and page echoes, ignores other events', () => {
    const evs = parseMessengerWebhook({
      object: 'page',
      entry: [
        {
          id: '111',
          messaging: [
            { sender: { id: 'PSID1' }, recipient: { id: '111' }, timestamp: 1764763200000, message: { mid: 'm1', text: 'Xin chào' } },
            { sender: { id: '111' }, recipient: { id: 'PSID1' }, timestamp: 1764763260000, message: { mid: 'm2', text: 'Chào bạn', is_echo: true } },
            { sender: { id: 'PSID1' }, recipient: { id: '111' }, timestamp: 1764763300000 },
            {
              sender: { id: 'PSID1' },
              recipient: { id: '111' },
              message: { mid: 'm3', attachments: [{ type: 'image', payload: { url: 'https://x/y.jpg' } }] },
            },
          ],
        },
      ],
    });
    expect(evs.map((e) => [e.kind, e.psid, e.pageId, e.mid])).toEqual([
      ['message', 'PSID1', '111', 'm1'],
      ['echo', 'PSID1', '111', 'm2'],
      ['message', 'PSID1', '111', 'm3'],
    ]);
    expect(evs[2].attachments[0]).toMatchObject({ type: 'image', url: 'https://x/y.jpg' });
    expect(parseMessengerWebhook({ object: 'instagram', entry: [] })).toEqual([]);
  });
});

describe('Knowledge base search text', () => {
  it('folds accents and weights title and tags', () => {
    const t = buildSearchText({ title: 'Khóa thẻ', body: 'Hướng dẫn', tags: ['mất thẻ'], category: 'Thẻ' });
    expect(t).toContain('khoa the');
    expect(t.match(/mat the/g)?.length).toBe(3);
    expect(t).toContain('huong dan');
  });
  it('shows the passage around the first match', () => {
    const body = `${'Mở đầu. '.repeat(30)}Để **khóa thẻ** khẩn cấp, gọi tổng đài.`;
    const e = excerpt(body, ['khoa']);
    expect(e.startsWith('…')).toBe(true);
    expect(e).toContain('khóa thẻ');
    expect(e).not.toContain('**');
  });
});

describe('ZNS helpers', () => {
  it('formats the phone and renders the preview', () => {
    expect(znsPhone('+84901234567')).toBe('84901234567');
    expect(renderTemplate('Chào {{customer_name}}, mã {{ code }}', { customer_name: 'An', code: '123' }, 'x')).toBe('Chào An, mã 123');
    expect(renderTemplate(null, { a: '1' }, 'OTP')).toBe('[ZNS] OTP: a=1');
  });
});
