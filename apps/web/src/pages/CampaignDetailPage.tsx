import {
  CaretRightOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  PauseOutlined,
  UploadOutlined,
  UsergroupAddOutlined,
} from '@ant-design/icons';
import {
  CAMPAIGN_CONTACT_STATUSES,
  formatPhone,
  type AttemptResult,
  type CampaignContactDto,
  type CampaignContactStatus,
  type CampaignDto,
  type CampaignImportResult,
} from '@crm/shared';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Row,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tabs,
  Tag,
  Typography,
  Upload,
} from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { InteractionsTable } from '../components/InteractionsTable';
import { csvToContacts } from '../csv';
import { ATTEMPT_RESULT_LABEL, CAMPAIGN_STATUS_TAG, CONTACT_STATUS_TAG, formatDateTime } from '../format';
import { MODE_LABEL, progressOf, PURPOSE_LABEL } from './CampaignsPage';

const DAY_LABEL = ['', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
const PAGE = 50;

function ImportResult({ r }: { r: CampaignImportResult }) {
  return (
    <Space direction="vertical">
      <span>
        Đã thêm <b>{r.added}</b> khách · trùng {r.duplicates} · nằm trong DNC {r.dnc} · số không hợp lệ {r.invalid.length}
      </span>
      {r.invalid.length > 0 && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          Dòng lỗi: {r.invalid.slice(0, 10).map((i) => `#${i.row} (${i.phone})`).join(', ')}
          {r.invalid.length > 10 ? '…' : ''}
        </Typography.Text>
      )}
    </Space>
  );
}

export function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { message, modal } = App.useApp();
  const [c, setC] = useState<CampaignDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [contacts, setContacts] = useState<{ items: CampaignContactDto[]; total: number } | null>(null);
  const [status, setStatus] = useState<CampaignContactStatus | undefined>();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [segmentOpen, setSegmentOpen] = useState(false);
  const [segment, setSegment] = useState('');

  const load = useCallback(() => {
    api<CampaignDto>(`/campaigns/${id}`)
      .then((x) => {
        setC(x);
        setError(null);
      })
      .catch((e) => setError(describeError(e)));
  }, [id]);

  const loadContacts = useCallback(() => {
    const qs = new URLSearchParams({ offset: String((page - 1) * PAGE), limit: String(PAGE) });
    if (status) qs.set('status', status);
    if (q.trim()) qs.set('q', q.trim());
    api<{ items: CampaignContactDto[]; total: number }>(`/campaigns/${id}/contacts?${qs}`)
      .then(setContacts)
      .catch((e) => message.error(describeError(e)));
  }, [id, page, status, q, message]);

  useEffect(load, [load]);
  useEffect(loadContacts, [loadContacts]);

  // While the dialer runs, numbers move every few seconds.
  useEffect(() => {
    if (c?.status !== 'running') return;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      load();
      loadContacts();
    }, 5_000);
    return () => clearInterval(t);
  }, [c?.status, load, loadContacts]);

  if (error && !c) return <Alert type="error" showIcon message={error} />;
  if (!c) return <Spin />;

  const act = async (action: 'start' | 'pause' | 'complete') => {
    setBusy(true);
    try {
      setC(await api<CampaignDto>(`/campaigns/${id}/status`, { method: 'POST', body: JSON.stringify({ action }) }));
      loadContacts();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const showImport = (r: CampaignImportResult) => {
    modal.info({ title: 'Kết quả nhập danh sách', content: <ImportResult r={r} /> });
    load();
    loadContacts();
  };

  const importFile = async (file: File) => {
    const parsed = csvToContacts(await file.text());
    if (parsed.error) return message.error(parsed.error);
    if (parsed.rows.length > 5000) return message.error('Tối đa 5.000 dòng mỗi lần nhập, hãy chia nhỏ file');
    setBusy(true);
    try {
      showImport(
        await api<CampaignImportResult>(`/campaigns/${id}/contacts`, { method: 'POST', body: JSON.stringify({ rows: parsed.rows }) }),
      );
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const importSegment = async () => {
    setBusy(true);
    try {
      showImport(
        await api<CampaignImportResult>(`/campaigns/${id}/contacts/segment`, { method: 'POST', body: JSON.stringify({ segment }) }),
      );
      setSegmentOpen(false);
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try {
      await api(`/campaigns/${id}`, { method: 'DELETE' });
      navigate('/campaigns');
    } catch (e) {
      message.error(describeError(e));
    }
  };

  const cancelContact = async (contactId: string) => {
    try {
      await api(`/campaign-contacts/${contactId}/cancel`, { method: 'POST' });
      loadContacts();
      load();
    } catch (e) {
      message.error(describeError(e));
    }
  };

  const s = c.stats;
  const reached = s.attempts ? Math.round((s.connected / s.attempts) * 100) : 0;
  const editable = c.status === 'draft' || c.status === 'paused';
  const canImport = c.status !== 'completed';

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card
        title={
          <Space wrap>
            <Typography.Title level={4} style={{ margin: 0 }}>
              {c.name}
            </Typography.Title>
            <Tag color={CAMPAIGN_STATUS_TAG[c.status].color}>{CAMPAIGN_STATUS_TAG[c.status].label}</Tag>
            {c.purpose === 'advertising' && <Tag color="gold">Quảng cáo · NĐ 91/2020</Tag>}
          </Space>
        }
        extra={
          <Space wrap>
            {(c.status === 'draft' || c.status === 'paused') && (
              <Button type="primary" icon={<CaretRightOutlined />} loading={busy} onClick={() => void act('start')}>
                {c.status === 'draft' ? 'Bắt đầu' : 'Chạy tiếp'}
              </Button>
            )}
            {c.status === 'running' && (
              <Button icon={<PauseOutlined />} loading={busy} onClick={() => void act('pause')}>
                Tạm dừng
              </Button>
            )}
            {editable && (
              <Button icon={<EditOutlined />} onClick={() => navigate(`/campaigns/${c.id}/edit`)}>
                Sửa
              </Button>
            )}
            {c.status !== 'completed' && c.status !== 'draft' && (
              <Popconfirm
                title="Kết thúc chiến dịch?"
                description="Khách chưa gọi sẽ bị hủy. Không mở lại được."
                okText="Kết thúc"
                onConfirm={() => void act('complete')}
              >
                <Button icon={<CheckCircleOutlined />}>Kết thúc</Button>
              </Popconfirm>
            )}
            {c.status === 'draft' && (
              <Popconfirm title="Xóa chiến dịch nháp?" okText="Xóa" okButtonProps={{ danger: true }} onConfirm={() => void remove()}>
                <Button danger icon={<DeleteOutlined />}>
                  Xóa
                </Button>
              </Popconfirm>
            )}
          </Space>
        }
      >
        {c.lastError && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 16 }}
            message="Chiến dịch tự tạm dừng vì lỗi cấu hình Amazon Connect"
            description={c.lastError}
          />
        )}
        <Descriptions size="small" column={{ xs: 1, md: 2, xl: 3 }}>
          <Descriptions.Item label="Mục đích">{PURPOSE_LABEL[c.purpose]}</Descriptions.Item>
          <Descriptions.Item label="Quay số">{MODE_LABEL[c.mode]}</Descriptions.Item>
          <Descriptions.Item label="Khung giờ">
            {c.windowStart}–{c.windowEnd} · {c.callDays.map((d) => DAY_LABEL[d]).join(', ')}
          </Descriptions.Item>
          <Descriptions.Item label="Gọi tối đa">
            {c.maxAttempts} lần, cách {c.retryDelayMinutes} phút
          </Descriptions.Item>
          {c.mode === 'progressive' && (
            <Descriptions.Item label="Amazon Connect">
              {c.connectInstanceName ? `${c.connectInstanceName} · ${c.dialRatio} cuộc/agent rảnh` : 'Giả lập'}
            </Descriptions.Item>
          )}
          <Descriptions.Item label="Bắt đầu">{formatDateTime(c.startedAt)}</Descriptions.Item>
          {c.completedAt && <Descriptions.Item label="Kết thúc">{formatDateTime(c.completedAt)}</Descriptions.Item>}
        </Descriptions>
        {c.description && <Typography.Paragraph type="secondary">{c.description}</Typography.Paragraph>}
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={10}>
          <Card title="Tiến độ" size="small" style={{ height: '100%' }}>
            <Progress percent={progressOf(c)} />
            <Row gutter={[8, 8]} style={{ marginTop: 8 }}>
              <Col span={8}>
                <Statistic title="Khách" value={s.total} />
              </Col>
              <Col span={8}>
                <Statistic title="Chờ gọi" value={s.byStatus.pending + s.byStatus.reserved} />
              </Col>
              <Col span={8}>
                <Statistic title="Đang gọi" value={s.byStatus.dialing} />
              </Col>
              <Col span={8}>
                <Statistic title="Hoàn tất" value={s.byStatus.done} valueStyle={{ color: '#389e0d' }} />
              </Col>
              <Col span={8}>
                <Statistic title="Hết lượt" value={s.byStatus.exhausted} />
              </Col>
              <Col span={8}>
                <Statistic title="DNC" value={s.byStatus.dnc} valueStyle={{ color: s.byStatus.dnc ? '#cf1322' : undefined }} />
              </Col>
            </Row>
          </Card>
        </Col>
        <Col xs={24} xl={14}>
          <Card title={`Kết quả cuộc gọi (${s.attempts} lượt, ${reached}% gặp agent)`} size="small" style={{ height: '100%' }}>
            <Space wrap>
              {(Object.entries(s.byResult) as [AttemptResult, number][]).map(([r, n]) => (
                <Tag key={r} color={r === 'connected' ? 'green' : r === 'dialing' || r === 'offered' ? 'processing' : 'default'}>
                  {ATTEMPT_RESULT_LABEL[r]}: {n}
                </Tag>
              ))}
              {s.attempts === 0 && <Typography.Text type="secondary">Chưa có lượt gọi</Typography.Text>}
            </Space>
            {s.byDisposition.length > 0 && (
              <>
                <Typography.Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
                  Kết quả agent ghi nhận
                </Typography.Text>
                <Space wrap style={{ marginTop: 4 }}>
                  {s.byDisposition.map((d) => (
                    <Tag key={d.label} color="blue">
                      {d.label}: {d.count}
                    </Tag>
                  ))}
                </Space>
              </>
            )}
          </Card>
        </Col>
      </Row>

      <Card>
        <Tabs
          items={[
            {
              key: 'contacts',
              label: `Danh sách gọi (${s.total})`,
              children: (
                <>
                  <Space wrap style={{ marginBottom: 12, justifyContent: 'space-between', width: '100%' }}>
                    <Space wrap>
                      <Select
                        allowClear
                        placeholder="Trạng thái"
                        style={{ width: 180 }}
                        value={status}
                        onChange={(v) => {
                          setStatus(v);
                          setPage(1);
                        }}
                        options={CAMPAIGN_CONTACT_STATUSES.map((st) => ({ value: st, label: CONTACT_STATUS_TAG[st].label }))}
                      />
                      <Input.Search
                        placeholder="Số điện thoại hoặc tên"
                        allowClear
                        onSearch={(v) => {
                          setQ(v);
                          setPage(1);
                        }}
                        style={{ width: 240 }}
                      />
                    </Space>
                    {canImport && (
                      <Space wrap>
                        <Upload
                          accept=".csv,text/csv"
                          showUploadList={false}
                          beforeUpload={(file) => {
                            void importFile(file);
                            return false;
                          }}
                        >
                          <Button icon={<UploadOutlined />} loading={busy}>
                            Nhập file CSV
                          </Button>
                        </Upload>
                        <Button icon={<UsergroupAddOutlined />} onClick={() => setSegmentOpen(true)}>
                          Thêm theo phân khúc
                        </Button>
                      </Space>
                    )}
                  </Space>
                  {canImport && (
                    <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
                      CSV có dòng tiêu đề, bắt buộc cột <code>phone</code> (hoặc <code>sdt</code>), tùy chọn cột <code>name</code>.
                      Các cột khác (số tiền, hạn thanh toán, sản phẩm…) hiện cho agent khi gọi. Số trùng hoặc trong DNC được bỏ qua.
                    </Typography.Paragraph>
                  )}
                  <Table<CampaignContactDto>
                    rowKey="id"
                    size="small"
                    loading={!contacts}
                    dataSource={contacts?.items ?? []}
                    scroll={{ x: 900 }}
                    pagination={{
                      current: page,
                      pageSize: PAGE,
                      total: contacts?.total ?? 0,
                      showSizeChanger: false,
                      onChange: setPage,
                    }}
                    columns={[
                      { title: 'Số', dataIndex: 'phone', width: 140, render: (p: string) => formatPhone(p) },
                      {
                        title: 'Khách',
                        key: 'name',
                        render: (_: unknown, r) =>
                          r.customerId ? <Link to={`/customers/${r.customerId}`}>{r.customerName ?? r.name}</Link> : (r.name ?? '—'),
                      },
                      {
                        title: 'Trạng thái',
                        dataIndex: 'status',
                        width: 150,
                        render: (st: CampaignContactStatus) => <Tag color={CONTACT_STATUS_TAG[st].color}>{CONTACT_STATUS_TAG[st].label}</Tag>,
                      },
                      { title: 'Lần gọi', dataIndex: 'attempts', width: 80 },
                      {
                        title: 'Kết quả gần nhất',
                        key: 'last',
                        render: (_: unknown, r) =>
                          r.lastDisposition ?? (r.lastResult ? ATTEMPT_RESULT_LABEL[r.lastResult] : '—'),
                      },
                      { title: 'Gọi lần cuối', dataIndex: 'lastAttemptAt', width: 165, render: formatDateTime },
                      {
                        title: 'Gọi tiếp lúc',
                        key: 'next',
                        width: 165,
                        render: (_: unknown, r) => (r.status === 'pending' ? formatDateTime(r.nextAttemptAt) : '—'),
                      },
                      {
                        title: '',
                        key: 'actions',
                        width: 70,
                        render: (_: unknown, r) =>
                          (r.status === 'pending' || r.status === 'reserved') && (
                            <Popconfirm title="Bỏ khách này khỏi chiến dịch?" onConfirm={() => void cancelContact(r.id)}>
                              <Button size="small" type="link" danger>
                                Hủy
                              </Button>
                            </Popconfirm>
                          ),
                      },
                    ]}
                  />
                </>
              ),
            },
            {
              key: 'calls',
              label: 'Cuộc gọi',
              children: <InteractionsTable campaignId={c.id} reloadKey={s.attempts} />,
            },
            ...(c.script
              ? [
                  {
                    key: 'script',
                    label: 'Kịch bản',
                    children: <Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }}>{c.script}</Typography.Paragraph>,
                  },
                ]
              : []),
          ]}
        />
      </Card>

      <Modal
        title="Thêm khách theo phân khúc"
        open={segmentOpen}
        onCancel={() => setSegmentOpen(false)}
        onOk={() => void importSegment()}
        okButtonProps={{ disabled: !segment.trim() }}
        confirmLoading={busy}
        okText="Thêm"
      >
        <Typography.Paragraph type="secondary">
          Thêm mọi khách hàng có phân khúc này (dùng số điện thoại chính). Khách đã có trong chiến dịch được bỏ qua.
        </Typography.Paragraph>
        <Input value={segment} onChange={(e) => setSegment(e.target.value)} placeholder="Ví dụ: VIP, Gold" maxLength={100} />
      </Modal>
    </Space>
  );
}
