import { CheckCircleTwoTone, CloseCircleTwoTone, ReloadOutlined, WarningTwoTone } from '@ant-design/icons';
import type { NotificationSettings, SystemComponentDto, SystemStatus } from '@crm/shared';
import { Alert, App, Button, Card, Descriptions, Space, Switch, Table, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';

const LABEL: Record<string, string> = {
  worker: 'Worker (tiến trình nền)',
  dialer: 'Dialer gọi ra',
  'queue-metrics': 'Số liệu hàng chờ Amazon Connect',
  'ctr-consumer': 'Đọc CTR từ Kinesis',
  'sla-watcher': 'Theo dõi SLA case',
  mailer: 'Gửi email thông báo',
  backup: 'Sao lưu cơ sở dữ liệu',
};

function bytes(n: number | null | undefined): string {
  if (!n && n !== 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) (v /= 1024), i++;
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

/** Plain-language summary of a component's detail payload. */
function summary(c: SystemComponentDto): string {
  const d = c.detail as Record<string, unknown>;
  const err = typeof d.lastError === 'string' && d.lastError ? `Lỗi: ${d.lastError}` : null;
  switch (c.component) {
    case 'backup':
      return d.lastBackupAt
        ? `Bản gần nhất ${formatDateTime(String(d.lastBackupAt))}, ${bytes(Number(d.sizeBytes))}, giữ ${d.kept} bản (${d.retentionDays} ngày)`
        : (err ?? 'Chưa có bản sao lưu');
    case 'mailer':
      return d.configured ? `Đã gửi ${d.sent ?? 0}, lỗi ${d.failed ?? 0}${err ? ` · ${err}` : ''}` : 'Chưa cấu hình SMTP: chỉ thông báo trong app';
    case 'sla-watcher':
      return err ?? `Đã gửi ${d.notified ?? 0} thông báo SLA từ khi khởi động`;
    case 'dialer':
      return err ?? `Đã quay ${d.callsPlaced ?? 0} cuộc từ khi khởi động`;
    case 'queue-metrics': {
      const errors = (d.errors ?? {}) as Record<string, string>;
      return Object.keys(errors).length ? `Lỗi: ${Object.values(errors)[0]}` : 'Đang lấy số liệu';
    }
    case 'ctr-consumer': {
      const streams = (d.streams ?? []) as unknown[];
      return streams.length ? `${streams.length} stream đang đọc` : 'Chưa có instance nào cấu hình CTR stream';
    }
    case 'worker':
      return `Redis: ${d.redis}`;
    default:
      return err ?? '';
  }
}

/** Health of the platform: database, background components, backups, notification e-mail. */
export function SystemPage() {
  const { message } = App.useApp();
  const [s, setS] = useState<SystemStatus | null>(null);
  const [n, setN] = useState<NotificationSettings | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      api<SystemStatus>('/system/status'),
      api<NotificationSettings>('/notifications/settings').catch(() => null),
    ])
      .then(([a, b]) => {
        setS(a);
        setN(b);
      })
      .catch((e) => message.error(describeError(e)))
      .finally(() => setLoading(false));
  }, [message]);
  useEffect(load, [load]);

  const setEmail = async (v: boolean) => {
    try {
      setN(await api<NotificationSettings>('/notifications/settings', { method: 'PUT', body: JSON.stringify({ notifyEmail: v }) }));
    } catch (e) {
      message.error(describeError(e));
    }
  };

  const missing = ['worker', 'backup'].filter((k) => s && !s.components.some((c) => c.component === k));

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%', maxWidth: 1000 }}>
      <Card
        title="Tình trạng hệ thống"
        loading={!s}
        extra={
          <Button icon={<ReloadOutlined />} loading={loading} onClick={load}>
            Làm mới
          </Button>
        }
      >
        {s && (
          <>
            <Descriptions size="small" column={2} style={{ marginBottom: 16 }}>
              <Descriptions.Item label="Phiên bản">{s.version}</Descriptions.Item>
              <Descriptions.Item label="Kiểm tra lúc">{formatDateTime(s.checkedAt)}</Descriptions.Item>
              <Descriptions.Item label="Cơ sở dữ liệu">
                {s.database.ok ? <Tag color="green">Hoạt động</Tag> : <Tag color="red">Lỗi</Tag>}
                {bytes(s.database.sizeBytes)}
              </Descriptions.Item>
              <Descriptions.Item label="Migration">
                {s.database.migrations} · {s.database.lastMigration ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label="Quản trị người dùng (Keycloak)">
                {s.config.keycloakAdmin ? <Tag color="green">Đã cấu hình</Tag> : <Tag color="orange">Chưa cấu hình</Tag>}
              </Descriptions.Item>
              <Descriptions.Item label="Giả lập CCP">
                {s.config.simulator ? <Tag color="orange">Đang bật (không dùng cho production)</Tag> : <Tag>Tắt</Tag>}
              </Descriptions.Item>
            </Descriptions>
            {missing.length > 0 && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message={`Chưa nhận được báo cáo từ: ${missing.map((m) => LABEL[m] ?? m).join(', ')}`}
                description="Kiểm tra container worker / backup có đang chạy (docker compose ps)."
              />
            )}
            <Table<SystemComponentDto>
              rowKey="component"
              size="small"
              pagination={false}
              dataSource={s.components}
              columns={[
                {
                  title: '',
                  key: 'icon',
                  width: 40,
                  render: (_: unknown, c) =>
                    c.stale ? (
                      <WarningTwoTone twoToneColor="#faad14" aria-label="không cập nhật" />
                    ) : c.ok ? (
                      <CheckCircleTwoTone twoToneColor="#52c41a" aria-label="ổn" />
                    ) : (
                      <CloseCircleTwoTone twoToneColor="#ff4d4f" aria-label="lỗi" />
                    ),
                },
                { title: 'Thành phần', key: 'name', width: 260, render: (_: unknown, c) => LABEL[c.component] ?? c.component },
                {
                  title: 'Tình trạng',
                  key: 'summary',
                  render: (_: unknown, c) => (
                    <Typography.Text type={c.ok ? undefined : 'danger'}>
                      {c.stale ? 'Không cập nhật – tiến trình có thể đã dừng. ' : ''}
                      {summary(c)}
                    </Typography.Text>
                  ),
                },
                {
                  title: 'Cập nhật',
                  dataIndex: 'updatedAt',
                  width: 170,
                  render: (v: string) => formatDateTime(v),
                },
              ]}
            />
          </>
        )}
      </Card>

      {n && (
      <Card title="Thông báo qua email">
        {(
          <Space direction="vertical">
            <Space>
              <Switch checked={n.notifyEmail} onChange={(v) => void setEmail(v)} aria-label="Gửi email thông báo" />
              <Typography.Text>Gửi email khi có thông báo (giao case, case sắp trễ/trễ SLA, chiến dịch tự dừng)</Typography.Text>
            </Space>
            {!n.smtpConfigured && (
              <Alert
                type="info"
                showIcon
                message="Máy chủ chưa cấu hình SMTP (SMTP_URL) nên hiện chỉ có thông báo trong app."
              />
            )}
          </Space>
        )}
      </Card>
      )}
    </Space>
  );
}
