import { PlusOutlined, UploadOutlined } from '@ant-design/icons';
import { formatPhone, type DncEntry } from '@crm/shared';
import { App, Button, Card, Form, Input, Modal, Popconfirm, Space, Table, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';

const SOURCE: Record<DncEntry['source'], string> = {
  manual: 'Nhập tay',
  import: 'Nhập danh sách',
  agent: 'Khách yêu cầu khi gọi',
  national: 'DNC quốc gia',
};

/** Tenant do-not-call list: every campaign skips these numbers. */
export function DncPage() {
  const { message } = App.useApp();
  const [data, setData] = useState<{ items: DncEntry[]; total: number } | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [bulk, setBulk] = useState('');
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm<{ phone: string; reason?: string }>();

  const load = useCallback(() => {
    const qs = new URLSearchParams({ offset: String((page - 1) * 100) });
    if (q) qs.set('q', q);
    api<{ items: DncEntry[]; total: number }>(`/dnc?${qs}`)
      .then(setData)
      .catch((e) => message.error(describeError(e)));
  }, [q, page, message]);
  useEffect(load, [load]);

  const add = async () => {
    const v = await form.validateFields();
    setBusy(true);
    try {
      await api('/dnc', { method: 'POST', body: JSON.stringify(v) });
      message.success('Đã thêm vào danh sách không gọi');
      setAdding(false);
      form.resetFields();
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const importList = async () => {
    const phones = bulk
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!phones.length) return;
    setBusy(true);
    try {
      const r = await api<{ added: number; invalid: string[] }>('/dnc/import', { method: 'POST', body: JSON.stringify({ phones }) });
      message.success(`Đã thêm ${r.added} số${r.invalid.length ? `, ${r.invalid.length} số không hợp lệ` : ''}`);
      setImporting(false);
      setBulk('');
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (phone: string) => {
    try {
      await api(`/dnc/${encodeURIComponent(phone)}`, { method: 'DELETE' });
      load();
    } catch (e) {
      message.error(describeError(e));
    }
  };

  return (
    <Card
      title="Danh sách không gọi (DNC)"
      extra={
        <Space>
          <Button icon={<UploadOutlined />} onClick={() => setImporting(true)}>
            Nhập danh sách
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setAdding(true)}>
            Thêm số
          </Button>
        </Space>
      }
    >
      <Typography.Paragraph type="secondary">
        Mọi chiến dịch đều bỏ qua các số này. Số được thêm tự động khi agent chọn kết quả “Yêu cầu không gọi lại”. Danh
        sách DNC quốc gia (đăng ký qua 5656) cần được nhập định kỳ từ nguồn của nhà mạng.
      </Typography.Paragraph>
      <Input.Search
        placeholder="Tìm số"
        allowClear
        onSearch={(v) => {
          setQ(v.trim());
          setPage(1);
        }}
        style={{ width: 240, marginBottom: 12 }}
      />
      <Table<DncEntry>
        rowKey="phone"
        size="small"
        loading={!data}
        dataSource={data?.items ?? []}
        pagination={{ current: page, pageSize: 100, total: data?.total ?? 0, showSizeChanger: false, onChange: setPage }}
        columns={[
          { title: 'Số', dataIndex: 'phone', render: (p: string) => formatPhone(p) },
          { title: 'Nguồn', dataIndex: 'source', render: (s: DncEntry['source']) => <Tag>{SOURCE[s]}</Tag> },
          { title: 'Lý do', dataIndex: 'reason', render: (v: string | null) => v ?? '—' },
          { title: 'Người thêm', dataIndex: 'createdByName', render: (v: string | null) => v ?? '—' },
          { title: 'Thời gian', dataIndex: 'createdAt', render: formatDateTime },
          {
            title: '',
            key: 'x',
            width: 70,
            render: (_: unknown, r) => (
              <Popconfirm title="Gỡ số khỏi danh sách không gọi?" onConfirm={() => void remove(r.phone)}>
                <Button type="link" size="small" danger>
                  Gỡ
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />
      <Modal title="Thêm số không gọi" open={adding} onCancel={() => setAdding(false)} onOk={() => void add()} confirmLoading={busy}>
        <Form form={form} layout="vertical">
          <Form.Item name="phone" label="Số điện thoại" rules={[{ required: true, whitespace: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="reason" label="Lý do">
            <Input maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="Nhập danh sách số không gọi"
        open={importing}
        onCancel={() => setImporting(false)}
        onOk={() => void importList()}
        confirmLoading={busy}
        okText="Nhập"
      >
        <Typography.Paragraph type="secondary">Dán các số, mỗi dòng một số hoặc phân cách bằng dấu phẩy. Tối đa 10.000 số.</Typography.Paragraph>
        <Input.TextArea rows={8} value={bulk} onChange={(e) => setBulk(e.target.value)} />
      </Modal>
    </Card>
  );
}
