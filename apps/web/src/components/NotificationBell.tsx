import {
  BellOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  MessageOutlined,
  PauseCircleOutlined,
  StarOutlined,
  UserAddOutlined,
} from '@ant-design/icons';
import type { NotificationDto, NotificationKind, NotificationPage } from '@crm/shared';
import { Badge, Button, Empty, List, Popover, Space, Spin, Typography } from 'antd';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { formatDateTime } from '../format';

const POLL_MS = 30_000;

const ICON: Record<NotificationKind, ReactNode> = {
  case_assigned: <UserAddOutlined style={{ color: '#1677ff' }} />,
  case_sla_at_risk: <ClockCircleOutlined style={{ color: '#faad14' }} />,
  case_sla_breached: <ExclamationCircleOutlined style={{ color: '#ff4d4f' }} />,
  case_first_response_breached: <ExclamationCircleOutlined style={{ color: '#ff4d4f' }} />,
  campaign_paused: <PauseCircleOutlined style={{ color: '#fa8c16' }} />,
  qa_submitted: <StarOutlined style={{ color: '#722ed1' }} />,
  qa_disputed: <MessageOutlined style={{ color: '#fa541c' }} />,
  system: <BellOutlined />,
};

/** Header bell: unread count (polled) and the latest notifications. */
export function NotificationBell() {
  const navigate = useNavigate();
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationDto[] | null>(null);

  const refreshCount = useCallback(() => {
    if (document.hidden) return;
    api<{ unread: number }>('/notifications/unread-count')
      .then((r) => setUnread(r.unread))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshCount();
    const t = setInterval(refreshCount, POLL_MS);
    document.addEventListener('visibilitychange', refreshCount);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', refreshCount);
    };
  }, [refreshCount]);

  const load = useCallback(() => {
    setItems(null);
    api<NotificationPage>('/notifications?limit=15')
      .then((p) => {
        setItems(p.items);
        setUnread(p.unread);
      })
      .catch(() => setItems([]));
  }, []);

  const openItem = async (n: NotificationDto) => {
    setOpen(false);
    if (!n.readAt) {
      setItems((xs) => xs?.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)) ?? xs);
      api<{ unread: number }>(`/notifications/${n.id}/read`, { method: 'POST' })
        .then((r) => setUnread(r.unread))
        .catch(() => undefined);
    }
    if (n.link) navigate(n.link);
  };

  const readAll = async () => {
    const r = await api<{ unread: number }>('/notifications/read-all', { method: 'POST' });
    setUnread(r.unread);
    setItems((xs) => xs?.map((x) => ({ ...x, readAt: x.readAt ?? new Date().toISOString() })) ?? xs);
  };

  const content = (
    <div style={{ width: 380 }}>
      {items === null ? (
        <div style={{ textAlign: 'center', padding: 24 }}>
          <Spin />
        </div>
      ) : items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có thông báo" />
      ) : (
        <List
          size="small"
          dataSource={items}
          style={{ maxHeight: 420, overflowY: 'auto' }}
          renderItem={(n) => (
            <List.Item
              onClick={() => void openItem(n)}
              style={{ cursor: n.link ? 'pointer' : 'default', background: n.readAt ? undefined : '#f0f7ff' }}
            >
              <List.Item.Meta
                avatar={ICON[n.kind]}
                title={<Typography.Text strong={!n.readAt}>{n.title}</Typography.Text>}
                description={
                  <Space direction="vertical" size={0}>
                    {n.body && (
                      <Typography.Text type="secondary" ellipsis style={{ maxWidth: 300 }}>
                        {n.body}
                      </Typography.Text>
                    )}
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {formatDateTime(n.createdAt)}
                    </Typography.Text>
                  </Space>
                }
              />
            </List.Item>
          )}
        />
      )}
    </div>
  );

  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) load();
      }}
      title={
        <Space style={{ width: '100%', justifyContent: 'space-between' }}>
          <span>Thông báo</span>
          {unread > 0 && (
            <Button type="link" size="small" onClick={() => void readAll()}>
              Đánh dấu đã đọc hết
            </Button>
          )}
        </Space>
      }
      content={content}
    >
      <Badge count={unread} size="small" overflowCount={99}>
        <Button type="text" icon={<BellOutlined />} aria-label={`Thông báo (${unread} chưa đọc)`} />
      </Badge>
    </Popover>
  );
}
