import { FileTextOutlined, MessageOutlined } from '@ant-design/icons';
import { formatPhone, Permission, smsSegments, type ChannelSettings, type InteractionDto } from '@crm/shared';
import { Alert, App, Button, Form, Input, Modal, Radio, Select, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { useCan } from '../me';

let settingsPromise: Promise<ChannelSettings> | null = null;

/** Which outbound channels the tenant has configured (cached for the page). */
function useChannelSettings(): ChannelSettings | null {
  const [s, setS] = useState<ChannelSettings | null>(null);
  useEffect(() => {
    settingsPromise ??= api<ChannelSettings>('/channels/settings').catch((e) => {
      settingsPromise = null;
      throw e;
    });
    settingsPromise.then(setS).catch(() => setS(null));
  }, []);
  return s;
}

/** Sends an SMS through AWS End User Messaging; it appears in the customer's history. */
export function SendSmsButton({
  phones,
  customerId,
  caseId,
  onSent,
}: {
  phones: string[];
  customerId?: string | null;
  caseId?: string | null;
  onSent?: (i: InteractionDto) => void;
}) {
  const can = useCan();
  const settings = useChannelSettings();
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ phone: string; body: string; purpose: 'service' | 'marketing' }>();
  const body = Form.useWatch('body', form) ?? '';
  if (!can(Permission.ChannelSend) || !settings?.smsEnabled || phones.length === 0) return null;
  const seg = smsSegments(body);

  const send = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const i = await api<InteractionDto>('/channels/sms', {
        method: 'POST',
        body: JSON.stringify({ phone: v.phone, body: v.body, purpose: v.purpose, customerId: customerId ?? null, caseId: caseId ?? null }),
      });
      message.success(i.simulated ? 'Đã ghi nhận SMS (giả lập, không gửi thật)' : 'Đã gửi SMS');
      setOpen(false);
      form.resetFields();
      onSent?.(i);
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Button icon={<MessageOutlined />} onClick={() => setOpen(true)}>
        Gửi SMS
      </Button>
      <Modal
        title="Gửi SMS"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => void send()}
        okText="Gửi"
        confirmLoading={saving}
        destroyOnHidden
      >
        {settings.simulated && (
          <Alert type="info" showIcon style={{ marginBottom: 12 }} message="Chế độ giả lập: tin nhắn chỉ được ghi nhận, không gửi thật." />
        )}
        <Form form={form} layout="vertical" initialValues={{ phone: phones[0], purpose: 'service' }}>
          <Form.Item name="phone" label="Số nhận" rules={[{ required: true }]}>
            <Select options={phones.map((p) => ({ value: p, label: formatPhone(p) }))} />
          </Form.Item>
          <Form.Item
            name="purpose"
            label="Mục đích"
            extra="Tin quảng cáo chỉ gửi được khi khách đã đồng ý nhận SMS quảng cáo và số không nằm trong DNC."
          >
            <Radio.Group
              optionType="button"
              options={[
                { value: 'service', label: 'Chăm sóc / thông báo' },
                { value: 'marketing', label: 'Quảng cáo' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="body"
            label="Nội dung"
            rules={[{ required: true, whitespace: true, message: 'Nhập nội dung' }]}
            extra={
              <Typography.Text type="secondary">
                {[...body].length} ký tự · {seg.segments} tin ({seg.encoding === 'UCS2' ? 'có dấu' : 'không dấu'})
              </Typography.Text>
            }
          >
            <Input.TextArea rows={4} maxLength={670} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

/** Creates an Amazon Connect Task (StartTaskContact) routed to a queue by the Task contact flow. */
export function CreateTaskButton({
  customerId,
  caseId,
  defaultName,
  onCreated,
}: {
  customerId?: string | null;
  caseId?: string | null;
  defaultName?: string;
  onCreated?: (i: InteractionDto) => void;
}) {
  const can = useCan();
  const settings = useChannelSettings();
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ name: string; description?: string }>();
  if (!can(Permission.ChannelSend) || !settings?.taskEnabled) return null;

  const create = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const i = await api<InteractionDto>('/channels/tasks', {
        method: 'POST',
        body: JSON.stringify({ ...v, customerId: customerId ?? null, caseId: caseId ?? null }),
      });
      message.success(i.simulated ? 'Đã ghi nhận Task (giả lập)' : 'Đã tạo Task trên Amazon Connect');
      setOpen(false);
      form.resetFields();
      onCreated?.(i);
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Button icon={<FileTextOutlined />} onClick={() => setOpen(true)}>
        Tạo Task
      </Button>
      <Modal
        title="Tạo Task cho nhóm xử lý"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => void create()}
        okText="Tạo"
        confirmLoading={saving}
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary">
          Task được Amazon Connect định tuyến tới agent phù hợp theo contact flow. Agent nhận Task sẽ mở thẳng hồ sơ
          {caseId ? ' case' : ' khách hàng'} này.
        </Typography.Paragraph>
        {settings.simulated && (
          <Alert type="info" showIcon style={{ marginBottom: 12 }} message="Chế độ giả lập: Task chỉ được ghi nhận trong CRM." />
        )}
        <Form form={form} layout="vertical" initialValues={{ name: defaultName }}>
          <Form.Item name="name" label="Tiêu đề" rules={[{ required: true, whitespace: true }]}>
            <Input maxLength={512} />
          </Form.Item>
          <Form.Item name="description" label="Mô tả">
            <Input.TextArea rows={4} maxLength={4096} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
