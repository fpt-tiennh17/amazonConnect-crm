import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  FCR_WINDOW_DAYS,
  localDateString,
  type AgentReportRow,
  type CampaignReportRow,
  type InteractionReport,
  type ReportRange,
  type SlaReport,
  type SlaReportRow,
} from '@crm/shared';
import { Alert, App, Button, Card, Col, Empty, Input, Row, Segmented, Space, Statistic, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api';
import {
  CAMPAIGN_STATUS_TAG,
  CHANNEL_TAG,
  downloadCsv,
  formatDuration,
  formatMinutes,
  formatPercent,
} from '../format';
import { useMe } from '../me';

type TabKey = 'interactions' | 'agents' | 'campaigns' | 'sla';

function shift(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function presets(today: string): Record<string, ReportRange> {
  const monthStart = `${today.slice(0, 8)}01`;
  const prevMonthEnd = shift(monthStart, -1);
  return {
    'Hôm nay': { from: today, to: today },
    '7 ngày': { from: shift(today, -6), to: today },
    '30 ngày': { from: shift(today, -29), to: today },
    'Tháng này': { from: monthStart, to: today },
    'Tháng trước': { from: `${prevMonthEnd.slice(0, 8)}01`, to: prevMonthEnd },
  };
}

/** Bars per day: a light, dependency-free chart. */
function DayBars({ data }: { data: { date: string; a: number; b: number; c?: number }[]; }) {
  const max = Math.max(1, ...data.map((d) => d.a + d.b + (d.c ?? 0)));
  if (!data.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có dữ liệu" />;
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 140 }} role="img" aria-label="Biểu đồ theo ngày">
        {data.map((d) => (
          <Tooltip key={d.date} title={`${d.date}: ${d.a} · ${d.b}${d.c !== undefined ? ` · ${d.c}` : ''}`}>
            <div style={{ flex: 1, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
              {d.c !== undefined && <div style={{ height: `${(d.c / max) * 100}%`, background: '#ff7875' }} />}
              <div style={{ height: `${(d.b / max) * 100}%`, background: '#91caff' }} />
              <div style={{ height: `${(d.a / max) * 100}%`, background: '#1677ff' }} />
            </div>
          </Tooltip>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#8c8c8c', marginTop: 4 }}>
        <span>{data[0].date}</span>
        <span>{data[data.length - 1].date}</span>
      </div>
    </div>
  );
}

function Legend({ items }: { items: [string, string][] }) {
  return (
    <Space size="middle" style={{ fontSize: 12 }}>
      {items.map(([color, label]) => (
        <Space key={label} size={4}>
          <span style={{ display: 'inline-block', width: 10, height: 10, background: color }} />
          {label}
        </Space>
      ))}
    </Space>
  );
}

function InteractionsTab({ r }: { r: InteractionReport }) {
  const t = r.totals;
  const hourMax = Math.max(1, ...r.byHour.map((h) => h.total));
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Row gutter={[12, 12]}>
        {[
          ['Tổng tương tác', t.total],
          ['Gọi/nhắn vào', t.inbound],
          ['Gọi ra', t.outbound],
          ['Được trả lời', t.answered],
          ['Nhỡ', t.missed],
        ].map(([label, v]) => (
          <Col key={label} xs={12} md={6} xl={4}>
            <Card size="small">
              <Statistic title={label} value={v as number} />
            </Card>
          </Col>
        ))}
        <Col xs={12} md={6} xl={4}>
          <Card size="small">
            <Statistic title="Thời gian xử lý TB (AHT)" value={formatDuration(t.avgHandleSec)} />
          </Card>
        </Col>
        <Col xs={12} md={6} xl={4}>
          <Card size="small">
            <Statistic title="Tỷ lệ ghi kết quả" value={formatPercent(t.dispositionRate)} />
          </Card>
        </Col>
        <Col xs={12} md={6} xl={4}>
          <Card size="small">
            <Tooltip
              title={`Tương tác vào của khách đã biết mà khách không liên hệ lại trong ${FCR_WINDOW_DAYS} ngày sau (chỉ tính tương tác đã đủ ${FCR_WINDOW_DAYS} ngày).`}
            >
              <Statistic
                title="Giải quyết ngay lần đầu (FCR)"
                value={formatPercent(r.fcr.rate)}
                suffix={<Typography.Text type="secondary" style={{ fontSize: 12 }}>{` (${r.fcr.resolved}/${r.fcr.eligible})`}</Typography.Text>}
              />
            </Tooltip>
          </Card>
        </Col>
      </Row>
      <Card size="small" title="Theo ngày" extra={<Legend items={[['#1677ff', 'Vào'], ['#91caff', 'Ra'], ['#ff7875', 'Nhỡ']]} />}>
        <DayBars data={r.byDay.map((d) => ({ date: d.date, a: d.inbound - d.missed, b: d.outbound, c: d.missed }))} />
      </Card>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" title="Theo kênh">
            <Table
              size="small"
              rowKey="channel"
              pagination={false}
              dataSource={r.byChannel}
              columns={[
                { title: 'Kênh', dataIndex: 'channel', render: (c: keyof typeof CHANNEL_TAG) => <Tag color={CHANNEL_TAG[c].color}>{CHANNEL_TAG[c].label}</Tag> },
                { title: 'Tổng', dataIndex: 'total', align: 'right' },
                { title: 'Được trả lời', dataIndex: 'answered', align: 'right' },
                { title: 'AHT', dataIndex: 'avgHandleSec', align: 'right', render: (v: number | null) => formatDuration(v) },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="Kết quả cuộc gọi">
            <Table
              size="small"
              rowKey="label"
              pagination={false}
              dataSource={r.dispositions}
              locale={{ emptyText: 'Chưa có' }}
              columns={[
                { title: 'Kết quả', dataIndex: 'label' },
                { title: 'Số lượng', dataIndex: 'count', align: 'right' },
                {
                  title: 'Tỷ lệ',
                  key: 'pct',
                  align: 'right',
                  render: (_: unknown, d) => formatPercent(d.count / Math.max(1, r.dispositions.reduce((s, x) => s + x.count, 0))),
                },
              ]}
            />
          </Card>
        </Col>
      </Row>
      <Card size="small" title={`Theo giờ trong ngày (${r.timezone})`}>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 90 }}>
          {Array.from({ length: 24 }, (_, h) => {
            const n = r.byHour.find((x) => x.hour === h)?.total ?? 0;
            return (
              <Tooltip key={h} title={`${h}h: ${n}`}>
                <div style={{ flex: 1, height: `${(n / hourMax) * 100}%`, minHeight: n ? 2 : 0, background: '#1677ff' }} />
              </Tooltip>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 3, fontSize: 10, color: '#8c8c8c' }}>
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} style={{ flex: 1, textAlign: 'center' }}>
              {h % 3 === 0 ? h : ''}
            </div>
          ))}
        </div>
      </Card>
    </Space>
  );
}

function slaColumns() {
  return [
    { title: 'Nhóm', dataIndex: 'label' },
    { title: 'Tạo mới', dataIndex: 'created', align: 'right' as const },
    { title: 'Đã giải quyết', dataIndex: 'resolved', align: 'right' as const },
    {
      title: 'Đạt phản hồi đầu',
      key: 'fr',
      align: 'right' as const,
      render: (_: unknown, x: SlaReportRow) => `${formatPercent(x.firstResponseTotal ? x.firstResponseMet / x.firstResponseTotal : null)} (${x.firstResponseMet}/${x.firstResponseTotal})`,
    },
    {
      title: 'Đạt hạn xử lý',
      key: 'res',
      align: 'right' as const,
      render: (_: unknown, x: SlaReportRow) => `${formatPercent(x.resolutionTotal ? x.resolutionMet / x.resolutionTotal : null)} (${x.resolutionMet}/${x.resolutionTotal})`,
    },
    {
      title: 'Thời gian giải quyết TB',
      dataIndex: 'avgResolutionMin',
      align: 'right' as const,
      render: (v: number | null) => (v == null ? '—' : formatMinutes(v)),
    },
  ];
}

/** Supervisors and QA: historical reports with CSV export. */
export function ReportsPage() {
  const me = useMe();
  const { message } = App.useApp();
  const today = localDateString(new Date(), me.tenant.timezone);
  const [range, setRange] = useState<ReportRange>(presets(today)['7 ngày']);
  const [preset, setPreset] = useState<string>('7 ngày');
  const [tab, setTab] = useState<TabKey>('interactions');
  const [data, setData] = useState<{ tab: TabKey; value: unknown } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api<unknown>(`/reports/${tab}?from=${range.from}&to=${range.to}`)
      .then((value) => setData({ tab, value }))
      .catch((e) => {
        setError(describeError(e));
        setData(null);
      })
      .finally(() => setLoading(false));
  }, [tab, range]);
  useEffect(load, [load]);

  const name = (what: string) => `bao-cao-${what}-${range.from}_${range.to}.csv`;
  const exportCsv = () => {
    if (!data) return;
    if (data.tab === 'interactions') {
      const r = data.value as InteractionReport;
      downloadCsv(
        name('tuong-tac'),
        ['Ngày', 'Vào', 'Ra', 'Được trả lời', 'Nhỡ', 'AHT (giây)'],
        r.byDay.map((d) => [d.date, d.inbound, d.outbound, d.answered, d.missed, d.avgHandleSec]),
      );
    } else if (data.tab === 'agents') {
      downloadCsv(
        name('agent'),
        ['Agent', 'Đã xử lý', 'Vào', 'Ra', 'Nhỡ', 'Tổng thời gian (giây)', 'AHT (giây)', 'Tỷ lệ ghi kết quả', 'Case giải quyết', 'Số đánh giá QA', 'Điểm QA TB'],
        (data.value as AgentReportRow[]).map((a) => [
          a.name, a.handled, a.inbound, a.outbound, a.missed, a.talkSec, a.avgHandleSec,
          a.dispositionRate == null ? '' : a.dispositionRate.toFixed(3), a.casesResolved, a.qaCount, a.qaAvgScore,
        ]),
      );
    } else if (data.tab === 'campaigns') {
      const rows: (string | number | null)[][] = [];
      for (const c of data.value as CampaignReportRow[]) {
        const base = [c.name, CAMPAIGN_STATUS_TAG[c.status as keyof typeof CAMPAIGN_STATUS_TAG]?.label ?? c.status, c.contacts, c.pending, c.done, c.exhausted, c.dnc, c.attempts, c.connected];
        if (!c.dispositions.length) rows.push([...base, '', '']);
        for (const d of c.dispositions) rows.push([...base, d.label, d.count]);
      }
      downloadCsv(
        name('chien-dich'),
        ['Chiến dịch', 'Trạng thái', 'Danh sách', 'Chờ gọi', 'Hoàn tất', 'Hết lượt', 'DNC', 'Lượt gọi', 'Kết nối', 'Kết quả', 'Số lượng'],
        rows,
      );
    } else {
      const r = data.value as SlaReport;
      downloadCsv(
        name('sla'),
        ['Nhóm', 'Tạo mới', 'Đã giải quyết', 'Đạt phản hồi đầu', 'Tổng phản hồi đầu', 'Đạt hạn xử lý', 'Tổng hạn xử lý', 'TG giải quyết TB (phút)'],
        [r.totals, ...r.byPriority, ...r.byCategory].map((x) => [
          x.label, x.created, x.resolved, x.firstResponseMet, x.firstResponseTotal, x.resolutionMet, x.resolutionTotal, x.avgResolutionMin,
        ]),
      );
    }
  };

  const shown = data?.tab === tab ? data.value : null;

  return (
    <Card
      title="Báo cáo"
      extra={
        <Space wrap>
          <Segmented
            value={preset}
            options={[...Object.keys(presets(today)), 'Tùy chọn']}
            onChange={(v) => {
              setPreset(String(v));
              const p = presets(today)[String(v)];
              if (p) setRange(p);
            }}
          />
          {preset === 'Tùy chọn' && (
            <Space.Compact>
              <Input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} aria-label="Từ ngày" />
              <Input type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} aria-label="Đến ngày" />
            </Space.Compact>
          )}
          <Button icon={<ReloadOutlined />} onClick={load} loading={loading} aria-label="Tải lại" />
          <Button icon={<DownloadOutlined />} disabled={!shown} onClick={() => { exportCsv(); message.success('Đã xuất CSV'); }}>
            Xuất CSV (Excel)
          </Button>
        </Space>
      }
    >
      <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
        {range.from === range.to ? `Ngày ${range.from}` : `Từ ${range.from} đến ${range.to}`} · múi giờ {me.tenant.timezone}
      </Typography.Paragraph>
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as TabKey)}
        items={[
          { key: 'interactions', label: 'Tương tác' },
          { key: 'agents', label: 'Năng suất agent' },
          { key: 'campaigns', label: 'Chiến dịch' },
          { key: 'sla', label: 'SLA case' },
        ]}
      />
      {error && <Alert type="error" showIcon message={error} />}
      {!shown && !error && <Card loading bordered={false} />}
      {shown != null && tab === 'interactions' && <InteractionsTab r={shown as InteractionReport} />}
      {shown != null && tab === 'agents' && (
        <Table<AgentReportRow>
          rowKey="userId"
          size="small"
          loading={loading}
          dataSource={shown as AgentReportRow[]}
          pagination={false}
          scroll={{ x: 1000 }}
          columns={[
            { title: 'Agent', dataIndex: 'name', fixed: 'left' },
            { title: 'Đã xử lý', dataIndex: 'handled', align: 'right', sorter: (a, b) => a.handled - b.handled, defaultSortOrder: 'descend' },
            { title: 'Vào', dataIndex: 'inbound', align: 'right' },
            { title: 'Ra', dataIndex: 'outbound', align: 'right' },
            { title: 'Nhỡ', dataIndex: 'missed', align: 'right' },
            { title: 'Tổng thời gian', dataIndex: 'talkSec', align: 'right', render: (v: number) => formatDuration(v) },
            { title: 'AHT', dataIndex: 'avgHandleSec', align: 'right', render: (v: number | null) => formatDuration(v), sorter: (a, b) => (a.avgHandleSec ?? 0) - (b.avgHandleSec ?? 0) },
            { title: 'Ghi kết quả', dataIndex: 'dispositionRate', align: 'right', render: (v: number | null) => formatPercent(v) },
            { title: 'Case giải quyết', dataIndex: 'casesResolved', align: 'right' },
            {
              title: 'Điểm QA',
              key: 'qa',
              align: 'right',
              sorter: (a, b) => (a.qaAvgScore ?? -1) - (b.qaAvgScore ?? -1),
              render: (_: unknown, a) => (a.qaCount ? `${a.qaAvgScore ?? '—'} (${a.qaCount})` : '—'),
            },
          ]}
        />
      )}
      {shown != null && tab === 'campaigns' && (
        <Table<CampaignReportRow>
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={shown as CampaignReportRow[]}
          pagination={false}
          expandable={{
            rowExpandable: (c) => c.dispositions.length > 0,
            expandedRowRender: (c) => (
              <Space wrap>
                {c.dispositions.map((d) => (
                  <Tag key={d.code}>
                    {d.label}: {d.count} ({formatPercent(d.count / Math.max(1, c.connected || c.attempts))})
                  </Tag>
                ))}
              </Space>
            ),
          }}
          columns={[
            { title: 'Chiến dịch', dataIndex: 'name' },
            {
              title: 'Trạng thái',
              dataIndex: 'status',
              render: (s: string) => {
                const t = CAMPAIGN_STATUS_TAG[s as keyof typeof CAMPAIGN_STATUS_TAG];
                return <Tag color={t?.color}>{t?.label ?? s}</Tag>;
              },
            },
            { title: 'Danh sách', dataIndex: 'contacts', align: 'right' },
            { title: 'Chờ gọi', dataIndex: 'pending', align: 'right' },
            { title: 'Hoàn tất', dataIndex: 'done', align: 'right' },
            { title: 'Hết lượt', dataIndex: 'exhausted', align: 'right' },
            { title: 'DNC', dataIndex: 'dnc', align: 'right' },
            { title: 'Lượt gọi', dataIndex: 'attempts', align: 'right' },
            { title: 'Kết nối', key: 'conn', align: 'right', render: (_: unknown, c) => `${c.connected} (${formatPercent(c.connectRate)})` },
          ]}
        />
      )}
      {shown != null && tab === 'sla' && (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Row gutter={[12, 12]}>
            {(() => {
              const t = (shown as SlaReport).totals;
              return [
                ['Case tạo mới', String(t.created)],
                ['Đã giải quyết', String(t.resolved)],
                ['Đạt phản hồi đầu', formatPercent(t.firstResponseTotal ? t.firstResponseMet / t.firstResponseTotal : null)],
                ['Đạt hạn xử lý', formatPercent(t.resolutionTotal ? t.resolutionMet / t.resolutionTotal : null)],
                ['Đang mở và trễ', String(t.openBreached)],
                ['Giải quyết TB', t.avgResolutionMin == null ? '—' : formatMinutes(t.avgResolutionMin)],
              ].map(([l, v]) => (
                <Col key={l} xs={12} md={8} xl={4}>
                  <Card size="small">
                    <Statistic title={l} value={v} />
                  </Card>
                </Col>
              ));
            })()}
          </Row>
          <Card size="small" title="Theo ngày" extra={<Legend items={[['#1677ff', 'Tạo mới'], ['#91caff', 'Giải quyết']]} />}>
            <DayBars data={(shown as SlaReport).byDay.map((d) => ({ date: d.date, a: d.created, b: d.resolved }))} />
          </Card>
          <Card size="small" title="Theo mức ưu tiên">
            <Table size="small" rowKey="key" pagination={false} dataSource={(shown as SlaReport).byPriority} columns={slaColumns()} />
          </Card>
          <Card size="small" title="Theo phân loại">
            <Table size="small" rowKey="key" pagination={false} dataSource={(shown as SlaReport).byCategory} columns={slaColumns()} locale={{ emptyText: 'Không có case' }} />
          </Card>
        </Space>
      )}
    </Card>
  );
}
