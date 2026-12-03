import type { SlaPolicy } from '@crm/shared';
import { Alert, App, Button, Card, InputNumber, Space, Table, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { SlaCalendarCard } from '../components/SlaCalendarCard';
import { CASE_PRIORITY_TAG, formatMinutes } from '../format';

/** SLA targets per priority. Edited in hours; stored in minutes. */
export function SlaPoliciesPage() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<SlaPolicy[] | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<SlaPolicy[]>('/cases/sla-policies')
      .then(setRows)
      .catch((e) => message.error(describeError(e)));
  }, [message]);

  const edit = (priority: string, field: 'firstResponseMinutes' | 'resolutionMinutes', hours: number | null) =>
    setRows((r) => r?.map((x) => (x.priority === priority ? { ...x, [field]: Math.round((hours ?? 0) * 60) } : x)) ?? r);

  const save = async () => {
    if (!rows) return;
    setSaving(true);
    try {
      setRows(await api<SlaPolicy[]>('/cases/sla-policies', { method: 'PUT', body: JSON.stringify(rows) }));
      message.success('Đã lưu SLA');
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const hoursInput = (p: SlaPolicy, field: 'firstResponseMinutes' | 'resolutionMinutes') => (
    <Space>
      <InputNumber
        min={0.25}
        max={field === 'resolutionMinutes' ? 8760 : 2160}
        step={0.5}
        value={p[field] / 60}
        onChange={(v) => edit(p.priority, field, v)}
        addonAfter="giờ"
        aria-label={`${field} ${p.priority}`}
      />
      <Typography.Text type="secondary">{formatMinutes(p[field])}</Typography.Text>
    </Space>
  );

  return (
    <>
      <Card title="SLA xử lý case" style={{ maxWidth: 860 }}>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="Thời hạn tính theo giờ lịch hoặc giờ làm việc (xem Lịch tính SLA bên dưới), áp dụng cho case tạo mới hoặc đổi mức ưu tiên từ bây giờ."
        />
        <Table<SlaPolicy>
          rowKey="priority"
          loading={!rows}
          dataSource={rows ?? []}
          pagination={false}
          columns={[
            { title: 'Mức ưu tiên', dataIndex: 'priority', render: (p: SlaPolicy['priority']) => CASE_PRIORITY_TAG[p].label },
            { title: 'Phản hồi đầu', key: 'first', render: (_: unknown, p) => hoursInput(p, 'firstResponseMinutes') },
            { title: 'Giải quyết', key: 'resolve', render: (_: unknown, p) => hoursInput(p, 'resolutionMinutes') },
          ]}
        />
        <Button type="primary" style={{ marginTop: 16 }} loading={saving} onClick={() => void save()}>
          Lưu
        </Button>
      </Card>
      <SlaCalendarCard />
    </>
  );
}
