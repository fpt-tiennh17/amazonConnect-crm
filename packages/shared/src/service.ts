/** P2 contracts: case management, recordings, real-time dashboard. */

export const CASE_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type CasePriority = (typeof CASE_PRIORITIES)[number];

export const CASE_STATUSES = ['new', 'open', 'pending', 'resolved', 'closed'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

/** Statuses in which the case still needs work (and its SLA is running). */
export const OPEN_CASE_STATUSES: readonly CaseStatus[] = ['new', 'open', 'pending'];

export const CASE_SOURCES = ['manual', 'phone', 'chat', 'email'] as const;
export type CaseSource = (typeof CASE_SOURCES)[number];

/** Suggested categories; tenants may type their own. */
export const DEFAULT_CASE_CATEGORIES = [
  'Khiếu nại',
  'Yêu cầu dịch vụ',
  'Tra soát giao dịch',
  'Thẻ / Tài khoản',
  'Đơn hàng / Giao hàng',
  'Đổi trả / Bảo hành',
  'Hỗ trợ kỹ thuật',
  'Khác',
] as const;

export interface SlaPolicy {
  priority: CasePriority;
  firstResponseMinutes: number;
  resolutionMinutes: number;
}

/** Default targets, counted in calendar or business minutes per the tenant's SLA settings. */
export const DEFAULT_SLA_POLICIES: readonly SlaPolicy[] = [
  { priority: 'urgent', firstResponseMinutes: 30, resolutionMinutes: 4 * 60 },
  { priority: 'high', firstResponseMinutes: 60, resolutionMinutes: 8 * 60 },
  { priority: 'normal', firstResponseMinutes: 4 * 60, resolutionMinutes: 24 * 60 },
  { priority: 'low', firstResponseMinutes: 8 * 60, resolutionMinutes: 72 * 60 },
];

export const CASE_NUMBER_PREFIX = 'CASE-';

export function formatCaseNumber(n: number): string {
  return `${CASE_NUMBER_PREFIX}${String(n).padStart(6, '0')}`;
}

/** Accepts "CASE-000123", "case-123" or "123". */
export function parseCaseNumber(raw: string): number | null {
  const m = /^(?:case-)?0*(\d{1,15})$/i.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export type SlaState = 'met' | 'breached' | 'at_risk' | 'on_track' | 'paused' | 'none';

/**
 * SLA state of one target. "at_risk" = less than 20% of the window (at most 1h) left.
 * A target that was met (doneAt <= dueAt) or missed stays that way after completion.
 */
export function slaState(
  dueAt: string | Date | null,
  doneAt: string | Date | null,
  startedAt: string | Date,
  now: Date = new Date(),
  pausedAt: string | Date | null = null,
): SlaState {
  if (!dueAt) return 'none';
  const due = new Date(dueAt).getTime();
  if (doneAt) return new Date(doneAt).getTime() <= due ? 'met' : 'breached';
  if (pausedAt) return 'paused';
  const t = now.getTime();
  if (t > due) return 'breached';
  const window = due - new Date(startedAt).getTime();
  const margin = Math.min(window * 0.2, 60 * 60_000);
  return due - t <= margin ? 'at_risk' : 'on_track';
}

export interface UserRef {
  id: string;
  name: string;
}

export interface CaseSummaryDto {
  id: string;
  number: number;
  subject: string;
  category: string | null;
  priority: CasePriority;
  status: CaseStatus;
  source: CaseSource;
  customer: { id: string; name: string } | null;
  assignee: UserRef | null;
  firstResponseDueAt: string | null;
  firstRespondedAt: string | null;
  resolutionDueAt: string | null;
  resolvedAt: string | null;
  /** Set while the resolution clock is stopped (case pending on the customer). */
  slaPausedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CaseActivityDto {
  id: string;
  kind: 'created' | 'comment' | 'status' | 'priority' | 'assignee' | 'link_interaction' | 'update';
  body: string | null;
  data: Record<string, unknown>;
  actor: UserRef | null;
  createdAt: string;
}

export interface CaseDto extends CaseSummaryDto {
  description: string | null;
  createdBy: UserRef | null;
  closedAt: string | null;
  interactionIds: string[];
  activities: CaseActivityDto[];
  /** What the current user may do with this case. */
  can: { edit: boolean; reassign: boolean; reopen: boolean };
}

export interface CaseCreateInput {
  subject: string;
  description?: string | null;
  customerId?: string | null;
  category?: string | null;
  priority: CasePriority;
  source?: CaseSource;
  assigneeUserId?: string | null;
  interactionId?: string | null;
}

export interface CaseUpdateInput {
  subject?: string;
  description?: string | null;
  customerId?: string | null;
  category?: string | null;
  priority?: CasePriority;
  status?: CaseStatus;
  assigneeUserId?: string | null;
  /** Optional comment recorded with a status change (e.g. resolution note). */
  comment?: string | null;
}

export interface CaseListQuery {
  status?: CaseStatus[];
  priority?: CasePriority;
  assignee?: 'me' | 'unassigned' | string;
  customerId?: string;
  overdue?: boolean;
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface RecordingTicket {
  /** Same-origin URL usable directly as <audio src>. Valid for a few minutes. */
  url: string;
  expiresAt: string;
}

// ---------------------------------------------------------------------------
// Real-time dashboard
// ---------------------------------------------------------------------------

/** Presence older than this is shown as offline. */
export const PRESENCE_TTL_SEC = 120;
export const PRESENCE_HEARTBEAT_SEC = 45;

export interface PresenceInput {
  state: string;
}

export interface AgentBoardRow {
  userId: string;
  name: string;
  /** CCP state ("Available", "Offline", "AfterCallWork"...) or "Offline" if stale. */
  state: string;
  stateSince: string | null;
  online: boolean;
  activeContact: {
    interactionId: string;
    state: 'incoming' | 'connected';
    direction: string;
    customerName: string | null;
    startedAt: string;
  } | null;
  handledToday: number;
  avgHandleSecToday: number | null;
}

export interface QueueBoardRow {
  instanceName: string;
  queueId: string;
  queueName: string;
  agentsOnline: number;
  agentsAvailable: number;
  agentsOnContact: number;
  agentsAfterContactWork: number;
  contactsInQueue: number;
  oldestContactAgeSec: number | null;
  collectedAt: string;
}

export interface RealtimeDashboard {
  generatedAt: string;
  timezone: string;
  today: {
    total: number;
    inbound: number;
    outbound: number;
    answered: number;
    missed: number;
    activeNow: number;
    avgHandleSec: number | null;
    dispositionRate: number | null;
    byHour: { hour: number; inbound: number; outbound: number; missed: number }[];
    topDispositions: { label: string; count: number }[];
  };
  cases: {
    open: number;
    byStatus: Record<CaseStatus, number>;
    unassigned: number;
    breached: number;
    atRisk: number;
    createdToday: number;
    resolvedToday: number;
  };
  agents: AgentBoardRow[];
  queues: QueueBoardRow[];
  connect: { instanceName: string; collectedAt: string | null; error: string | null }[];
}
