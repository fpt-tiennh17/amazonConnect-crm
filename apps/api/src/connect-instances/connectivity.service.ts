import { Injectable, NotFoundException } from '@nestjs/common';
import {
  ConnectClient,
  DescribeInstanceCommand,
  GetCurrentMetricDataCommand,
  ListQueuesCommand,
} from '@aws-sdk/client-connect';
import { DescribeStreamSummaryCommand, KinesisClient } from '@aws-sdk/client-kinesis';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import type { CheckStatus, ConnectivityCheckItem, ConnectivityReport } from '@crm/shared';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { loadConfig } from '../config/config';
import { TenantDb } from '../db/tenant-db.service';
import { connectInstances, interactions } from '../db/schema';
import { parseRecordingLocation } from '../recordings/ticket';

const instanceIdFromArn = (arn: string) => /instance\/([^/]+)$/.exec(arn)?.[1] ?? arn;

/** Turns an AWS SDK error into a short Vietnamese explanation. */
export function explainAwsError(err: unknown, iamAction: string | null): { status: CheckStatus; detail: string } {
  const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const name = e?.name ?? 'Error';
  const msg = e?.message ?? String(err);
  if (name === 'CredentialsProviderError' || /Could not load credentials/i.test(msg)) {
    return { status: 'fail', detail: 'Máy chủ CRM chưa có AWS credentials (IAM role hoặc AWS_ACCESS_KEY_ID).' };
  }
  // Checked before the 403 rule: AWS also answers 403 for unknown or expired keys.
  if (
    /InvalidSignature|SignatureDoesNotMatch|UnrecognizedClient|InvalidClientTokenId|ExpiredToken|InvalidAccessKeyId/i.test(name) ||
    /security token included in the request is (invalid|expired)/i.test(msg)
  ) {
    return { status: 'fail', detail: `AWS credentials không hợp lệ hoặc đã hết hạn (${name}).` };
  }
  if (/AccessDenied|UnauthorizedOperation|NotAuthorized/i.test(name) || e?.$metadata?.httpStatusCode === 403) {
    return { status: 'fail', detail: `Thiếu quyền IAM${iamAction ? ` ${iamAction}` : ''}: ${msg}` };
  }
  if (/ResourceNotFound|NoSuchBucket|NotFound/i.test(name)) {
    return { status: 'fail', detail: `Không tìm thấy tài nguyên: ${msg}` };
  }
  if (name === 'NoSuchKey') return { status: 'warn', detail: 'Có quyền đọc bucket nhưng tệp ghi âm mẫu không còn.' };
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|TimeoutError|NetworkingError/i.test(`${name} ${msg}`)) {
    return { status: 'fail', detail: `Không kết nối được tới AWS: ${msg}` };
  }
  return { status: 'fail', detail: `${name}: ${msg}` };
}

interface Probe {
  key: string;
  label: string;
  usedBy: string;
  iamAction: string | null;
  run: () => Promise<{ status?: CheckStatus; detail: string } | string>;
}

/**
 * Read-only probes of everything the CRM needs from AWS for one Connect instance.
 * Runs with the API's credentials; the worker uses the same ones in the default
 * Docker Compose setup.
 */
@Injectable()
export class ConnectivityService {
  constructor(private readonly tenantDb: TenantDb) {}

  async check(id: string): Promise<ConnectivityReport> {
    const inst = await this.tenantDb.run(async (tx) => {
      const [row] = await tx.select().from(connectInstances).where(eq(connectInstances.id, id)).limit(1);
      if (!row) return null;
      const [rec] = await tx
        .select({ location: interactions.recordingLocation })
        .from(interactions)
        .where(and(eq(interactions.connectInstanceId, id), isNotNull(interactions.recordingLocation)))
        .orderBy(desc(interactions.startedAt))
        .limit(1);
      return { ...row, sampleRecording: rec?.location ?? null };
    });
    if (!inst) throw new NotFoundException('Không tìm thấy instance');

    const cfg = loadConfig();
    const region = inst.region;
    const connect = new ConnectClient({ region, maxAttempts: 1 });
    const instanceId = instanceIdFromArn(inst.instanceArn);
    let identity: string | null = null;
    let firstQueue: { id: string; name: string } | null = null;

    const probes: Probe[] = [
      {
        key: 'identity',
        label: 'AWS credentials',
        usedBy: 'Mọi tích hợp AWS',
        iamAction: 'sts:GetCallerIdentity',
        run: async () => {
          const r = await new STSClient({ region, maxAttempts: 1 }).send(new GetCallerIdentityCommand({}));
          identity = r.Arn ?? null;
          return `Đang chạy với ${r.Arn} (tài khoản ${r.Account})`;
        },
      },
      {
        key: 'instance',
        label: 'Instance Amazon Connect',
        usedBy: 'Cấu hình chung',
        iamAction: 'connect:DescribeInstance',
        run: async () => {
          const r = await connect.send(new DescribeInstanceCommand({ InstanceId: instanceId }));
          const i = r.Instance;
          const status = i?.InstanceStatus === 'ACTIVE' ? 'ok' : 'warn';
          return {
            status,
            detail: `${i?.InstanceAlias ?? instanceId}: ${i?.InstanceStatus ?? '?'}, gọi vào ${
              i?.InboundCallsEnabled ? 'bật' : 'tắt'
            }, gọi ra ${i?.OutboundCallsEnabled ? 'bật' : 'tắt'}`,
          };
        },
      },
      {
        key: 'queues',
        label: 'Danh sách hàng chờ',
        usedBy: 'Dashboard, dialer',
        iamAction: 'connect:ListQueues',
        run: async () => {
          const r = await connect.send(
            new ListQueuesCommand({ InstanceId: instanceId, QueueTypes: ['STANDARD'], MaxResults: 100 }),
          );
          const qs = r.QueueSummaryList ?? [];
          if (qs[0]?.Id) firstQueue = { id: qs[0].Id, name: qs[0].Name ?? qs[0].Id };
          return qs.length
            ? `${qs.length} hàng chờ: ${qs.slice(0, 5).map((q) => q.Name).join(', ')}${qs.length > 5 ? '…' : ''}`
            : { status: 'warn', detail: 'Instance chưa có hàng chờ STANDARD nào.' };
        },
      },
      {
        key: 'metrics',
        label: 'Số liệu thời gian thực',
        usedBy: 'Dashboard, dialer (đếm agent rảnh)',
        iamAction: 'connect:GetCurrentMetricData',
        run: async () => {
          const q = firstQueue as { id: string; name: string } | null;
          if (!q) return { status: 'skipped', detail: 'Bỏ qua vì chưa lấy được hàng chờ nào.' };
          const r = await connect.send(
            new GetCurrentMetricDataCommand({
              InstanceId: instanceId,
              Filters: { Queues: [q.id], Channels: ['VOICE'] },
              CurrentMetrics: [
                { Name: 'AGENTS_AVAILABLE', Unit: 'COUNT' },
                { Name: 'CONTACTS_IN_QUEUE', Unit: 'COUNT' },
              ],
            }),
          );
          const vals = (r.MetricResults?.[0]?.Collections ?? [])
            .map((c) => `${c.Metric?.Name}=${c.Value ?? 0}`)
            .join(', ');
          return `Hàng chờ ${q.name}: ${vals || 'không có agent/cuộc gọi'}`;
        },
      },
      {
        key: 'ctr',
        label: 'Kinesis stream CTR',
        usedBy: 'Lịch sử cuộc gọi (worker)',
        iamAction: 'kinesis:DescribeStreamSummary',
        run: async () => {
          if (!inst.ctrStreamArn) return { status: 'skipped', detail: 'Chưa cấu hình CTR stream.' };
          const r = await new KinesisClient({ region, maxAttempts: 1 }).send(
            new DescribeStreamSummaryCommand({ StreamARN: inst.ctrStreamArn }),
          );
          const s = r.StreamDescriptionSummary;
          return {
            status: s?.StreamStatus === 'ACTIVE' ? 'ok' : 'warn',
            detail: `${s?.StreamName}: ${s?.StreamStatus}, ${s?.OpenShardCount ?? '?'} shard. Worker cần thêm kinesis:ListShards, GetShardIterator, GetRecords.`,
          };
        },
      },
      {
        key: 'recording',
        label: 'Đọc ghi âm từ S3',
        usedBy: 'Nghe ghi âm',
        iamAction: 's3:GetObject',
        run: async () => {
          if (!inst.recordingBucket) return { status: 'skipped', detail: 'Chưa cấu hình bucket ghi âm.' };
          const loc = inst.sampleRecording ? parseRecordingLocation(inst.sampleRecording) : null;
          if (!loc) {
            return { status: 'skipped', detail: 'Chưa có cuộc gọi nào có ghi âm để thử đọc. Kiểm tra lại sau cuộc gọi đầu tiên.' };
          }
          const s3 = new S3Client({
            region,
            maxAttempts: 1,
            ...(cfg.CRM_S3_ENDPOINT ? { endpoint: cfg.CRM_S3_ENDPOINT } : {}),
            forcePathStyle: cfg.CRM_S3_FORCE_PATH_STYLE,
          });
          const r = await s3.send(new GetObjectCommand({ Bucket: loc.bucket, Key: loc.key, Range: 'bytes=0-0' }));
          await r.Body?.transformToByteArray().catch(() => undefined);
          return `Đọc được ghi âm mẫu trong bucket ${loc.bucket}${r.ServerSideEncryption === 'aws:kms' ? ' (KMS: có kms:Decrypt)' : ''}.`;
        },
      },
    ];

    const items: ConnectivityCheckItem[] = [];
    for (const p of probes) {
      const started = Date.now();
      let status: CheckStatus = 'ok';
      let detail = '';
      try {
        const r = await p.run();
        if (typeof r === 'string') detail = r;
        else {
          status = r.status ?? 'ok';
          detail = r.detail;
        }
      } catch (err) {
        ({ status, detail } = explainAwsError(err, p.iamAction));
      }
      items.push({ key: p.key, label: p.label, usedBy: p.usedBy, iamAction: p.iamAction, status, detail, durationMs: Date.now() - started });
      // Without credentials every other probe fails the same way.
      if (p.key === 'identity' && status === 'fail') {
        for (const rest of probes.slice(1)) {
          items.push({ ...pick(rest), status: 'skipped', detail: 'Bỏ qua vì chưa có AWS credentials hợp lệ.', durationMs: 0 });
        }
        break;
      }
    }

    return {
      instanceId: id,
      checkedAt: new Date().toISOString(),
      identity,
      items,
      notChecked: [
        {
          label: 'Dialer gọi ra',
          iamAction: 'connect:StartOutboundVoiceContact, connect:DescribeContact',
          reason: 'Thử sẽ tạo cuộc gọi thật. Chạy một chiến dịch thử với số nội bộ.',
        },
        {
          label: 'Tạo Task',
          iamAction: 'connect:StartTaskContact',
          reason: inst.taskFlowId ? 'Thử sẽ tạo Task thật. Dùng nút "Tạo Task" trên một case thử.' : 'Chưa cấu hình contact flow cho Task.',
        },
        {
          label: 'Gửi SMS',
          iamAction: 'sms-voice:SendTextMessage',
          reason: inst.smsOriginationIdentity ? 'Thử sẽ gửi tin thật (tốn phí). Dùng nút "Gửi SMS" tới số nội bộ.' : 'Chưa cấu hình số/brandname gửi SMS.',
        },
        {
          label: 'CCP và SSO cho agent',
          iamAction: '—',
          reason: 'Chạy trong trình duyệt agent: cần thêm domain CRM vào Approved origins của instance.',
        },
      ],
    };
  }
}

function pick(p: Probe) {
  return { key: p.key, label: p.label, usedBy: p.usedBy, iamAction: p.iamAction };
}
