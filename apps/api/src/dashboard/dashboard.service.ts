import { Injectable } from '@nestjs/common';
import {
  CASE_STATUSES,
  PRESENCE_TTL_SEC,
  type AgentBoardRow,
  type CaseStatus,
  type QueueBoardRow,
  type RealtimeDashboard,
} from '@crm/shared';
import { sql } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';

/** Contacts still "live" after this long are treated as abandoned by a closed browser. */
const LIVE_WINDOW = sql`interval '4 hours'`;

type Row = Record<string, unknown>;
const num = (v: unknown): number => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));
const isoOrNull = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());

async function rows<T extends Row>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  const res = await tx.execute(q);
  return res.rows as T[];
}

@Injectable()
export class DashboardService {
  constructor(private readonly tenantDb: TenantDb) {}

  async presence(state: string): Promise<void> {
    const p = requirePrincipal();
    await this.tenantDb.run((tx) =>
      tx.execute(sql`
        insert into agent_presence (tenant_id, user_id, state)
        values (${p.tenant.id}, ${p.userId}, ${state})
        on conflict (tenant_id, user_id) do update set
          state_since = case when agent_presence.state = excluded.state then agent_presence.state_since else now() end,
          state = excluded.state,
          updated_at = now()`),
    );
  }

  async realtime(): Promise<RealtimeDashboard> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [{ tz, day_start }] = await rows<{ tz: string; day_start: Date }>(
        tx,
        sql`select timezone as tz,
                   (date_trunc('day', now() at time zone timezone) at time zone timezone) as day_start
              from tenants where id = ${p.tenant.id}`,
      );
      const since = sql`${new Date(day_start).toISOString()}::timestamptz`;

      const [t] = await rows(
        tx,
        sql`select count(*) as total,
                   count(*) filter (where direction = 'INBOUND') as inbound,
                   count(*) filter (where direction = 'OUTBOUND') as outbound,
                   count(*) filter (where connected_at is not null) as answered,
                   count(*) filter (where state = 'missed') as missed,
                   round(avg(duration_sec) filter (where state = 'ended')) as avg_handle,
                   count(disposition_id) filter (where connected_at is not null) as disposed
              from interactions where started_at >= ${since}`,
      );
      const [{ active }] = await rows(
        tx,
        sql`select count(*) as active from interactions
             where state in ('incoming', 'connected') and started_at > now() - ${LIVE_WINDOW}`,
      );
      const hours = await rows(
        tx,
        sql`select extract(hour from started_at at time zone ${tz})::int as hour,
                   count(*) filter (where direction <> 'OUTBOUND') as inbound,
                   count(*) filter (where direction = 'OUTBOUND') as outbound,
                   count(*) filter (where state = 'missed') as missed
              from interactions where started_at >= ${since}
             group by 1 order by 1`,
      );
      const top = await rows(
        tx,
        sql`select d.label, count(*) as n from interactions i join dispositions d on d.id = i.disposition_id
             where i.started_at >= ${since} group by d.label order by n desc, d.label limit 5`,
      );

      const caseStatus = await rows(tx, sql`select status, count(*) as n from cases group by status`);
      const [cs] = await rows(
        tx,
        sql`select
              count(*) filter (where assignee_user_id is null) as unassigned,
              count(*) filter (where (sla_paused_at is null and resolution_due_at < now())
                                  or (first_responded_at is null and first_response_due_at < now())) as breached,
              count(*) filter (where sla_paused_at is null and resolution_due_at >= now()
                                  and (first_responded_at is not null or first_response_due_at >= now())
                                  and resolution_due_at - now()
                                      <= least(interval '1 hour', (resolution_due_at - created_at) * 0.2)) as at_risk
            from cases where status in ('new', 'open', 'pending')`,
      );
      const [cd] = await rows(
        tx,
        sql`select (select count(*) from cases where created_at >= ${since}) as created,
                   (select count(*) from cases where resolved_at >= ${since}) as resolved`,
      );

      const agents = await rows(
        tx,
        sql`select u.id, coalesce(u.display_name, u.email, u.id::text) as name,
                   ap.state, ap.state_since,
                   (ap.updated_at > now() - make_interval(secs => ${PRESENCE_TTL_SEC})) as online,
                   live.id as live_id, live.state as live_state, live.direction as live_direction,
                   live.started_at as live_started, c.full_name as live_customer,
                   coalesce(today.n, 0) as handled, today.aht
              from users u
              left join agent_presence ap on ap.user_id = u.id
              left join lateral (
                select i.id, i.state, i.direction, i.started_at, i.customer_id from interactions i
                 where i.agent_user_id = u.id and i.state in ('incoming', 'connected')
                   and i.started_at > now() - ${LIVE_WINDOW}
                 order by i.started_at desc limit 1) live on true
              left join customers c on c.id = live.customer_id
              left join lateral (
                select count(*) as n, round(avg(i.duration_sec)) as aht from interactions i
                 where i.agent_user_id = u.id and i.state = 'ended' and i.started_at >= ${since}) today on true
             -- Agents and supervisors, plus anyone else who has used the softphone.
             where u.roles && array['agent', 'supervisor']::text[] or ap.user_id is not null
             order by (ap.updated_at > now() - make_interval(secs => ${PRESENCE_TTL_SEC})) desc nulls last, name`,
      );

      const queues = await rows(
        tx,
        sql`select ci.name as instance_name, q.* from connect_queue_metrics q
              join connect_instances ci on ci.id = q.connect_instance_id
             order by ci.name, q.queue_name`,
      );
      const instances = await rows(
        tx,
        sql`select name, metrics_collected_at, metrics_error from connect_instances order by name`,
      );

      const answered = num(t.answered);
      const byStatus = Object.fromEntries(CASE_STATUSES.map((s) => [s, 0])) as Record<CaseStatus, number>;
      for (const r of caseStatus) byStatus[r.status as CaseStatus] = num(r.n);

      return {
        generatedAt: new Date().toISOString(),
        timezone: tz,
        today: {
          total: num(t.total),
          inbound: num(t.inbound),
          outbound: num(t.outbound),
          answered,
          missed: num(t.missed),
          activeNow: num(active),
          avgHandleSec: numOrNull(t.avg_handle),
          dispositionRate: answered ? num(t.disposed) / answered : null,
          byHour: hours.map((h) => ({
            hour: num(h.hour),
            inbound: num(h.inbound),
            outbound: num(h.outbound),
            missed: num(h.missed),
          })),
          topDispositions: top.map((r) => ({ label: String(r.label), count: num(r.n) })),
        },
        cases: {
          open: byStatus.new + byStatus.open + byStatus.pending,
          byStatus,
          unassigned: num(cs.unassigned),
          breached: num(cs.breached),
          atRisk: num(cs.at_risk),
          createdToday: num(cd.created),
          resolvedToday: num(cd.resolved),
        },
        agents: agents.map(
          (a): AgentBoardRow => ({
            userId: String(a.id),
            name: String(a.name),
            state: a.online ? String(a.state) : 'Offline',
            stateSince: a.online ? isoOrNull(a.state_since) : null,
            online: !!a.online,
            activeContact: a.live_id
              ? {
                  interactionId: String(a.live_id),
                  state: a.live_state as 'incoming' | 'connected',
                  direction: String(a.live_direction),
                  customerName: (a.live_customer as string | null) ?? null,
                  startedAt: isoOrNull(a.live_started)!,
                }
              : null,
            handledToday: num(a.handled),
            avgHandleSecToday: numOrNull(a.aht),
          }),
        ),
        queues: queues.map(
          (q): QueueBoardRow => ({
            instanceName: String(q.instance_name),
            queueId: String(q.queue_id),
            queueName: String(q.queue_name),
            agentsOnline: num(q.agents_online),
            agentsAvailable: num(q.agents_available),
            agentsOnContact: num(q.agents_on_contact),
            agentsAfterContactWork: num(q.agents_after_contact_work),
            contactsInQueue: num(q.contacts_in_queue),
            oldestContactAgeSec: numOrNull(q.oldest_contact_age_sec),
            collectedAt: isoOrNull(q.collected_at)!,
          }),
        ),
        connect: instances.map((i) => ({
          instanceName: String(i.name),
          collectedAt: isoOrNull(i.metrics_collected_at),
          error: (i.metrics_error as string | null) ?? null,
        })),
      };
    });
  }
}
