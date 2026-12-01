import { describe, expect, it } from 'vitest';
import { audioContentType, issueTicket, parseRecordingLocation, verifyTicket } from './ticket';

const key = Buffer.alloc(32, 7);
const claims = { t: 'tenant', i: 'interaction', u: 'user', e: 2_000 };

describe('recording tickets', () => {
  it('round-trips before expiry', () => {
    expect(verifyTicket(issueTicket(claims, key), key, 1_000)).toEqual(claims);
  });
  it('rejects expired, forged and malformed tickets', () => {
    const t = issueTicket(claims, key);
    expect(verifyTicket(t, key, 2_000)).toBeNull();
    expect(verifyTicket(t, Buffer.alloc(32, 8), 1_000)).toBeNull();
    const [payload, sig] = t.split('.');
    const tampered = Buffer.from(JSON.stringify({ ...claims, i: 'other' })).toString('base64url');
    expect(verifyTicket(`${tampered}.${sig}`, key, 1_000)).toBeNull();
    expect(verifyTicket(payload, key, 1_000)).toBeNull();
    expect(verifyTicket('a.b.c', key, 1_000)).toBeNull();
  });
});

describe('parseRecordingLocation', () => {
  it('splits the Connect CTR format', () => {
    expect(parseRecordingLocation('my-bucket/connect/inst/CallRecordings/2026/11/30/abc.wav')).toEqual({
      bucket: 'my-bucket',
      key: 'connect/inst/CallRecordings/2026/11/30/abc.wav',
    });
    expect(parseRecordingLocation('s3://my-bucket/a.wav')).toEqual({ bucket: 'my-bucket', key: 'a.wav' });
  });
  it('rejects junk', () => {
    expect(parseRecordingLocation('nobucket')).toBeNull();
    expect(parseRecordingLocation('/key.wav')).toBeNull();
    expect(parseRecordingLocation('Bad_Bucket/key.wav')).toBeNull();
    expect(parseRecordingLocation('bucket/')).toBeNull();
  });
  it('maps audio types', () => {
    expect(audioContentType('x/y.WAV')).toBe('audio/wav');
    expect(audioContentType('x/y.bin', 'binary/octet-stream')).toBe('binary/octet-stream');
  });
});
