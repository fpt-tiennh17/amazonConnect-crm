import { ApiOutlined, PlusOutlined } from '@ant-design/icons';
import type { ZaloAccountDto, ZaloAccountInput } from '@crm/shared';
import { Alert, App, Button, Card, Checkbox, Form, Input, Modal, Popconfirm, Space, Switch, Table, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';

const STATUS: Record<ZaloAccountDto['status'], { color: string; label: string }> = {
  pending: { color: 'gold', label: 'Chưa kết nối' },
  active: { color: 'green', label: 'Hoạt động' },
  error: { color: 'red', label: 'Lỗi' },
  disabled: { color: 'default', label: 'Đã tắt' },
};

/** Tenant admin: Zalo Official Accounts connected to the CRM. */
export function ChannelsPage() {
  const { message } = App.useApp();
  const [params, setParams] = useSearchParams();
  const [rows, setRows] = useState<ZaloAccountDto[] | null>(null);
  const [simulator, setSimulator] = useState(false);
  const [editing, setEditing] = useState<ZaloAccountDto | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<ZaloAccountInput>();
  const simulated = Form.useWatch('simulated', form);

  const load = useCallback(() => {
    api<ZaloAccountDto[]>('/channels/zalo')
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

  // Back from Zalo's permission page.
  const result = params.get('zalo');
  useEffect(() => {
    if (!result) return;
    const text: Record<string, [string, 'success' | 'error' | 'warning']> = {
      connected: ['Đã kết nối Zalo OA', 'success'],
      error: ['Kết nối Zalo OA thất bại: xem lỗi trên dòng của OA', 'error'],
      expired: ['Phiên kết nối đã hết hạn, hãy bấm Kết nối lại', 'warning'],
      denied: ['Chưa cấp quyền cho CRM trên Zalo', 'warning'],
    };
    const [t, kind] = text[result] ?? ['', 'success'];
    if (t) message[kind](t);
    setParams({}, { replace: true });
  }, [result, message, setParams]);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const isNew = editing === 'new';
      await api<ZaloAccountDto>(isNew ? '/channels/zalo' : `/channels/zalo/${(editing as ZaloAccountDto).id}`, {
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

  const connect = async (a: ZaloAccountDto) => {
    try {
      const r = await api<{ url: string }>(`/channels/zalo/${a.id}/oauth`, { method: 'POST' });
      window.location.assign(r.url);
    } catch (e) {
      message.error(describeError(e));
    }
  };

  return (
    <Card
      title="Kênh nhắn tin: Zalo Official Account"
      extra={
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            form.resetFields();
            setEditing('new');
          }}
        >
          Thêm OA
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">
        Tin nhắn khách gửi tới OA vào hộp thư Zalo của CRM; agent trả lời ngay trong CRM. Cần một ứng dụng trên developers.zalo.me được
        liên kết với OA, bật webhook và quyền gửi tin tư vấn.
      </Typography.Paragraph>
      <Table<ZaloAccountDto>
        rowKey="id"
        loading={rows === null}
        dataSource={rows ?? []}
        pagination={false}
        expandable={{
          expandedRowRender: (a) =>
            a.simulated ? (
              <Typography.Text type="secondary">OA giả lập: tạo tin nhắn thử ngay trong hộp thư Zalo.</Typography.Text>
            ) : (
              <Space direction="vertical" size={4}>
                <Typography.Text>
                  Webhook URL (dán vào cấu hình Webhook của ứng dụng Zalo, chọn các sự kiện user_send_*, follow, unfollow):
                </Typography.Text>
                <Typography.Text code copyable>
                  {a.webhookUrl}
                </Typography.Text>
                <Typography.Text>Callback URL (khai báo trong mục Đăng nhập / Official Account của ứng dụng Zalo):</Typography.Text>
                <Typography.Text code copyable>
                  {a.oauthCallbackUrl}
                </Typography.Text>
                {a.lastError && <Alert type="error" showIcon message={a.lastError} />}
              </Space>
            ),
        }}
        columns={[
          {
            title: 'OA',
            key: 'name',
            render: (_: unknown, a) => (
              <Space direction="vertical" size={0}>
                <Typography.Text strong>
                  {a.name} {a.simulated && <Tag color="orange">Giả lập</Tag>}
                </Typography.Text>
                <Typography.Text type="secondary">
                  OA {a.oaId} · App {a.appId}
                </Typography.Text>
              </Space>
            ),
          },
          { title: 'Trạng thái', dataIndex: 'status', render: (s: ZaloAccountDto['status']) => <Tag color={STATUS[s].color}>{STATUS[s].label}</Tag> },
          { title: 'Sự kiện gần nhất', dataIndex: 'lastEventAt', render: (v: string | null) => (v ? formatDateTime(v) : '—') },
          { title: 'Token hết hạn', dataIndex: 'tokenExpiresAt', render: (v: string | null, a) => (a.simulated ? '—' : v ? formatDateTime(v) : '—') },
          {
            title: '',
            key: 'actions',
            width: 330,
            render: (_: unknown, a) => (
              <Space wrap>
                {!a.simulated && (
                  <Button size="small" icon={<ApiOutlined />} type={a.status === 'active' ? 'default' : 'primary'} onClick={() => void connect(a)}>
                    {a.status === 'active' ? 'Kết nối lại' : 'Kết nối Zalo OA'}
                  </Button>
                )}
                <Button
                  size="small"
                  onClick={() => {
                    form.setFieldsValue({ name: a.name, oaId: a.oaId, appId: a.appId, appSecret: '', oaSecretKey: '', refreshToken: '', simulated: a.simulated });
                    setEditing(a);
                  }}
                >
                  Sửa
                </Button>
                <Switch
                  size="small"
                  checked={a.status !== 'disabled'}
                  onChange={(v) =>
                    void api<ZaloAccountDto>(`/channels/zalo/${a.id}/enabled`, { method: 'POST', body: JSON.stringify({ enabled: v }) })
                      .then(load)
                      .catch((e) => message.error(describeError(e)))
                  }
                  aria-label={`Bật ${a.name}`}
                />
                <Popconfirm
                  title="Xóa OA này?"
                  description="Lịch sử hội thoại vẫn được giữ trong lịch sử tương tác."
                  onConfirm={() =>
                    void api(`/channels/zalo/${a.id}`, { method: 'DELETE' })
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

      <Modal
        open={editing !== null}
        title={editing === 'new' ? 'Thêm Zalo OA' : 'Sửa Zalo OA'}
        okText="Lưu"
        confirmLoading={saving}
        onOk={() => void save()}
        onCancel={() => setEditing(null)}
        forceRender
      >
        <Form form={form} layout="vertical" initialValues={{ simulated: false }}>
          <Form.Item name="name" label="Tên hiển thị" rules={[{ required: true }]}>
            <Input placeholder="Ngân hàng ABC – CSKH" />
          </Form.Item>
          {simulator && editing === 'new' && (
            <Form.Item name="simulated" valuePropName="checked">
              <Checkbox>OA giả lập (demo, đào tạo; không kết nối Zalo)</Checkbox>
            </Form.Item>
          )}
          <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item name="oaId" label="OA ID" rules={[{ required: true, pattern: /^\d{3,40}$/, message: 'Dãy số' }]}>
              <Input />
            </Form.Item>
            <Form.Item name="appId" label="App ID" rules={[{ required: true, pattern: /^\d{3,40}$/, message: 'Dãy số' }]}>
              <Input />
            </Form.Item>
          </Space>
          {!simulated && (
            <>
              <Form.Item
                name="appSecret"
                label="App secret key"
                extra={editing !== 'new' ? 'Để trống nếu không đổi' : undefined}
                rules={[{ required: editing === 'new', message: 'Bắt buộc' }]}
              >
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Form.Item
                name="oaSecretKey"
                label="OA secret key (kiểm chữ ký webhook)"
                extra={editing !== 'new' ? 'Để trống nếu không đổi' : undefined}
                rules={[{ required: editing === 'new', message: 'Bắt buộc' }]}
              >
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Form.Item
                name="refreshToken"
                label="Refresh token (tùy chọn)"
                extra='Thường không cần: bấm "Kết nối Zalo OA" để cấp quyền. Chỉ dán khi lấy token thủ công từ API Explorer của Zalo.'
              >
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Alert type="info" showIcon message="Các khóa được mã hóa trước khi lưu và không bao giờ hiển thị lại." />
            </>
          )}
        </Form>
      </Modal>
    </Card>
  );
}
