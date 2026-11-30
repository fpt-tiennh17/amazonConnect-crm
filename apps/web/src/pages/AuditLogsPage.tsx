import type { AuditLogDto, Page } from '@crm/shared';
import { App, Button, Card, Table, Tag } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

export function AuditLogsPage() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<AuditLogDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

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
    <Card title="Nhật ký kiểm toán" extra={<Button onClick={() => load(null)}>Làm mới</Button>}>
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
