import { PhoneOutlined, ReloadOutlined, StepForwardOutlined } from '@ant-design/icons';
import { formatPhone, type CampaignCallContext, type CampaignContactDto } from '@crm/shared';
import { Alert, App, Button, Card, Descriptions, Empty, List, Space, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, describeError } from '../api';
import { useSoftphone } from '../softphone/SoftphoneContext';

interface WorkItem {
  id: string;
  name: string;
  purpose: string;
  inWindow: boolean;
  ready: number;
  mine: CampaignContactDto | null;
}

/** Agent view of preview campaigns: take the next customer, read the data, press Call. */
export function CampaignWorkPage() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const sp = useSoftphone();
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api<WorkItem[]>('/campaigns/work')
      .then(setItems)
      .catch((e) => message.error(describeError(e)));
  }, [message]);

  useEffect(load, [load]);
  // A finished call changes what is held and what is ready.
  useEffect(() => {
    if (!sp.onCall) load();
  }, [sp.onCall, load]);

  const next = async (campaignId: string) => {
    setBusy(campaignId);
    try {
      const { contact } = await api<{ contact: CampaignContactDto | null }>(`/campaigns/${campaignId}/next`, { method: 'POST' });
      if (!contact) message.info('Chưa có khách nào sẵn sàng để gọi');
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(null);
    }
  };

  const skip = async (contact: CampaignContactDto) => {
    setBusy(contact.campaignId);
    try {
      await api(`/campaign-contacts/${contact.id}/skip`, { method: 'POST' });
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(null);
    }
  };

  const call = async (contact: CampaignContactDto) => {
    setBusy(contact.campaignId);
    try {
      const ctx = await api<CampaignCallContext>(`/campaign-contacts/${contact.id}/dial`, { method: 'POST' });
      await sp.dial(contact.phone, ctx);
      if (contact.customerId) navigate(`/customers/${contact.customerId}`);
    } catch (e) {
      message.error(describeError(e));
      load();
    } finally {
      setBusy(null);
    }
  };

  const ready = sp.status === 'ready' || (!sp.config?.instance && !!sp.config?.simulatorEnabled);

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Space style={{ justifyContent: 'space-between', width: '100%' }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          Gọi chiến dịch
        </Typography.Title>
        <Button icon={<ReloadOutlined />} onClick={load} aria-label="Làm mới" />
      </Space>
      <Alert
        type="info"
        showIcon
        message="Chiến dịch gọi tự động không cần thao tác ở đây"
        description="Chỉ cần để trạng thái Available trên softphone: hệ thống tự gọi khách và chuyển cuộc gọi đã kết nối cho bạn kèm thông tin chiến dịch."
      />
      {!ready && <Alert type="warning" showIcon message="Softphone chưa sẵn sàng, chưa gọi được" />}
      {items && items.length === 0 && <Empty description="Không có chiến dịch gọi xem trước nào đang chạy" />}
      <List
        loading={!items}
        dataSource={items ?? []}
        grid={{ gutter: 16, xs: 1, xl: 2 }}
        renderItem={(it) => (
          <List.Item>
            <Card
              title={it.name}
              extra={it.purpose === 'advertising' ? <Tag color="gold">Quảng cáo</Tag> : <Tag>Chăm sóc</Tag>}
            >
              {it.mine ? (
                <Space direction="vertical" style={{ width: '100%' }}>
                  <Descriptions size="small" column={1} bordered>
                    <Descriptions.Item label="Khách">{it.mine.customerName ?? it.mine.name ?? '—'}</Descriptions.Item>
                    <Descriptions.Item label="Số">{formatPhone(it.mine.phone)}</Descriptions.Item>
                    <Descriptions.Item label="Đã gọi">{it.mine.attempts} lần</Descriptions.Item>
                    {Object.entries(it.mine.data).map(([k, v]) => (
                      <Descriptions.Item key={k} label={k}>
                        {v}
                      </Descriptions.Item>
                    ))}
                  </Descriptions>
                  <Space>
                    <Button
                      type="primary"
                      icon={<PhoneOutlined />}
                      loading={busy === it.id}
                      disabled={!ready || sp.onCall || !it.inWindow}
                      onClick={() => void call(it.mine!)}
                    >
                      Gọi
                    </Button>
                    <Button icon={<StepForwardOutlined />} disabled={busy === it.id} onClick={() => void skip(it.mine!)}>
                      Bỏ qua
                    </Button>
                  </Space>
                </Space>
              ) : (
                <Space direction="vertical">
                  <Typography.Text>
                    {it.ready} khách sẵn sàng
                    {!it.inWindow && <Tag color="orange" style={{ marginLeft: 8 }}>Ngoài khung giờ gọi</Tag>}
                  </Typography.Text>
                  <Button
                    type="primary"
                    ghost
                    loading={busy === it.id}
                    disabled={!it.ready || !it.inWindow || sp.onCall}
                    onClick={() => void next(it.id)}
                  >
                    Lấy khách tiếp theo
                  </Button>
                </Space>
              )}
            </Card>
          </List.Item>
        )}
      />
    </Space>
  );
}
