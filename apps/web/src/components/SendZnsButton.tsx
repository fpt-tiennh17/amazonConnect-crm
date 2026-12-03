import { NotificationOutlined } from '@ant-design/icons';
import { formatPhone, Permission, type ZnsSendResult, type ZnsTemplate } from '@crm/shared';
import { Alert, App, Button, Form, Input, Modal, Select, Space, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { api, describeError } from '../api';
import { useCan } from '../me';

const TAG: Record<ZnsTemplate['tag'], { color: string; label: string }> = {
  transaction: { color: 'blue', label: 'Giao dịch' },
  customer_care: { color: 'green', label: 'Chăm sóc' },
  promotion: { color: 'orange', label: 'Quảng cáo' },
};

/** Zalo ZNS: an approved template message to the customer's phone number. */
export function SendZnsButton({
  phones,
  customerId,
  customerName,
  onSent,
}: {
  phones: string[];
  customerId: string;
  customerName?: string;
  onSent?: () => void;
}) {
  const can = useCan();
  const { message } = App.useApp();
  const [senders, setSenders] = useState<{ id: string; name: string; simulated: boolean }[] | null>(null);
  const [open, setOpen] = useState(false);
  const [accountId, setAccountId] = useState<string>();
  const [templates, setTemplates] = useState<ZnsTemplate[] | null>(null);
  const [templateId, setTemplateId] = useState<string>();
  const [phone, setPhone] = useState(phones[0]);
  const [form] = Form.useForm<Record<string, string>>();
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!can(Permission.ChannelSend)) return;
    api<{ id: string; name: string; simulated: boolean }[]>('/zns/senders')
      .then(setSenders)
      .catch(() => setSenders([]));
  }, [can]);

  useEffect(() => {
    if (!accountId) return;
    setTemplates(null);
    setTemplateId(undefined);
    api<ZnsTemplate[]>(`/zns/templates?accountId=${accountId}`)
      .then(setTemplates)
      .catch((e) => {
        message.error(describeError(e));
        setTemplates([]);
      });
  }, [accountId, message]);

  const values: Record<string, string> = Form.useWatch((v) => v, form) ?? {};
  if (!senders?.length || !phones.length) return null;
  const tpl = templates?.find((t) => t.id === templateId);
  const preview = tpl?.preview?.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) => values[k] || `{{${k}}}`);

  const send = async () => {
    if (!accountId || !tpl) return;
    const data = await form.validateFields();
    setSending(true);
    try {
      const r = await api<ZnsSendResult>('/zns/send', {
        method: 'POST',
        body: JSON.stringify({ accountId, templateId: tpl.id, phone, data, customerId }),
      });
      message.success(r.status === 'simulated' ? 'Đã ghi nhận ZNS (giả lập, không gửi thật)' : 'Đã gửi ZNS');
      setOpen(false);
      onSent?.();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Button
        icon={<NotificationOutlined />}
        onClick={() => {
          setAccountId(senders[0].id);
          form.resetFields();
          setOpen(true);
        }}
      >
        Gửi ZNS
      </Button>
      <Modal open={open} title="Gửi tin Zalo ZNS" okText="Gửi" okButtonProps={{ disabled: !tpl }} confirmLoading={sending} onOk={() => void send()} onCancel={() => setOpen(false)} width={620} destroyOnHidden>
        <Space direction="vertical" style={{ width: '100%' }}>
          <Space style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Select style={{ width: '100%' }} value={accountId} onChange={setAccountId} options={senders.map((s) => ({ value: s.id, label: s.name }))} aria-label="OA gửi" />
            <Select style={{ width: '100%' }} value={phone} onChange={setPhone} options={phones.map((p) => ({ value: p, label: formatPhone(p) }))} aria-label="Số nhận" />
          </Space>
          <Select
            style={{ width: '100%' }}
            loading={templates === null}
            placeholder="Chọn mẫu tin đã được Zalo duyệt"
            value={templateId}
            onChange={(v) => {
              setTemplateId(v);
              form.resetFields();
              const t = templates?.find((x) => x.id === v);
              if (t?.params.some((p) => p.name === 'customer_name') && customerName) form.setFieldsValue({ customer_name: customerName });
            }}
            options={(templates ?? []).map((t) => ({ value: t.id, label: `${t.name} · ${TAG[t.tag].label}` }))}
            aria-label="Mẫu ZNS"
          />
          {tpl && (
            <>
              <Tag color={TAG[tpl.tag].color}>{TAG[tpl.tag].label}</Tag>
              {tpl.tag === 'promotion' && (
                <Alert type="warning" showIcon message="Mẫu quảng cáo: chỉ gửi được khi khách đã đồng ý nhận quảng cáo qua Zalo và số không thuộc DNC." />
              )}
              <Form form={form} layout="vertical" preserve={false}>
                {tpl.params.map((p) => (
                  <Form.Item key={p.name} name={p.name} label={p.name} rules={[{ required: p.required, whitespace: true }, ...(p.maxLength ? [{ max: p.maxLength }] : [])]}>
                    <Input maxLength={p.maxLength ?? undefined} />
                  </Form.Item>
                ))}
              </Form>
              {preview && (
                <div style={{ background: '#f5f5f5', borderRadius: 6, padding: 8 }}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    Xem trước
                  </Typography.Text>
                  <div>{preview}</div>
                </div>
              )}
            </>
          )}
        </Space>
      </Modal>
    </>
  );
}
