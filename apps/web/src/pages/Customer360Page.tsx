import { EditOutlined, PlusOutlined } from '@ant-design/icons';
import { formatPhone, Permission, type CustomerDto } from '@crm/shared';
import { Alert, App, Button, Card, Col, Descriptions, Row, Space, Spin, Statistic, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { CallButton } from '../components/CallButton';
import { CreateTaskButton, SendSmsButton } from '../components/ChannelActions';
import { CasesTable } from '../components/CasesTable';
import { ConsentCard } from '../components/ConsentCard';
import { SendZnsButton } from '../components/SendZnsButton';
import { InteractionsTable } from '../components/InteractionsTable';
import { formatDateTime } from '../format';
import { useCan } from '../me';
import { useSoftphone } from '../softphone/SoftphoneContext';

export function Customer360Page({ canManage }: { canManage: boolean }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const sp = useSoftphone();
  const can = useCan();
  const [c, setC] = useState<CustomerDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(0);

  // Reload the timeline when the live call on this customer changes state or is disposed.
  const liveKey =
    sp.contact?.interaction?.customerId === id
      ? `${sp.contact?.phase}-${sp.contact?.interaction?.disposition?.id ?? ''}`
      : null;

  useEffect(() => {
    setC(null);
    api<CustomerDto>(`/customers/${id}`)
      .then(setC)
      .catch((e) => {
        setError(describeError(e));
        message.error(describeError(e));
      });
  }, [id, message]);

  if (error) return <Alert type="error" showIcon message={error} />;
  if (!c) return <Spin />;

  const onCall = sp.contact?.interaction?.customerId === c.id;

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {onCall && (
        <Alert type="success" showIcon message="Bạn đang trao đổi với khách hàng này" />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={16}>
          <Card
            title={
              <Space>
                <Typography.Title level={4} style={{ margin: 0 }}>
                  {c.fullName}
                </Typography.Title>
                <Tag>{c.kind === 'business' ? 'Doanh nghiệp' : 'Cá nhân'}</Tag>
                {c.segment && <Tag color="gold">{c.segment}</Tag>}
              </Space>
            }
            extra={
              <Space wrap>
                <SendSmsButton phones={c.phones.map((p) => p.phone)} customerId={c.id} onSent={() => setSent((n) => n + 1)} />
                <SendZnsButton phones={c.phones.map((p) => p.phone)} customerId={c.id} customerName={c.fullName} onSent={() => setSent((n) => n + 1)} />
                <CreateTaskButton customerId={c.id} defaultName={`Xử lý yêu cầu của ${c.fullName}`} onCreated={() => setSent((n) => n + 1)} />
                {canManage && (
                  <Button icon={<EditOutlined />} onClick={() => navigate(`/customers/${c.id}/edit`)}>
                    Sửa
                  </Button>
                )}
              </Space>
            }
          >
            <Descriptions column={{ xs: 1, md: 2 }} size="small">
              <Descriptions.Item label="Mã khách hàng">{c.externalRef ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Email">{c.email ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Điện thoại" span={2}>
                <Space direction="vertical" size={4}>
                  {c.phones.length === 0 && '—'}
                  {c.phones.map((p) => (
                    <Space key={p.phone}>
                      <span>{formatPhone(p.phone)}</span>
                      {p.label && <Typography.Text type="secondary">({p.label})</Typography.Text>}
                      {p.isPrimary && <Tag color="blue">Chính</Tag>}
                      <CallButton phone={p.phone} label="Gọi" />
                    </Space>
                  ))}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="Ghi chú" span={2}>
                <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{c.notes ?? '—'}</Typography.Paragraph>
              </Descriptions.Item>
            </Descriptions>
          </Card>
        </Col>
        <Col xs={24} xl={8}>
          <Card>
            <Space size="large" wrap>
              <Statistic title="Tổng tương tác" value={c.stats.interactions} />
              <Statistic
                title="Lần gần nhất"
                value={c.stats.lastInteractionAt ? formatDateTime(c.stats.lastInteractionAt) : '—'}
                valueStyle={{ fontSize: 16 }}
              />
            </Space>
          </Card>
          <ConsentCard customerId={c.id} />
        </Col>
      </Row>
      {can(Permission.CaseRead) && (
        <Card
          title="Case"
          extra={
            can(Permission.CaseManage) && (
              <Button
                icon={<PlusOutlined />}
                onClick={() => {
                  const qs = new URLSearchParams({ customerId: c.id, customerName: c.fullName });
                  if (onCall && sp.contact?.interaction) qs.set('interactionId', sp.contact.interaction.id);
                  navigate(`/cases/new?${qs}`);
                }}
              >
                Tạo case
              </Button>
            )
          }
        >
          <CasesTable query={{ customerId: c.id }} showCustomer={false} />
        </Card>
      )}
      <Card title="Lịch sử tương tác">
        <InteractionsTable customerId={c.id} showCustomer={false} reloadKey={`${liveKey}-${sent}`} />
      </Card>
    </Space>
  );
}
