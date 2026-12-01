import { PlusOutlined } from '@ant-design/icons';
import type { TemporaryPassword, TenantCreateResult, TenantDto, TenantUpdateInput } from '@crm/shared';
import { Alert, App, Button, Card, Form, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';
import { useMe } from '../me';
import { TemporaryPasswordModal } from './UsersPage';

const TIMEZONES = ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Jakarta', 'Asia/Tokyo', 'UTC'];

/** Platform admin: every tenant, create (with its first admin), rename, suspend. */
export function TenantsPage() {
  const me = useMe();
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<TenantDto[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TenantDto | null>(null);
  const [saving, setSaving] = useState(false);
  const [password, setPassword] = useState<TemporaryPassword | null>(null);
  const [createForm] = Form.useForm();
  const [editForm] = Form.useForm();

  const load = useCallback(() => {
    api<TenantDto[]>('/platform/tenants')
      .then(setRows)
      .catch((e) => {
        message.error(describeError(e));
        setRows([]);
      });
  }, [message]);
  useEffect(load, [load]);

  const create = async () => {
    const v = await createForm.validateFields();
    setSaving(true);
    try {
      const r = await api<TenantCreateResult>('/platform/tenants', { method: 'POST', body: JSON.stringify(v) });
      setRows((xs) => [...(xs ?? []), r.tenant]);
      setCreating(false);
      createForm.resetFields();
      setPassword(r.admin);
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const update = async (t: TenantDto, body: TenantUpdateInput) => {
    setSaving(true);
    try {
      const r = await api<TenantDto>(`/platform/tenants/${t.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      setRows((xs) => xs?.map((x) => (x.id === r.id ? r : x)) ?? xs);
      return true;
    } catch (e) {
      message.error(describeError(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = (t: TenantDto) => {
    const suspend = t.status === 'active';
    modal.confirm({
      title: suspend ? `Tạm ngưng tenant ${t.slug}?` : `Kích hoạt lại tenant ${t.slug}?`,
      content: suspend
        ? 'Mọi người dùng của tenant bị chặn truy cập CRM (trong vòng 1 phút). Dữ liệu được giữ nguyên.'
        : 'Người dùng của tenant truy cập lại được CRM.',
      okText: suspend ? 'Tạm ngưng' : 'Kích hoạt',
      okButtonProps: { danger: suspend },
      onOk: () => update(t, { status: suspend ? 'suspended' : 'active' }),
    });
  };

  return (
    <Card
      title="Tenant"
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
          Tạo tenant
        </Button>
      }
    >
      <Table<TenantDto>
        rowKey="id"
        loading={rows === null}
        dataSource={rows ?? []}
        pagination={false}
        columns={[
          {
            title: 'Tenant',
            key: 'name',
            render: (_: unknown, t) => (
              <Space direction="vertical" size={0}>
                <Typography.Text strong>
                  {t.name}
                  {t.slug === me.tenant.slug ? ' (đang dùng)' : ''}
                </Typography.Text>
                <Typography.Text type="secondary" copyable>
                  {t.slug}
                </Typography.Text>
              </Space>
            ),
          },
          { title: 'Múi giờ', dataIndex: 'timezone', width: 170 },
          { title: 'Quốc gia', dataIndex: 'defaultCountry', width: 90 },
          { title: 'Người dùng đã đăng nhập', dataIndex: 'userCount', width: 120 },
          { title: 'Tạo lúc', dataIndex: 'createdAt', width: 170, render: (v: string) => formatDateTime(v) },
          {
            title: 'Trạng thái',
            dataIndex: 'status',
            width: 120,
            render: (s: TenantDto['status']) =>
              s === 'active' ? <Tag color="green">Hoạt động</Tag> : <Tag color="red">Tạm ngưng</Tag>,
          },
          {
            title: '',
            key: 'actions',
            width: 190,
            render: (_: unknown, t) => (
              <Space>
                <Button
                  size="small"
                  onClick={() => {
                    setEditing(t);
                    editForm.setFieldsValue({ name: t.name, timezone: t.timezone, defaultCountry: t.defaultCountry });
                  }}
                >
                  Sửa
                </Button>
                <Button
                  size="small"
                  danger={t.status === 'active'}
                  disabled={t.slug === me.tenant.slug}
                  onClick={() => toggleStatus(t)}
                >
                  {t.status === 'active' ? 'Tạm ngưng' : 'Kích hoạt'}
                </Button>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        open={creating}
        title="Tạo tenant"
        okText="Tạo"
        confirmLoading={saving}
        onOk={() => void create()}
        onCancel={() => setCreating(false)}
        destroyOnHidden
        width={560}
      >
        <Form
          form={createForm}
          layout="vertical"
          initialValues={{ timezone: 'Asia/Ho_Chi_Minh', defaultCountry: 'VN' }}
        >
          <Form.Item name="name" label="Tên đơn vị" rules={[{ required: true }]}>
            <Input placeholder="Ngân hàng ABC – Khối bán lẻ" />
          </Form.Item>
          <Form.Item
            name="slug"
            label="Mã tenant"
            extra="Dùng trong nhóm Keycloak /tenants/<mã>, không đổi được sau khi tạo."
            rules={[{ required: true, pattern: /^[a-z0-9][a-z0-9-]{1,62}$/, message: 'Chữ thường, số, gạch ngang (2–63 ký tự)' }]}
          >
            <Input placeholder="abc-retail" />
          </Form.Item>
          <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item name="timezone" label="Múi giờ" rules={[{ required: true }]}>
              <Select options={TIMEZONES.map((z) => ({ value: z, label: z }))} />
            </Form.Item>
            <Form.Item name="defaultCountry" label="Mã quốc gia (số điện thoại)" rules={[{ required: true, len: 2 }]}>
              <Input maxLength={2} />
            </Form.Item>
          </Space>
          <Typography.Title level={5}>Quản trị viên đầu tiên</Typography.Title>
          <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item name={['admin', 'username']} label="Tên đăng nhập" rules={[{ required: true, pattern: /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/, message: '3–64 ký tự' }]}>
              <Input autoComplete="off" />
            </Form.Item>
            <Form.Item name={['admin', 'email']} label="Email" rules={[{ required: true, type: 'email' }]}>
              <Input autoComplete="off" />
            </Form.Item>
          </Space>
          <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item name={['admin', 'lastName']} label="Họ">
              <Input />
            </Form.Item>
            <Form.Item name={['admin', 'firstName']} label="Tên">
              <Input />
            </Form.Item>
          </Space>
          <Alert
            type="info"
            showIcon
            message="Tenant mới có sẵn danh mục kết quả cuộc gọi và SLA mặc định. Quản trị viên tự thêm instance Amazon Connect và người dùng."
          />
        </Form>
      </Modal>

      <Modal
        open={!!editing}
        title={`Sửa ${editing?.slug ?? ''}`}
        okText="Lưu"
        confirmLoading={saving}
        onOk={async () => {
          if (!editing) return;
          const v = await editForm.validateFields();
          if (await update(editing, v)) setEditing(null);
        }}
        onCancel={() => setEditing(null)}
        destroyOnHidden
        forceRender
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="name" label="Tên đơn vị" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="timezone" label="Múi giờ" rules={[{ required: true }]}>
            <Select options={TIMEZONES.map((z) => ({ value: z, label: z }))} />
          </Form.Item>
          <Form.Item name="defaultCountry" label="Mã quốc gia" rules={[{ required: true, len: 2 }]}>
            <Input maxLength={2} />
          </Form.Item>
        </Form>
      </Modal>

      <TemporaryPasswordModal value={password} onClose={() => setPassword(null)} />
    </Card>
  );
}
