import { KeyOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Role,
  TENANT_ASSIGNABLE_ROLES,
  type AdminUserDto,
  type AdminUserUpdateInput,
  type TemporaryPassword,
} from '@crm/shared';
import { Alert, App, Button, Card, Checkbox, Form, Input, Modal, Space, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';
import { useMe } from '../me';

export const ROLE_LABEL: Record<Role, { label: string; color: string }> = {
  platform_admin: { label: 'Quản trị nền tảng', color: 'red' },
  tenant_admin: { label: 'Quản trị', color: 'volcano' },
  supervisor: { label: 'Giám sát', color: 'blue' },
  agent: { label: 'Agent', color: 'green' },
  qa: { label: 'QA', color: 'purple' },
};

const roleOptions = TENANT_ASSIGNABLE_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r].label }));

/** Shows a temporary password once, with copy. */
export function TemporaryPasswordModal({ value, onClose }: { value: TemporaryPassword | null; onClose: () => void }) {
  const { message } = App.useApp();
  return (
    <Modal
      open={!!value}
      title="Mật khẩu tạm thời"
      onCancel={onClose}
      footer={<Button type="primary" onClick={onClose}>Tôi đã lưu lại</Button>}
      maskClosable={false}
    >
      {value && (
        <Space direction="vertical" style={{ width: '100%' }}>
          <Alert
            type="warning"
            showIcon
            message="Mật khẩu chỉ hiện một lần. Gửi cho người dùng qua kênh an toàn; họ phải đổi mật khẩu ở lần đăng nhập đầu."
          />
          <Typography.Text>
            Tên đăng nhập: <Typography.Text strong>{value.username}</Typography.Text>
          </Typography.Text>
          <Space.Compact style={{ width: '100%' }}>
            <Input readOnly value={value.temporaryPassword} style={{ fontFamily: 'monospace' }} aria-label="Mật khẩu tạm thời" />
            <Button
              onClick={() =>
                void navigator.clipboard
                  .writeText(value.temporaryPassword)
                  .then(() => message.success('Đã chép'))
                  .catch(() => message.warning('Không chép được, hãy chọn và chép thủ công'))
              }
            >
              Chép
            </Button>
          </Space.Compact>
        </Space>
      )}
    </Modal>
  );
}

/** Tenant admin: accounts of this tenant (Keycloak), their roles, enable/disable, password reset. */
export function UsersPage() {
  const me = useMe();
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<AdminUserDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<AdminUserDto | null>(null);
  const [saving, setSaving] = useState(false);
  const [password, setPassword] = useState<TemporaryPassword | null>(null);
  const [q, setQ] = useState('');
  const [createForm] = Form.useForm();
  const [editForm] = Form.useForm();

  const load = useCallback(() => {
    setRows(null);
    setError(null);
    api<AdminUserDto[]>('/admin/users')
      .then(setRows)
      .catch((e) => {
        setError(describeError(e));
        setRows([]);
      });
  }, []);

  useEffect(load, [load]);

  const create = async () => {
    const v = await createForm.validateFields();
    setSaving(true);
    try {
      const r = await api<TemporaryPassword>('/admin/users', { method: 'POST', body: JSON.stringify(v) });
      setCreating(false);
      createForm.resetFields();
      setPassword(r);
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const update = async (u: AdminUserDto, body: AdminUserUpdateInput) => {
    setSaving(true);
    try {
      const r = await api<AdminUserDto>(`/admin/users/${u.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      setRows((xs) => xs?.map((x) => (x.id === r.id ? r : x)) ?? xs);
      return true;
    } catch (e) {
      message.error(describeError(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    const v = await editForm.validateFields();
    if (await update(editing, v)) {
      setEditing(null);
      message.success('Đã cập nhật');
    }
  };

  const resetPassword = (u: AdminUserDto) =>
    modal.confirm({
      title: `Đặt lại mật khẩu cho ${u.username}?`,
      content: 'Mật khẩu cũ hết hiệu lực và người dùng bị đăng xuất khỏi mọi phiên.',
      okText: 'Đặt lại',
      onOk: async () => {
        try {
          setPassword(await api<TemporaryPassword>(`/admin/users/${u.id}/reset-password`, { method: 'POST' }));
        } catch (e) {
          message.error(describeError(e));
        }
      },
    });

  const toggle = (u: AdminUserDto, enabled: boolean) =>
    enabled
      ? void update(u, { enabled })
      : modal.confirm({
          title: `Khóa tài khoản ${u.username}?`,
          content: 'Người dùng bị đăng xuất và không đăng nhập được cho tới khi mở khóa.',
          okText: 'Khóa',
          okButtonProps: { danger: true },
          onOk: () => update(u, { enabled }),
        });

  const needle = q.trim().toLowerCase();
  const shown = (rows ?? []).filter(
    (u) =>
      !needle ||
      [u.username, u.email, u.firstName, u.lastName].some((x) => x?.toLowerCase().includes(needle)),
  );

  return (
    <Card
      title="Người dùng"
      extra={
        <Space>
          <Input.Search placeholder="Tìm tên, email" allowClear onChange={(e) => setQ(e.target.value)} style={{ width: 220 }} />
          <Button icon={<ReloadOutlined />} onClick={load} aria-label="Tải lại" />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)} disabled={!!error}>
            Thêm người dùng
          </Button>
        </Space>
      }
    >
      {error && <Alert type="error" showIcon style={{ marginBottom: 16 }} message="Không tải được danh sách" description={error} />}
      <Table<AdminUserDto>
        rowKey="id"
        loading={rows === null}
        dataSource={shown}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        columns={[
          {
            title: 'Tài khoản',
            key: 'user',
            render: (_: unknown, u) => (
              <Space direction="vertical" size={0}>
                <Typography.Text strong>
                  {[u.firstName, u.lastName].filter(Boolean).join(' ') || u.username}
                  {u.email && u.email === me.user.email ? ' (bạn)' : ''}
                </Typography.Text>
                <Typography.Text type="secondary">
                  {u.username}
                  {u.email ? ` · ${u.email}` : ''}
                </Typography.Text>
              </Space>
            ),
          },
          {
            title: 'Vai trò',
            key: 'roles',
            render: (_: unknown, u) => (
              <>
                {u.roles.map((r) => (
                  <Tag key={r} color={ROLE_LABEL[r].color}>
                    {ROLE_LABEL[r].label}
                  </Tag>
                ))}
                {u.otherTenants.length > 0 && (
                  <Tooltip title={`Cũng thuộc: ${u.otherTenants.join(', ')}. Vai trò áp dụng chung cho các tenant này.`}>
                    <Tag>+{u.otherTenants.length} tenant</Tag>
                  </Tooltip>
                )}
              </>
            ),
          },
          {
            title: 'Đăng nhập CRM gần nhất',
            dataIndex: 'lastSeenAt',
            width: 190,
            render: (v: string | null) => (v ? formatDateTime(v) : <Typography.Text type="secondary">Chưa</Typography.Text>),
          },
          {
            title: 'Hoạt động',
            key: 'enabled',
            width: 100,
            render: (_: unknown, u) => (
              <Switch
                checked={u.enabled}
                disabled={
                  (u.roles.includes(Role.PlatformAdmin) && !me.roles.includes(Role.PlatformAdmin)) ||
                  (!!u.email && u.email === me.user.email)
                }
                onChange={(v) => toggle(u, v)}
                aria-label={`Kích hoạt ${u.username}`}
              />
            ),
          },
          {
            title: '',
            key: 'actions',
            width: 200,
            render: (_: unknown, u) => {
              const locked = u.roles.includes(Role.PlatformAdmin) && !me.roles.includes(Role.PlatformAdmin);
              return (
                <Space>
                  <Button
                    size="small"
                    disabled={locked}
                    onClick={() => {
                      setEditing(u);
                      editForm.setFieldsValue({
                        email: u.email,
                        firstName: u.firstName,
                        lastName: u.lastName,
                        roles: u.roles.filter((r) => TENANT_ASSIGNABLE_ROLES.includes(r)),
                      });
                    }}
                  >
                    Sửa
                  </Button>
                  <Button size="small" icon={<KeyOutlined />} disabled={locked} onClick={() => resetPassword(u)}>
                    Đặt lại mật khẩu
                  </Button>
                </Space>
              );
            },
          },
        ]}
      />

      <Modal
        open={creating}
        title="Thêm người dùng"
        okText="Tạo"
        confirmLoading={saving}
        onOk={() => void create()}
        onCancel={() => setCreating(false)}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" initialValues={{ roles: ['agent'] }}>
          <Form.Item name="username" label="Tên đăng nhập" rules={[{ required: true, pattern: /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/, message: '3–64 ký tự: chữ, số, dấu chấm, gạch' }]}>
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email' }]}>
            <Input autoComplete="off" />
          </Form.Item>
          <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item name="lastName" label="Họ">
              <Input />
            </Form.Item>
            <Form.Item name="firstName" label="Tên">
              <Input />
            </Form.Item>
          </Space>
          <Form.Item name="roles" label="Vai trò" rules={[{ required: true, type: 'array', min: 1, message: 'Chọn ít nhất một vai trò' }]}>
            <Checkbox.Group options={roleOptions} />
          </Form.Item>
          <Typography.Text type="secondary">
            CRM tạo mật khẩu tạm thời và hiện một lần. Người dùng đổi mật khẩu ở lần đăng nhập đầu.
          </Typography.Text>
        </Form>
      </Modal>

      <Modal
        open={!!editing}
        title={`Sửa ${editing?.username ?? ''}`}
        okText="Lưu"
        confirmLoading={saving}
        onOk={() => void saveEdit()}
        onCancel={() => setEditing(null)}
        destroyOnHidden
        forceRender
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email' }]}>
            <Input />
          </Form.Item>
          <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item name="lastName" label="Họ">
              <Input />
            </Form.Item>
            <Form.Item name="firstName" label="Tên">
              <Input />
            </Form.Item>
          </Space>
          <Form.Item name="roles" label="Vai trò" rules={[{ required: true, type: 'array', min: 1, message: 'Chọn ít nhất một vai trò' }]}>
            <Checkbox.Group options={roleOptions} />
          </Form.Item>
          {editing && editing.otherTenants.length > 0 && (
            <Alert
              type="warning"
              showIcon
              message={`Tài khoản này cũng thuộc ${editing.otherTenants.join(', ')}: đổi vai trò áp dụng cho cả các tenant đó.`}
            />
          )}
          <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
            Đổi vai trò có hiệu lực ở lần đăng nhập/làm mới phiên tiếp theo (tối đa 5 phút).
          </Typography.Paragraph>
        </Form>
      </Modal>

      <TemporaryPasswordModal value={password} onClose={() => setPassword(null)} />
    </Card>
  );
}
