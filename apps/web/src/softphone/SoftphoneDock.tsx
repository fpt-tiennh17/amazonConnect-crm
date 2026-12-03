import { CheckOutlined, PhoneOutlined, PoweroffOutlined, ProfileOutlined, UserOutlined } from '@ant-design/icons';
import { formatPhone, Permission, type DispositionDto } from '@crm/shared';
import { Alert, App, Badge, Button, Card, Divider, Form, Input, List, Select, Space, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useCan } from '../me';
import { useSoftphone, type ContactPhase } from './SoftphoneContext';

const PHASE: Record<ContactPhase, { color: string; label: string }> = {
  ringing: { color: 'gold', label: 'Đang đổ chuông' },
  connected: { color: 'green', label: 'Đang đàm thoại' },
  acw: { color: 'blue', label: 'Sau cuộc gọi (ACW)' },
};

function DispositionForm() {
  const sp = useSoftphone();
  const { message } = App.useApp();
  const [options, setOptions] = useState<DispositionDto[]>([]);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ dispositionId: string; note?: string }>();
  const selected = Form.useWatch('dispositionId', form);
  const requiresNote = options.find((o) => o.id === selected)?.requiresNote ?? false;
  const done = sp.contact?.interaction?.disposition;

  useEffect(() => {
    api<DispositionDto[]>('/dispositions').then(setOptions).catch(() => setOptions([]));
  }, []);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      await sp.submitDisposition(v.dispositionId, v.note?.trim() || null);
      message.success('Đã lưu kết quả cuộc gọi');
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Form form={form} layout="vertical" size="small" onFinish={() => void save()}>
      <Form.Item name="dispositionId" label="Kết quả cuộc gọi" rules={[{ required: true, message: 'Bắt buộc' }]}>
        <Select
          placeholder="Chọn kết quả"
          options={options.map((o) => ({ value: o.id, label: o.label }))}
          showSearch
          optionFilterProp="label"
        />
      </Form.Item>
      <Form.Item
        name="note"
        label="Ghi chú"
        rules={[{ required: requiresNote, whitespace: true, message: 'Kết quả này bắt buộc ghi chú' }]}
      >
        <Input.TextArea rows={2} maxLength={4000} />
      </Form.Item>
      <Space>
        <Button htmlType="submit" type={done ? 'default' : 'primary'} loading={saving} icon={<CheckOutlined />}>
          {done ? 'Cập nhật' : 'Lưu kết quả'}
        </Button>
        {done && <Tag color="green">{done.label}</Tag>}
      </Space>
    </Form>
  );
}

function ActiveContactCard() {
  const sp = useSoftphone();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const can = useCan();
  const c = sp.contact!;
  const customerId = c.interaction?.customerId;

  const createCase = () => {
    const qs = new URLSearchParams({ interactionId: c.interaction!.id });
    if (customerId) {
      qs.set('customerId', customerId);
      if (c.interaction?.customerName) qs.set('customerName', c.interaction.customerName);
    }
    navigate(`/cases/new?${qs}`);
  };
  const country = sp.config?.defaultCountry ?? 'VN';

  const finish = async () => {
    try {
      await sp.finishContact();
    } catch (e) {
      message.warning((e as Error).message);
    }
  };

  return (
    <Card size="small" title={<Space><PhoneOutlined />{c.phone ? formatPhone(c.phone, country) : 'Không rõ số'}</Space>}
      extra={<Tag color={PHASE[c.phase].color}>{PHASE[c.phase].label}</Tag>}>
      <Space direction="vertical" style={{ width: '100%' }}>
        <Space wrap size={4}>
          <Tag>{c.direction === 'OUTBOUND' ? 'Gọi ra' : 'Gọi vào'}</Tag>
          {c.simulated && <Tag color="purple">Giả lập</Tag>}
          {c.interaction?.queueName && <Tag>{c.interaction.queueName}</Tag>}
        </Space>

        {customerId ? (
          <Button block icon={<UserOutlined />} onClick={() => navigate(`/customers/${customerId}`)}>
            {c.interaction?.customerName ?? 'Mở hồ sơ khách hàng'}
          </Button>
        ) : c.matches.length > 1 ? (
          <>
            <Typography.Text type="warning">Nhiều khách hàng dùng số này, chọn đúng người:</Typography.Text>
            <List
              size="small"
              bordered
              dataSource={c.matches}
              renderItem={(m) => (
                <List.Item
                  style={{ cursor: 'pointer' }}
                  onClick={() => void sp.linkCustomer(m.id).then(() => navigate(`/customers/${m.id}`))}
                >
                  <List.Item.Meta title={m.fullName} description={m.externalRef ?? m.email ?? m.segment} />
                </List.Item>
              )}
            />
          </>
        ) : (
          <Button
            block
            onClick={() => navigate(`/customers/new${c.phone ? `?phone=${encodeURIComponent(c.phone)}` : ''}`)}
          >
            Khách hàng mới – tạo hồ sơ
          </Button>
        )}

        {c.simulated && c.phase !== 'acw' && (
          <Space>
            {c.phase === 'ringing' && (
              <Button type="primary" onClick={() => void sp.simulateAnswer()}>
                Nghe máy
              </Button>
            )}
            <Button danger icon={<PoweroffOutlined />} onClick={() => void sp.simulateHangup()}>
              Kết thúc
            </Button>
          </Space>
        )}

        {c.phase !== 'ringing' && c.interaction && can(Permission.CaseManage) && (
          <Button block icon={<ProfileOutlined />} onClick={createCase}>
            Tạo case từ cuộc gọi
          </Button>
        )}

        {c.phase !== 'ringing' && c.interaction && (
          <>
            <Divider style={{ margin: '8px 0' }} />
            <DispositionForm key={c.contactId} />
          </>
        )}

        {c.phase === 'acw' && (
          <Button block type="primary" disabled={!c.interaction?.disposition} onClick={() => void finish()}>
            Hoàn tất ACW
          </Button>
        )}
      </Space>
    </Card>
  );
}

function Simulator() {
  const sp = useSoftphone();
  const { message } = App.useApp();
  const [phone, setPhone] = useState('0901234567');
  return (
    <Card size="small" title="Giả lập cuộc gọi" style={{ marginTop: 12 }}>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        Dùng để demo hoặc đào tạo khi chưa kết nối Amazon Connect. Cuộc gọi giả lập được đánh dấu riêng.
      </Typography.Paragraph>
      <Space.Compact style={{ width: '100%' }}>
        <Input value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Số gọi đến" />
        <Button
          type="primary"
          disabled={!!sp.contact}
          onClick={() => sp.simulateIncoming(phone).catch((e: Error) => message.warning(e.message))}
        >
          Gọi đến
        </Button>
      </Space.Compact>
    </Card>
  );
}

export function SoftphoneDock() {
  const sp = useSoftphone();
  const hasInstance = !!sp.config?.instance;

  return (
    <div style={{ padding: 12 }}>
      <Space style={{ marginBottom: 12, justifyContent: 'space-between', width: '100%' }}>
        <Typography.Text strong>Softphone</Typography.Text>
        {sp.agentState && <Badge status={sp.agentState === 'Available' ? 'success' : 'default'} text={sp.agentState} />}
      </Space>

      {sp.status === 'error' && <Alert type="error" showIcon message="Lỗi softphone" description={sp.error} />}
      {sp.config && !hasInstance && !sp.config.simulatorEnabled && (
        <Alert
          type="info"
          showIcon
          message="Chưa cấu hình Amazon Connect"
          description="Quản trị viên cần khai báo instance trong mục Amazon Connect."
        />
      )}

      {sp.contact && <ActiveContactCard />}

      {/* CCP iframe: must stay mounted for audio, even while a contact card is shown. */}
      {hasInstance && (
        <div
          ref={sp.ccpContainer}
          style={{ width: '100%', height: 480, marginTop: sp.contact ? 12 : 0, border: '1px solid #f0f0f0' }}
        />
      )}

      {!hasInstance && sp.config?.simulatorEnabled && <Simulator />}
    </div>
  );
}
