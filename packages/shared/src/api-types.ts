import type { Permission, Role } from './roles';

export interface MeResponse {
  user: {
    id: string;
    email: string | null;
    displayName: string | null;
  };
  tenant: {
    id: string;
    slug: string;
    name: string;
    defaultCountry: string;
    /** IANA time zone used for "today", SLA business hours and reports. */
    timezone: string;
  };
  tenants: string[];
  roles: Role[];
  permissions: Permission[];
}

export interface ConnectInstanceDto {
  id: string;
  name: string;
  region: string;
  instanceArn: string;
  ccpUrl: string;
  ctrStreamArn: string | null;
  agentEventStreamArn: string | null;
  recordingBucket: string | null;
  ssoLoginUrl: string | null;
  /** Contact flow for Tasks created from the CRM (StartTaskContact). */
  taskFlowId: string | null;
  /** AWS End User Messaging origination identity (phone number, sender ID or ARN). */
  smsOriginationIdentity: string | null;
  smsConfigurationSet: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ConnectInstanceInput = Omit<ConnectInstanceDto, 'id' | 'createdAt' | 'updatedAt'>;

export interface AuditLogDto {
  id: string;
  occurredAt: string;
  actorUserId: string | null;
  actorLabel: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  statusCode: number | null;
  ip: string | null;
  metadata: Record<string, unknown>;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
