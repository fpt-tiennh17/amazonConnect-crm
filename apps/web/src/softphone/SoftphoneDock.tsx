import {
  CheckOutlined,
  FileTextOutlined,
  MailOutlined,
  MessageOutlined,
  NotificationOutlined,
  PhoneOutlined,
  PoweroffOutlined,
  ProfileOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { formatPhone, Permission, type Channel, type DispositionDto } from '@crm/shared';
import {
  Alert,
  App,
  Badge,
  Button,
  Card,
  Collapse,
  DatePicker,
  Descriptions,
  Divider,
  Form,
  Input,
  List,
  Segmented,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { KbPanel } from '../components/KbPanel';
import { CHANNEL_TAG, directionLabel } from '../format';
import { useCan } from '../me';
import { useSoftphone, type ActiveContact, type ContactPhase } from './SoftphoneContext';

/** antd DatePicker value (dayjs); typed structurally to avoid a direct dependency. */
type Dayjs = { toISOString(): string };

export const CHANNEL_ICON: Record<Channel, ReactNode> = {
  VOICE: <PhoneOutlined />,
  CHAT: <MessageOutlined />,
  SMS: <MessageOutlined />,
  TASK: <FileTextOutlined />,
  EMAIL: <MailOutlined />,
  ZALO: <MessageOutlined />,
};

const PHASE: Record<ContactPhase, { color: string; label: string }> = {
  ringing: { color: 'gold', label: 'Đang đổ chuông' },
  connected: { color: 'green', label: 'Đang xử lý' },
  acw: { color: 'blue', label: 'Sau liên hệ (ACW)' },
};

function endpointLabel(c: ActiveContact, country: string): string {
  if (!c.phone) return c.channel === 'TASK' ? 'Task' : 'Không rõ';
  return c.phone.startsWith('+') ? formatPhone(c.phone, country) : c.phone;
}

/** Retry disposition codes per campaign, loaded once per page. */
const campaignRetryCodes: Record<string, string[]> = {};

function CampaignInfo({ c }: { c: ActiveContact }) {
  const camp = c.campaign!;
  const data = Object.entries(camp.contact.data ?? {});
  return (
    <Card
      size="small"
      type="inner"
      title={
        <Space>
          <NotificationOutlined />
          {camp.campaignName}
        </Space>
      }
    >
      <Descriptions size="small" column={1}>
        <Descriptions.Item label="Khách">{camp.contact.customerName ?? camp.contact.name ?? '—'}</Descriptions.Item>
        <Descriptions.Item label="Lần gọi">{camp.contact.attempts}</Descriptions.Item>
        {data.map(([k, v]) => (
          <Descriptions.Item key={k} label={k}>
            {v}
          </Descriptions.Item>
        ))}
      </Descriptions>
      {camp.script && (
        <Typography.Paragraph
          style={{ whiteSpace: 'pre-wrap', marginTop: 8, marginBottom: 0, fontSize: 13 }}
          ellipsis={{ rows: 6, expandable: true, symbol: 'Xem thêm' }}
        >
          {camp.script}
        </Typography.Paragraph>
      )}
    </Card>
  );
}

function DispositionForm() {
  const sp = useSoftphone();
  const { message } = App.useApp();
  const [options, setOptions] = useState<DispositionDto[]>([]);
  const [retryCodes, setRetryCodes] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ dispositionId: string; note?: string; callbackAt?: Dayjs | null }>();
  const selected = Form.useWatch('dispositionId', form);
  const option = options.find((o) => o.id === selected);
  const requiresNote = option?.requiresNote ?? false;
  const done = sp.contact?.interaction?.disposition;
  const campaignId = sp.contact?.campaign?.campaignId;
  const canCallback = !!campaignId && !!option && retryCodes.includes(option.code);

  useEffect(() => {
    api<DispositionDto[]>('/dispositions').then(setOptions).catch(() => setOptions([]));
  }, []);

  useEffect(() => {
    if (!campaignId) return;
    if (campaignRetryCodes[campaignId]) return setRetryCodes(campaignRetryCodes[campaignId]);
    api<{ retryDispositionCodes: string[] }>(`/campaigns/${campaignId}/retry-codes`)
      .then((r) => {
        campaignRetryCodes[campaignId] = r.retryDispositionCodes;
        setRetryCodes(r.retryDispositionCodes);
      })
      .catch(() => undefined);
  }, [campaignId]);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      await sp.submitDisposition(
        v.dispositionId,
        v.note?.trim() || null,
        canCallback && v.callbackAt ? v.callbackAt.toISOString() : null,
      );
      message.success('Đã lưu kết quả');
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Form form={form} layout="vertical" size="small" onFinish={() => void save()}>
      <Form.Item name="dispositionId" label="Kết quả" rules={[{ required: true, message: 'Bắt buộc' }]}>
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
      {canCallback && (
        <Form.Item
          name="callbackAt"
          label="Hẹn gọi lại lúc"
          extra="Để trống: hệ thống gọi lại sau khoảng chờ của chiến dịch."
        >
          <DatePicker showTime={{ format: 'HH:mm' }} format="DD/MM/YYYY HH:mm" style={{ width: '100%' }} />
        </Form.Item>
      )}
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
  const country = sp.config?.defaultCountry ?? 'VN';
  const voice = c.channel === 'VOICE';

  const createCase = () => {
    const qs = new URLSearchParams({ interactionId: c.interaction!.id });
    if (customerId) {
      qs.set('customerId', customerId);
      if (c.interaction?.customerName) qs.set('customerName', c.interaction.customerName);
    }
    navigate(`/cases/new?${qs}`);
  };

  const finish = async () => {
    try {
      await sp.finishContact();
    } catch (e) {
      message.warning((e as Error).message);
    }
  };

  const newCustomerUrl = c.phone
    ? `/customers/new?${c.phone.includes('@') ? 'email' : 'phone'}=${encodeURIComponent(c.phone)}`
    : '/customers/new';

  return (
    <Card
      size="small"
      title={
        <Space>
          {CHANNEL_ICON[c.channel]}
          {endpointLabel(c, country)}
        </Space>
      }
      extra={<Tag color={PHASE[c.phase].color}>{PHASE[c.phase].label}</Tag>}
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Space wrap size={4}>
          <Tag color={CHANNEL_TAG[c.channel].color}>{CHANNEL_TAG[c.channel].label}</Tag>
          <Tag>{directionLabel(c.channel, c.direction)}</Tag>
          {c.simulated && <Tag color="purple">Giả lập</Tag>}
          {c.interaction?.queueName && <Tag>{c.interaction.queueName}</Tag>}
        </Space>

        {c.campaign && <CampaignInfo c={c} />}
        {c.caseId && (
          <Button block icon={<ProfileOutlined />} onClick={() => navigate(`/cases/${c.caseId}`)}>
            Mở case của Task
          </Button>
        )}

        {customerId ? (
          <Button block icon={<UserOutlined />} onClick={() => navigate(`/customers/${customerId}`)}>
            {c.interaction?.customerName ?? 'Mở hồ sơ khách hàng'}
          </Button>
        ) : c.matches.length > 1 ? (
          <>
            <Typography.Text type="warning">Nhiều khách hàng khớp, chọn đúng người:</Typography.Text>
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
          c.channel !== 'TASK' && (
            <Button block onClick={() => navigate(newCustomerUrl)}>
              Khách hàng mới – tạo hồ sơ
            </Button>
          )
        )}

        {c.simulated && c.phase !== 'acw' && (
          <Space>
            {c.phase === 'ringing' && (
              <Button type="primary" onClick={() => void sp.simulateAnswer()}>
                {voice ? 'Nghe máy' : 'Nhận'}
              </Button>
            )}
            <Button danger icon={<PoweroffOutlined />} onClick={() => void sp.simulateHangup()}>
              Kết thúc
            </Button>
          </Space>
        )}

        {c.phase !== 'ringing' && c.interaction && can(Permission.CaseManage) && !c.caseId && (
          <Button block icon={<ProfileOutlined />} onClick={createCase}>
            Tạo case từ {voice ? 'cuộc gọi' : 'liên hệ'}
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
            Hoàn tất
          </Button>
        )}
      </Space>
    </Card>
  );
}

function Simulator() {
  const sp = useSoftphone();
  const { message } = App.useApp();
  const [endpoint, setEndpoint] = useState('0901234567');
  const [channel, setChannel] = useState<Channel>('VOICE');
  return (
    <Card size="small" title="Giả lập liên hệ" style={{ marginTop: 12 }}>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        Dùng để demo hoặc đào tạo khi chưa kết nối Amazon Connect. Liên hệ giả lập được đánh dấu riêng. Khi bạn rảnh,
        chiến dịch gọi tự động sẽ đẩy cuộc gọi vào đây.
      </Typography.Paragraph>
      <Segmented<Channel>
        block
        size="small"
        value={channel}
        onChange={(v) => {
          setChannel(v);
          setEndpoint(v === 'EMAIL' ? 'khach@example.com' : '0901234567');
        }}
        options={(['VOICE', 'CHAT', 'SMS', 'EMAIL'] as Channel[]).map((v) => ({ value: v, label: CHANNEL_TAG[v].label }))}
        style={{ marginBottom: 8 }}
      />
      <Space.Compact style={{ width: '100%' }}>
        <Input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} aria-label="Số điện thoại hoặc email của khách" />
        <Button
          type="primary"
          disabled={channel === 'VOICE' && sp.onCall}
          onClick={() => sp.simulateIncoming(endpoint, channel).catch((e: Error) => message.warning(e.message))}
        >
          {channel === 'VOICE' ? 'Gọi đến' : 'Gửi đến'}
        </Button>
      </Space.Compact>
    </Card>
  );
}

export function SoftphoneDock() {
  const sp = useSoftphone();
  const can = useCan();
  const hasInstance = !!sp.config?.instance;
  const country = sp.config?.defaultCountry ?? 'VN';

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

      {sp.contacts.length > 1 && (
        <Segmented
          block
          size="small"
          value={sp.contact?.contactId}
          onChange={(v) => sp.select(String(v))}
          options={sp.contacts.map((c) => ({
            value: c.contactId,
            label: (
              <Space size={4}>
                {CHANNEL_ICON[c.channel]}
                <span>{c.interaction?.customerName ?? endpointLabel(c, country)}</span>
              </Space>
            ),
          }))}
          style={{ marginBottom: 8 }}
        />
      )}
      {sp.contact && <ActiveContactCard key={sp.contact.contactId} />}

      {/* CCP iframe: must stay mounted for audio, even while a contact card is shown. */}
      {hasInstance && (
        <div
          ref={sp.ccpContainer}
          style={{ width: '100%', height: 480, marginTop: sp.contact ? 12 : 0, border: '1px solid #f0f0f0' }}
        />
      )}

      {!hasInstance && sp.config?.simulatorEnabled && <Simulator />}

      {can(Permission.KbRead) && (
        <Collapse
          size="small"
          style={{ marginTop: 12 }}
          defaultActiveKey={sp.contact ? ['kb'] : []}
          items={[
            {
              key: 'kb',
              label: 'Tri thức',
              children: <KbPanel compact context={sp.contact?.campaign?.campaignName ?? null} />,
            },
          ]}
        />
      )}
    </div>
  );
}
