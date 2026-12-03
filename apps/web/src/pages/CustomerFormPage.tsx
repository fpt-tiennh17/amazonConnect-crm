import { MinusCircleOutlined, PlusOutlined } from '@ant-design/icons';
import type { CustomerDto, CustomerInput } from '@crm/shared';
import { Alert, App, Button, Card, Form, Input, Radio, Space, Spin } from 'antd';
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { useSoftphone } from '../softphone/SoftphoneContext';

/** Create (/customers/new?phone=...) or edit (/customers/:id/edit) a customer. */
export function CustomerFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const sp = useSoftphone();
  const [form] = Form.useForm<CustomerInput>();
  const [loading, setLoading] = useState(!!id);
  const [saving, setSaving] = useState(false);
  const fromCall = !id && (!!params.get('phone') || !!params.get('email'));

  useEffect(() => {
    if (!id) {
      form.setFieldsValue({
        kind: 'individual',
        fullName: params.get('name') || undefined,
        email: params.get('email') ?? undefined,
        phones: [{ phone: params.get('phone') ?? '', label: 'Di động' }],
      });
      return;
    }
    api<CustomerDto>(`/customers/${id}`)
      .then((c) =>
        form.setFieldsValue({
          ...c,
          phones: c.phones.length ? c.phones.map((p) => ({ phone: p.phone, label: p.label })) : [{ phone: '' }],
        }),
      )
      .catch((e) => message.error(describeError(e)))
      .finally(() => setLoading(false));
  }, [id, params, form, message]);

  const save = async () => {
    const values = await form.validateFields();
    const body: CustomerInput = { ...values, phones: (values.phones ?? []).filter((p) => p.phone?.trim()) };
    setSaving(true);
    try {
      const saved = await api<CustomerDto>(id ? `/customers/${id}` : '/customers', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      });
      // Screen pop for an unknown caller: attach the live call to the new profile.
      if (!id && sp.contact?.interaction && !sp.contact.interaction.customerId) {
        await sp.linkCustomer(saved.id).catch(() => undefined);
      }
      message.success('Đã lưu khách hàng');
      navigate(`/customers/${saved.id}`, { replace: true });
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Spin />;

  return (
    <Card title={id ? 'Sửa khách hàng' : 'Khách hàng mới'} style={{ maxWidth: 760 }}>
      {fromCall && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="Số gọi đến chưa có trong CRM"
          description="Tạo hồ sơ, cuộc gọi hiện tại sẽ được gắn vào khách hàng này."
        />
      )}
      <Form form={form} layout="vertical" onFinish={() => void save()} requiredMark="optional">
        <Form.Item name="kind" label="Loại">
          <Radio.Group
            optionType="button"
            options={[
              { value: 'individual', label: 'Cá nhân' },
              { value: 'business', label: 'Doanh nghiệp' },
            ]}
          />
        </Form.Item>
        <Form.Item name="fullName" label="Họ tên / Tên doanh nghiệp" rules={[{ required: true, whitespace: true }]}>
          <Input maxLength={200} autoFocus />
        </Form.Item>
        <Form.List name="phones">
          {(fields, { add, remove }) => (
            <Form.Item label="Số điện thoại">
              {fields.map((f, i) => (
                <Space key={f.key} align="baseline" style={{ display: 'flex' }}>
                  <Form.Item name={[f.name, 'phone']} rules={[{ required: i === 0, message: 'Nhập số điện thoại' }]}>
                    <Input placeholder="0901 234 567" style={{ width: 200 }} />
                  </Form.Item>
                  <Form.Item name={[f.name, 'label']}>
                    <Input placeholder="Nhãn (Di động, Công ty...)" style={{ width: 200 }} />
                  </Form.Item>
                  {fields.length > 1 && <MinusCircleOutlined onClick={() => remove(f.name)} aria-label="Xóa số" />}
                </Space>
              ))}
              <Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ phone: '' })}>
                Thêm số
              </Button>
            </Form.Item>
          )}
        </Form.List>
        <Form.Item name="email" label="Email" rules={[{ type: 'email' }]}>
          <Input maxLength={254} />
        </Form.Item>
        <Space size="large" wrap>
          <Form.Item name="externalRef" label="Mã khách hàng (CIF / mã thành viên)">
            <Input maxLength={80} style={{ width: 280 }} />
          </Form.Item>
          <Form.Item name="segment" label="Phân khúc">
            <Input maxLength={60} placeholder="VIP, Priority, Mass..." style={{ width: 280 }} />
          </Form.Item>
        </Space>
        <Form.Item name="notes" label="Ghi chú">
          <Input.TextArea rows={3} maxLength={4000} />
        </Form.Item>
        <Space>
          <Button type="primary" htmlType="submit" loading={saving}>
            Lưu
          </Button>
          <Button onClick={() => navigate(-1)}>Hủy</Button>
        </Space>
      </Form>
    </Card>
  );
}
