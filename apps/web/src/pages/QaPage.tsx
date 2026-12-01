import { EditOutlined, PlusOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import {
  localDateString,
  type QaCandidate,
  type QaEvaluationDto,
  type QaEvaluationSummary,
  type QaFormDto,
  type QaStatus,
} from '@crm/shared';
import { App, Button, Card, Checkbox, Input, Modal, Popconfirm, Select, Space, Table, Tabs, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { QaFormEditor } from '../components/QaFormEditor';
import { RecordingButton } from '../components/RecordingButton';
import { CHANNEL_TAG, formatDateTime, formatDuration } from '../format';
import { useMe } from '../me';

export const QA_STATUS_TAG: Record<QaStatus, { color: string; label: string }> = {
  draft: { color: 'default', label: 'Nháp' },
  submitted: { color: 'blue', label: 'Chờ agent xác nhận' },
  acknowledged: { color: 'green', label: 'Agent đã xác nhận' },
  disputed: { color: 'red', label: 'Agent khiếu nại' },
};

export function ScoreTag({ score, critical }: { score: number | null; critical: boolean }) {
  if (critical) return <Tag color="red">0 · lỗi nghiêm trọng</Tag>;
  if (score == null) return <>—</>;
  const color = score >= 85 ? 'green' : score >= 70 ? 'gold' : 'red';
  return <Tag color={color}>{score.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}</Tag>;
}

export function evaluationColumns(showAgent = true) {
  return [
    { title: 'Tương tác', key: 'i', render: (_: unknown, e: QaEvaluationSummary) => (
        <Space direction="vertical" size={0}>
          <span>{formatDateTime(e.interactionStartedAt)}</span>
          <Space size={4}>
            <Tag color={CHANNEL_TAG[e.channel].color}>{CHANNEL_TAG[e.channel].label}</Tag>
            <Typography.Text type="secondary">{e.customerName ?? ''}</Typography.Text>
          </Space>
        </Space>
      ) },
    ...(showAgent ? [{ title: 'Agent', key: 'a', render: (_: unknown, e: QaEvaluationSummary) => e.agent?.name ?? '—' }] : []),
    { title: 'Người chấm', key: 'ev', render: (_: unknown, e: QaEvaluationSummary) => e.evaluator.name },
    { title: 'Phiếu', dataIndex: 'formName' },
    { title: 'Điểm', key: 's', render: (_: unknown, e: QaEvaluationSummary) => <ScoreTag score={e.score} critical={e.criticalFailed} /> },
    { title: 'Trạng thái', dataIndex: 'status', render: (s: QaStatus) => <Tag color={QA_STATUS_TAG[s].color}>{QA_STATUS_TAG[s].label}</Tag> },
    { title: '', key: 'go', width: 80, render: (_: unknown, e: QaEvaluationSummary) => <Link to={`/qa/evaluations/${e.id}`}>Mở</Link> },
  ];
}

function shift(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** QA workspace: pick interactions, evaluations, scorecards. */
export function QaPage() {
  const me = useMe();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'candidates';
  const today = localDateString(new Date(), me.tenant.timezone);

  const [forms, setForms] = useState<QaFormDto[]>([]);
  const [range, setRange] = useState({ from: shift(today, -6), to: today });
  const [unevaluated, setUnevaluated] = useState(true);
  const [candidates, setCandidates] = useState<QaCandidate[] | null>(null);
  const [evals, setEvals] = useState<QaEvaluationSummary[] | null>(null);
  const [status, setStatus] = useState<QaStatus | undefined>();
  const [picking, setPicking] = useState<QaCandidate | null>(null);
  const [formId, setFormId] = useState<string | undefined>();
  const [editing, setEditing] = useState<QaFormDto | 'new' | null>(null);

  const loadForms = useCallback(() => {
    api<QaFormDto[]>('/qa/forms').then(setForms).catch((e) => message.error(describeError(e)));
  }, [message]);
  useEffect(loadForms, [loadForms]);

  const loadCandidates = useCallback(
    (random = false) => {
      setCandidates(null);
      const q = new URLSearchParams({ from: range.from, to: range.to, unevaluated: unevaluated ? '1' : '0', random: random ? '1' : '0', limit: random ? '10' : '100' });
      api<QaCandidate[]>(`/qa/candidates?${q}`)
        .then(setCandidates)
        .catch((e) => {
          message.error(describeError(e));
          setCandidates([]);
        });
    },
    [range, unevaluated, message],
  );
  useEffect(() => {
    if (tab === 'candidates') loadCandidates();
  }, [tab, loadCandidates]);

  const loadEvals = useCallback(() => {
    setEvals(null);
    api<QaEvaluationSummary[]>(`/qa/evaluations${status ? `?status=${status}` : ''}`)
      .then(setEvals)
      .catch((e) => {
        message.error(describeError(e));
        setEvals([]);
      });
  }, [status, message]);
  useEffect(() => {
    if (tab === 'evaluations') loadEvals();
  }, [tab, loadEvals]);

  const activeForms = forms.filter((f) => f.active);

  const start = async () => {
    if (!picking || !formId) return;
    try {
      const e = await api<QaEvaluationDto>('/qa/evaluations', {
        method: 'POST',
        body: JSON.stringify({ interactionId: picking.interactionId, formId }),
      });
      setPicking(null);
      navigate(`/qa/evaluations/${e.id}`);
    } catch (err) {
      message.error(describeError(err));
    }
  };

  return (
    <Card title="Chất lượng (QA)">
      <Tabs
        activeKey={tab}
        onChange={(k) => setParams({ tab: k })}
        items={[
          {
            key: 'candidates',
            label: 'Chọn tương tác để chấm',
            children: (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Space wrap>
                  <Space.Compact>
                    <Input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} aria-label="Từ ngày" />
                    <Input type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} aria-label="Đến ngày" />
                  </Space.Compact>
                  <Checkbox checked={unevaluated} onChange={(e) => setUnevaluated(e.target.checked)}>
                    Chỉ tương tác chưa chấm
                  </Checkbox>
                  <Button icon={<ReloadOutlined />} onClick={() => loadCandidates()}>
                    Tải lại
                  </Button>
                  <Button icon={<ThunderboltOutlined />} onClick={() => loadCandidates(true)}>
                    Lấy mẫu ngẫu nhiên 10
                  </Button>
                </Space>
                <Table<QaCandidate>
                  rowKey="interactionId"
                  size="small"
                  loading={candidates === null}
                  dataSource={candidates ?? []}
                  pagination={{ pageSize: 25, hideOnSinglePage: true }}
                  columns={[
                    { title: 'Thời gian', dataIndex: 'startedAt', render: (v: string) => formatDateTime(v) },
                    { title: 'Kênh', dataIndex: 'channel', render: (c: QaCandidate['channel']) => <Tag color={CHANNEL_TAG[c].color}>{CHANNEL_TAG[c].label}</Tag> },
                    { title: 'Agent', key: 'a', render: (_: unknown, c) => c.agent?.name ?? '—' },
                    { title: 'Khách hàng', dataIndex: 'customerName', render: (v: string | null) => v ?? '—' },
                    { title: 'Thời lượng', dataIndex: 'durationSec', render: (v: number | null) => formatDuration(v) },
                    { title: 'Kết quả', dataIndex: 'dispositionLabel', render: (v: string | null) => v ?? '—' },
                    { title: 'Đã chấm', dataIndex: 'evaluations', width: 80, align: 'right' },
                    {
                      title: '',
                      key: 'actions',
                      width: 200,
                      render: (_: unknown, c) => (
                        <Space>
                          {c.hasRecording && <RecordingButton interactionId={c.interactionId} />}
                          <Button
                            size="small"
                            type="primary"
                            disabled={c.agent?.id === me.user.id}
                            onClick={() => {
                              setPicking(c);
                              setFormId(activeForms[0]?.id);
                            }}
                          >
                            Chấm điểm
                          </Button>
                        </Space>
                      ),
                    },
                  ]}
                />
              </Space>
            ),
          },
          {
            key: 'evaluations',
            label: 'Đánh giá',
            children: (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Space>
                  <Select
                    allowClear
                    placeholder="Mọi trạng thái"
                    style={{ width: 220 }}
                    value={status}
                    onChange={setStatus}
                    options={Object.entries(QA_STATUS_TAG).map(([value, t]) => ({ value, label: t.label }))}
                  />
                  <Button icon={<ReloadOutlined />} onClick={loadEvals} aria-label="Tải lại" />
                </Space>
                <Table<QaEvaluationSummary>
                  rowKey="id"
                  size="small"
                  loading={evals === null}
                  dataSource={evals ?? []}
                  pagination={{ pageSize: 25, hideOnSinglePage: true }}
                  columns={evaluationColumns()}
                />
              </Space>
            ),
          },
          {
            key: 'forms',
            label: 'Phiếu chấm',
            children: (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>
                  Phiếu mới
                </Button>
                <Table<QaFormDto>
                  rowKey="id"
                  size="small"
                  dataSource={forms}
                  pagination={false}
                  columns={[
                    { title: 'Tên', dataIndex: 'name' },
                    {
                      title: 'Tiêu chí',
                      key: 'n',
                      render: (_: unknown, f) => `${f.sections.length} mục · ${f.sections.reduce((n, s) => n + s.criteria.length, 0)} tiêu chí`,
                    },
                    { title: 'Đã dùng', dataIndex: 'evaluationCount', align: 'right' },
                    { title: 'Trạng thái', dataIndex: 'active', render: (a: boolean) => (a ? <Tag color="green">Đang dùng</Tag> : <Tag>Ngừng dùng</Tag>) },
                    {
                      title: '',
                      key: 'actions',
                      width: 160,
                      render: (_: unknown, f) => (
                        <Space>
                          <Button size="small" icon={<EditOutlined />} onClick={() => setEditing(f)}>
                            Sửa
                          </Button>
                          {f.evaluationCount === 0 && (
                            <Popconfirm
                              title="Xóa phiếu này?"
                              onConfirm={() =>
                                void api(`/qa/forms/${f.id}`, { method: 'DELETE' })
                                  .then(loadForms)
                                  .catch((e) => message.error(describeError(e)))
                              }
                            >
                              <Button size="small" danger>
                                Xóa
                              </Button>
                            </Popconfirm>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </Space>
            ),
          },
        ]}
      />

      <Modal
        open={!!picking}
        title="Chấm điểm tương tác"
        okText="Bắt đầu chấm"
        okButtonProps={{ disabled: !formId }}
        onOk={() => void start()}
        onCancel={() => setPicking(null)}
      >
        {picking && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Typography.Text>
              {formatDateTime(picking.startedAt)} · {picking.agent?.name} · {picking.customerName ?? 'Khách chưa xác định'}
            </Typography.Text>
            <Select
              style={{ width: '100%' }}
              value={formId}
              onChange={setFormId}
              placeholder="Chọn phiếu chấm"
              options={activeForms.map((f) => ({ value: f.id, label: f.name }))}
              aria-label="Phiếu chấm"
            />
          </Space>
        )}
      </Modal>

      <QaFormEditor
        open={editing !== null}
        form={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          loadForms();
        }}
      />
    </Card>
  );
}

/** Agent: own evaluations. */
export function MyQaPage() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<QaEvaluationSummary[] | null>(null);
  useEffect(() => {
    api<QaEvaluationSummary[]>('/qa/my-evaluations')
      .then(setRows)
      .catch((e) => {
        message.error(describeError(e));
        setRows([]);
      });
  }, [message]);
  const scored = (rows ?? []).filter((r) => r.score != null || r.criticalFailed);
  const avg = scored.length ? scored.reduce((s, r) => s + (r.criticalFailed ? 0 : (r.score ?? 0)), 0) / scored.length : null;
  return (
    <Card
      title="Đánh giá chất lượng của tôi"
      extra={avg != null && <Typography.Text>Điểm trung bình: <ScoreTag score={Math.round(avg * 10) / 10} critical={false} /></Typography.Text>}
    >
      <Table<QaEvaluationSummary>
        rowKey="id"
        size="small"
        loading={rows === null}
        dataSource={rows ?? []}
        pagination={{ pageSize: 25, hideOnSinglePage: true }}
        columns={evaluationColumns(false)}
        locale={{ emptyText: 'Chưa có đánh giá nào' }}
      />
    </Card>
  );
}
