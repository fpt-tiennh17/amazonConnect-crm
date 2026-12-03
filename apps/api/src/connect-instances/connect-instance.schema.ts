import { z } from 'zod';

const ARN_RE = /^arn:aws:connect:[a-z0-9-]+:\d{12}:instance\/[0-9a-f-]{36}$/;
const KINESIS_ARN_RE = /^arn:aws:kinesis:[a-z0-9-]+:\d{12}:stream\/[A-Za-z0-9_.-]{1,128}$/;
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** CCP must be served from an Amazon Connect domain over HTTPS. */
function isConnectCcpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (url.hostname.endsWith('.my.connect.aws') || url.hostname.endsWith('.awsapps.com'))
    );
  } catch {
    return false;
  }
}

const optionalText = (re: RegExp, message: string) =>
  z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
    .transform((v) => v ?? null)
    .refine((v) => v === null || re.test(v), message);

export const connectInstanceInput = z.object({
  name: z.string().trim().min(1).max(120),
  region: z.string().trim().regex(REGION_RE, 'Must be an AWS region, e.g. ap-southeast-1'),
  instanceArn: z.string().trim().regex(ARN_RE, 'Must be an Amazon Connect instance ARN'),
  ccpUrl: z.string().trim().refine(isConnectCcpUrl, 'Must be an https URL on *.my.connect.aws or *.awsapps.com'),
  ctrStreamArn: optionalText(KINESIS_ARN_RE, 'Must be a Kinesis Data Stream ARN'),
  agentEventStreamArn: optionalText(KINESIS_ARN_RE, 'Must be a Kinesis Data Stream ARN'),
  recordingBucket: optionalText(BUCKET_RE, 'Must be an S3 bucket name'),
  /** IdP-initiated SAML URL (Keycloak) that signs the agent into the CCP. */
  ssoLoginUrl: optionalText(/^https:\/\/[^\s]+$/, 'Must be an https URL'),
  taskFlowId: optionalText(/^[0-9a-f-]{36}$/, 'Must be a contact flow id (UUID)'),
  smsOriginationIdentity: optionalText(/^(\+[1-9]\d{6,14}|[A-Za-z0-9]{1,11}|arn:aws:sms-voice:[a-z0-9-]+:\d{12}:[a-z-]+\/[A-Za-z0-9_-]+)$/, 'Must be an E.164 number, a sender ID or an End User Messaging ARN'),
  smsConfigurationSet: optionalText(/^[A-Za-z0-9_-]{1,64}$/, 'Must be a configuration set name'),
});

export type ConnectInstanceInputParsed = z.infer<typeof connectInstanceInput>;
