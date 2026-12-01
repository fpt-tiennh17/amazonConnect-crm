import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  computeQaScore,
  hasPermission,
  Permission,
  type Channel,
  type QaAnswers,
  type QaCandidate,
  type QaEvaluationDto,
  type QaEvaluationSummary,
  type QaFormDto,
  type QaSection,
  type QaStatus,
} from '@crm/shared';
import { sql, type SQL } from 'drizzle-orm';
import { requirePrincipal, type Principal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { QaCandidatesParsed, QaEvaluationParsed, QaFormParsed, QaListParsed } from './qa.schema';

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const num = (v: unknown) => (v == null ? null : Number(v));

async function rows<T extends Row = Row>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)).rows as T[];
}

const evaluates = (p: Principal) => hasPermission(p.roles, Permission.QaEvaluate);

const SUMMARY_SELECT = sql`
  select e.*, i.started_at as i_started, i.channel as i_channel,
         c.full_name as customer_name,
         coalesce(ag.display_name, ag.email) as agent_name,
         coalesce(ev.display_name, ev.email) as evaluator_name
    from qa_evaluations e
    join interactions i on i.id = e.interaction_id
    left join customers c on c.id = i.customer_id
    left join users ag on ag.id = e.agent_user_id
    left join users ev on ev.id = e.evaluator_id`;

function toSummary(r: Row): QaEvaluationSummary {
  const snap = r.form_snapshot as { name: string };
  return {
    id: String(r.id),
    interactionId: String(r.interaction_id),
    interactionStartedAt: iso(r.i_started)!,
    channel: r.i_channel as Channel,
    customerName: (r.customer_name as string) ?? null,
    agent: r.agent_user_id ? { id: String(r.agent_user_id), name: String(r.agent_name ?? '—') } : null,
    evaluator: { id: String(r.evaluator_id), name: String(r.evaluator_name ?? '—') },
    formName: snap?.name ?? '—',
    score: num(r.score),
    criticalFailed: Boolean(r.critical_failed),
    status: r.status as QaStatus,
    submittedAt: iso(r.submitted_at),
    updatedAt: iso(r.updated_at)!,
  };
}

/**
 * Quality assurance: scorecards, evaluations of interactions, the agent's acknowledgement
 * or dispute. Agents only ever see their own submitted evaluations.
 */
@Injectable()
export class QaService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------- forms

  async forms(): Promise<QaFormDto[]> {
    return this.tenantDb.run(async (tx) => {
      const list = await rows(
        tx,
        sql`select f.*, (select count(*) from qa_evaluations e where e.form_id = f.id) as n
              from qa_forms f order by f.active desc, f.name`,
      );
      return list.map((f) => this.toForm(f));
    });
  }

  async createForm(input: QaFormParsed): Promise<QaFormDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [f] = await rows(
        tx,
        sql`insert into qa_forms (tenant_id, name, description, sections, active, created_by)
            values (${p.tenant.id}, ${input.name}, ${input.description ?? null}, ${JSON.stringify(input.sections)}::jsonb,
                    ${input.active}, ${p.userId})
            returning *, 0 as n`,
      );
      return this.toForm(f);
    });
  }

  /** Past evaluations keep their own snapshot, so editing a form is always safe. */
  async updateForm(id: string, input: QaFormParsed): Promise<QaFormDto> {
    return this.tenantDb.run(async (tx) => {
      const [f] = await rows(
        tx,
        sql`update qa_forms set name = ${input.name}, description = ${input.description ?? null},
                   sections = ${JSON.stringify(input.sections)}::jsonb, active = ${input.active}, updated_at = now()
             where id = ${id}::uuid
            returning *, (select count(*) from qa_evaluations e where e.form_id = qa_forms.id) as n`,
      );
      if (!f) throw new NotFoundException('Không tìm thấy phiếu chấm');
      return this.toForm(f);
    });
  }

  async deleteForm(id: string): Promise<{ id: string }> {
    return this.tenantDb.run(async (tx) => {
      const [used] = await rows(tx, sql`select count(*) as n from qa_evaluations where form_id = ${id}::uuid`);
      if (Number(used?.n) > 0) {
        throw new BadRequestException('Phiếu đã được dùng để chấm điểm: hãy chuyển sang "Ngừng dùng" thay vì xóa');
      }
      const del = await rows(tx, sql`delete from qa_forms where id = ${id}::uuid returning id`);
      if (!del.length) throw new NotFoundException('Không tìm thấy phiếu chấm');
      return { id };
    });
  }

  // ---------------------------------------------------------------- sampling

  /** Ended, answered interactions in the range, optionally random or not yet evaluated. */
  async candidates(q: QaCandidatesParsed): Promise<QaCandidate[]> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [t] = await rows<{ tz: string }>(tx, sql`select timezone as tz from tenants where id = ${p.tenant.id}`);
      const tz = t?.tz ?? 'Asia/Ho_Chi_Minh';
      const where: SQL[] = [
        sql`i.started_at >= ((${q.from}::date)::timestamp at time zone ${tz})`,
        sql`i.started_at < (((${q.to}::date) + 1)::timestamp at time zone ${tz})`,
        sql`i.state = 'ended'`,
        sql`i.connected_at is not null`,
        sql`i.agent_user_id is not null`,
      ];
      if (q.agentId) where.push(sql`i.agent_user_id = ${q.agentId}::uuid`);
      if (q.channel) where.push(sql`i.channel = ${q.channel}`);
      if (q.unevaluated) where.push(sql`not exists (select 1 from qa_evaluations e where e.interaction_id = i.id)`);
      const list = await rows(
        tx,
        sql`select i.id, i.started_at, i.channel, i.direction, i.duration_sec, i.agent_user_id,
                   coalesce(u.display_name, u.email) as agent_name, c.full_name as customer_name, d.label as disposition,
                   i.recording_location is not null as has_recording,
                   (select count(*) from qa_evaluations e where e.interaction_id = i.id) as evals
              from interactions i
              left join users u on u.id = i.agent_user_id
              left join customers c on c.id = i.customer_id
              left join dispositions d on d.id = i.disposition_id
             where ${sql.join(where, sql` and `)}
             order by ${q.random ? sql`random()` : sql`i.started_at desc`}
             limit ${q.limit}`,
      );
      return list.map((r) => ({
        interactionId: String(r.id),
        startedAt: iso(r.started_at)!,
        channel: r.channel as Channel,
        direction: String(r.direction),
        durationSec: num(r.duration_sec),
        agent: r.agent_user_id ? { id: String(r.agent_user_id), name: String(r.agent_name ?? '—') } : null,
        customerName: (r.customer_name as string) ?? null,
        dispositionLabel: (r.disposition as string) ?? null,
        hasRecording: Boolean(r.has_recording),
        evaluations: Number(r.evals),
      }));
    });
  }

  // ---------------------------------------------------------------- evaluations

  async list(q: QaListParsed): Promise<QaEvaluationSummary[]> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const where: SQL[] = [sql`true`];
      if (!evaluates(p)) where.push(sql`e.agent_user_id = ${p.userId}::uuid and e.status <> 'draft'`);
      if (q.status) where.push(sql`e.status = ${q.status}`);
      if (q.agentId) where.push(sql`e.agent_user_id = ${q.agentId}::uuid`);
      if (q.mine) where.push(sql`e.evaluator_id = ${p.userId}::uuid`);
      const list = await rows(
        tx,
        sql`${SUMMARY_SELECT} where ${sql.join(where, sql` and `)} order by e.updated_at desc limit ${q.limit}`,
      );
      return list.map(toSummary);
    });
  }

  /** The current user's own evaluations (as the evaluated agent). */
  async mine(): Promise<QaEvaluationSummary[]> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) =>
      (
        await rows(
          tx,
          sql`${SUMMARY_SELECT} where e.agent_user_id = ${p.userId}::uuid and e.status <> 'draft'
               order by e.submitted_at desc nulls last limit 200`,
        )
      ).map(toSummary),
    );
  }

  async forInteraction(interactionId: string): Promise<QaEvaluationSummary[]> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const own = evaluates(p) ? sql`true` : sql`e.agent_user_id = ${p.userId}::uuid and e.status <> 'draft'`;
      return (
        await rows(tx, sql`${SUMMARY_SELECT} where e.interaction_id = ${interactionId}::uuid and ${own} order by e.created_at`)
      ).map(toSummary);
    });
  }

  async get(id: string): Promise<QaEvaluationDto> {
    return this.tenantDb.run((tx) => this.getTx(tx, id));
  }

  async create(interactionId: string, formId: string): Promise<QaEvaluationDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [i] = await rows(tx, sql`select id, agent_user_id, state from interactions where id = ${interactionId}::uuid`);
      if (!i) throw new NotFoundException('Không tìm thấy tương tác');
      if (i.agent_user_id === p.userId) throw new ForbiddenException('Không tự chấm điểm tương tác của chính mình');
      const [f] = await rows(tx, sql`select * from qa_forms where id = ${formId}::uuid and active`);
      if (!f) throw new BadRequestException('Phiếu chấm không tồn tại hoặc đã ngừng dùng');
      const snapshot = { name: f.name, description: f.description, sections: f.sections };
      const [e] = await rows(
        tx,
        sql`insert into qa_evaluations (tenant_id, interaction_id, agent_user_id, evaluator_id, form_id, form_snapshot)
            values (${p.tenant.id}, ${interactionId}::uuid, ${(i.agent_user_id as string) ?? null}, ${p.userId}, ${formId}::uuid,
                    ${JSON.stringify(snapshot)}::jsonb)
            returning id`,
      );
      return this.getTx(tx, String(e.id));
    });
  }

  async update(id: string, input: QaEvaluationParsed): Promise<QaEvaluationDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [e] = await rows(tx, sql`select * from qa_evaluations where id = ${id}::uuid for update`);
      if (!e) throw new NotFoundException('Không tìm thấy đánh giá');
      if (!this.canEdit(p, e)) throw new ForbiddenException('Đánh giá đã gửi, không sửa được');
      const sections = (e.form_snapshot as { sections: QaSection[] }).sections;
      const known = new Set(sections.flatMap((s) => s.criteria.map((c) => c.id)));
      const answers: QaAnswers = {};
      for (const [k, v] of Object.entries(input.answers)) if (known.has(k)) answers[k] = { value: v.value, note: v.note ?? null };
      const r = computeQaScore(sections, answers);
      if (input.submit && r.unanswered.length) {
        throw new BadRequestException(`Còn ${r.unanswered.length} tiêu chí chưa chấm`);
      }
      const wasDisputed = e.status === 'disputed';
      await tx.execute(sql`
        update qa_evaluations set answers = ${JSON.stringify(answers)}::jsonb, score = ${r.score},
               critical_failed = ${r.criticalFailed}, comment = ${input.comment ?? null},
               status = ${input.submit ? 'submitted' : (e.status as string)},
               submitted_at = case when ${input.submit} then now() else submitted_at end,
               agent_comment = case when ${input.submit} and status <> 'disputed' then null else agent_comment end,
               updated_at = now()
         where id = ${id}::uuid`);
      if (input.submit && e.agent_user_id) {
        await this.notifications.notifyTx(tx, [e.agent_user_id as string], {
          kind: 'qa_submitted',
          title: wasDisputed ? 'Đánh giá QA đã được xem xét lại' : 'Bạn có đánh giá QA mới',
          body: r.criticalFailed ? 'Có lỗi nghiêm trọng' : `Điểm ${r.score ?? '—'}`,
          link: `/qa/evaluations/${id}`,
        });
      }
      return this.getTx(tx, id);
    });
  }

  async respond(id: string, action: 'acknowledge' | 'dispute', comment: string | null): Promise<QaEvaluationDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [e] = await rows(tx, sql`select * from qa_evaluations where id = ${id}::uuid for update`);
      if (!e || e.agent_user_id !== p.userId) throw new NotFoundException('Không tìm thấy đánh giá');
      if (e.status !== 'submitted') throw new BadRequestException('Đánh giá này không chờ phản hồi');
      await tx.execute(sql`
        update qa_evaluations set status = ${action === 'acknowledge' ? 'acknowledged' : 'disputed'},
               agent_comment = ${comment}, responded_at = now(), updated_at = now()
         where id = ${id}::uuid`);
      if (action === 'dispute') {
        await this.notifications.notifyTx(tx, [e.evaluator_id as string], {
          kind: 'qa_disputed',
          title: 'Agent khiếu nại một đánh giá QA',
          body: comment,
          link: `/qa/evaluations/${id}`,
        });
      }
      return this.getTx(tx, id);
    });
  }

  async remove(id: string): Promise<{ id: string }> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      const [e] = await rows(tx, sql`select * from qa_evaluations where id = ${id}::uuid`);
      if (!e) throw new NotFoundException('Không tìm thấy đánh giá');
      if (e.status !== 'draft' || (e.evaluator_id !== p.userId && !evaluates(p))) {
        throw new ForbiddenException('Chỉ xóa được bản nháp');
      }
      await tx.execute(sql`delete from qa_evaluations where id = ${id}::uuid`);
      return { id };
    });
  }

  // ----------------------------------------------------------------

  private canEdit(p: Principal, e: Row): boolean {
    return evaluates(p) && (e.status === 'draft' || e.status === 'disputed') && e.agent_user_id !== p.userId;
  }

  private async getTx(tx: Tx, id: string): Promise<QaEvaluationDto> {
    const p = requirePrincipal();
    const [r] = await rows(tx, sql`${SUMMARY_SELECT} where e.id = ${id}::uuid`);
    const mineAsAgent = r && r.agent_user_id === p.userId;
    if (!r || (!evaluates(p) && !(mineAsAgent && r.status !== 'draft'))) {
      throw new NotFoundException('Không tìm thấy đánh giá');
    }
    const snap = r.form_snapshot as { sections: QaSection[] };
    return {
      ...toSummary(r),
      formId: (r.form_id as string) ?? null,
      sections: snap.sections,
      answers: (r.answers as QaAnswers) ?? {},
      comment: (r.comment as string) ?? null,
      agentComment: (r.agent_comment as string) ?? null,
      respondedAt: iso(r.responded_at),
      can: { edit: this.canEdit(p, r), respond: !!mineAsAgent && r.status === 'submitted' },
    };
  }

  private toForm(f: Row): QaFormDto {
    return {
      id: String(f.id),
      name: String(f.name),
      description: (f.description as string) ?? null,
      active: Boolean(f.active),
      sections: f.sections as QaSection[],
      evaluationCount: Number(f.n ?? 0),
      createdAt: iso(f.created_at)!,
      updatedAt: iso(f.updated_at)!,
    };
  }
}
