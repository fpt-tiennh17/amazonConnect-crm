/** P4 contracts: business-hours SLA, notifications, administration, operations. */
import type { Role } from './roles';

// ---------------------------------------------------------------------------
// Business hours
// ---------------------------------------------------------------------------

export interface TimeRange {
  /** "HH:MM", local time of the tenant. */
  start: string;
  end: string;
}

export interface BusinessHours {
  /** ISO weekday ("1" = Monday ... "7" = Sunday) -> working intervals. Missing/empty = day off. */
  week: Partial<Record<'1' | '2' | '3' | '4' | '5' | '6' | '7', TimeRange[]>>;
  /** Local dates ("YYYY-MM-DD") that are days off. */
  holidays: string[];
}

export const SLA_MODES = ['calendar', 'business'] as const;
export type SlaMode = (typeof SLA_MODES)[number];

export interface SlaSettings {
  /** calendar = 24/7; business = only working hours count. */
  mode: SlaMode;
  /** Stop the resolution clock while a case is "pending" (waiting on the customer). */
  pauseWhenPending: boolean;
  hours: BusinessHours;
}

/** Typical Vietnamese office week: Mon-Fri 08:00-12:00, 13:00-17:30; Sat 08:00-12:00. */
export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  week: {
    '1': [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:30' }],
    '2': [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:30' }],
    '3': [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:30' }],
    '4': [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:30' }],
    '5': [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:30' }],
    '6': [{ start: '08:00', end: '12:00' }],
  },
  holidays: [],
};

export const DEFAULT_SLA_SETTINGS: SlaSettings = {
  mode: 'calendar',
  pauseWhenPending: false,
  hours: DEFAULT_BUSINESS_HOURS,
};

/** Fills gaps in a stored (possibly partial or older) settings object. */
export function normalizeSlaSettings(raw: unknown): SlaSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<SlaSettings>;
  const hours = r.hours && typeof r.hours === 'object' ? r.hours : DEFAULT_BUSINESS_HOURS;
  return {
    mode: r.mode === 'business' ? 'business' : 'calendar',
    pauseWhenPending: r.pauseWhenPending === true,
    hours: {
      week: hours.week && typeof hours.week === 'object' ? hours.week : DEFAULT_BUSINESS_HOURS.week,
      holidays: Array.isArray(hours.holidays) ? hours.holidays : [],
    },
  };
}

const MINUTE = 60_000;
/** Searching further than this for working time means the calendar has none. */
const MAX_DAYS = 800;

function hhmm(s: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s) ?? (s === '24:00' ? ['', '24', '00'] : null);
  if (!m) throw new Error(`Invalid time "${s}"`);
  return Number(m[1]) * 60 + Number(m[2]);
}

interface LocalDate {
  y: number;
  m: number;
  d: number;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function partsIn(t: number, timeZone: string) {
  let f = dateFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
    dateFormatters.set(timeZone, f);
  }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(t))) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return { y: o.year, m: o.month, d: o.day, h: o.hour, min: o.minute, s: o.second };
}

/** UTC offset of `timeZone` at instant `t`, in ms. */
function offsetAt(t: number, timeZone: string): number {
  const p = partsIn(t, timeZone);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** Instant at which the wall clock in `timeZone` shows the given local date + minute of day. */
export function zonedTime(date: LocalDate, minuteOfDay: number, timeZone: string): number {
  const guess = Date.UTC(date.y, date.m - 1, date.d, 0, minuteOfDay);
  const o1 = offsetAt(guess, timeZone);
  const t = guess - o1;
  const o2 = offsetAt(t, timeZone);
  return o2 === o1 ? t : guess - o2;
}

function localDate(t: number, timeZone: string): LocalDate {
  const p = partsIn(t, timeZone);
  return { y: p.y, m: p.m, d: p.d };
}

function nextDate(d: LocalDate): LocalDate {
  const n = new Date(Date.UTC(d.y, d.m - 1, d.d + 1));
  return { y: n.getUTCFullYear(), m: n.getUTCMonth() + 1, d: n.getUTCDate() };
}

function isoDate(d: LocalDate): string {
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}

/** ISO weekday 1..7 of a calendar date (independent of time zone). */
function weekday(d: LocalDate): number {
  return ((new Date(Date.UTC(d.y, d.m - 1, d.d)).getUTCDay() + 6) % 7) + 1;
}

/** Working intervals of one local date as [start, end) instants, sorted. */
function intervalsOn(d: LocalDate, hours: BusinessHours, timeZone: string): [number, number][] {
  if (hours.holidays.includes(isoDate(d))) return [];
  const ranges = hours.week[String(weekday(d)) as keyof BusinessHours['week']] ?? [];
  return ranges
    .map((r) => [hhmm(r.start), hhmm(r.end)] as const)
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0])
    .map(([s, e]) => [zonedTime(d, s, timeZone), zonedTime(d, e, timeZone)]);
}

export function hasWorkingTime(hours: BusinessHours): boolean {
  return Object.values(hours.week).some((rs) => (rs ?? []).some((r) => hhmm(r.end) > hhmm(r.start)));
}

/**
 * The instant `minutes` of working time after `start`. A start outside working hours
 * counts from the next working interval. Falls back to calendar time when the calendar
 * has no working time at all.
 */
export function addBusinessMinutes(start: Date, minutes: number, hours: BusinessHours, timeZone: string): Date {
  if (!hasWorkingTime(hours)) return new Date(start.getTime() + minutes * MINUTE);
  let remaining = Math.max(0, minutes) * MINUTE;
  const from = start.getTime();
  let day = localDate(from, timeZone);
  for (let i = 0; i < MAX_DAYS; i++, day = nextDate(day)) {
    for (const [s, e] of intervalsOn(day, hours, timeZone)) {
      const a = Math.max(s, from);
      if (a >= e) continue;
      if (remaining <= e - a) return new Date(a + remaining);
      remaining -= e - a;
    }
  }
  return new Date(from + minutes * MINUTE);
}

/** Working minutes between two instants (0 if b <= a). */
export function businessMinutesBetween(a: Date, b: Date, hours: BusinessHours, timeZone: string): number {
  const from = a.getTime();
  const to = b.getTime();
  if (to <= from) return 0;
  if (!hasWorkingTime(hours)) return Math.round((to - from) / MINUTE);
  let total = 0;
  let day = localDate(from, timeZone);
  const last = isoDate(localDate(to, timeZone));
  for (let i = 0; i < MAX_DAYS; i++, day = nextDate(day)) {
    for (const [s, e] of intervalsOn(day, hours, timeZone)) {
      const x = Math.max(s, from);
      const y = Math.min(e, to);
      if (y > x) total += y - x;
    }
    if (isoDate(day) >= last) break;
  }
  return Math.round(total / MINUTE);
}

/** Due time of an SLA target under the tenant's settings. */
export function slaDueAt(start: Date, minutes: number, settings: SlaSettings, timeZone: string): Date {
  return settings.mode === 'business'
    ? addBusinessMinutes(start, minutes, settings.hours, timeZone)
    : new Date(start.getTime() + minutes * MINUTE);
}

/** SLA minutes elapsed between two instants under the tenant's settings. */
export function slaMinutesBetween(a: Date, b: Date, settings: SlaSettings, timeZone: string): number {
  return settings.mode === 'business'
    ? businessMinutesBetween(a, b, settings.hours, timeZone)
    : Math.max(0, Math.round((b.getTime() - a.getTime()) / MINUTE));
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export const NOTIFICATION_KINDS = [
  'case_assigned',
  'case_sla_at_risk',
  'case_sla_breached',
  'case_first_response_breached',
  'campaign_paused',
  'qa_submitted',
  'qa_disputed',
  'system',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface NotificationDto {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string | null;
  /** In-app path, e.g. /cases/<id>. */
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPage {
  items: NotificationDto[];
  unread: number;
  nextCursor: string | null;
}

export interface NotificationSettings {
  /** Also e-mail notifications to users (needs SMTP on the worker). */
  notifyEmail: boolean;
  /** Whether the server can send e-mail at all. */
  smtpConfigured: boolean;
}

// ---------------------------------------------------------------------------
// Audit chain
// ---------------------------------------------------------------------------

export interface AuditVerifyResult {
  ok: boolean;
  checked: number;
  /** Latest link of the chain: keep a copy outside the server to detect truncation. */
  head: { seq: number; hash: string; occurredAt: string } | null;
  /** First row that does not match, if any. */
  firstBroken: { id: string; seq: number; reason: string } | null;
  verifiedAt: string;
}

// ---------------------------------------------------------------------------
// Amazon Connect connectivity check
// ---------------------------------------------------------------------------

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skipped';

export interface ConnectivityCheckItem {
  key: string;
  label: string;
  /** Which part of the CRM needs it. */
  usedBy: string;
  /** IAM action exercised by the check. */
  iamAction: string | null;
  status: CheckStatus;
  detail: string;
  durationMs: number;
}

export interface ConnectivityReport {
  instanceId: string;
  checkedAt: string;
  /** ARN of the AWS identity the API runs as. */
  identity: string | null;
  items: ConnectivityCheckItem[];
  /** Features that cannot be checked without real side effects (a call, an SMS, a Task). */
  notChecked: { label: string; iamAction: string; reason: string }[];
}

// ---------------------------------------------------------------------------
// Administration (users and tenants through Keycloak)
// ---------------------------------------------------------------------------

/** Roles a tenant admin may grant. platform_admin is managed in Keycloak only. */
export const TENANT_ASSIGNABLE_ROLES: readonly Role[] = ['tenant_admin', 'supervisor', 'agent', 'qa'];

export interface AdminUserDto {
  /** Keycloak user id. */
  id: string;
  username: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  enabled: boolean;
  roles: Role[];
  /** Other tenants this account also belongs to (roles are shared across them). */
  otherTenants: string[];
  createdAt: string | null;
  lastSeenAt: string | null;
}

export interface AdminUserCreateInput {
  username: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  roles: Role[];
}

export interface AdminUserUpdateInput {
  email?: string;
  firstName?: string | null;
  lastName?: string | null;
  enabled?: boolean;
  roles?: Role[];
}

/** Returned once; the user must change it at first sign-in. */
export interface TemporaryPassword {
  userId: string;
  username: string;
  temporaryPassword: string;
}

export const TENANT_STATUSES = ['active', 'suspended'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

export interface TenantDto {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  defaultCountry: string;
  timezone: string;
  userCount: number;
  createdAt: string;
}

export interface TenantCreateInput {
  slug: string;
  name: string;
  defaultCountry: string;
  timezone: string;
  /** First tenant admin, created in Keycloak with a temporary password. */
  admin: { username: string; email: string; firstName?: string | null; lastName?: string | null };
}

export interface TenantUpdateInput {
  name?: string;
  status?: TenantStatus;
  defaultCountry?: string;
  timezone?: string;
}

export interface TenantCreateResult {
  tenant: TenantDto;
  admin: TemporaryPassword;
}

// ---------------------------------------------------------------------------
// System status
// ---------------------------------------------------------------------------

export interface SystemComponentDto {
  component: string;
  ok: boolean;
  /** Not updated for longer than expected: the process is probably down. */
  stale: boolean;
  detail: Record<string, unknown>;
  updatedAt: string;
}

export interface SystemStatus {
  version: string;
  checkedAt: string;
  database: { ok: boolean; migrations: number; lastMigration: string | null; sizeBytes: number | null };
  components: SystemComponentDto[];
  /** Platform features that are not configured (informational). */
  config: { keycloakAdmin: boolean; smtp: boolean | null; simulator: boolean };
}
