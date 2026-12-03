/** P3 contracts: outbound campaigns (self-built dialer), DNC, omnichannel. */

export const CAMPAIGN_PURPOSES = ['advertising', 'service'] as const;
/**
 * advertising: telemarketing, cross-sell. Decree 91/2020/ND-CP applies (08:00-17:00,
 * at most one call per number per 24 hours, no numbers on the DNC list).
 * service: collection, reminders, customer care. Tenant chooses the window.
 */
export type CampaignPurpose = (typeof CAMPAIGN_PURPOSES)[number];

export const DIAL_MODES = ['preview', 'progressive'] as const;
/** preview: the agent sees the contact and presses Call. progressive: the dialer calls when agents are free. */
export type DialMode = (typeof DIAL_MODES)[number];

export const CAMPAIGN_STATUSES = ['draft', 'running', 'paused', 'completed'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_CONTACT_STATUSES = [
  'pending', // waiting for its (next) attempt
  'reserved', // preview: held by an agent who has not dialled yet
  'dialing', // attempt in progress
  'done', // final disposition reached
  'exhausted', // max attempts without a final result
  'dnc', // number is on the do-not-call list
  'no_consent', // advertising campaign: no (or withdrawn) consent for advertising calls
  'cancelled', // removed by a supervisor
] as const;
export type CampaignContactStatus = (typeof CAMPAIGN_CONTACT_STATUSES)[number];

export const ATTEMPT_RESULTS = [
  'dialing',
  'offered', // simulator: waiting for the agent to pick up
  'connected', // reached an agent; the agent's disposition decides what happens next
  'no_answer',
  'busy',
  'failed',
  'abandoned', // customer answered but hung up before an agent took it
  'unknown',
] as const;
export type AttemptResult = (typeof ATTEMPT_RESULTS)[number];

/** Decree 91/2020: advertising calls only between 08:00 and 17:00 local time. */
export const ADVERTISING_WINDOW = { start: '08:00', end: '17:00' } as const;
export const ADVERTISING_MIN_GAP_HOURS = 24;

/** Contact attributes the dialer passes to Amazon Connect (visible to the CCP and in the CTR). */
export const CAMPAIGN_ATTRIBUTE = 'crmCampaignId';
export const ATTEMPT_ATTRIBUTE = 'crmAttemptId';
export const CASE_ATTRIBUTE = 'crmCaseId';

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const; // ISO: 1 = Monday

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseHhmm(v: string): number | null {
  const m = HHMM_RE.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Minutes since local midnight and ISO weekday in `timeZone`. */
export function localClock(at: Date, timeZone: string): { minutes: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1;
  return { minutes: Number(get('hour')) * 60 + Number(get('minute')), weekday };
}

export interface CallingWindow {
  windowStart: string;
  windowEnd: string;
  callDays: number[];
}

/** True when `at` falls inside the campaign's calling window (end exclusive). */
export function inCallingWindow(w: CallingWindow, at: Date, timeZone: string): boolean {
  const start = parseHhmm(w.windowStart);
  const end = parseHhmm(w.windowEnd);
  if (start == null || end == null || start >= end) return false;
  const { minutes, weekday } = localClock(at, timeZone);
  return w.callDays.includes(weekday) && minutes >= start && minutes < end;
}

/** Window violations for an advertising campaign, empty when compliant. */
export function advertisingWindowIssues(w: CallingWindow): string[] {
  const issues: string[] = [];
  const start = parseHhmm(w.windowStart);
  const end = parseHhmm(w.windowEnd);
  if (start == null || end == null) return ['Giờ gọi không hợp lệ'];
  if (start < parseHhmm(ADVERTISING_WINDOW.start)! || end > parseHhmm(ADVERTISING_WINDOW.end)!) {
    issues.push(`Chiến dịch quảng cáo chỉ được gọi từ ${ADVERTISING_WINDOW.start} đến ${ADVERTISING_WINDOW.end} (Nghị định 91/2020)`);
  }
  return issues;
}

export interface RetryPolicy {
  maxAttempts: number;
  retryDelayMinutes: number;
  /** Disposition codes that mean "try again later" (e.g. NO_ANSWER, FOLLOW_UP). */
  retryDispositionCodes: string[];
}

export interface AttemptOutcome {
  result: AttemptResult;
  /** Agent's disposition, only for connected attempts. */
  dispositionCode?: string | null;
  /** Agent asked for a call back at this time. */
  callbackAt?: Date | null;
}

export interface NextContactState {
  status: CampaignContactStatus;
  nextAttemptAt: Date | null;
}

/** Disposition code an agent picks when the customer asks not to be called again. */
export const DNC_DISPOSITION_CODE = 'DO_NOT_CALL';

/** Decides what happens to a campaign contact after an attempt. */
export function nextContactState(
  policy: RetryPolicy,
  attemptsMade: number,
  outcome: AttemptOutcome,
  now: Date,
): NextContactState {
  if (outcome.result === 'connected') {
    const code = outcome.dispositionCode ?? null;
    if (code === DNC_DISPOSITION_CODE) return { status: 'dnc', nextAttemptAt: null };
    const retry = code != null && policy.retryDispositionCodes.includes(code);
    if (!retry) return { status: 'done', nextAttemptAt: null };
  }
  if (outcome.result === 'dialing' || outcome.result === 'offered') {
    return { status: 'dialing', nextAttemptAt: null };
  }
  if (attemptsMade >= policy.maxAttempts) return { status: 'exhausted', nextAttemptAt: null };
  const at =
    outcome.callbackAt && outcome.callbackAt.getTime() > now.getTime()
      ? outcome.callbackAt
      : new Date(now.getTime() + policy.retryDelayMinutes * 60_000);
  return { status: 'pending', nextAttemptAt: at };
}

/** Amazon Connect DescribeContact facts used to classify a finished dialer attempt. */
export interface ContactFacts {
  disconnected: boolean;
  agentConnected: boolean;
  enqueued: boolean;
  disconnectReason?: string | null;
}

/** null while the contact is still in progress without an agent. */
export function classifyContact(f: ContactFacts): AttemptResult | null {
  if (f.agentConnected) return 'connected';
  if (!f.disconnected) return null;
  if (f.enqueued) return 'abandoned';
  const reason = (f.disconnectReason ?? '').toUpperCase();
  if (reason.includes('BUSY')) return 'busy';
  if (reason.includes('ERROR') || reason.includes('TELECOM') || reason.includes('FAIL')) return 'failed';
  return 'no_answer';
}

export interface CampaignInput {
  name: string;
  purpose: CampaignPurpose;
  mode: DialMode;
  description?: string | null;
  script?: string | null;
  connectInstanceId?: string | null;
  queueId?: string | null;
  contactFlowId?: string | null;
  sourcePhone?: string | null;
  windowStart: string;
  windowEnd: string;
  callDays: number[];
  maxAttempts: number;
  retryDelayMinutes: number;
  retryDispositionCodes: string[];
  /** Progressive: calls placed per available agent (1 = one call per free agent). */
  dialRatio: number;
}

export interface CampaignStats {
  total: number;
  byStatus: Record<CampaignContactStatus, number>;
  attempts: number;
  connected: number;
  byResult: Partial<Record<AttemptResult, number>>;
  byDisposition: { label: string; count: number }[];
}

export interface CampaignDto extends CampaignInput {
  id: string;
  status: CampaignStatus;
  connectInstanceName: string | null;
  createdByName: string | null;
  startedAt: string | null;
  completedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  stats: CampaignStats;
}

export interface CampaignContactDto {
  id: string;
  campaignId: string;
  phone: string;
  name: string | null;
  customerId: string | null;
  customerName: string | null;
  data: Record<string, string>;
  status: CampaignContactStatus;
  attempts: number;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  lastResult: AttemptResult | null;
  lastDisposition: string | null;
}

export interface CampaignImportRow {
  phone: string;
  name?: string | null;
  data?: Record<string, string>;
}

export interface CampaignImportResult {
  added: number;
  duplicates: number;
  invalid: { row: number; phone: string; reason: string }[];
  dnc: number;
}

/** What the agent sees for a preview call or a dialer call that just reached them. */
export interface CampaignCallContext {
  attemptId: string;
  campaignId: string;
  campaignName: string;
  mode: DialMode;
  script: string | null;
  contact: CampaignContactDto;
}

export interface DncEntry {
  phone: string;
  reason: string | null;
  source: 'manual' | 'import' | 'agent' | 'national';
  createdAt: string;
  createdByName: string | null;
}

/** Simulator only: a dialer call waiting for this agent to answer. */
export interface SimOffer {
  contactId: string;
  context: CampaignCallContext;
}

// ---- Omnichannel ---------------------------------------------------------

export interface SmsSendInput {
  phone: string;
  body: string;
  /** "marketing" requires the number's SMS consent (and never goes to DNC numbers). */
  purpose?: 'service' | 'marketing';
  customerId?: string | null;
  caseId?: string | null;
}

export interface TaskCreateInput {
  name: string;
  description?: string | null;
  customerId?: string | null;
  caseId?: string | null;
}

export interface ChannelSettings {
  smsEnabled: boolean;
  taskEnabled: boolean;
  simulated: boolean;
}

/** GSM-7 vs UCS-2 (Vietnamese with diacritics): 160 / 70 characters per segment. */
export function smsSegments(body: string): { encoding: 'GSM' | 'UCS2'; segments: number } {
  // eslint-disable-next-line no-control-regex
  const gsm = /^[\n\r\x20-\x7E£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉÄÖÑÜ§¿äöñüà€^{}\\[~\]|]*$/.test(body);
  const len = [...body].length;
  if (gsm) return { encoding: 'GSM', segments: len <= 160 ? 1 : Math.ceil(len / 153) };
  return { encoding: 'UCS2', segments: len <= 70 ? 1 : Math.ceil(len / 67) };
}
