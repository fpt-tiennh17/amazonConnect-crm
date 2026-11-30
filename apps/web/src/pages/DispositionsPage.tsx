import { EditOutlined, PlusOutlined } from '@ant-design/icons';
import type { DispositionDto, DispositionInput } from '@crm/shared';
import { App, Button, Card, Form, Input, InputNumber, Modal, Switch, Table, Tag } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';

export function DispositionsPage() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<DispositionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<DispositionDto | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<DispositionInput>();

  const load = useCallback(() => {
    setLoading(true);
    api<DispositionDto[]>('/dispositions?all=1')
      .then(setRows)
      .catch((e) => message.error(describeError(e)))
      .finally(() => setLoading(false));
  }, [message]);

  useEffect(load, [load]);

  const open = (row: DispositionDto | 'new') => {
    setEditing(row);
    form.resetFields();
    form.setFieldsValue(
      row === 'new' ? { active: true, requiresNote: false, sortOrder: (rows.length + 1) * 10 } : row,
    );
  };

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const isNew = editing === 'new';
      await api(isNew ? '/dispositions' : `/dispositions/${(editing as DispositionDto).id}`, {
        method: isNew ? 'POST' : 'PUT',
        body: JSON.stringify({ ...v, parentId: null }),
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

  return (
    <Card
      title="Kết quả cuộc gọi (Disposition)"
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>
          Thêm
        </Button>
      }
    >
      <Table<DispositionDto>
        rowKey="id"
        loading={loading}
        dataSource={rows}
        pagination={false}
        columns={[
          { title: 'Thứ tự', dataIndex: 'sortOrder', width: 80 },
          { title: 'Mã', dataIndex: 'code', width: 220, render: (v: string) => <code>{v}</code> },
          { title: 'Tên hiển thị', dataIndex: 'label' },
          { title: 'Bắt buộc ghi chú', dataIndex: 'requiresNote', width: 150, render: (v: boolean) => (v ? 'Có' : '—') },
          {
            title: 'Trạng thái',
            dataIndex: 'active',
            width: 120,
            render: (v: boolean) => (v ? <Tag color="green">Đang dùng</Tag> : <Tag>Ngưng</Tag>),
          },
          {
            title: '',
            key: 'edit',
            width: 60,
            render: (_: unknown, r) => <Button size="small" icon={<EditOutlined />} onClick={() => open(r)} aria-label="Sửa" />,
          },
        ]}
      />
      <Modal
        open={editing !== null}
        title={editing === 'new' ? 'Thêm kết quả' : 'Sửa kết quả'}
        onCancel={() => setEditing(null)}
        onOk={() => void save()}
        okText="Lưu"
        cancelText="Hủy"
        confirmLoading={saving}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="code" label="Mã" rules={[{ required: true, pattern: /^[A-Za-z0-9_]{2,40}$/, message: 'Chữ, số, gạch dưới' }]}>
            <Input placeholder="CALLBACK_REQUESTED" />
          </Form.Item>
          <Form.Item name="label" label="Tên hiển thị" rules={[{ required: true, whitespace: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="sortOrder" label="Thứ tự">
            <InputNumber min={0} max={10000} />
          </Form.Item>
          <Form.Item name="requiresNote" label="Bắt buộc ghi chú" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="active" label="Đang dùng" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
