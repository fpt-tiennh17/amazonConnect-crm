/** P5 contracts: reports, quality assurance (QA), Contact Lens, Zalo OA. */
import type { CasePriority } from './service';
import type { Channel } from './agent-desktop';

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

/** Inclusive local dates ("YYYY-MM-DD") in the tenant's time zone. */
export interface ReportRange {
  from: string;
  to: string;
}

export const REPORT_MAX_DAYS = 366;

/** A first-contact is "resolved" if the same customer does not come back within this many days. */
export const FCR_WINDOW_DAYS = 7;

export interface InteractionReport {
  range: ReportRange;
  timezone: string;
  totals: {
    total: number;
    inbound: number;
    outbound: number;
    answered: number;
    missed: number;
    /** Average handle time of answered contacts, seconds. */
    avgHandleSec: number | null;
    /** Share of ended contacts that got a call outcome. */
    dispositionRate: number | null;
  };
  byDay: { date: string; inbound: number; outbound: number; answered: number; missed: number; avgHandleSec: number | null }[];
  byChannel: { channel: Channel; total: number; answered: number; avgHandleSec: number | null }[];
  byHour: { hour: number; total: number }[];
  dispositions: { label: string; count: number }[];
  fcr: { eligible: number; resolved: number; rate: number | null };
}

export interface AgentReportRow {
  userId: string;
  name: string;
  handled: number;
  inbound: number;
  outbound: number;
  missed: number;
  talkSec: number;
  avgHandleSec: number | null;
  dispositionRate: number | null;
  casesResolved: number;
  qaCount: number;
  qaAvgScore: number | null;
}

export interface CampaignReportRow {
  id: string;
  name: string;
  status: string;
  purpose: string;
  contacts: number;
  pending: number;
  done: number;
  exhausted: number;
  dnc: number;
  attempts: number;
  connected: number;
  /** connected / attempts */
  connectRate: number | null;
  dispositions: { code: string; label: string; count: number }[];
}

export interface SlaReportRow {
  key: string;
  label: string;
  created: number;
  resolved: number;
  firstResponseMet: number;
  firstResponseTotal: number;
  resolutionMet: number;
  resolutionTotal: number;
  avgResolutionMin: number | null;
}

export interface SlaReport {
  range: ReportRange;
  totals: SlaReportRow & { openBreached: number };
  byPriority: (SlaReportRow & { key: CasePriority })[];
  byCategory: SlaReportRow[];
  byDay: { date: string; created: number; resolved: number }[];
}

/** Share as 0..1 or null when the denominator is 0. */
export function ratio(n: number, d: number): number | null {
  return d > 0 ? n / d : null;
}

/** "YYYY-MM-DD" of `at` in `timeZone`. */
export function localDateString(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Days between two "YYYY-MM-DD" dates, inclusive (1 for the same day); NaN if invalid. */
export function rangeDays(r: ReportRange): number {
  const a = Date.parse(`${r.from}T00:00:00Z`);
  const b = Date.parse(`${r.to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

// ---------------------------------------------------------------------------
// Quality assurance
// ---------------------------------------------------------------------------

export const QA_CRITERION_KINDS = ['yes_no', 'scale'] as const;
export type QaCriterionKind = (typeof QA_CRITERION_KINDS)[number];

/** A scale criterion is scored 1..QA_SCALE_MAX. */
export const QA_SCALE_MAX = 5;

export interface QaCriterion {
  id: string;
  label: string;
  description?: string | null;
  kind: QaCriterionKind;
  /** Relative weight (1..100). */
  weight: number;
  /** yes/no only: answering "no" sets the whole score to 0. */
  critical: boolean;
}

export interface QaSection {
  id: string;
  title: string;
  criteria: QaCriterion[];
}

export interface QaFormInput {
  name: string;
  description?: string | null;
  active: boolean;
  sections: QaSection[];
}

export interface QaFormDto extends QaFormInput {
  id: string;
  evaluationCount: number;
  createdAt: string;
  updatedAt: string;
}

/** yes | no | na for yes/no criteria; 1..5 or "na" for scale criteria. */
export type QaAnswerValue = 'yes' | 'no' | 'na' | number;

export interface QaAnswer {
  value: QaAnswerValue;
  note?: string | null;
}

export type QaAnswers = Record<string, QaAnswer>;

export const QA_STATUSES = ['draft', 'submitted', 'acknowledged', 'disputed'] as const;
export type QaStatus = (typeof QA_STATUSES)[number];

export interface QaScore {
  /** 0..100, null when nothing applicable was answered. */
  score: number | null;
  criticalFailed: boolean;
  /** Criteria still without an answer. */
  unanswered: string[];
}

/**
 * Weighted score: yes = 1, no = 0, scale v -> (v-1)/(max-1); "na" is left out of both
 * sides. A failed critical criterion makes the score 0.
 */
export function computeQaScore(sections: QaSection[], answers: QaAnswers): QaScore {
  let got = 0;
  let possible = 0;
  let criticalFailed = false;
  const unanswered: string[] = [];
  for (const s of sections) {
    for (const c of s.criteria) {
      const a = answers[c.id];
      if (!a || a.value === undefined || a.value === null) {
        unanswered.push(c.id);
        continue;
      }
      if (a.value === 'na') continue;
      let fraction: number;
      if (c.kind === 'yes_no') {
        if (a.value !== 'yes' && a.value !== 'no') {
          unanswered.push(c.id);
          continue;
        }
        fraction = a.value === 'yes' ? 1 : 0;
        if (c.critical && a.value === 'no') criticalFailed = true;
      } else {
        const v = typeof a.value === 'number' ? a.value : NaN;
        if (!Number.isInteger(v) || v < 1 || v > QA_SCALE_MAX) {
          unanswered.push(c.id);
          continue;
        }
        fraction = (v - 1) / (QA_SCALE_MAX - 1);
      }
      got += c.weight * fraction;
      possible += c.weight;
    }
  }
  const score = possible > 0 ? (criticalFailed ? 0 : Math.round((got / possible) * 10000) / 100) : null;
  return { score, criticalFailed, unanswered };
}

export interface QaEvaluationSummary {
  id: string;
  interactionId: string;
  interactionStartedAt: string;
  channel: Channel;
  customerName: string | null;
  agent: { id: string; name: string } | null;
  evaluator: { id: string; name: string };
  formName: string;
  score: number | null;
  criticalFailed: boolean;
  status: QaStatus;
  submittedAt: string | null;
  updatedAt: string;
}

export interface QaEvaluationDto extends QaEvaluationSummary {
  formId: string | null;
  sections: QaSection[];
  answers: QaAnswers;
  comment: string | null;
  agentComment: string | null;
  respondedAt: string | null;
  can: { edit: boolean; respond: boolean };
}

export interface QaEvaluationInput {
  answers: QaAnswers;
  comment?: string | null;
  /** true = submit to the agent; false = keep as draft. */
  submit: boolean;
}

/** An interaction that can be sampled for evaluation. */
export interface QaCandidate {
  interactionId: string;
  startedAt: string;
  channel: Channel;
  direction: string;
  durationSec: number | null;
  agent: { id: string; name: string } | null;
  customerName: string | null;
  dispositionLabel: string | null;
  hasRecording: boolean;
  evaluations: number;
}

// ---------------------------------------------------------------------------
// Contact Lens
// ---------------------------------------------------------------------------

export type Sentiment = 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'MIXED';

export interface ContactAnalysis {
  status: 'found' | 'not_found' | 'error' | 'unavailable';
  /** Why there is no analysis (not_found / error / unavailable). */
  message: string | null;
  redacted: boolean;
  overallSentiment: { agent: number | null; customer: number | null };
  talkTime: { agentMs: number | null; customerMs: number | null; totalMs: number | null };
  nonTalkTimeMs: number | null;
  interruptions: number | null;
  categories: string[];
  transcript: { participant: 'AGENT' | 'CUSTOMER' | 'OTHER'; content: string; beginMs: number; endMs: number; sentiment: Sentiment | null }[];
  fetchedAt: string | null;
}

// ---------------------------------------------------------------------------
// Zalo Official Account
// ---------------------------------------------------------------------------

/** Zalo lets an OA send "consultation" messages for this long after the user's last message. */
export const ZALO_REPLY_WINDOW_DAYS = 7;

export const ZALO_ACCOUNT_STATUSES = ['pending', 'active', 'error', 'disabled'] as const;
export type ZaloAccountStatus = (typeof ZALO_ACCOUNT_STATUSES)[number];

export interface ZaloAccountDto {
  id: string;
  name: string;
  oaId: string;
  appId: string;
  simulated: boolean;
  status: ZaloAccountStatus;
  lastError: string | null;
  lastEventAt: string | null;
  tokenExpiresAt: string | null;
  hasAppSecret: boolean;
  hasOaSecretKey: boolean;
  hasRefreshToken: boolean;
  /** Paste into the Zalo app's webhook settings. */
  webhookUrl: string;
  /** Register as callback URL of the Zalo app (OAuth "Kết nối"). */
  oauthCallbackUrl: string;
  createdAt: string;
}

export interface ZaloAccountInput {
  name: string;
  oaId: string;
  appId: string;
  /** Omitted/empty = keep the stored value. */
  appSecret?: string | null;
  oaSecretKey?: string | null;
  /** Optional manual token (from the Zalo API explorer); normally set by OAuth. */
  refreshToken?: string | null;
  simulated?: boolean;
}

export interface ZaloMessageDto {
  id: string;
  direction: 'in' | 'out';
  body: string | null;
  attachments: { type: string; url?: string | null; name?: string | null; thumbnail?: string | null }[];
  status: 'received' | 'sent' | 'failed' | 'simulated';
  error: string | null;
  sender: { id: string; name: string } | null;
  createdAt: string;
}

/** A conversation of a messaging channel (Zalo OA or Facebook Messenger). */
export interface InboxConversationDto {
  interactionId: string;
  channel: 'ZALO' | 'MESSENGER';
  /** Zalo OA or Facebook page. */
  accountId: string;
  accountName: string;
  /** Zalo user id or Messenger PSID. */
  externalUserId: string;
  displayName: string | null;
  customer: { id: string; name: string } | null;
  state: 'incoming' | 'connected' | 'ended' | 'missed';
  agent: { id: string; name: string } | null;
  startedAt: string;
  lastMessageAt: string | null;
  lastMessage: string | null;
  lastInboundAt: string | null;
  /** Messages from the customer after the agent's last reply. */
  unanswered: number;
  /** false once the reply window (Zalo 7 days, Messenger 24 h) has passed. */
  canReply: boolean;
  simulated: boolean;
}

export interface InboxConversationDetail extends InboxConversationDto {
  messages: ZaloMessageDto[];
}

export type ZaloConversationDto = InboxConversationDto;
export type ZaloConversationDetail = InboxConversationDetail;
export type InboxMessageDto = ZaloMessageDto;

export function zaloCanReply(lastInboundAt: string | Date | null, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false;
  return now.getTime() - new Date(lastInboundAt).getTime() <= ZALO_REPLY_WINDOW_DAYS * 86_400_000;
}

/** Default scorecard for new tenants (same as migration 0006 gives existing tenants). */
export const DEFAULT_QA_FORM: QaFormInput = {
  name: 'Phiếu chấm điểm cuộc gọi chuẩn',
  description: 'Mẫu mặc định, có thể sửa hoặc tạo phiếu mới',
  active: true,
  sections: [
    {
      id: 's1',
      title: 'Mở đầu',
      criteria: [
        { id: 'c1', label: 'Chào khách, xưng tên và đơn vị', kind: 'yes_no', weight: 5, critical: false },
        { id: 'c2', label: 'Xác thực khách hàng đúng quy trình', kind: 'yes_no', weight: 10, critical: true },
      ],
    },
    {
      id: 's2',
      title: 'Xử lý yêu cầu',
      criteria: [
        { id: 'c3', label: 'Nắm đúng nhu cầu của khách', kind: 'scale', weight: 20, critical: false },
        { id: 'c4', label: 'Thông tin chính xác, đầy đủ', kind: 'scale', weight: 25, critical: false },
        { id: 'c5', label: 'Không cung cấp thông tin bảo mật sai quy định', kind: 'yes_no', weight: 10, critical: true },
      ],
    },
    {
      id: 's3',
      title: 'Thái độ và kết thúc',
      criteria: [
        { id: 'c6', label: 'Thái độ lịch sự, kiên nhẫn', kind: 'scale', weight: 15, critical: false },
        { id: 'c7', label: 'Tóm tắt và hỏi khách còn cần hỗ trợ gì', kind: 'yes_no', weight: 10, critical: false },
        { id: 'c8', label: 'Ghi nhận kết quả cuộc gọi đúng', kind: 'yes_no', weight: 5, critical: false },
      ],
    },
  ],
};
