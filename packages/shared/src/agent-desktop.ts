/** P1 Agent Desktop contracts shared by api, worker and web. */
import type { CampaignCallContext } from './outbound';

/** SMS is an Amazon Connect chat with subtype connect:SMS, or a message sent from the CRM. */
/** ZALO conversations come from the Zalo OA webhook, never from the CCP. */
export const CHANNELS = ['VOICE', 'CHAT', 'SMS', 'TASK', 'EMAIL', 'ZALO'] as const;
export type Channel = (typeof CHANNELS)[number];

export const DIRECTIONS = ['INBOUND', 'OUTBOUND', 'TRANSFER', 'CALLBACK', 'API', 'OTHER'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const INTERACTION_STATES = ['incoming', 'connected', 'ended', 'missed'] as const;
export type InteractionState = (typeof INTERACTION_STATES)[number];

/** Events the embedded CCP reports for the agent's own contacts. */
export const CONTACT_EVENTS = ['incoming', 'connected', 'ended'] as const;
export type ContactEvent = (typeof CONTACT_EVENTS)[number];

/**
 * Contact attribute a Contact Flow can set (e.g. after IVR authentication) to pop
 * an exact customer instead of matching on the caller's number.
 */
export const CUSTOMER_ID_ATTRIBUTE = 'crmCustomerId';

export interface SoftphoneConfig {
  instance: {
    id: string;
    name: string;
    region: string;
    ccpUrl: string;
    ssoLoginUrl: string | null;
  } | null;
  simulatorEnabled: boolean;
  defaultCountry: string;
}

export interface CustomerPhoneDto {
  phone: string;
  label: string | null;
  isPrimary: boolean;
}

export interface CustomerSummary {
  id: string;
  kind: 'individual' | 'business';
  fullName: string;
  email: string | null;
  segment: string | null;
  externalRef: string | null;
  primaryPhone: string | null;
}

export interface CustomerDto extends CustomerSummary {
  notes: string | null;
  attributes: Record<string, unknown>;
  phones: CustomerPhoneDto[];
  stats: {
    interactions: number;
    lastInteractionAt: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

export interface CustomerInput {
  kind: 'individual' | 'business';
  fullName: string;
  email?: string | null;
  segment?: string | null;
  externalRef?: string | null;
  notes?: string | null;
  phones: { phone: string; label?: string | null }[];
}

export interface PhoneLookupResponse {
  phone: string | null;
  matches: CustomerSummary[];
}

export interface DispositionDto {
  id: string;
  parentId: string | null;
  code: string;
  label: string;
  requiresNote: boolean;
  active: boolean;
  sortOrder: number;
}

export type DispositionInput = Omit<DispositionDto, 'id'>;

export interface InteractionDto {
  id: string;
  contactId: string;
  channel: Channel;
  direction: Direction;
  state: InteractionState;
  customerId: string | null;
  customerName: string | null;
  customerEndpoint: string | null;
  queueName: string | null;
  agentUserId: string | null;
  agentName: string | null;
  startedAt: string;
  connectedAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  disposition: { id: string; code: string; label: string } | null;
  dispositionNote: string | null;
  disposedAt: string | null;
  hasRecording: boolean;
  simulated: boolean;
  /** SMS text or Task description. */
  summary: string | null;
  campaignId: string | null;
}

export interface ContactEventInput {
  event: ContactEvent;
  contactId: string;
  initialContactId?: string | null;
  channel?: Channel;
  direction?: Direction;
  customerEndpoint?: string | null;
  queueName?: string | null;
  attributes?: Record<string, string>;
  connectInstanceId?: string | null;
  occurredAt?: string;
  simulated?: boolean;
  /** Preview dialling: the campaign attempt this call belongs to (CCP calls carry no attributes). */
  campaignAttemptId?: string | null;
}

export interface ContactEventResponse {
  interaction: InteractionDto;
  /** Candidates for screen pop (only on "incoming"). */
  matches: CustomerSummary[];
  /** Set when the contact belongs to an outbound campaign. */
  campaign?: CampaignCallContext | null;
  /** Set when the contact is a Task created for a case. */
  caseId?: string | null;
}

export interface DispositionSubmit {
  dispositionId: string;
  note?: string | null;
}
