import { ReloadOutlined } from '@ant-design/icons';
import type { AgentBoardRow, QueueBoardRow, RealtimeDashboard } from '@crm/shared';
import { Alert, Badge, Button, Card, Col, Empty, Row, Space, Statistic, Table, Tag, Tooltip, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, describeError } from '../api';
import { formatDuration, formatSpan } from '../format';

const REFRESH_MS = 10_000;

const STATE_COLOR: Record<string, string> = {
  Available: 'success',
  Offline: 'default',
  AfterCallWork: 'processing',
  Busy: 'error',
  CallingCustomer: 'error',
};

function stateBadge(a: AgentBoardRow) {
  const status = a.activeContact ? 'error' : (STATE_COLOR[a.state] ?? 'warning');
  return <Badge status={status as 'success'} text={a.activeContact ? 'Đang có cuộc gọi' : a.state} />;
}

/** Calls per hour of today as a small bar chart (inbound stacked with missed). */
function HourlyBars({ data }: { data: RealtimeDashboard['today']['byHour'] }) {
  const byHour = new Map(data.map((d) => [d.hour, d]));
  const max = Math.max(1, ...data.map((d) => d.inbound + d.outbound));
  const hours = Array.from({ length: 24 }, (_, h) => h);
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 120 }} role="img" aria-label="Số cuộc gọi theo giờ">
        {hours.map((h) => {
          const d = byHour.get(h);
          const total = d ? d.inbound + d.outbound : 0;
          const answeredIn = d ? d.inbound - d.missed : 0;
          return (
            <Tooltip
              key={h}
              title={d ? `${h}h: ${d.inbound} gọi vào (${d.missed} nhỡ), ${d.outbound} gọi ra` : `${h}h: không có cuộc gọi`}
            >
              <div style={{ flex: 1, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                {total > 0 && (
                  <>
                    <div style={{ height: `${(d!.outbound / max) * 100}%`, background: '#91caff' }} />
                    <div style={{ height: `${(answeredIn / max) * 100}%`, background: '#1677ff' }} />
                    <div style={{ height: `${(d!.missed / max) * 100}%`, background: '#ff7875' }} />
                  </>
                )}
              </div>
            </Tooltip>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 3, fontSize: 10, color: '#8c8c8c' }}>
        {hours.map((h) => (
          <div key={h} style={{ flex: 1, textAlign: 'center' }}>
            {h % 3 === 0 ? h : ''}
          </div>
        ))}
      </div>
      <Space size="middle" style={{ fontSize: 12, marginTop: 4 }}>
        <span><span style={{ display: 'inline-block', width: 10, height: 10, background: '#1677ff' }} /> Gọi vào được trả lời</span>
        <span><span style={{ display: 'inline-block', width: 10, height: 10, background: '#ff7875' }} /> Nhỡ</span>
        <span><span style={{ display: 'inline-block', width: 10, height: 10, background: '#91caff' }} /> Gọi ra</span>
      </Space>
    </div>
  );
}

export function DashboardPage() {
  const [data, setData] = useState<RealtimeDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api<RealtimeDashboard>('/dashboard/realtime')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(describeError(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  if (!data) return error ? <Alert type="error" showIcon message={error} /> : <Card loading />;

  const t = data.today;
  const now = Date.now();
  const online = data.agents.filter((a) => a.online).length;

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>
          Dashboard thời gian thực
        </Typography.Title>
        <Space>
          <Typography.Text type="secondary">
            Cập nhật {new Date(data.generatedAt).toLocaleTimeString('vi-VN')} · tự làm mới mỗi {REFRESH_MS / 1000} giây
          </Typography.Text>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={load} aria-label="Làm mới" />
        </Space>
      </Space>
      {error && <Alert type="warning" showIcon message={`Không làm mới được: ${error}`} />}

      <Row gutter={[16, 16]}>
        {[
          { title: 'Đang diễn ra', value: t.activeNow },
          { title: 'Cuộc gọi hôm nay', value: t.total },
          { title: 'Gọi vào / Gọi ra', value: `${t.inbound} / ${t.outbound}` },
          {
            title: 'Nhỡ',
            value: t.missed,
            suffix: t.inbound ? <small>({Math.round((t.missed / t.inbound) * 100)}%)</small> : null,
            color: t.missed ? '#cf1322' : undefined,
          },
          { title: 'Thời gian xử lý TB', value: formatDuration(t.avgHandleSec) },
          { title: 'Đã phân loại', value: t.dispositionRate == null ? '—' : `${Math.round(t.dispositionRate * 100)}%` },
        ].map((s) => (
          <Col key={s.title} xs={12} md={8} xl={4}>
            <Card size="small">
              <Statistic title={s.title} value={s.value} suffix={s.suffix} valueStyle={{ color: s.color }} />
            </Card>
          </Col>
        ))}
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={14}>
          <Card title="Cuộc gọi theo giờ (hôm nay)" size="small">
            {t.total ? <HourlyBars data={t.byHour} /> : <Empty description="Chưa có cuộc gọi hôm nay" />}
          </Card>
        </Col>
        <Col xs={24} xl={10}>
          <Card title="Case" size="small" extra={<Link to="/cases">Xem tất cả</Link>}>
            <Row gutter={[8, 8]}>
              <Col span={8}>
                <Statistic title="Đang mở" value={data.cases.open} />
              </Col>
              <Col span={8}>
                <Link to="/cases?overdue=1">
                  <Statistic
                    title="Trễ SLA"
                    value={data.cases.breached}
                    valueStyle={{ color: data.cases.breached ? '#cf1322' : undefined }}
                  />
                </Link>
              </Col>
              <Col span={8}>
                <Statistic
                  title="Sắp trễ"
                  value={data.cases.atRisk}
                  valueStyle={{ color: data.cases.atRisk ? '#d48806' : undefined }}
                />
              </Col>
              <Col span={8}>
                <Link to="/cases?assignee=unassigned">
                  <Statistic title="Chưa giao" value={data.cases.unassigned} />
                </Link>
              </Col>
              <Col span={8}>
                <Statistic title="Tạo hôm nay" value={data.cases.createdToday} />
              </Col>
              <Col span={8}>
                <Statistic title="Giải quyết hôm nay" value={data.cases.resolvedToday} />
              </Col>
            </Row>
            {t.topDispositions.length > 0 && (
              <>
                <Typography.Text type="secondary" style={{ display: 'block', marginTop: 16 }}>
                  Kết quả cuộc gọi nhiều nhất hôm nay
                </Typography.Text>
                <Space wrap style={{ marginTop: 4 }}>
                  {t.topDispositions.map((d) => (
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

      <Card title={`Agent (${online} trực tuyến / ${data.agents.length})`} size="small">
        <Table<AgentBoardRow>
          rowKey="userId"
          size="small"
          pagination={false}
          dataSource={data.agents}
          locale={{ emptyText: 'Chưa có agent nào đăng nhập CRM' }}
          columns={[
            { title: 'Agent', dataIndex: 'name' },
            { title: 'Trạng thái', key: 'state', render: (_: unknown, a) => stateBadge(a) },
            {
              title: 'Trong trạng thái',
              key: 'since',
              render: (_: unknown, a) => (a.stateSince ? formatSpan(now - new Date(a.stateSince).getTime()) : '—'),
            },
            {
              title: 'Cuộc gọi hiện tại',
              key: 'live',
              render: (_: unknown, a) =>
                a.activeContact ? (
                  <Space size={4}>
                    <Tag color={a.activeContact.state === 'incoming' ? 'gold' : 'green'}>
                      {a.activeContact.state === 'incoming' ? 'Đổ chuông' : 'Đàm thoại'}
                    </Tag>
                    {a.activeContact.customerName ?? 'Khách chưa xác định'}
                    <Typography.Text type="secondary">
                      · {formatSpan(now - new Date(a.activeContact.startedAt).getTime())}
                    </Typography.Text>
                  </Space>
                ) : (
                  '—'
                ),
            },
            { title: 'Đã xử lý hôm nay', dataIndex: 'handledToday', width: 140 },
            { title: 'TB / cuộc', dataIndex: 'avgHandleSecToday', width: 100, render: formatDuration },
          ]}
        />
      </Card>

      <Card title="Hàng chờ Amazon Connect" size="small">
        {data.connect.length === 0 && <Empty description="Chưa cấu hình instance Amazon Connect" />}
        {data.connect
          .filter((i) => i.error)
          .map((i) => (
            <Alert
              key={i.instanceName}
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message={`Chưa lấy được số liệu hàng chờ của "${i.instanceName}"`}
              description={i.error}
            />
          ))}
        {data.connect.length > 0 && (
          <Table<QueueBoardRow>
            rowKey={(q) => `${q.instanceName}|${q.queueId}`}
            size="small"
            pagination={false}
            dataSource={data.queues}
            locale={{ emptyText: 'Chưa có số liệu hàng chờ' }}
            columns={[
              { title: 'Hàng chờ', dataIndex: 'queueName' },
              ...(data.connect.length > 1 ? [{ title: 'Instance', dataIndex: 'instanceName' }] : []),
              {
                title: 'Đang chờ',
                dataIndex: 'contactsInQueue',
                render: (n: number) => <Typography.Text strong type={n ? 'danger' : undefined}>{n}</Typography.Text>,
              },
              {
                title: 'Chờ lâu nhất',
                dataIndex: 'oldestContactAgeSec',
                render: (s: number | null) => (s ? formatDuration(s) : '—'),
              },
              { title: 'Agent online', dataIndex: 'agentsOnline' },
              { title: 'Sẵn sàng', dataIndex: 'agentsAvailable' },
              { title: 'Đang gọi', dataIndex: 'agentsOnContact' },
              { title: 'ACW', dataIndex: 'agentsAfterContactWork' },
            ]}
          />
        )}
      </Card>
    </Space>
  );
}
