import { PlusOutlined } from '@ant-design/icons';
import type { FbPageDto, FbPageInput } from '@crm/shared';
import { Alert, App, Button, Checkbox, Form, Input, Modal, Popconfirm, Space, Switch, Table, Tabs, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';
import { ChannelsPage } from './ChannelsPage';

const STATUS: Record<FbPageDto['status'], { color: string; label: string }> = {
  active: { color: 'green', label: 'Hoạt động' },
  error: { color: 'red', label: 'Lỗi' },
  disabled: { color: 'default', label: 'Đã tắt' },
};

/** Tenant admin: Facebook pages whose Messenger conversations come into the CRM. */
export function MessengerChannels() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<FbPageDto[] | null>(null);
  const [simulator, setSimulator] = useState(false);
  const [editing, setEditing] = useState<FbPageDto | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<FbPageInput>();
  const simulated = Form.useWatch('simulated', form);

  const load = useCallback(() => {
    api<FbPageDto[]>('/channels/messenger')
      .then(setRows)
      .catch((e) => {
        message.error(describeError(e));
        setRows([]);
      });
  }, [message]);
  useEffect(() => {
    load();
    api<{ simulator: boolean }>('/channels/zalo/capabilities')
      .then((c) => setSimulator(c.simulator))
      .catch(() => undefined);
  }, [load]);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const isNew = editing === 'new';
      await api(isNew ? '/channels/messenger' : `/channels/messenger/${(editing as FbPageDto).id}`, {
        method: isNew ? 'POST' : 'PUT',
        body: JSON.stringify(v),
      });
      setEditing(null);
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Space style={{ justifyContent: 'space-between', width: '100%' }}>
        <Typography.Text type="secondary">
          Cần một ứng dụng Meta có quyền pages_messaging, trang đã liên kết và Page access token dài hạn.
        </Typography.Text>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            form.resetFields();
            setEditing('new');
          }}
        >
          Thêm trang
        </Button>
      </Space>
      <Table<FbPageDto>
        rowKey="id"
        loading={rows === null}
        dataSource={rows ?? []}
        pagination={false}
        expandable={{
          expandedRowRender: (p) =>
            p.simulated ? (
              <Typography.Text type="secondary">Trang giả lập: tạo tin nhắn thử trong hộp thư Messenger.</Typography.Text>
            ) : (
              <Space direction="vertical" size={4}>
                <Typography.Text>Callback URL (Webhooks → Page, sự kiện messages, messaging_postbacks, message_echoes):</Typography.Text>
                <Typography.Text code copyable>
                  {p.webhookUrl}
                </Typography.Text>
                <Typography.Text>Verify token:</Typography.Text>
                <Typography.Text code copyable>
                  {p.verifyToken}
                </Typography.Text>
                {p.lastError && <Alert type="error" showIcon message={p.lastError} />}
              </Space>
            ),
        }}
        columns={[
          {
            title: 'Trang',
            key: 'name',
            render: (_: unknown, p) => (
              <Space direction="vertical" size={0}>
                <Typography.Text strong>
                  {p.name} {p.simulated && <Tag color="orange">Giả lập</Tag>}
                </Typography.Text>
                <Typography.Text type="secondary">Page {p.pageId}</Typography.Text>
              </Space>
            ),
          },
          { title: 'Trạng thái', dataIndex: 'status', render: (s: FbPageDto['status']) => <Tag color={STATUS[s].color}>{STATUS[s].label}</Tag> },
          { title: 'Sự kiện gần nhất', dataIndex: 'lastEventAt', render: (v: string | null) => (v ? formatDateTime(v) : '—') },
          {
            title: '',
            key: 'actions',
            width: 220,
            render: (_: unknown, p) => (
              <Space>
                <Button
                  size="small"
                  onClick={() => {
                    form.setFieldsValue({ name: p.name, pageId: p.pageId, appId: p.appId, appSecret: '', pageToken: '', simulated: p.simulated });
                    setEditing(p);
                  }}
                >
                  Sửa
                </Button>
                <Switch
                  size="small"
                  checked={p.status !== 'disabled'}
                  onChange={(v) =>
                    void api(`/channels/messenger/${p.id}/enabled`, { method: 'POST', body: JSON.stringify({ enabled: v }) })
                      .then(load)
                      .catch((e) => message.error(describeError(e)))
                  }
                  aria-label={`Bật ${p.name}`}
                />
                <Popconfirm
                  title="Xóa trang này?"
                  onConfirm={() =>
                    void api(`/channels/messenger/${p.id}`, { method: 'DELETE' })
                      .then(load)
                      .catch((e) => message.error(describeError(e)))
                  }
                >
                  <Button size="small" danger>
                    Xóa
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal open={editing !== null} title={editing === 'new' ? 'Thêm trang Facebook' : 'Sửa trang'} okText="Lưu" confirmLoading={saving} onOk={() => void save()} onCancel={() => setEditing(null)} forceRender>
        <Form form={form} layout="vertical" initialValues={{ simulated: false }}>
          <Form.Item name="name" label="Tên hiển thị" rules={[{ required: true }]}>
            <Input placeholder="Fanpage Ngân hàng ABC" />
          </Form.Item>
          {simulator && editing === 'new' && (
            <Form.Item name="simulated" valuePropName="checked">
              <Checkbox>Trang giả lập (demo, đào tạo; không kết nối Facebook)</Checkbox>
            </Form.Item>
          )}
          <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item name="pageId" label="Page ID" rules={[{ required: true, pattern: /^\d{3,40}$/, message: 'Dãy số' }]}>
              <Input />
            </Form.Item>
            <Form.Item name="appId" label="App ID" rules={[{ pattern: /^\d{3,40}$/, message: 'Dãy số' }]}>
              <Input />
            </Form.Item>
          </Space>
          {!simulated && (
            <>
              <Form.Item name="appSecret" label="App secret (kiểm chữ ký webhook)" extra={editing !== 'new' ? 'Để trống nếu không đổi' : undefined} rules={[{ required: editing === 'new', message: 'Bắt buộc' }]}>
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Form.Item name="pageToken" label="Page access token" extra={editing !== 'new' ? 'Để trống nếu không đổi' : undefined} rules={[{ required: editing === 'new', message: 'Bắt buộc' }]}>
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Alert type="info" showIcon message="Khóa và token được mã hóa trước khi lưu và không hiển thị lại." />
            </>
          )}
        </Form>
      </Modal>
    </Space>
  );
}

/** Messaging channels: Zalo OA and Facebook Messenger. */
export function MessagingChannelsPage() {
  return (
    <Tabs
      items={[
        { key: 'zalo', label: 'Zalo OA', children: <ChannelsPage /> },
        { key: 'messenger', label: 'Facebook Messenger', children: <MessengerChannels /> },
      ]}
    />
  );
}
