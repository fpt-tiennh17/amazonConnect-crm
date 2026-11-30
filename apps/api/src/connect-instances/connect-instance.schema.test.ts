import { describe, expect, it } from 'vitest';
import { extractBearer } from '../auth/auth.guard';
import { connectInstanceInput } from './connect-instance.schema';

const valid = {
  name: 'Primary',
  region: 'ap-southeast-1',
  instanceArn: 'arn:aws:connect:ap-southeast-1:123456789012:instance/0a1b2c3d-1111-2222-3333-444455556666',
  ccpUrl: 'https://demo.my.connect.aws/ccp-v2',
};

describe('connectInstanceInput', () => {
  it('accepts a minimal valid instance and normalises optional fields to null', () => {
    const parsed = connectInstanceInput.parse({ ...valid, recordingBucket: '' });
    expect(parsed.recordingBucket).toBeNull();
    expect(parsed.ctrStreamArn).toBeNull();
  });

  it('rejects a CCP URL outside Amazon Connect domains', () => {
    expect(connectInstanceInput.safeParse({ ...valid, ccpUrl: 'https://evil.example.com/ccp-v2' }).success).toBe(false);
    expect(connectInstanceInput.safeParse({ ...valid, ccpUrl: 'http://demo.my.connect.aws/ccp-v2' }).success).toBe(false);
  });

  it('rejects a malformed instance ARN', () => {
    expect(connectInstanceInput.safeParse({ ...valid, instanceArn: 'arn:aws:s3:::bucket' }).success).toBe(false);
  });

  it('validates Kinesis stream ARNs', () => {
    const ok = 'arn:aws:kinesis:ap-southeast-1:123456789012:stream/connect-ctr';
    expect(connectInstanceInput.safeParse({ ...valid, ctrStreamArn: ok }).success).toBe(true);
    expect(connectInstanceInput.safeParse({ ...valid, ctrStreamArn: 'connect-ctr' }).success).toBe(false);
  });
});

describe('extractBearer', () => {
  it('parses a bearer header case-insensitively', () => {
    expect(extractBearer('Bearer abc')).toBe('abc');
    expect(extractBearer('bearer abc')).toBe('abc');
  });

  it('rejects other schemes and empty values', () => {
    expect(extractBearer('Basic abc')).toBeNull();
    expect(extractBearer('Bearer')).toBeNull();
    expect(extractBearer(undefined)).toBeNull();
  });
});
