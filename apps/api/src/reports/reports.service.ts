import { BadRequestException, Injectable } from '@nestjs/common';
import {
  CASE_PRIORITIES,
  FCR_WINDOW_DAYS,
  rangeDays,
  REPORT_MAX_DAYS,
  type AgentReportRow,
  type CampaignReportRow,
  type CasePriority,
  type Channel,
  type InteractionReport,
  type ReportRange,
  type SlaReport,
  type SlaReportRow,
} from '@crm/shared';
import { sql, type SQL } from 'drizzle-orm';
import { loadConfig } from '../config/config';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';

type Row = Record<string, unknown>;
const num = (v: unknown): number => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

async function rows<T extends Row = Row>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)).rows as T[];
}

const PRIORITY_LABEL: Record<CasePriority, string> = {
  urgent: 'Khẩn cấp',
  high: 'Cao',
  normal: 'Bình thường',
  low: 'Thấp',
};

/**
 * Simulated contacts (demo/training) are left out of reports, except on installations
 * that run the simulator (demo environments), where they are all there is.
 */
const INCLUDE_SIMULATED = loadConfig().CRM_ENABLE_CCP_SIMULATOR;
const REAL = INCLUDE_SIMULATED ? sql`true` : sql`not i.simulated`;
const REAL_ATTEMPT = INCLUDE_SIMULATED ? sql`true` : sql`not simulated`;
const REAL_ATTEMPT_A = INCLUDE_SIMULATED ? sql`true` : sql`not a.simulated`;
const REAL_J = INCLUDE_SIMULATED ? sql`true` : sql`not j.simulated`;

/**
 * Historical reports over a range of local dates in the tenant's time zone.
 * Everything runs as SQL aggregates under the tenant's RLS.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly tenantDb: TenantDb) {}

  async interactions(r: ReportRange): Promise<InteractionReport> {
    return this.inRange(r, async (tx, { from, to, tz }) => {
      const where = sql`i.started_at >= ${from} and i.started_at < ${to} and ${REAL}`;
      const [t] = await rows(
        tx,
        sql`select count(*) as total,
                   count(*) filter (where direction = 'INBOUND') as inbound,
                   count(*) filter (where direction = 'OUTBOUND') as outbound,
                   count(*) filter (where connected_at is not null) as answered,
                   count(*) filter (where state = 'missed') as missed,
                   avg(duration_sec) filter (where connected_at is not null and duration_sec is not null) as aht,
                   count(*) filter (where state = 'ended') as ended,
                   count(*) filter (where state = 'ended' and disposition_id is not null) as disposed
              from interactions i where ${where}`,
      );
      const byDay = await rows(
        tx,
        sql`select to_char((i.started_at at time zone ${tz})::date, 'YYYY-MM-DD') as d,
                   count(*) filter (where direction = 'INBOUND') as inbound,
                   count(*) filter (where direction = 'OUTBOUND') as outbound,
                   count(*) filter (where connected_at is not null) as answered,
                   count(*) filter (where state = 'missed') as missed,
                   avg(duration_sec) filter (where connected_at is not null and duration_sec is not null) as aht
              from interactions i where ${where} group by 1 order by 1`,
      );
      const byChannel = await rows(
        tx,
        sql`select channel, count(*) as total, count(*) filter (where connected_at is not null) as answered,
                   avg(duration_sec) filter (where connected_at is not null and duration_sec is not null) as aht
              from interactions i where ${where} group by 1 order by 2 desc`,
      );
      const byHour = await rows(
        tx,
        sql`select extract(hour from i.started_at at time zone ${tz})::int as h, count(*) as n
              from interactions i where ${where} group by 1 order by 1`,
      );
      const disp = await rows(
        tx,
        sql`select d.label, count(*) as n from interactions i join dispositions d on d.id = i.disposition_id
             where ${where} group by d.label order by 2 desc limit 15`,
      );
      // FCR: inbound contacts of a known customer with no further inbound contact from them
      // within the window. Contacts too recent for a full window are not counted yet.
      const [fcr] = await rows(
        tx,
        sql`select count(*) as eligible,
                   count(*) filter (where not exists (
                     select 1 from interactions j
                      where j.customer_id = i.customer_id and j.direction = 'INBOUND' and ${REAL_J}
                        and j.started_at > i.started_at
                        and j.started_at <= i.started_at + make_interval(days => ${FCR_WINDOW_DAYS}))) as resolved
              from interactions i
             where ${where} and i.direction = 'INBOUND' and i.customer_id is not null and i.connected_at is not null
               and i.started_at <= now() - make_interval(days => ${FCR_WINDOW_DAYS})`,
      );
      const ended = num(t.ended);
      return {
        range: r,
        timezone: tz,
        totals: {
          total: num(t.total),
          inbound: num(t.inbound),
          outbound: num(t.outbound),
          answered: num(t.answered),
          missed: num(t.missed),
          avgHandleSec: numOrNull(t.aht) === null ? null : Math.round(num(t.aht)),
          dispositionRate: ended ? num(t.disposed) / ended : null,
        },
        byDay: byDay.map((x) => ({
          date: String(x.d),
          inbound: num(x.inbound),
          outbound: num(x.outbound),
          answered: num(x.answered),
          missed: num(x.missed),
          avgHandleSec: x.aht == null ? null : Math.round(num(x.aht)),
        })),
        byChannel: byChannel.map((x) => ({
          channel: x.channel as Channel,
          total: num(x.total),
          answered: num(x.answered),
          avgHandleSec: x.aht == null ? null : Math.round(num(x.aht)),
        })),
        byHour: byHour.map((x) => ({ hour: num(x.h), total: num(x.n) })),
        dispositions: disp.map((x) => ({ label: String(x.label), count: num(x.n) })),
        fcr: {
          eligible: num(fcr.eligible),
          resolved: num(fcr.resolved),
          rate: num(fcr.eligible) ? num(fcr.resolved) / num(fcr.eligible) : null,
        },
      };
    });
  }

  async agents(r: ReportRange): Promise<AgentReportRow[]> {
    return this.inRange(r, async (tx, { from, to }) => {
      const list = await rows(
        tx,
        sql`with i as (
              select * from interactions i
               where i.started_at >= ${from} and i.started_at < ${to} and ${REAL} and i.agent_user_id is not null
            ), a as (
              select agent_user_id as uid,
                     count(*) filter (where connected_at is not null) as handled,
                     count(*) filter (where connected_at is not null and direction = 'INBOUND') as inbound,
                     count(*) filter (where connected_at is not null and direction = 'OUTBOUND') as outbound,
                     count(*) filter (where state = 'missed') as missed,
                     coalesce(sum(duration_sec) filter (where connected_at is not null), 0) as talk,
                     avg(duration_sec) filter (where connected_at is not null and duration_sec is not null) as aht,
                     count(*) filter (where state = 'ended') as ended,
                     count(*) filter (where state = 'ended' and disposition_id is not null) as disposed
                from i group by agent_user_id
            ), c as (
              select assignee_user_id as uid, count(*) as resolved from cases
               where resolved_at >= ${from} and resolved_at < ${to} and assignee_user_id is not null
               group by 1
            ), q as (
              select agent_user_id as uid, count(*) as n, avg(score) as avg_score from qa_evaluations
               where status <> 'draft' and submitted_at >= ${from} and submitted_at < ${to} and agent_user_id is not null
               group by 1
            )
            select u.id, coalesce(u.display_name, u.email, u.id::text) as name,
                   a.handled, a.inbound, a.outbound, a.missed, a.talk, a.aht, a.ended, a.disposed,
                   c.resolved, q.n as qa_n, q.avg_score
              from users u
              left join a on a.uid = u.id
              left join c on c.uid = u.id
              left join q on q.uid = u.id
             where a.uid is not null or c.uid is not null or q.uid is not null
             order by a.handled desc nulls last, name`,
      );
      return list.map((x) => ({
        userId: String(x.id),
        name: String(x.name),
        handled: num(x.handled),
        inbound: num(x.inbound),
        outbound: num(x.outbound),
        missed: num(x.missed),
        talkSec: num(x.talk),
        avgHandleSec: x.aht == null ? null : Math.round(num(x.aht)),
        dispositionRate: num(x.ended) ? num(x.disposed) / num(x.ended) : null,
        casesResolved: num(x.resolved),
        qaCount: num(x.qa_n),
        qaAvgScore: x.avg_score == null ? null : Math.round(num(x.avg_score) * 10) / 10,
      }));
    });
  }

  /** Campaigns with activity in the range (or created in it); contact counts are current. */
  async campaigns(r: ReportRange): Promise<CampaignReportRow[]> {
    return this.inRange(r, async (tx, { from, to }) => {
      const list = await rows(
        tx,
        sql`with att as (
              select campaign_id, count(*) as attempts, count(*) filter (where result = 'connected') as connected
                from campaign_attempts
               where started_at >= ${from} and started_at < ${to} and ${REAL_ATTEMPT}
               group by 1
            ), cc as (
              select campaign_id, count(*) as contacts,
                     count(*) filter (where status in ('pending', 'reserved', 'dialing')) as pending,
                     count(*) filter (where status = 'done') as done,
                     count(*) filter (where status = 'exhausted') as exhausted,
                     count(*) filter (where status = 'dnc') as dnc
                from campaign_contacts group by 1
            )
            select c.id, c.name, c.status, c.purpose, cc.contacts, cc.pending, cc.done, cc.exhausted, cc.dnc,
                   att.attempts, att.connected
              from campaigns c
              left join att on att.campaign_id = c.id
              left join cc on cc.campaign_id = c.id
             where att.campaign_id is not null or (c.created_at >= ${from} and c.created_at < ${to})
             order by att.attempts desc nulls last, c.created_at desc`,
      );
      const disp = await rows(
        tx,
        sql`select a.campaign_id, a.disposition_code as code, coalesce(max(d.label), a.disposition_code) as label, count(*) as n
              from campaign_attempts a
              left join dispositions d on d.code = a.disposition_code
             where a.started_at >= ${from} and a.started_at < ${to} and ${REAL_ATTEMPT_A} and a.disposition_code is not null
             group by a.campaign_id, a.disposition_code
             order by n desc`,
      );
      return list.map((x) => {
        const attempts = num(x.attempts);
        return {
          id: String(x.id),
          name: String(x.name),
          status: String(x.status),
          purpose: String(x.purpose),
          contacts: num(x.contacts),
          pending: num(x.pending),
          done: num(x.done),
          exhausted: num(x.exhausted),
          dnc: num(x.dnc),
          attempts,
          connected: num(x.connected),
          connectRate: attempts ? num(x.connected) / attempts : null,
          dispositions: disp
            .filter((d) => d.campaign_id === x.id)
            .map((d) => ({ code: String(d.code), label: String(d.label), count: num(d.n) })),
        };
      });
    });
  }

  /** Cases created in the range and how their SLA targets went. */
  async sla(r: ReportRange): Promise<SlaReport> {
    return this.inRange(r, async (tx, { from, to, tz }) => {
      const agg = (key: SQL) => sql`
        select ${key} as k,
               count(*) as created,
               count(*) filter (where resolved_at is not null) as resolved,
               count(*) filter (where first_responded_at is not null and first_responded_at <= first_response_due_at) as fr_met,
               count(*) filter (where first_responded_at is not null or first_response_due_at < now()) as fr_total,
               count(*) filter (where resolved_at is not null and resolved_at <= resolution_due_at) as res_met,
               count(*) filter (where resolved_at is not null
                                   or (sla_paused_at is null and resolution_due_at < now())) as res_total,
               avg(extract(epoch from (resolved_at - created_at)) / 60) filter (where resolved_at is not null) as avg_min
          from cases where created_at >= ${from} and created_at < ${to}
         group by 1`;
      const toRow = (x: Row, key: string, label: string): SlaReportRow => ({
        key,
        label,
        created: num(x.created),
        resolved: num(x.resolved),
        firstResponseMet: num(x.fr_met),
        firstResponseTotal: num(x.fr_total),
        resolutionMet: num(x.res_met),
        resolutionTotal: num(x.res_total),
        avgResolutionMin: x.avg_min == null ? null : Math.round(num(x.avg_min)),
      });
      const [total] = await rows(tx, agg(sql`'all'`));
      const byPriority = await rows(tx, agg(sql`priority`));
      const byCategory = await rows(tx, agg(sql`coalesce(category, '')`));
      const [open] = await rows(
        tx,
        sql`select count(*) as n from cases
             where status in ('new', 'open', 'pending') and created_at >= ${from} and created_at < ${to}
               and ((sla_paused_at is null and resolution_due_at < now())
                    or (first_responded_at is null and first_response_due_at < now()))`,
      );
      const byDay = await rows(
        tx,
        sql`select d, sum(created) as created, sum(resolved) as resolved from (
              select to_char((created_at at time zone ${tz})::date, 'YYYY-MM-DD') as d, 1 as created, 0 as resolved
                from cases where created_at >= ${from} and created_at < ${to}
              union all
              select to_char((resolved_at at time zone ${tz})::date, 'YYYY-MM-DD'), 0, 1
                from cases where resolved_at >= ${from} and resolved_at < ${to}
            ) x group by d order by d`,
      );
      const empty: Row = {};
      return {
        range: r,
        totals: { ...toRow(total ?? empty, 'all', 'Tất cả'), openBreached: num(open?.n) },
        byPriority: CASE_PRIORITIES.map((p) => {
          const x = byPriority.find((y) => y.k === p) ?? empty;
          return toRow(x, p, PRIORITY_LABEL[p]) as SlaReportRow & { key: CasePriority };
        }).reverse(),
        byCategory: byCategory
          .map((x) => toRow(x, String(x.k), String(x.k) || '(Chưa phân loại)'))
          .sort((a, b) => b.created - a.created),
        byDay: byDay.map((x) => ({ date: String(x.d), created: num(x.created), resolved: num(x.resolved) })),
      };
    });
  }

  /** Converts the local date range to instants in the tenant's time zone and runs `fn`. */
  private inRange<T>(r: ReportRange, fn: (tx: Tx, b: { from: SQL; to: SQL; tz: string }) => Promise<T>): Promise<T> {
    const days = rangeDays(r);
    if (!Number.isFinite(days) || days < 1) throw new BadRequestException('Khoảng ngày không hợp lệ');
    if (days > REPORT_MAX_DAYS) throw new BadRequestException(`Khoảng ngày tối đa ${REPORT_MAX_DAYS} ngày`);
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [t] = await rows<{ tz: string }>(tx, sql`select timezone as tz from tenants where id = ${p.tenant.id}`);
      const tz = t?.tz ?? 'Asia/Ho_Chi_Minh';
      const from = sql`((${r.from}::date)::timestamp at time zone ${tz})`;
      const to = sql`(((${r.to}::date) + 1)::timestamp at time zone ${tz})`;
      return fn(tx, { from, to, tz });
    });
  }
}
