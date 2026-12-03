import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import type { ContactAnalysis, Sentiment } from '@crm/shared';
import { sql } from 'drizzle-orm';
import { loadConfig } from '../config/config';
import { explainAwsError } from '../connect-instances/connectivity.service';
import { requirePrincipal } from '../context/request-context';
import { TenantDb } from '../db/tenant-db.service';
import { parseRecordingLocation } from '../recordings/ticket';

/** A cached "not found" is retried after this long (Contact Lens output can take minutes). */
const NOT_FOUND_RETRY_MS = 10 * 60_000;

interface LensFile {
  Participants?: { ParticipantId: string; ParticipantRole: string }[];
  Transcript?: {
    ParticipantId: string;
    Content: string;
    BeginOffsetMillis?: number;
    EndOffsetMillis?: number;
    Sentiment?: string;
  }[];
  ConversationCharacteristics?: {
    Sentiment?: { OverallSentiment?: Record<string, number> };
    TalkTime?: { TotalTimeMillis?: number; DetailsByParticipant?: Record<string, { TotalTimeMillis?: number }> };
    NonTalkTime?: { TotalTimeMillis?: number };
    Interruptions?: { TotalCount?: number };
  };
  Categories?: { MatchedCategories?: string[] };
}

const SENTIMENTS = new Set(['POSITIVE', 'NEUTRAL', 'NEGATIVE', 'MIXED']);

/** Turns a Contact Lens post-call analysis file into the CRM's shape. */
export function parseContactLens(raw: LensFile, redacted: boolean): Omit<ContactAnalysis, 'status' | 'message' | 'fetchedAt'> {
  const roles = new Map((raw.Participants ?? []).map((p) => [p.ParticipantId, p.ParticipantRole]));
  const role = (id: string): 'AGENT' | 'CUSTOMER' | 'OTHER' => {
    const r = (roles.get(id) ?? id).toUpperCase();
    return r === 'AGENT' || r === 'CUSTOMER' ? r : 'OTHER';
  };
  const cc = raw.ConversationCharacteristics ?? {};
  const overall = cc.Sentiment?.OverallSentiment ?? {};
  const byRole = (r: 'AGENT' | 'CUSTOMER', m: Record<string, number> | undefined): number | null => {
    if (!m) return null;
    for (const [k, v] of Object.entries(m)) if (role(k) === r) return typeof v === 'number' ? v : null;
    return null;
  };
  const talk = cc.TalkTime?.DetailsByParticipant ?? {};
  const talkBy = (r: 'AGENT' | 'CUSTOMER') => {
    for (const [k, v] of Object.entries(talk)) if (role(k) === r) return v?.TotalTimeMillis ?? null;
    return null;
  };
  return {
    redacted,
    overallSentiment: { agent: byRole('AGENT', overall), customer: byRole('CUSTOMER', overall) },
    talkTime: { agentMs: talkBy('AGENT'), customerMs: talkBy('CUSTOMER'), totalMs: cc.TalkTime?.TotalTimeMillis ?? null },
    nonTalkTimeMs: cc.NonTalkTime?.TotalTimeMillis ?? null,
    interruptions: cc.Interruptions?.TotalCount ?? null,
    categories: raw.Categories?.MatchedCategories ?? [],
    transcript: (raw.Transcript ?? []).map((t) => ({
      participant: role(t.ParticipantId),
      content: t.Content,
      beginMs: t.BeginOffsetMillis ?? 0,
      endMs: t.EndOffsetMillis ?? t.BeginOffsetMillis ?? 0,
      sentiment: t.Sentiment && SENTIMENTS.has(t.Sentiment) ? (t.Sentiment as Sentiment) : null,
    })),
  };
}

/**
 * Candidate S3 prefixes of the analysis file. Contact Lens writes
 * Analysis/Voice[/Redacted]/YYYY/MM/DD/<contactId>_analysis_..., next to the recordings
 * (same root as ".../CallRecordings/").
 */
export function analysisPrefixes(contactId: string, startedAt: Date, recordingKey: string | null): { prefix: string; redacted: boolean }[] {
  const roots = new Set<string>(['']);
  const i = recordingKey?.indexOf('CallRecordings/') ?? -1;
  if (recordingKey && i >= 0) roots.add(recordingKey.slice(0, i));
  const days = [startedAt, new Date(startedAt.getTime() + 86_400_000)].map((d) => d.toISOString().slice(0, 10).replace(/-/g, '/'));
  const out: { prefix: string; redacted: boolean }[] = [];
  for (const root of roots) {
    for (const day of days) {
      out.push({ prefix: `${root}Analysis/Voice/Redacted/${day}/${contactId}_analysis_redacted_`, redacted: true });
      out.push({ prefix: `${root}Analysis/Voice/${day}/${contactId}_analysis_`, redacted: false });
    }
  }
  return out;
}

@Injectable()
export class ContactLensService {
  private readonly logger = new Logger(ContactLensService.name);
  private readonly clients = new Map<string, S3Client>();

  constructor(private readonly tenantDb: TenantDb) {}

  async get(interactionId: string, refresh = false): Promise<ContactAnalysis> {
    const p = requirePrincipal();
    const ctx = await this.tenantDb.run(async (tx) => {
      const res = await tx.execute(sql`
        select i.id, i.contact_id, i.channel, i.started_at, i.recording_location, i.simulated,
               ci.region, ci.recording_bucket,
               a.status as a_status, a.data as a_data, a.error as a_error, a.fetched_at as a_fetched, a.source_key
          from interactions i
          left join connect_instances ci on ci.id = i.connect_instance_id
          left join interaction_analyses a on a.interaction_id = i.id
         where i.id = ${interactionId}::uuid`);
      return res.rows[0] as Record<string, unknown> | undefined;
    });
    if (!ctx) throw new NotFoundException('Không tìm thấy tương tác');

    const unavailable = (message: string): ContactAnalysis => ({ ...EMPTY, status: 'unavailable', message });
    if (ctx.channel !== 'VOICE') return unavailable('Contact Lens chỉ phân tích cuộc gọi thoại.');
    if (ctx.simulated) return unavailable('Cuộc gọi giả lập không có phân tích Contact Lens.');

    const fresh =
      ctx.a_status === 'found' ||
      (ctx.a_status && Date.now() - new Date(ctx.a_fetched as string).getTime() < NOT_FOUND_RETRY_MS);
    if (ctx.a_status && fresh && !refresh) return this.fromCache(ctx);

    const bucket = String(ctx.recording_bucket ?? '').replace(/^s3:\/\//, '').split('/')[0];
    const rec = ctx.recording_location ? parseRecordingLocation(String(ctx.recording_location)) : null;
    const theBucket = bucket || rec?.bucket;
    if (!theBucket || !ctx.region) {
      return unavailable('Instance chưa cấu hình bucket ghi âm, nơi Contact Lens lưu kết quả phân tích.');
    }

    let result: { status: 'found' | 'not_found' | 'error'; key: string | null; data: unknown; error: string | null };
    try {
      result = await this.fetch(String(ctx.region), theBucket, String(ctx.contact_id), new Date(ctx.started_at as string), rec?.key ?? null);
    } catch (err) {
      const e = explainAwsError(err, 's3:ListBucket / s3:GetObject');
      this.logger.warn(`Contact Lens fetch failed for ${interactionId}: ${e.detail}`);
      result = { status: 'error', key: null, data: null, error: e.detail };
    }
    await this.tenantDb.run((tx) =>
      tx.execute(sql`
        insert into interaction_analyses (tenant_id, interaction_id, source_key, status, data, error, fetched_at)
        values (${p.tenant.id}, ${interactionId}::uuid, ${result.key}, ${result.status},
                ${result.data ? JSON.stringify(result.data) : null}::jsonb, ${result.error}, now())
        on conflict (interaction_id) do update set source_key = excluded.source_key, status = excluded.status,
          data = excluded.data, error = excluded.error, fetched_at = now()`),
    );
    return this.fromCache({
      a_status: result.status,
      a_data: result.data,
      a_error: result.error,
      a_fetched: new Date().toISOString(),
      source_key: result.key,
    });
  }

  private async fetch(region: string, bucket: string, contactId: string, startedAt: Date, recordingKey: string | null) {
    const s3 = this.s3(region);
    for (const { prefix, redacted } of analysisPrefixes(contactId, startedAt, recordingKey)) {
      const list = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 5 }));
      const key = (list.Contents ?? []).map((o) => o.Key!).filter(Boolean).sort().pop();
      if (!key) continue;
      const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      const text = await obj.Body!.transformToString('utf-8');
      const parsed = parseContactLens(JSON.parse(text) as LensFile, redacted);
      return { status: 'found' as const, key, data: parsed, error: null };
    }
    return { status: 'not_found' as const, key: null, data: null, error: null };
  }

  private fromCache(c: Record<string, unknown>): ContactAnalysis {
    const fetchedAt = c.a_fetched ? new Date(c.a_fetched as string).toISOString() : null;
    if (c.a_status === 'found' && c.a_data) {
      return { ...(c.a_data as Omit<ContactAnalysis, 'status' | 'message' | 'fetchedAt'>), status: 'found', message: null, fetchedAt };
    }
    if (c.a_status === 'error') return { ...EMPTY, status: 'error', message: String(c.a_error ?? 'Lỗi đọc S3'), fetchedAt };
    return {
      ...EMPTY,
      status: 'not_found',
      message: 'Chưa có kết quả Contact Lens cho cuộc gọi này (Contact Lens chưa bật cho luồng gọi, hoặc kết quả chưa xong).',
      fetchedAt,
    };
  }

  private s3(region: string): S3Client {
    let c = this.clients.get(region);
    if (!c) {
      const cfg = loadConfig();
      c = new S3Client({
        region,
        maxAttempts: 2,
        ...(cfg.CRM_S3_ENDPOINT ? { endpoint: cfg.CRM_S3_ENDPOINT } : {}),
        forcePathStyle: cfg.CRM_S3_FORCE_PATH_STYLE,
      });
      this.clients.set(region, c);
    }
    return c;
  }
}

const EMPTY: ContactAnalysis = {
  status: 'not_found',
  message: null,
  redacted: false,
  overallSentiment: { agent: null, customer: null },
  talkTime: { agentMs: null, customerMs: null, totalMs: null },
  nonTalkTimeMs: null,
  interruptions: null,
  categories: [],
  transcript: [],
  fetchedAt: null,
};
