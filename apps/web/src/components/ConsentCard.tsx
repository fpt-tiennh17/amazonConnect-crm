import { HistoryOutlined } from '@ant-design/icons';
import {
  CONSENT_CHANNELS,
  CONSENT_SOURCES,
  formatPhone,
  Permission,
  type ConsentChannel,
  type ConsentEvent,
  type ConsentInput,
  type ConsentSource,
  type PhoneConsent,
} from '@crm/shared';
import { App, Button, Card, Empty, Form, Input, Modal, Radio, Select, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';
import { useCan } from '../me';

export const CONSENT_CHANNEL_LABEL: Record<ConsentChannel, string> = { voice: 'Gọi điện', sms: 'SMS', zalo: 'Zalo' };
export const CONSENT_SOURCE_LABEL: Record<ConsentSource, string> = {
  form: 'Phiếu/hợp đồng có chữ ký',
  call: 'Đồng ý qua cuộc gọi (có ghi âm)',
  web: 'Form trên web/app',
  sms: 'Trả lời SMS',
  import: 'Nhập danh sách',
  other: 'Khác',
};

function StatusTag({ v }: { v: PhoneConsent['channels'][ConsentChannel] }) {
  if (!v) return <Tag>Chưa ghi nhận</Tag>;
  return (
    <Tooltip title={`${CONSENT_SOURCE_LABEL[v.source]} · ${formatDateTime(v.recordedAt)}`}>
      {v.status === 'granted' ? <Tag color="green">Đồng ý</Tag> : <Tag color="red">Đã rút</Tag>}
    </Tooltip>
  );
}

/** Marketing consent per phone number and channel, with evidence and history. */
export function ConsentCard({ customerId, interactionId }: { customerId: string; interactionId?: string | null }) {
  const can = useCan();
  const { message } = App.useApp();
  const [data, setData] = useState<PhoneConsent[] | null>(null);
  const [editing, setEditing] = useState<{ phone: string; channel: ConsentChannel } | null>(null);
  const [history, setHistory] = useState<{ phone: string; items: ConsentEvent[] | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<Omit<ConsentInput, 'phone' | 'channel'>>();

  const load = useCallback(() => {
    api<PhoneConsent[]>(`/compliance/customers/${customerId}/consents`)
      .then(setData)
      .catch(() => setData([]));
  }, [customerId]);
  useEffect(load, [load]);

  const save = async () => {
    if (!editing) return;
    const v = await form.validateFields();
    setSaving(true);
    try {
      await api('/compliance/consents', {
        method: 'POST',
        body: JSON.stringify({ ...v, ...editing, customerId, interactionId: interactionId ?? null }),
      });
      message.success('Đã ghi nhận');
      setEditing(null);
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const openHistory = (phone: string) => {
    setHistory({ phone, items: null });
    api<ConsentEvent[]>(`/compliance/consents/history?phone=${encodeURIComponent(phone)}`)
      .then((items) => setHistory({ phone, items }))
      .catch((e) => {
        message.error(describeError(e));
        setHistory(null);
      });
  };

  return (
    <Card size="small" title="Đồng ý nhận quảng cáo" style={{ marginTop: 16 }} loading={!data}>
      {data && data.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Khách chưa có số điện thoại" />}
      {data?.map((p) => (
        <div key={p.phone} style={{ marginBottom: 8 }}>
          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
            <Typography.Text strong>
              {formatPhone(p.phone)} {p.dnc && <Tag color="red">DNC</Tag>}
            </Typography.Text>
            <Button size="small" type="text" icon={<HistoryOutlined />} onClick={() => openHistory(p.phone)} aria-label="Lịch sử đồng ý" />
          </Space>
          <Space wrap size={[4, 4]}>
            {CONSENT_CHANNELS.map((ch) => (
              <Space key={ch} size={2}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {CONSENT_CHANNEL_LABEL[ch]}:
                </Typography.Text>
                {can(Permission.CustomerManage) ? (
                  <a
                    onClick={() => {
                      form.setFieldsValue({ status: p.channels[ch]?.status === 'granted' ? 'withdrawn' : 'granted', source: 'call', note: '' });
                      setEditing({ phone: p.phone, channel: ch });
                    }}
                  >
                    <StatusTag v={p.channels[ch]} />
                  </a>
                ) : (
                  <StatusTag v={p.channels[ch]} />
                )}
              </Space>
            ))}
          </Space>
        </div>
      ))}

      <Modal
        open={!!editing}
        title={editing ? `${CONSENT_CHANNEL_LABEL[editing.channel]} · ${formatPhone(editing.phone)}` : ''}
        okText="Ghi nhận"
        confirmLoading={saving}
        onOk={() => void save()}
        onCancel={() => setEditing(null)}
        forceRender
      >
        <Form form={form} layout="vertical">
          <Form.Item name="status" label="Khách" rules={[{ required: true }]}>
            <Radio.Group
              optionType="button"
              options={[
                { value: 'granted', label: 'Đồng ý nhận quảng cáo' },
                { value: 'withdrawn', label: 'Từ chối / rút đồng ý' },
              ]}
            />
          </Form.Item>
          <Form.Item name="source" label="Bằng chứng" rules={[{ required: true }]}>
            <Select options={CONSENT_SOURCES.filter((s) => s !== 'import').map((s) => ({ value: s, label: CONSENT_SOURCE_LABEL[s] }))} />
          </Form.Item>
          <Form.Item name="note" label="Ghi chú (số hợp đồng, mã cuộc gọi...)">
            <Input maxLength={1000} />
          </Form.Item>
          <Typography.Text type="secondary">Mỗi lần ghi nhận được lưu vĩnh viễn làm bằng chứng, không sửa hay xóa được.</Typography.Text>
        </Form>
      </Modal>

      <Modal open={!!history} title={`Lịch sử đồng ý · ${history ? formatPhone(history.phone) : ''}`} footer={null} width={760} onCancel={() => setHistory(null)}>
        <Table<ConsentEvent>
          rowKey="id"
          size="small"
          loading={history?.items === null}
          dataSource={history?.items ?? []}
          pagination={false}
          columns={[
            { title: 'Thời điểm', dataIndex: 'recordedAt', render: (v: string) => formatDateTime(v) },
            { title: 'Kênh', dataIndex: 'channel', render: (c: ConsentChannel) => CONSENT_CHANNEL_LABEL[c] },
            { title: 'Trạng thái', dataIndex: 'status', render: (s: string) => (s === 'granted' ? <Tag color="green">Đồng ý</Tag> : <Tag color="red">Rút</Tag>) },
            { title: 'Bằng chứng', dataIndex: 'source', render: (s: ConsentSource) => CONSENT_SOURCE_LABEL[s] },
            { title: 'Ghi chú', dataIndex: 'note', render: (v: string | null) => v ?? '' },
            { title: 'Người ghi', dataIndex: 'recordedBy', render: (v: string | null) => v ?? '—' },
          ]}
        />
      </Modal>
    </Card>
  );
}
