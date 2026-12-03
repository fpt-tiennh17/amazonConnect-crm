import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Playback ticket: lets an <audio> element (which cannot send the bearer token)
 * stream one recording for a short time. Bound to tenant, interaction and user,
 * signed with HMAC-SHA256.
 */
export interface TicketClaims {
  /** tenant id */
  t: string;
  /** interaction id */
  i: string;
  /** user id (for logs) */
  u: string;
  /** expiry, epoch seconds */
  e: number;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

function sign(payload: string, key: Buffer): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

export function issueTicket(claims: TicketClaims, key: Buffer): string {
  const payload = b64(JSON.stringify(claims));
  return `${payload}.${sign(payload, key)}`;
}

/** Returns the claims, or null if the ticket is malformed, forged or expired. */
export function verifyTicket(ticket: string, key: Buffer, nowSec = Math.floor(Date.now() / 1000)): TicketClaims | null {
  const parts = ticket.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = Buffer.from(sign(parts[0], key));
  const given = Buffer.from(parts[1]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const c = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as TicketClaims;
    if (typeof c.t !== 'string' || typeof c.i !== 'string' || typeof c.e !== 'number') return null;
    return c.e > nowSec ? c : null;
  } catch {
    return null;
  }
}

/** Amazon Connect stores "bucket/key/with/slashes.wav" in the CTR. */
export function parseRecordingLocation(location: string): { bucket: string; key: string } | null {
  const s = location.replace(/^s3:\/\//, '');
  const slash = s.indexOf('/');
  if (slash <= 0 || slash === s.length - 1) return null;
  const bucket = s.slice(0, slash);
  const key = s.slice(slash + 1);
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) return null;
  return { bucket, key };
}

const AUDIO_TYPES: Record<string, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
};

export function audioContentType(key: string, fallback?: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  return AUDIO_TYPES[ext] ?? fallback ?? 'application/octet-stream';
}
