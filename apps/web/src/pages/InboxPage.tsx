import { ExperimentOutlined, SendOutlined, UserOutlined } from '@ant-design/icons';
import {
  Permission,
  type DispositionDto,
  type InboxConversationDetail,
  type InboxConversationDto,
  type InboxProvider,
  type InteractionDto,
} from '@crm/shared';
import { Alert, App, Avatar, Badge, Button, Card, Empty, Input, List, Modal, Segmented, Select, Space, Tag, Tooltip, Typography } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { CustomerPicker } from '../components/CustomerPicker';
import { KbPanel } from '../components/KbPanel';
import { formatDateTime } from '../format';
import { useCan, useMe } from '../me';

type Conv = InboxConversationDto;
type ConvDetail = InboxConversationDetail;

const PROVIDER: Record<InboxProvider, { title: string; user: string; account: string; window: string; color: string }> = {
  zalo: { title: 'Hộp thư Zalo', user: 'Người dùng Zalo', account: 'OA', window: 'Đã quá 7 ngày từ tin nhắn cuối của khách: Zalo không cho phép OA gửi tin tư vấn.', color: '#0068ff' },
  messenger: { title: 'Hộp thư Messenger', user: 'Người dùng Messenger', account: 'trang', window: 'Đã quá 24 giờ từ tin nhắn cuối của khách: Messenger không cho trang trả lời.', color: '#0866ff' },
};

type View = 'waiting' | 'mine' | 'open' | 'recent';
const POLL_MS = 4000;

const STATE: Record<Conv['state'], { color: string; label: string }> = {
  incoming: { color: 'gold', label: 'Chờ nhận' },
  connected: { color: 'blue', label: 'Đang xử lý' },
  ended: { color: 'default', label: 'Đã kết thúc' },
  missed: { color: 'red', label: 'Không ai nhận' },
};

const ATTACHMENT_LABEL: Record<string, string> = {
  image: 'Hình ảnh',
  gif: 'GIF',
  sticker: 'Sticker',
  file: 'Tệp',
  link: 'Liên kết',
  audio: 'Ghi âm',
  video: 'Video',
  location: 'Vị trí',
};

function title(c: Conv): string {
  const who = c.channel === 'MESSENGER' ? PROVIDER.messenger.user : PROVIDER.zalo.user;
  return c.customer?.name ?? c.displayName ?? `${who} ${c.externalUserId.slice(-4)}`;
}

/** Simulator: send a message as a user to a simulated OA / page. */
function SimulateButton({ provider, onDone }: { provider: InboxProvider; onDone: (c: ConvDetail) => void }) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<{ id: string; name: string; simulated: boolean; status: string }[]>([]);
  const [accountId, setAccountId] = useState<string>();
  const [name, setName] = useState('Khách thử');
  const [text, setText] = useState('Chào bạn, tôi muốn hỏi về thẻ tín dụng');

  const show = async () => {
    const list = (await api<typeof accounts>(`/inbox/${provider}/accounts`)).filter((a) => a.simulated && a.status !== 'disabled');
    setAccounts(list);
    setAccountId(list[0]?.id);
    setOpen(true);
  };

  return (
    <>
      <Tooltip title="Giả lập tin nhắn từ khách (chỉ OA giả lập)">
        <Button icon={<ExperimentOutlined />} onClick={() => void show()}>
          Giả lập tin đến
        </Button>
      </Tooltip>
      <Modal
        open={open}
        title={`Giả lập tin nhắn đến (${PROVIDER[provider].title.replace("Hộp thư ", "")})`}
        okText="Gửi"
        okButtonProps={{ disabled: !accountId || !text.trim() }}
        onCancel={() => setOpen(false)}
        onOk={async () => {
          try {
            const c = await api<ConvDetail>(`/inbox/${provider}/simulate`, {
              method: 'POST',
              body: JSON.stringify({ accountId, text, displayName: name || undefined }),
            });
            setOpen(false);
            onDone(c);
          } catch (e) {
            message.error(describeError(e));
          }
        }}
      >
        {accounts.length === 0 ? (
          <Alert type="info" showIcon message={`Chưa có ${PROVIDER[provider].account} giả lập. Quản trị viên tạo ở Kênh nhắn tin.`} />
        ) : (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Select style={{ width: '100%' }} value={accountId} onChange={setAccountId} options={accounts.map((a) => ({ value: a.id, label: a.name }))} aria-label="OA" />
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tên hiển thị của khách" aria-label="Tên khách" />
            <Input.TextArea rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="Nội dung" />
          </Space>
        )}
      </Modal>
    </>
  );
}

/** Agent inbox for a messaging channel (Zalo OA or Facebook Messenger). */
export function InboxPage({ provider }: { provider: InboxProvider }) {
  const can = useCan();
  const me = useMe();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('c');
  const [view, setView] = useState<View>('open');
  const [list, setList] = useState<Conv[] | null>(null);
  const [detail, setDetail] = useState<ConvDetail | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [simulator, setSimulator] = useState(false);
  const [linking, setLinking] = useState(false);
  const [linkTo, setLinkTo] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);
  const [dispositions, setDispositions] = useState<DispositionDto[]>([]);
  const [dispositionId, setDispositionId] = useState<string>();
  const threadRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(() => {
    if (document.hidden) return;
    api<Conv[]>(`/inbox/${provider}?view=${view}`)
      .then(setList)
      .catch(() => setList((l) => l ?? []));
  }, [view, provider]);

  const loadDetail = useCallback(() => {
    if (!selectedId || document.hidden) return;
    api<ConvDetail>(`/inbox/${provider}/${selectedId}`)
      .then(setDetail)
      .catch(() => undefined);
  }, [selectedId, provider]);

  useEffect(() => {
    setList(null);
    loadList();
    const t = setInterval(loadList, POLL_MS);
    return () => clearInterval(t);
  }, [loadList]);

  useEffect(() => {
    setDetail(null);
    loadDetail();
    const t = setInterval(loadDetail, POLL_MS);
    return () => clearInterval(t);
  }, [loadDetail]);

  useEffect(() => {
    api<{ simulator: boolean }>('/channels/zalo/capabilities')
      .then((c) => setSimulator(c.simulator))
      .catch(() => undefined);
    api<DispositionDto[]>('/dispositions')
      .then((d) => setDispositions(d.filter((x) => x.active)))
      .catch(() => undefined);
  }, []);

  const lastId = detail?.messages[detail.messages.length - 1]?.id;
  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight });
  }, [lastId]);

  const select = (id: string) => setParams({ c: id });

  const act = async (fn: () => Promise<ConvDetail>, ok?: string) => {
    setBusy(true);
    try {
      const d = await fn();
      setDetail(d);
      loadList();
      if (ok) message.success(ok);
      return d;
    } catch (e) {
      message.error(describeError(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!detail || !text.trim()) return;
    const d = await act(() => api(`/inbox/${provider}/${detail.interactionId}/reply`, { method: 'POST', body: JSON.stringify({ text }) }));
    if (d) {
      const last = d.messages[d.messages.length - 1];
      if (last?.status === 'failed') message.error(`Gửi thất bại: ${last.error ?? ''}`);
      else setText('');
    }
  };

  const end = async () => {
    if (!detail) return;
    const d = await act(() => api(`/inbox/${provider}/${detail.interactionId}/end`, { method: 'POST' }));
    if (d && dispositionId && d.state === 'ended') {
      try {
        await api<InteractionDto>(`/interactions/${d.interactionId}/disposition`, {
          method: 'PUT',
          body: JSON.stringify({ dispositionId, note: null }),
        });
      } catch (e) {
        message.error(describeError(e));
      }
    }
    setEnding(false);
    setDispositionId(undefined);
  };

  const mine = detail?.agent?.id === me.user.id;
  const lastInbound = detail ? [...detail.messages].reverse().find((m) => m.direction === 'in' && m.body)?.body ?? null : null;
  const open = detail && (detail.state === 'incoming' || detail.state === 'connected');

  return (
    <div style={{ display: 'flex', gap: 16, height: 'calc(100vh - 112px)', minHeight: 480 }}>
      <Card
        size="small"
        title={PROVIDER[provider].title}
        style={{ width: 340, display: 'flex', flexDirection: 'column' }}
        styles={{ body: { flex: 1, overflowY: 'auto', padding: 0 } }}
        extra={simulator && <SimulateButton provider={provider} onDone={(c) => { setView('open'); select(c.interactionId); loadList(); }} />}
      >
        <div style={{ padding: 8 }}>
          <Segmented
            block
            size="small"
            value={view}
            onChange={(v) => setView(v as View)}
            options={[
              { value: 'waiting', label: 'Chờ nhận' },
              { value: 'mine', label: 'Của tôi' },
              { value: 'open', label: 'Đang mở' },
              { value: 'recent', label: 'Đã xong' },
            ]}
          />
        </div>
        <List
          loading={list === null}
          dataSource={list ?? []}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có hội thoại" /> }}
          renderItem={(c) => (
            <List.Item
              onClick={() => select(c.interactionId)}
              style={{ cursor: 'pointer', paddingInline: 12, background: c.interactionId === selectedId ? '#e6f4ff' : undefined }}
            >
              <List.Item.Meta
                avatar={
                  <Badge count={c.unanswered} size="small">
                    <Avatar icon={<UserOutlined />} style={{ background: PROVIDER[provider].color }} />
                  </Badge>
                }
                title={
                  <Space size={4} style={{ width: '100%', justifyContent: 'space-between' }}>
                    <Typography.Text strong ellipsis style={{ maxWidth: 160 }}>
                      {title(c)}
                    </Typography.Text>
                    <Tag color={STATE[c.state].color} style={{ marginInlineEnd: 0 }}>
                      {STATE[c.state].label}
                    </Tag>
                  </Space>
                }
                description={
                  <Space direction="vertical" size={0} style={{ width: '100%' }}>
                    <Typography.Text type="secondary" ellipsis style={{ maxWidth: 230 }}>
                      {c.lastMessage ?? ''}
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                      {c.accountName} · {formatDateTime(c.lastMessageAt ?? c.startedAt)}
                      {c.agent ? ` · ${c.agent.name}` : ''}
                    </Typography.Text>
                  </Space>
                }
              />
            </List.Item>
          )}
        />
      </Card>

      <Card
        size="small"
        style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}
        styles={{ body: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 } }}
        title={
          detail ? (
            <Space wrap>
              <span>{title(detail)}</span>
              <Tag color={STATE[detail.state].color}>{STATE[detail.state].label}</Tag>
              {detail.simulated && <Tag color="orange">Giả lập</Tag>}
              {detail.customer ? (
                <Link to={`/customers/${detail.customer.id}`}>Hồ sơ khách hàng</Link>
              ) : (
                <Button size="small" onClick={() => setLinking(true)}>
                  Gắn khách hàng
                </Button>
              )}
              {!detail.customer && (
                <Button size="small" type="link" onClick={() => navigate(`/customers/new?name=${encodeURIComponent(detail.displayName ?? '')}`)}>
                  Tạo khách mới
                </Button>
              )}
            </Space>
          ) : (
            'Chọn một hội thoại'
          )
        }
        extra={
          detail &&
          open && (
            <Space>
              {!mine && (
                <Button size="small" loading={busy} onClick={() => void act(() => api(`/inbox/${provider}/${detail.interactionId}/claim`, { method: 'POST' }), 'Đã nhận hội thoại')}>
                  {detail.agent ? `Nhận lại (đang: ${detail.agent.name})` : 'Nhận xử lý'}
                </Button>
              )}
              <Button size="small" danger onClick={() => setEnding(true)}>
                Kết thúc
              </Button>
            </Space>
          )
        }
      >
        {!detail ? (
          <Empty style={{ margin: 'auto' }} description={selectedId ? 'Đang tải...' : 'Chọn hội thoại ở danh sách bên trái'} />
        ) : (
          <>
            <div ref={threadRef} style={{ flex: 1, overflowY: 'auto', padding: 8, background: '#fafafa', borderRadius: 6 }}>
              {detail.messages.map((m) => (
                <div key={m.id} style={{ display: 'flex', justifyContent: m.direction === 'out' ? 'flex-end' : 'flex-start', marginBottom: 8 }}>
                  <div
                    style={{
                      maxWidth: '70%',
                      padding: '6px 10px',
                      borderRadius: 10,
                      background: m.direction === 'out' ? (m.status === 'failed' ? '#fff1f0' : PROVIDER[provider].color) : '#fff',
                      color: m.direction === 'out' && m.status !== 'failed' ? '#fff' : undefined,
                      border: m.direction === 'in' ? '1px solid #f0f0f0' : m.status === 'failed' ? '1px solid #ffa39e' : undefined,
                    }}
                  >
                    {m.body && <div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>}
                    {m.attachments.map((a, i) => (
                      <div key={i}>
                        {a.type === 'image' && a.url ? (
                          <a href={a.url} target="_blank" rel="noreferrer">
                            <img src={a.thumbnail ?? a.url} alt="Ảnh khách gửi" style={{ maxWidth: 220, borderRadius: 6 }} />
                          </a>
                        ) : a.url ? (
                          <a href={a.url} target="_blank" rel="noreferrer">
                            [{ATTACHMENT_LABEL[a.type] ?? a.type}] {a.name ?? ''}
                          </a>
                        ) : (
                          <span>[{ATTACHMENT_LABEL[a.type] ?? a.type}]</span>
                        )}
                      </div>
                    ))}
                    <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2 }}>
                      {m.sender ? `${m.sender.name} · ` : ''}
                      {formatDateTime(m.createdAt)}
                      {m.status === 'simulated' && ' · giả lập'}
                      {m.status === 'failed' && ` · lỗi: ${m.error ?? ''}`}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {open ? (
              detail.canReply ? (
                <Space.Compact style={{ marginTop: 8 }}>
                  <Input.TextArea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    autoSize={{ minRows: 1, maxRows: 5 }}
                    maxLength={2000}
                    placeholder="Nhập tin trả lời (Enter để gửi, Shift+Enter xuống dòng)"
                    onPressEnter={(e) => {
                      if (!e.shiftKey) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    aria-label="Tin trả lời"
                  />
                  <Button type="primary" icon={<SendOutlined />} loading={busy} disabled={!text.trim()} onClick={() => void send()}>
                    Gửi
                  </Button>
                </Space.Compact>
              ) : (
                <Alert style={{ marginTop: 8 }} type="warning" showIcon message={PROVIDER[provider].window} />
              )
            ) : (
              <Typography.Text type="secondary" style={{ marginTop: 8 }}>
                Hội thoại đã kết thúc. Tin nhắn mới của khách sẽ mở hội thoại mới.
              </Typography.Text>
            )}
          </>
        )}
      </Card>

      {can(Permission.KbRead) && (
        <Card size="small" title="Gợi ý trả lời" style={{ width: 300, overflowY: 'auto' }}>
          <KbPanel context={lastInbound} compact />
        </Card>
      )}

      <Modal
        open={linking}
        title="Gắn hội thoại với khách hàng"
        okText="Gắn"
        okButtonProps={{ disabled: !linkTo }}
        onCancel={() => setLinking(false)}
        onOk={async () => {
          if (!detail || !linkTo) return;
          await act(() => api(`/inbox/${provider}/${detail.interactionId}/customer`, { method: 'PUT', body: JSON.stringify({ customerId: linkTo }) }), 'Đã gắn khách hàng');
          setLinking(false);
          setLinkTo(null);
        }}
      >
        <Typography.Paragraph type="secondary">Các hội thoại sau này của người dùng này sẽ tự gắn với khách hàng đã chọn.</Typography.Paragraph>
        <CustomerPicker value={linkTo} onChange={setLinkTo} />
      </Modal>

      <Modal
        open={ending}
        title="Kết thúc hội thoại"
        okText="Kết thúc"
        okButtonProps={{ danger: true, loading: busy }}
        onCancel={() => setEnding(false)}
        onOk={() => void end()}
      >
        <Typography.Paragraph>Chọn kết quả (tùy chọn):</Typography.Paragraph>
        <Select
          allowClear
          style={{ width: '100%' }}
          value={dispositionId}
          onChange={setDispositionId}
          placeholder="Kết quả xử lý"
          options={dispositions.filter((d) => !d.requiresNote).map((d) => ({ value: d.id, label: d.label }))}
          aria-label="Kết quả"
        />
      </Modal>
    </div>
  );
}
