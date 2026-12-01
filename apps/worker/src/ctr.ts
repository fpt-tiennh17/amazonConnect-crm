import { normalizePhone, type Channel, type Direction, type InteractionState } from '@crm/shared';

/**
 * Subset of an Amazon Connect Contact Trace Record (CTR) as delivered to Kinesis.
 * https://docs.aws.amazon.com/connect/latest/adminguide/ctr-data-model.html
 */
export interface CtrRecord {
  ContactId: string;
  InitialContactId?: string | null;
  PreviousContactId?: string | null;
  Channel?: string | null;
  InitiationMethod?: string | null;
  InitiationTimestamp?: string | null;
  DisconnectTimestamp?: string | null;
  CustomerEndpoint?: { Address?: string | null; Type?: string | null } | null;
  Queue?: { Name?: string | null } | null;
  Agent?: {
    Username?: string | null;
    ConnectedToAgentTimestamp?: string | null;
    AgentInteractionDuration?: number | null;
  } | null;
  Recording?: { Location?: string | null } | null;
  Recordings?: { Location?: string | null }[] | null;
  Attributes?: Record<string, string> | null;
  /** connect:Subtype = connect:SMS for SMS conversations (chat channel). */
  SegmentAttributes?: Record<string, { ValueString?: string | null } | null> | null;
  InstanceARN?: string | null;
}

export interface MappedInteraction {
  contactId: string;
  initialContactId: string | null;
  previousContactId: string | null;
  channel: Channel;
  direction: Direction;
  customerEndpoint: string | null;
  queueName: string | null;
  agentLogin: string | null;
  state: InteractionState;
  startedAt: Date;
  connectedAt: Date | null;
  endedAt: Date | null;
  durationSec: number | null;
  recordingLocation: string | null;
  attributes: Record<string, string>;
}

const CHANNEL_MAP: Record<string, Channel> = { VOICE: 'VOICE', CHAT: 'CHAT', TASK: 'TASK', EMAIL: 'EMAIL' };

const DIRECTION_MAP: Record<string, Direction> = {
  INBOUND: 'INBOUND',
  OUTBOUND: 'OUTBOUND',
  EXTERNAL_OUTBOUND: 'OUTBOUND',
  CAMPAIGN: 'OUTBOUND',
  TRANSFER: 'TRANSFER',
  QUEUE_TRANSFER: 'TRANSFER',
  CALLBACK: 'CALLBACK',
  API: 'API',
};

function date(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const MAX_ATTRIBUTES = 50;

/** Returns null for records this CRM does not store (unknown channel, missing ids). */
export function mapCtr(ctr: CtrRecord, defaultCountry: string): MappedInteraction | null {
  if (!ctr?.ContactId) return null;
  let channel = CHANNEL_MAP[String(ctr.Channel ?? '').toUpperCase()];
  if (!channel) return null;
  if (channel === 'CHAT' && ctr.SegmentAttributes?.['connect:Subtype']?.ValueString === 'connect:SMS') channel = 'SMS';

  const startedAt = date(ctr.InitiationTimestamp);
  if (!startedAt) return null;
  const connectedAt = date(ctr.Agent?.ConnectedToAgentTimestamp);
  const endedAt = date(ctr.DisconnectTimestamp);

  let durationSec: number | null = null;
  if (typeof ctr.Agent?.AgentInteractionDuration === 'number') {
    durationSec = Math.max(0, Math.round(ctr.Agent.AgentInteractionDuration));
  } else if (connectedAt && endedAt) {
    durationSec = Math.max(0, Math.round((endedAt.getTime() - connectedAt.getTime()) / 1000));
  }

  const rawEndpoint = ctr.CustomerEndpoint?.Address ?? null;
  const customerEndpoint =
    ctr.CustomerEndpoint?.Type === 'TELEPHONE_NUMBER'
      ? (normalizePhone(rawEndpoint, defaultCountry) ?? rawEndpoint)
      : ctr.CustomerEndpoint?.Type === 'EMAIL_ADDRESS'
        ? (rawEndpoint?.toLowerCase() ?? null)
        : rawEndpoint;

  const recordingLocation = ctr.Recording?.Location ?? ctr.Recordings?.find((r) => r?.Location)?.Location ?? null;

  const attributes: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctr.Attributes ?? {}).slice(0, MAX_ATTRIBUTES)) {
    if (typeof v === 'string') attributes[k.slice(0, 128)] = v.slice(0, 1024);
  }

  return {
    contactId: ctr.ContactId,
    initialContactId: ctr.InitialContactId ?? null,
    previousContactId: ctr.PreviousContactId ?? null,
    channel,
    direction: DIRECTION_MAP[String(ctr.InitiationMethod ?? '').toUpperCase()] ?? 'OTHER',
    customerEndpoint,
    queueName: ctr.Queue?.Name ?? null,
    agentLogin: ctr.Agent?.Username ?? null,
    // A CTR is emitted when the contact is over: answered by an agent or not.
    state: connectedAt ? 'ended' : 'missed',
    startedAt,
    connectedAt,
    endedAt,
    durationSec,
    recordingLocation,
    attributes,
  };
}

/** arn:aws:kinesis:<region>:<account>:stream/<name> -> region */
export function regionFromStreamArn(arn: string): string | null {
  const m = /^arn:aws[a-z-]*:kinesis:([a-z0-9-]+):\d{12}:stream\/.+$/.exec(arn);
  return m ? m[1] : null;
}
