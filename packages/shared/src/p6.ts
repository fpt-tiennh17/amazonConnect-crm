/** P6 contracts: marketing consent, national DNC sync, knowledge base, Zalo ZNS, Messenger. */

// ---------------------------------------------------------------------------
// Marketing consent
// ---------------------------------------------------------------------------

export const CONSENT_CHANNELS = ['voice', 'sms', 'zalo'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export const CONSENT_SOURCES = ['form', 'call', 'web', 'sms', 'import', 'other'] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export type ConsentStatus = 'granted' | 'withdrawn';

export interface ConsentEvent {
  id: string;
  phone: string;
  channel: ConsentChannel;
  status: ConsentStatus;
  source: ConsentSource;
  note: string | null;
  interactionId: string | null;
  recordedBy: string | null;
  recordedAt: string;
}

/** Current consent of one phone number: null = never recorded. */
export interface PhoneConsent {
  phone: string;
  dnc: boolean;
  channels: Record<ConsentChannel, { status: ConsentStatus; recordedAt: string; source: ConsentSource } | null>;
}

export interface ConsentInput {
  phone: string;
  channel: ConsentChannel;
  status: ConsentStatus;
  source: ConsentSource;
  note?: string | null;
  customerId?: string | null;
  interactionId?: string | null;
}

export interface ConsentImportRow {
  phone: string;
  channel: ConsentChannel;
  status: ConsentStatus;
}

export interface ComplianceSettings {
  requireMarketingConsent: boolean;
}

/**
 * May an advertising call/message go to this number?
 * DNC always blocks; a withdrawn consent always blocks; without a record it depends on
 * whether the tenant requires prior consent.
 */
export function marketingAllowed(dnc: boolean, consent: boolean | null, requireConsent: boolean): boolean {
  if (dnc) return false;
  if (consent === false) return false;
  return consent === true || !requireConsent;
}

// ---------------------------------------------------------------------------
// National DNC sync
// ---------------------------------------------------------------------------

/** Numbers sent per request while syncing a national list. */
export const DNC_SYNC_CHUNK = 20_000;

export interface DncSyncRun {
  id: string;
  fileName: string | null;
  status: 'running' | 'done' | 'failed' | 'abandoned';
  received: number;
  invalid: number;
  added: number;
  removed: number;
  total: number | null;
  createdBy: string | null;
  startedAt: string;
  finishedAt: string | null;
}

// ---------------------------------------------------------------------------
// Knowledge base
// ---------------------------------------------------------------------------

export const KB_STATUSES = ['draft', 'published', 'archived'] as const;
export type KbStatus = (typeof KB_STATUSES)[number];

export interface KbArticleSummary {
  id: string;
  title: string;
  category: string | null;
  tags: string[];
  status: KbStatus;
  /** First characters of the body, or the matching passage in search results. */
  excerpt: string;
  views: number;
  helpful: number;
  notHelpful: number;
  updatedAt: string;
  updatedBy: string | null;
}

export interface KbArticleDto extends KbArticleSummary {
  body: string;
  createdAt: string;
  publishedAt: string | null;
}

export interface KbArticleInput {
  title: string;
  body: string;
  category?: string | null;
  tags: string[];
  status: KbStatus;
}

/** Lower-case, accent-free text (đ → d) for Vietnamese search without unaccent. */
export function foldVietnamese(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

/** Words of a query worth searching for (folded, 2+ characters, common words dropped). */
export function searchTerms(q: string, max = 12): string[] {
  const stop = new Set(['va', 'la', 'cua', 'cho', 'toi', 'ban', 'em', 'anh', 'chi', 'a', 'o', 'thi', 'co', 'khong', 'duoc', 'nhe', 'voi', 've', 'muon', 'hoi']);
  const words = foldVietnamese(q)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !stop.has(w));
  return [...new Set(words)].slice(0, max);
}

// ---------------------------------------------------------------------------
// Zalo ZNS (template messages to a phone number)
// ---------------------------------------------------------------------------

/** Zalo template tag: 1 = transaction, 2 = customer care, 3 = promotion (needs consent). */
export type ZnsTemplateTag = 'transaction' | 'customer_care' | 'promotion';

export interface ZnsTemplateParam {
  name: string;
  required: boolean;
  type: string;
  maxLength: number | null;
}

export interface ZnsTemplate {
  id: string;
  name: string;
  status: string;
  tag: ZnsTemplateTag;
  params: ZnsTemplateParam[];
  /** Preview with {{param}} placeholders, when Zalo provides it. */
  preview: string | null;
}

export interface ZnsSendInput {
  accountId: string;
  templateId: string;
  phone: string;
  data: Record<string, string>;
  customerId?: string | null;
}

export interface ZnsSendResult {
  interactionId: string;
  status: 'sent' | 'simulated';
  messageId: string | null;
}

// ---------------------------------------------------------------------------
// Messaging inbox (Zalo OA + Facebook Messenger)
// ---------------------------------------------------------------------------

export const INBOX_PROVIDERS = ['zalo', 'messenger'] as const;
export type InboxProvider = (typeof INBOX_PROVIDERS)[number];

/** Messenger: standard messaging is allowed for 24 hours after the user's last message. */
export const MESSENGER_REPLY_WINDOW_HOURS = 24;

export interface FbPageDto {
  id: string;
  name: string;
  pageId: string;
  appId: string | null;
  simulated: boolean;
  status: 'active' | 'error' | 'disabled';
  lastError: string | null;
  lastEventAt: string | null;
  hasAppSecret: boolean;
  hasPageToken: boolean;
  webhookUrl: string;
  verifyToken: string;
  createdAt: string;
}

export interface FbPageInput {
  name: string;
  pageId: string;
  appId?: string | null;
  appSecret?: string | null;
  pageToken?: string | null;
  simulated?: boolean;
}

export function messengerCanReply(lastInboundAt: string | Date | null, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false;
  return now.getTime() - new Date(lastInboundAt).getTime() <= MESSENGER_REPLY_WINDOW_HOURS * 3_600_000;
}
