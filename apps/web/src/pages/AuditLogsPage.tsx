import { SafetyCertificateOutlined } from '@ant-design/icons';
import type { AuditLogDto, AuditVerifyResult, Page } from '@crm/shared';
import { Alert, App, Button, Card, Space, Table, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';

export function AuditLogsPage() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<AuditLogDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [verify, setVerify] = useState<AuditVerifyResult | null>(null);
  const [verifying, setVerifying] = useState(false);

  const runVerify = async () => {
    setVerifying(true);
    try {
      setVerify(await api<AuditVerifyResult>('/audit-logs/verify'));
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setVerifying(false);
    }
  };

  const load = useCallback(
    (from: string | null) => {
      setLoading(true);
      api<Page<AuditLogDto>>(`/audit-logs?limit=50${from ? `&cursor=${encodeURIComponent(from)}` : ''}`)
        .then((page) => {
          setRows((prev) => (from ? [...prev, ...page.items] : page.items));
          setCursor(page.nextCursor);
        })
        .catch((e: Error) => message.error(e.message))
        .finally(() => setLoading(false));
    },
    [message],
  );

  useEffect(() => load(null), [load]);

  return (
    <Card
      title="Nhật ký kiểm toán"
      extra={
        <Space>
          <Button icon={<SafetyCertificateOutlined />} loading={verifying} onClick={() => void runVerify()}>
            Kiểm tra toàn vẹn
          </Button>
          <Button onClick={() => load(null)}>Làm mới</Button>
        </Space>
      }
    >
      {verify && (
        <Alert
          closable
          onClose={() => setVerify(null)}
          style={{ marginBottom: 16 }}
          type={verify.ok ? 'success' : 'error'}
          showIcon
          message={
            verify.ok
              ? `Chuỗi băm toàn vẹn: ${verify.checked} bản ghi khớp (kiểm tra lúc ${formatDateTime(verify.verifiedAt)})`
              : `Phát hiện can thiệp tại bản ghi #${verify.firstBroken?.seq}: ${verify.firstBroken?.reason}`
          }
          description={
            verify.head && (
              <>
                Đầu chuỗi #{verify.head.seq} ({formatDateTime(verify.head.occurredAt)}):{' '}
                <Typography.Text code copyable style={{ fontSize: 12 }}>
                  {verify.head.hash}
                </Typography.Text>
                <br />
                Định kỳ lưu mã này ra ngoài hệ thống (email, biên bản kiểm soát). Nếu sau này chuỗi không còn chứa mã đã lưu
                thì nhật ký đã bị cắt bỏ.
              </>
            )
          }
        />
      )}
      <Table<AuditLogDto>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        pagination={false}
        columns={[
          {
            title: 'Thời gian',
            dataIndex: 'occurredAt',
            width: 180,
            render: (v: string) => new Date(v).toLocaleString('vi-VN'),
          },
          { title: 'Người thực hiện', dataIndex: 'actorLabel', width: 220 },
          { title: 'Hành động', dataIndex: 'action' },
          {
            title: 'Đối tượng',
            key: 'target',
            render: (_: unknown, r) =>
              [r.targetType, r.targetId].filter(Boolean).join(':') || '—',
          },
          {
            title: 'Kết quả',
            dataIndex: 'statusCode',
            width: 90,
            render: (s: number | null) => <Tag color={s && s < 400 ? 'green' : 'red'}>{s ?? '—'}</Tag>,
          },
          { title: 'IP', dataIndex: 'ip', width: 140 },
        ]}
      />
      {cursor && (
        <div style={{ textAlign: 'center', marginTop: 16 }}>
          <Button onClick={() => load(cursor)} loading={loading}>
            Tải thêm
          </Button>
        </div>
      )}
    </Card>
  );
}
