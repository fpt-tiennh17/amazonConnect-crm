import { BookOutlined, DislikeOutlined, LikeOutlined, SearchOutlined } from '@ant-design/icons';
import type { KbArticleDto, KbArticleSummary } from '@crm/shared';
import { App, Button, Empty, Input, List, Modal, Space, Spin, Tag, Typography } from 'antd';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, describeError } from '../api';

/** **bold** inside a line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>,
  );
}

/** Minimal, safe Markdown: # headings, - / 1. lists, blank-line paragraphs, **bold**. No HTML. */
export function KbBody({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(' '))}</p>);
    para = [];
    if (list) {
      const items = list.items.map((it, i) => <li key={i}>{inline(it)}</li>);
      blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
      list = null;
    }
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const ul = /^[-*]\s+(.*)$/.exec(line);
    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    if (!line) flush();
    else if (h) {
      flush();
      const level = h[1].length + 2;
      blocks.push(
        <Typography.Title key={blocks.length} level={Math.min(level, 5) as 3 | 4 | 5} style={{ marginTop: 12 }}>
          {h[2]}
        </Typography.Title>,
      );
    } else if (ul || ol) {
      if (para.length) {
        blocks.push(<p key={blocks.length}>{inline(para.join(' '))}</p>);
        para = [];
      }
      const ordered = !!ol;
      if (!list || list.ordered !== ordered) {
        flush();
        list = { ordered, items: [] };
      }
      list.items.push((ul ?? ol)![1]);
    } else {
      if (list) flush();
      para.push(line);
    }
  }
  flush();
  return <div className="kb-body">{blocks}</div>;
}

/** Opens one article; counts the view and takes "helpful?" feedback. */
export function KbArticleModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { message } = App.useApp();
  const [a, setA] = useState<KbArticleDto | null>(null);
  const [voted, setVoted] = useState(false);
  useEffect(() => {
    setA(null);
    setVoted(false);
    if (id) api<KbArticleDto>(`/kb/${id}`).then(setA).catch((e) => message.error(describeError(e)));
  }, [id, message]);
  const vote = (helpful: boolean) => {
    if (!a) return;
    setVoted(true);
    void api(`/kb/${a.id}/feedback`, { method: 'POST', body: JSON.stringify({ helpful }) }).catch(() => undefined);
  };
  return (
    <Modal open={!!id} onCancel={onClose} footer={null} width={760} title={a?.title ?? 'Đang tải...'}>
      {!a ? (
        <Spin />
      ) : (
        <>
          <Space wrap style={{ marginBottom: 8 }}>
            {a.category && <Tag color="blue">{a.category}</Tag>}
            {a.tags.map((t) => (
              <Tag key={t}>{t}</Tag>
            ))}
          </Space>
          <KbBody text={a.body} />
          <Space style={{ marginTop: 12 }}>
            {voted ? (
              <Typography.Text type="secondary">Cảm ơn góp ý của bạn.</Typography.Text>
            ) : (
              <>
                <Typography.Text type="secondary">Bài viết có giúp ích?</Typography.Text>
                <Button size="small" icon={<LikeOutlined />} onClick={() => vote(true)}>
                  Có
                </Button>
                <Button size="small" icon={<DislikeOutlined />} onClick={() => vote(false)}>
                  Không
                </Button>
              </>
            )}
          </Space>
        </>
      )}
    </Modal>
  );
}

/**
 * Search box + suggestions. With `context` (a customer message, a case subject...) it
 * suggests articles automatically; the agent can refine the query.
 */
export function KbPanel({ context, compact = false }: { context?: string | null; compact?: boolean }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<KbArticleSummary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const typed = useRef(false);

  const search = (query: string) => {
    setItems(null);
    api<KbArticleSummary[]>(`/kb?limit=${compact ? 5 : 10}&q=${encodeURIComponent(query)}`)
      .then(setItems)
      .catch(() => setItems([]));
  };

  useEffect(() => {
    if (typed.current) return;
    const ctx = (context ?? '').slice(0, 300);
    setQ(ctx);
    search(ctx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context]);

  return (
    <div>
      <Input.Search
        size="small"
        placeholder="Tìm trong tri thức (không cần dấu)"
        enterButton={<SearchOutlined />}
        value={q}
        onChange={(e) => {
          typed.current = true;
          setQ(e.target.value);
        }}
        onSearch={(v) => search(v)}
        aria-label="Tìm tri thức"
      />
      <div style={{ marginTop: 6 }}>
        {items === null ? (
          <Spin size="small" />
        ) : items.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có bài phù hợp" />
        ) : (
          <List
            size="small"
            dataSource={items}
            renderItem={(a) => (
              <List.Item style={{ cursor: 'pointer', paddingInline: 0 }} onClick={() => setOpen(a.id)}>
                <List.Item.Meta
                  avatar={<BookOutlined style={{ color: '#1677ff' }} />}
                  title={<Typography.Text strong>{a.title}</Typography.Text>}
                  description={
                    <Typography.Paragraph type="secondary" ellipsis={{ rows: compact ? 2 : 3 }} style={{ marginBottom: 0, fontSize: 12 }}>
                      {a.excerpt}
                    </Typography.Paragraph>
                  }
                />
              </List.Item>
            )}
          />
        )}
      </div>
      <KbArticleModal id={open} onClose={() => setOpen(null)} />
    </div>
  );
}
