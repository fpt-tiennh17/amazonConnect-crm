import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import type { ConnectInstanceDto, ConnectInstanceInput } from '@crm/shared';
import { App, Button, Card, Form, Input, Modal, Popconfirm, Space, Table, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { ConnectivityCheckButton } from '../components/ConnectivityCheck';

type FormValues = ConnectInstanceInput;

export function ConnectInstancesPage({ canManage }: { canManage: boolean }) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<ConnectInstanceDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<ConnectInstanceDto | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<FormValues>();

  const load = useCallback(() => {
    setLoading(true);
    api<ConnectInstanceDto[]>('/connect-instances')
      .then(setRows)
      .catch((e) => message.error(describeError(e)))
      .finally(() => setLoading(false));
  }, [message]);

  useEffect(load, [load]);

  const open = (row: ConnectInstanceDto | 'new') => {
    setEditing(row);
    form.resetFields();
    if (row !== 'new') form.setFieldsValue(row);
  };

  const save = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      const isNew = editing === 'new';
      await api(isNew ? '/connect-instances' : `/connect-instances/${(editing as ConnectInstanceDto).id}`, {
        method: isNew ? 'POST' : 'PUT',
        body: JSON.stringify(values),
      });
      message.success('Đã lưu');
      setEditing(null);
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await api(`/connect-instances/${id}`, { method: 'DELETE' });
      message.success('Đã xóa');
      load();
    } catch (e) {
      message.error(describeError(e));
    }
  };

  return (
    <Card
      title="Amazon Connect instances"
      extra={
        canManage && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>
            Thêm instance
          </Button>
        )
      }
    >
      <Typography.Paragraph type="secondary">
        Mỗi tenant khai báo instance Amazon Connect của mình. Thông tin xác thực AWS không lưu trong CRM mà dùng IAM role
        hoặc biến môi trường trên VPS.
      </Typography.Paragraph>
      <Table<ConnectInstanceDto>
        rowKey="id"
        loading={loading}
        dataSource={rows}
        pagination={false}
        columns={[
          { title: 'Tên', dataIndex: 'name' },
          { title: 'Region', dataIndex: 'region' },
          { title: 'Instance ARN', dataIndex: 'instanceArn', ellipsis: true },
          { title: 'CCP URL', dataIndex: 'ccpUrl', ellipsis: true },
          ...(canManage
            ? [
                {
                  title: '',
                  key: 'actions',
                  width: 230,
                  render: (_: unknown, row: ConnectInstanceDto) => (
                    <Space>
                      <ConnectivityCheckButton instanceId={row.id} name={row.name} />
                      <Button size="small" icon={<EditOutlined />} onClick={() => open(row)} aria-label="Sửa" />
                      <Popconfirm title="Xóa instance này?" onConfirm={() => void remove(row.id)}>
                        <Button size="small" danger icon={<DeleteOutlined />} aria-label="Xóa" />
                      </Popconfirm>
                    </Space>
                  ),
                },
              ]
            : []),
        ]}
      />
      <Modal
        open={editing !== null}
        title={editing === 'new' ? 'Thêm instance' : 'Sửa instance'}
        onCancel={() => setEditing(null)}
        onOk={() => void save()}
        okText="Lưu"
        cancelText="Hủy"
        confirmLoading={saving}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" requiredMark="optional">
          <Form.Item name="name" label="Tên" rules={[{ required: true }]}>
            <Input placeholder="Tổng đài chính" />
          </Form.Item>
          <Form.Item name="region" label="Region" rules={[{ required: true }]}>
            <Input placeholder="ap-southeast-1" />
          </Form.Item>
          <Form.Item name="instanceArn" label="Instance ARN" rules={[{ required: true }]}>
            <Input placeholder="arn:aws:connect:ap-southeast-1:123456789012:instance/..." />
          </Form.Item>
          <Form.Item name="ccpUrl" label="CCP URL" rules={[{ required: true }]}>
            <Input placeholder="https://<alias>.my.connect.aws/ccp-v2" />
          </Form.Item>
          <Form.Item name="ctrStreamArn" label="Kinesis stream – Contact Trace Records">
            <Input placeholder="arn:aws:kinesis:..." />
          </Form.Item>
          <Form.Item name="agentEventStreamArn" label="Kinesis stream – Agent Events">
            <Input placeholder="arn:aws:kinesis:..." />
          </Form.Item>
          <Form.Item name="recordingBucket" label="S3 bucket ghi âm">
            <Input placeholder="amazon-connect-recordings-..." />
          </Form.Item>
          <Form.Item
            name="ssoLoginUrl"
            label="SSO login URL (SAML IdP-initiated)"
            extra="Để agent đăng nhập CCP bằng tài khoản CRM. Xem docs/SSO-AMAZON-CONNECT.md."
          >
            <Input placeholder="https://crm.example.com/auth/realms/crm/protocol/saml/clients/amazon-connect" />
          </Form.Item>
          <Form.Item
            name="taskFlowId"
            label="Contact flow cho Task"
            extra="Flow định tuyến Task tạo từ CRM (StartTaskContact). Để trống thì không tạo Task được."
          >
            <Input placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
          </Form.Item>
          <Form.Item
            name="smsOriginationIdentity"
            label="Số / Sender ID gửi SMS"
            extra="AWS End User Messaging: số E.164, brandname hoặc ARN. Để trống thì không gửi SMS được."
          >
            <Input placeholder="+8428xxxxxxx hoặc BRANDNAME" />
          </Form.Item>
          <Form.Item name="smsConfigurationSet" label="SMS configuration set (tùy chọn)">
            <Input />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
