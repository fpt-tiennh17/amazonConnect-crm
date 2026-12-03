import {
  CASE_PRIORITIES,
  DEFAULT_CASE_CATEGORIES,
  Permission,
  type CaseCreateInput,
  type CaseDto,
  type CasePriority,
  type UserRef,
} from '@crm/shared';
import { Alert, App, AutoComplete, Button, Card, Form, Input, Select, Space } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { CustomerPicker } from '../components/CustomerPicker';
import { CASE_PRIORITY_TAG } from '../format';
import { useCan, useMe } from '../me';

interface FormValues {
  subject: string;
  description?: string;
  customerId?: string | null;
  category?: string;
  priority: CasePriority;
  assigneeUserId?: string | null;
}

/** New case. From a call: /cases/new?interactionId=..&customerId=..&customerName=.. */
export function CaseFormPage() {
  const navigate = useNavigate();
  const { message } = App.useApp();
  const me = useMe();
  const can = useCan();
  const [params] = useSearchParams();
  const [form] = Form.useForm<FormValues>();
  const [assignees, setAssignees] = useState<UserRef[]>([]);
  const [saving, setSaving] = useState(false);

  const interactionId = params.get('interactionId');
  const customerId = params.get('customerId');
  const initialCustomer = useMemo(
    () => (customerId ? { id: customerId, name: params.get('customerName') || 'Khách hàng của cuộc gọi' } : null),
    [customerId, params],
  );
  const supervise = can(Permission.CaseSupervise);

  useEffect(() => {
    if (supervise) api<UserRef[]>('/cases/assignees').then(setAssignees).catch(() => setAssignees([]));
  }, [supervise]);

  const save = async (v: FormValues) => {
    setSaving(true);
    try {
      const body: CaseCreateInput = {
        subject: v.subject,
        description: v.description || null,
        customerId: v.customerId ?? null,
        category: v.category || null,
        priority: v.priority,
        source: interactionId ? 'phone' : 'manual',
        assigneeUserId: v.assigneeUserId ?? null,
        interactionId,
      };
      const created = await api<CaseDto>('/cases', { method: 'POST', body: JSON.stringify(body) });
      message.success('Đã tạo case');
      navigate(`/cases/${created.id}`, { replace: true });
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Tạo case" style={{ maxWidth: 760 }}>
      {interactionId && (
        <Alert type="info" showIcon style={{ marginBottom: 16 }} message="Case sẽ được gắn với cuộc gọi hiện tại" />
      )}
      <Form<FormValues>
        form={form}
        layout="vertical"
        onFinish={(v) => void save(v)}
        initialValues={{
          priority: 'normal',
          customerId: customerId ?? undefined,
          // Agents opening a case during a call usually own it.
          assigneeUserId: interactionId ? me.user.id : undefined,
        }}
      >
        <Form.Item name="subject" label="Tiêu đề" rules={[{ required: true, whitespace: true, message: 'Bắt buộc' }]}>
          <Input maxLength={200} showCount />
        </Form.Item>
        <Form.Item name="customerId" label="Khách hàng">
          <CustomerPicker initial={initialCustomer} />
        </Form.Item>
        <Space size="large" wrap style={{ width: '100%' }}>
          <Form.Item name="category" label="Phân loại" style={{ minWidth: 260 }}>
            <AutoComplete
              options={DEFAULT_CASE_CATEGORIES.map((c) => ({ value: c }))}
              placeholder="Chọn hoặc nhập"
              filterOption={(input, o) => String(o?.value).toLowerCase().includes(input.toLowerCase())}
            />
          </Form.Item>
          <Form.Item name="priority" label="Mức ưu tiên" style={{ minWidth: 180 }}>
            <Select options={CASE_PRIORITIES.map((p) => ({ value: p, label: CASE_PRIORITY_TAG[p].label }))} />
          </Form.Item>
          <Form.Item name="assigneeUserId" label="Người xử lý" style={{ minWidth: 240 }}>
            <Select
              allowClear
              placeholder="Chưa giao"
              showSearch
              optionFilterProp="label"
              options={
                supervise
                  ? assignees.map((u) => ({ value: u.id, label: u.name }))
                  : [{ value: me.user.id, label: `Tôi (${me.user.displayName ?? me.user.email})` }]
              }
            />
          </Form.Item>
        </Space>
        <Form.Item name="description" label="Mô tả">
          <Input.TextArea rows={6} maxLength={10_000} />
        </Form.Item>
        <Space>
          <Button type="primary" htmlType="submit" loading={saving}>
            Tạo case
          </Button>
          <Button onClick={() => navigate(-1)}>Hủy</Button>
        </Space>
      </Form>
    </Card>
  );
}
