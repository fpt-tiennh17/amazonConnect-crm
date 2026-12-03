import { ReloadOutlined } from '@ant-design/icons';
import {
  computeQaScore,
  Permission,
  QA_SCALE_MAX,
  type ContactAnalysis,
  type QaAnswers,
  type QaAnswerValue,
  type QaEvaluationDto,
} from '@crm/shared';
import { Alert, App, Button, Card, Col, Descriptions, Empty, Input, Radio, Row, Space, Spin, Tag, Typography } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { RecordingButton } from '../components/RecordingButton';
import { CHANNEL_TAG, formatDateTime } from '../format';
import { useCan } from '../me';
import { QA_STATUS_TAG, ScoreTag } from './QaPage';

const SENTIMENT_COLOR: Record<string, string> = { POSITIVE: 'green', NEGATIVE: 'red', MIXED: 'orange', NEUTRAL: 'default' };
const SENTIMENT_LABEL: Record<string, string> = { POSITIVE: 'tích cực', NEGATIVE: 'tiêu cực', MIXED: 'lẫn lộn', NEUTRAL: 'trung tính' };

function mmss(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Contact Lens score is -5..+5 per participant. */
function SentimentScore({ v }: { v: number | null }) {
  if (v == null) return <>—</>;
  const color = v >= 1 ? 'green' : v <= -1 ? 'red' : 'default';
  return <Tag color={color}>{v > 0 ? '+' : ''}{v.toFixed(1)}</Tag>;
}

export function ContactLensPanel({ interactionId }: { interactionId: string }) {
  const [a, setA] = useState<ContactAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    (refresh = false) => {
      setLoading(true);
      api<ContactAnalysis>(`/qa/interactions/${interactionId}/analysis${refresh ? '?refresh=1' : ''}`)
        .then((x) => {
          setA(x);
          setError(null);
        })
        .catch((e) => setError(describeError(e)))
        .finally(() => setLoading(false));
    },
    [interactionId],
  );
  useEffect(() => load(), [load]);

  return (
    <Card
      size="small"
      title="Contact Lens: phiên âm và cảm xúc"
      extra={<Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => load(true)} aria-label="Tải lại phân tích" />}
    >
      {error && <Alert type="error" showIcon message={error} />}
      {!a && !error && <Spin />}
      {a && a.status !== 'found' && (
        <Alert type={a.status === 'error' ? 'error' : 'info'} showIcon message={a.message ?? 'Không có phân tích'} />
      )}
      {a && a.status === 'found' && (
        <Space direction="vertical" style={{ width: '100%' }}>
          <Descriptions size="small" column={2}>
            <Descriptions.Item label="Cảm xúc khách">
              <SentimentScore v={a.overallSentiment.customer} />
            </Descriptions.Item>
            <Descriptions.Item label="Cảm xúc agent">
              <SentimentScore v={a.overallSentiment.agent} />
            </Descriptions.Item>
            <Descriptions.Item label="Agent nói">{a.talkTime.agentMs != null ? mmss(a.talkTime.agentMs) : '—'}</Descriptions.Item>
            <Descriptions.Item label="Khách nói">{a.talkTime.customerMs != null ? mmss(a.talkTime.customerMs) : '—'}</Descriptions.Item>
            <Descriptions.Item label="Im lặng">{a.nonTalkTimeMs != null ? mmss(a.nonTalkTimeMs) : '—'}</Descriptions.Item>
            <Descriptions.Item label="Ngắt lời">{a.interruptions ?? '—'}</Descriptions.Item>
          </Descriptions>
          {a.categories.length > 0 && (
            <div>
              {a.categories.map((c) => (
                <Tag key={c} color="purple">
                  {c}
                </Tag>
              ))}
            </div>
          )}
          {a.redacted && <Typography.Text type="secondary">Phiên âm đã che thông tin cá nhân (PII redaction).</Typography.Text>}
          <div style={{ maxHeight: 420, overflowY: 'auto', border: '1px solid #f0f0f0', borderRadius: 6, padding: 8 }}>
            {a.transcript.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có phiên âm" />}
            {a.transcript.map((t, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6, flexDirection: t.participant === 'AGENT' ? 'row' : 'row-reverse' }}>
                <div
                  style={{
                    maxWidth: '80%',
                    background: t.participant === 'AGENT' ? '#f0f7ff' : '#f6ffed',
                    padding: '4px 8px',
                    borderRadius: 6,
                  }}
                >
                  <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                    {t.participant === 'AGENT' ? 'Agent' : t.participant === 'CUSTOMER' ? 'Khách' : 'Khác'} · {mmss(t.beginMs)}
                    {t.sentiment && t.sentiment !== 'NEUTRAL' && (
                      <Tag color={SENTIMENT_COLOR[t.sentiment]} style={{ marginLeft: 6, fontSize: 10 }}>
                        {SENTIMENT_LABEL[t.sentiment]}
                      </Tag>
                    )}
                  </Typography.Text>
                  <div>{t.content}</div>
                </div>
              </div>
            ))}
          </div>
        </Space>
      )}
    </Card>
  );
}

/** Score an interaction (evaluator) or read and respond to it (agent). */
export function QaEvaluationPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const can = useCan();
  const { message, modal } = App.useApp();
  const [e, setE] = useState<QaEvaluationDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<QaAnswers>({});
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);
  const [reply, setReply] = useState('');

  const apply = (x: QaEvaluationDto) => {
    setE(x);
    setAnswers(x.answers);
    setComment(x.comment ?? '');
  };

  useEffect(() => {
    api<QaEvaluationDto>(`/qa/evaluations/${id}`)
      .then(apply)
      .catch((err) => setError(describeError(err)));
  }, [id]);

  const live = useMemo(() => (e ? computeQaScore(e.sections, answers) : null), [e, answers]);

  if (error) return <Alert type="error" showIcon message={error} />;
  if (!e || !live) return <Spin />;

  const editable = e.can.edit;
  const setAnswer = (cid: string, value: QaAnswerValue) => setAnswers({ ...answers, [cid]: { ...answers[cid], value } });
  const setNote = (cid: string, note: string) => setAnswers({ ...answers, [cid]: { value: answers[cid]?.value ?? 'na', note } });

  const save = async (submit: boolean) => {
    setSaving(true);
    try {
      apply(await api<QaEvaluationDto>(`/qa/evaluations/${e.id}`, { method: 'PUT', body: JSON.stringify({ answers, comment, submit }) }));
      message.success(submit ? 'Đã gửi đánh giá cho agent' : 'Đã lưu nháp');
    } catch (err) {
      message.error(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const respond = async (action: 'acknowledge' | 'dispute') => {
    setSaving(true);
    try {
      apply(await api<QaEvaluationDto>(`/qa/evaluations/${e.id}/respond`, { method: 'POST', body: JSON.stringify({ action, comment: reply || null }) }));
      message.success(action === 'acknowledge' ? 'Đã xác nhận' : 'Đã gửi khiếu nại');
    } catch (err) {
      message.error(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} xl={14}>
        <Card
          title={
            <Space>
              <span>Đánh giá QA</span>
              <Tag color={QA_STATUS_TAG[e.status].color}>{QA_STATUS_TAG[e.status].label}</Tag>
            </Space>
          }
          extra={
            <Space>
              <Typography.Text>Điểm:</Typography.Text>
              <ScoreTag score={live.score} critical={live.criticalFailed} />
            </Space>
          }
        >
          <Descriptions size="small" column={2} style={{ marginBottom: 12 }}>
            <Descriptions.Item label="Tương tác">
              {formatDateTime(e.interactionStartedAt)} <Tag color={CHANNEL_TAG[e.channel].color}>{CHANNEL_TAG[e.channel].label}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Khách hàng">{e.customerName ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="Agent">{e.agent?.name ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="Người chấm">{e.evaluator.name}</Descriptions.Item>
            <Descriptions.Item label="Phiếu">{e.formName}</Descriptions.Item>
            <Descriptions.Item label="Ghi âm">
              {e.channel === 'VOICE' && can(Permission.RecordingListen) ? <RecordingButton interactionId={e.interactionId} label="Nghe" /> : '—'}
            </Descriptions.Item>
          </Descriptions>

          {e.sections.map((s) => (
            <Card key={s.id} size="small" title={s.title} style={{ marginBottom: 12 }}>
              {s.criteria.map((c) => {
                const a = answers[c.id];
                return (
                  <div key={c.id} style={{ padding: '6px 0', borderBottom: '1px dashed #f0f0f0' }}>
                    <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
                      <span>
                        {c.label}{' '}
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          ({c.weight}){c.critical ? ' · ' : ''}
                        </Typography.Text>
                        {c.critical && <Tag color="red">nghiêm trọng</Tag>}
                      </span>
                      {c.kind === 'yes_no' ? (
                        <Radio.Group
                          disabled={!editable}
                          value={a?.value}
                          onChange={(ev) => setAnswer(c.id, ev.target.value)}
                          optionType="button"
                          size="small"
                          options={[
                            { value: 'yes', label: 'Đạt' },
                            { value: 'no', label: 'Không đạt' },
                            { value: 'na', label: 'N/A' },
                          ]}
                        />
                      ) : (
                        <Radio.Group
                          disabled={!editable}
                          value={a?.value}
                          onChange={(ev) => setAnswer(c.id, ev.target.value)}
                          optionType="button"
                          size="small"
                          options={[
                            ...Array.from({ length: QA_SCALE_MAX }, (_, i) => ({ value: i + 1, label: String(i + 1) })),
                            { value: 'na', label: 'N/A' },
                          ]}
                        />
                      )}
                    </Space>
                    {(editable || a?.note) && (
                      <Input
                        size="small"
                        variant="borderless"
                        placeholder={editable ? 'Ghi chú cho tiêu chí (tùy chọn)' : ''}
                        readOnly={!editable}
                        value={a?.note ?? ''}
                        onChange={(ev) => setNote(c.id, ev.target.value)}
                        style={{ paddingLeft: 0, color: '#8c8c8c' }}
                      />
                    )}
                  </div>
                );
              })}
            </Card>
          ))}

          <Typography.Text strong>Nhận xét chung</Typography.Text>
          <Input.TextArea rows={3} readOnly={!editable} value={comment} onChange={(ev) => setComment(ev.target.value)} style={{ margin: '6px 0 12px' }} aria-label="Nhận xét chung" />

          {e.agentComment && (
            <Alert
              type={e.status === 'disputed' ? 'warning' : 'info'}
              showIcon
              style={{ marginBottom: 12 }}
              message={e.status === 'disputed' ? 'Agent khiếu nại' : 'Phản hồi của agent'}
              description={e.agentComment}
            />
          )}

          {editable && (
            <Space>
              {live.unanswered.length > 0 && <Typography.Text type="secondary">Còn {live.unanswered.length} tiêu chí chưa chấm</Typography.Text>}
              <Button loading={saving} onClick={() => void save(false)}>
                Lưu nháp
              </Button>
              <Button type="primary" loading={saving} disabled={live.unanswered.length > 0} onClick={() => void save(true)}>
                {e.status === 'disputed' ? 'Gửi lại cho agent' : 'Gửi cho agent'}
              </Button>
              {e.status === 'draft' && (
                <Button
                  danger
                  onClick={() =>
                    modal.confirm({
                      title: 'Xóa bản nháp?',
                      onOk: async () => {
                        await api(`/qa/evaluations/${e.id}`, { method: 'DELETE' });
                        navigate('/qa?tab=evaluations');
                      },
                    })
                  }
                >
                  Xóa nháp
                </Button>
              )}
            </Space>
          )}

          {e.can.respond && (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Input.TextArea rows={2} placeholder="Ý kiến của bạn (bắt buộc khi khiếu nại)" value={reply} onChange={(ev) => setReply(ev.target.value)} aria-label="Ý kiến của agent" />
              <Space>
                <Button type="primary" loading={saving} onClick={() => void respond('acknowledge')}>
                  Xác nhận đã xem
                </Button>
                <Button danger loading={saving} disabled={!reply.trim()} onClick={() => void respond('dispute')}>
                  Khiếu nại đánh giá
                </Button>
              </Space>
            </Space>
          )}
          <div style={{ marginTop: 12 }}>
            <Link to={can(Permission.QaEvaluate) ? '/qa?tab=evaluations' : '/qa/mine'}>← Danh sách đánh giá</Link>
          </div>
        </Card>
      </Col>
      <Col xs={24} xl={10}>
        {can(Permission.QaEvaluate) && e.channel === 'VOICE' ? (
          <ContactLensPanel interactionId={e.interactionId} />
        ) : (
          <Card size="small" title="Gợi ý">
            <Typography.Text type="secondary">
              Điểm quy về thang 100 theo trọng số. "N/A" không tính vào điểm. Tiêu chí nghiêm trọng "Không đạt" thì cả phiếu được 0 điểm.
            </Typography.Text>
          </Card>
        )}
      </Col>
    </Row>
  );
}
