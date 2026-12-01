import { EditOutlined, LinkOutlined } from '@ant-design/icons';
import {
  CASE_PRIORITIES,
  CASE_STATUSES,
  DEFAULT_CASE_CATEGORIES,
  formatCaseNumber,
  slaState,
  type CaseActivityDto,
  type CaseDto,
  type CaseStatus,
  type CaseUpdateInput,
  type UserRef,
} from '@crm/shared';
import {
  Alert,
  App,
  AutoComplete,
  Button,
  Card,
  Col,
  Descriptions,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Tag,
  Timeline,
  Typography,
} from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { CreateTaskButton } from '../components/ChannelActions';
import { CustomerPicker } from '../components/CustomerPicker';
import { InteractionsTable } from '../components/InteractionsTable';
import {
  CASE_PRIORITY_TAG,
  CASE_SOURCE_LABEL,
  CASE_STATUS_TAG,
  formatDateTime,
  formatMinutes,
  formatSpan,
} from '../format';
import { useMe } from '../me';
import { useSoftphone } from '../softphone/SoftphoneContext';

const FIELD_LABEL: Record<string, string> = {
  subject: 'tiêu đề',
  description: 'mô tả',
  category: 'phân loại',
  customer: 'khách hàng',
};

function describeActivity(a: CaseActivityDto): string {
  const d = a.data as Record<string, string | string[] | null>;
  switch (a.kind) {
    case 'created':
      return `tạo case${d.assigneeName ? `, giao cho ${d.assigneeName}` : ''}`;
    case 'comment':
      return 'ghi chú';
    case 'status': {
      const base = `chuyển trạng thái ${CASE_STATUS_TAG[d.from as CaseStatus]?.label ?? d.from} → ${CASE_STATUS_TAG[d.to as CaseStatus]?.label ?? d.to}`;
      if (d.slaPaused) return `${base} (tạm dừng SLA)`;
      if (d.slaResumed) return `${base} (SLA chạy lại, lùi hạn ${formatMinutes(Number(d.pausedMinutes) || 0)})`;
      return base;
    }
    case 'priority':
      return `đổi ưu tiên ${CASE_PRIORITY_TAG[d.from as keyof typeof CASE_PRIORITY_TAG]?.label ?? d.from} → ${CASE_PRIORITY_TAG[d.to as keyof typeof CASE_PRIORITY_TAG]?.label ?? d.to}`;
    case 'assignee':
      return d.toName ? `giao cho ${d.toName}` : `bỏ giao${d.fromName ? ` (${d.fromName})` : ''}`;
    case 'link_interaction':
      return 'gắn cuộc gọi vào case';
    case 'update':
      return `cập nhật ${((d.fields as string[]) ?? []).map((f) => FIELD_LABEL[f] ?? f).join(', ')}`;
  }
}

function SlaLine({
  label,
  due,
  done,
  start,
  pausedAt = null,
}: {
  label: string;
  due: string | null;
  done: string | null;
  start: string;
  pausedAt?: string | null;
}) {
  const state = slaState(due, done, start, new Date(), pausedAt);
  if (state === 'none' || !due) return <>—</>;
  const left = new Date(due).getTime() - Date.now();
  const color = { met: 'success', breached: 'error', at_risk: 'warning', on_track: 'default', paused: 'purple' }[state];
  const text =
    state === 'paused'
      ? 'Tạm dừng'
      : state === 'met'
        ? 'Đạt'
        : state === 'breached'
          ? done
            ? 'Trễ hạn'
            : `Trễ ${formatSpan(left)}`
          : `Còn ${formatSpan(left)}`;
  return (
    <Space size={4} wrap>
      <Tag color={color}>{text}</Tag>
      <Typography.Text type="secondary">
        {state === 'paused' && pausedAt
          ? `chờ khách từ ${formatDateTime(pausedAt)}, hạn sẽ lùi tương ứng`
          : `${label} ${formatDateTime(due)}`}
      </Typography.Text>
    </Space>
  );
}

export function CaseDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { message } = App.useApp();
  const me = useMe();
  const sp = useSoftphone();
  const [c, setC] = useState<CaseDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assignees, setAssignees] = useState<UserRef[]>([]);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState('');
  const [statusDialog, setStatusDialog] = useState<CaseStatus | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [editing, setEditing] = useState(false);
  const [editForm] = Form.useForm<CaseUpdateInput>();

  useEffect(() => {
    setC(null);
    api<CaseDto>(`/cases/${id}`)
      .then(setC)
      .catch((e) => setError(describeError(e)));
  }, [id]);

  useEffect(() => {
    if (c?.can.reassign && !assignees.length) {
      api<UserRef[]>('/cases/assignees').then(setAssignees).catch(() => setAssignees([]));
    }
  }, [c?.can.reassign, assignees.length]);

  const update = useCallback(
    async (body: CaseUpdateInput, done?: string) => {
      setBusy(true);
      try {
        setC(await api<CaseDto>(`/cases/${id}`, { method: 'PUT', body: JSON.stringify(body) }));
        if (done) message.success(done);
        return true;
      } catch (e) {
        message.error(describeError(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [id, message],
  );

  if (error) return <Alert type="error" showIcon message={error} />;
  if (!c) return <Spin />;

  const liveInteraction = sp.contact?.interaction;
  const canLinkLive = c.can.edit && liveInteraction && !c.interactionIds.includes(liveInteraction.id);

  const changeStatus = (to: CaseStatus) => {
    if ((to === 'resolved' || to === 'closed') && c.status !== 'resolved') {
      setStatusNote('');
      setStatusDialog(to);
    } else void update({ status: to }, 'Đã cập nhật trạng thái');
  };

  const addComment = async () => {
    if (!comment.trim()) return;
    setBusy(true);
    try {
      setC(await api<CaseDto>(`/cases/${id}/comments`, { method: 'POST', body: JSON.stringify({ body: comment }) }));
      setComment('');
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const linkLive = async () => {
    if (!liveInteraction) return;
    setBusy(true);
    try {
      setC(
        await api<CaseDto>(`/cases/${id}/interactions`, {
          method: 'POST',
          body: JSON.stringify({ interactionId: liveInteraction.id }),
        }),
      );
      message.success('Đã gắn cuộc gọi vào case');
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const statusOptions = CASE_STATUSES.filter((s) => s !== 'new' || c.status === 'new').map((s) => ({
    value: s,
    label: CASE_STATUS_TAG[s].label,
    disabled: c.status === 'closed' && !c.can.reopen && s !== 'closed',
  }));

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {!c.can.edit && c.status !== 'closed' && (
        <Alert type="info" showIcon message={`Case đang do ${c.assignee?.name ?? 'người khác'} xử lý. Bạn vẫn có thể ghi chú.`} />
      )}
      {c.status === 'closed' && <Alert type="warning" showIcon message="Case đã đóng" />}

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={15}>
          <Card
            title={
              <Space wrap>
                <Typography.Text type="secondary">{formatCaseNumber(c.number)}</Typography.Text>
                <Typography.Title level={4} style={{ margin: 0 }}>
                  {c.subject}
                </Typography.Title>
              </Space>
            }
            extra={
              c.can.edit && (
                <Button
                  icon={<EditOutlined />}
                  onClick={() => {
                    editForm.setFieldsValue({
                      subject: c.subject,
                      description: c.description,
                      category: c.category,
                      customerId: c.customer?.id ?? null,
                    });
                    setEditing(true);
                  }}
                >
                  Sửa
                </Button>
              )
            }
          >
            <Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }}>
              {c.description || <Typography.Text type="secondary">Không có mô tả</Typography.Text>}
            </Typography.Paragraph>
          </Card>

          <Card title="Diễn biến" style={{ marginTop: 16 }}>
            <Timeline
              items={c.activities.map((a) => ({
                color: a.kind === 'comment' ? 'blue' : a.kind === 'status' ? 'green' : 'gray',
                children: (
                  <div>
                    <Typography.Text strong>{a.actor?.name ?? 'Hệ thống'}</Typography.Text>{' '}
                    <Typography.Text type="secondary">{describeActivity(a)}</Typography.Text>{' '}
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      · {formatDateTime(a.createdAt)}
                    </Typography.Text>
                    {a.body && (
                      <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{a.body}</Typography.Paragraph>
                    )}
                  </div>
                ),
              }))}
            />
            {(c.status !== 'closed' || c.can.reopen) && (
              <Space.Compact style={{ width: '100%' }} direction="vertical">
                <Input.TextArea
                  rows={3}
                  placeholder="Ghi chú nội bộ (khách hàng không thấy)"
                  value={comment}
                  maxLength={10_000}
                  onChange={(e) => setComment(e.target.value)}
                />
                <div style={{ marginTop: 8 }}>
                  <Button type="primary" disabled={!comment.trim()} loading={busy} onClick={() => void addComment()}>
                    Thêm ghi chú
                  </Button>
                </div>
              </Space.Compact>
            )}
          </Card>
        </Col>

        <Col xs={24} xl={9}>
          <Card title="Thông tin">
            <Descriptions column={1} size="small">
              <Descriptions.Item label="Trạng thái">
                <Select
                  value={c.status}
                  options={statusOptions}
                  onChange={changeStatus}
                  disabled={busy || (!c.can.edit && !c.can.reopen)}
                  style={{ minWidth: 180 }}
                  aria-label="Trạng thái"
                />
              </Descriptions.Item>
              <Descriptions.Item label="Ưu tiên">
                <Select
                  value={c.priority}
                  options={CASE_PRIORITIES.map((p) => ({ value: p, label: CASE_PRIORITY_TAG[p].label }))}
                  onChange={(p) => void update({ priority: p }, 'Đã đổi mức ưu tiên, SLA được tính lại')}
                  disabled={busy || !c.can.edit}
                  style={{ minWidth: 180 }}
                  aria-label="Mức ưu tiên"
                />
              </Descriptions.Item>
              <Descriptions.Item label="Người xử lý">
                {c.can.reassign ? (
                  <Select
                    value={c.assignee?.id}
                    allowClear
                    placeholder="Chưa giao"
                    showSearch
                    optionFilterProp="label"
                    options={assignees.map((u) => ({ value: u.id, label: u.name }))}
                    onChange={(v) => void update({ assigneeUserId: v ?? null }, 'Đã giao case')}
                    disabled={busy}
                    style={{ minWidth: 200 }}
                    aria-label="Người xử lý"
                  />
                ) : (
                  <Space wrap>
                    <span>{c.assignee?.name ?? <Tag>Chưa giao</Tag>}</span>
                    {c.can.edit && !c.assignee && (
                      <Button size="small" onClick={() => void update({ assigneeUserId: me.user.id }, 'Bạn đã nhận case')}>
                        Nhận xử lý
                      </Button>
                    )}
                    {c.assignee?.id === me.user.id && c.status !== 'closed' && (
                      <Button size="small" onClick={() => void update({ assigneeUserId: null }, 'Đã trả lại case')}>
                        Trả lại
                      </Button>
                    )}
                  </Space>
                )}
              </Descriptions.Item>
              <Descriptions.Item label="Khách hàng">
                {c.customer ? <Link to={`/customers/${c.customer.id}`}>{c.customer.name}</Link> : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="Phân loại">{c.category ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Nguồn">{CASE_SOURCE_LABEL[c.source]}</Descriptions.Item>
              <Descriptions.Item label="Phản hồi đầu">
                <SlaLine label="hạn" due={c.firstResponseDueAt} done={c.firstRespondedAt} start={c.createdAt} />
              </Descriptions.Item>
              <Descriptions.Item label="Hạn xử lý">
                <SlaLine
                  label="hạn"
                  due={c.resolutionDueAt}
                  done={c.resolvedAt}
                  start={c.createdAt}
                  pausedAt={c.slaPausedAt}
                />
              </Descriptions.Item>
              <Descriptions.Item label="Tạo bởi">
                {c.createdBy?.name ?? '—'} · {formatDateTime(c.createdAt)}
              </Descriptions.Item>
              {c.resolvedAt && <Descriptions.Item label="Giải quyết lúc">{formatDateTime(c.resolvedAt)}</Descriptions.Item>}
              {c.closedAt && <Descriptions.Item label="Đóng lúc">{formatDateTime(c.closedAt)}</Descriptions.Item>}
            </Descriptions>
          </Card>
        </Col>
      </Row>

      <Card
        title="Liên hệ liên quan"
        extra={
          <Space>
            {c.can.edit && c.status !== 'closed' && (
              <CreateTaskButton
                caseId={c.id}
                customerId={c.customer?.id ?? null}
                defaultName={`${formatCaseNumber(c.number)}: ${c.subject}`}
                onCreated={() => void api<CaseDto>(`/cases/${id}`).then(setC)}
              />
            )}
            {canLinkLive && (
              <Button icon={<LinkOutlined />} loading={busy} onClick={() => void linkLive()}>
                Gắn liên hệ hiện tại
              </Button>
            )}
          </Space>
        }
      >
        <InteractionsTable caseId={c.id} reloadKey={c.interactionIds.join(',')} />
      </Card>

      <Modal
        open={!!statusDialog}
        title={statusDialog ? `Chuyển sang "${CASE_STATUS_TAG[statusDialog].label}"` : ''}
        okText="Xác nhận"
        cancelText="Hủy"
        okButtonProps={{ disabled: !statusNote.trim(), loading: busy }}
        onCancel={() => setStatusDialog(null)}
        onOk={async () => {
          if (statusDialog && (await update({ status: statusDialog, comment: statusNote }, 'Đã cập nhật trạng thái'))) {
            setStatusDialog(null);
          }
        }}
      >
        <Typography.Paragraph>Ghi lại cách đã xử lý cho khách hàng.</Typography.Paragraph>
        <Input.TextArea rows={4} value={statusNote} onChange={(e) => setStatusNote(e.target.value)} maxLength={10_000} />
      </Modal>

      <Modal
        open={editing}
        title="Sửa case"
        okText="Lưu"
        cancelText="Hủy"
        confirmLoading={busy}
        onCancel={() => setEditing(false)}
        onOk={async () => {
          const v = await editForm.validateFields();
          const ok = await update(
            {
              subject: v.subject,
              description: v.description || null,
              category: v.category || null,
              customerId: v.customerId ?? null,
            },
            'Đã lưu',
          );
          if (ok) setEditing(false);
        }}
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="subject" label="Tiêu đề" rules={[{ required: true, whitespace: true, message: 'Bắt buộc' }]}>
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="customerId" label="Khách hàng">
            <CustomerPicker initial={c.customer} />
          </Form.Item>
          <Form.Item name="category" label="Phân loại">
            <AutoComplete options={DEFAULT_CASE_CATEGORIES.map((x) => ({ value: x }))} />
          </Form.Item>
          <Form.Item name="description" label="Mô tả">
            <Input.TextArea rows={6} maxLength={10_000} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
