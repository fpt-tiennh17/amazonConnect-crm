import { PlusOutlined, StopOutlined } from '@ant-design/icons';
import type { CampaignDto } from '@crm/shared';
import { App, Button, Card, Progress, Space, Table, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, describeError } from '../api';
import { CAMPAIGN_STATUS_TAG, formatDateTime } from '../format';

export const PURPOSE_LABEL = { advertising: 'Quảng cáo / bán hàng', service: 'Chăm sóc / nhắc nợ / thông báo' } as const;
export const MODE_LABEL = { preview: 'Xem trước (agent bấm gọi)', progressive: 'Tự động (progressive)' } as const;

/** Share of contacts that need no more calls. */
export function progressOf(c: CampaignDto): number {
  const s = c.stats.byStatus;
  const finished = s.done + s.exhausted + s.dnc + s.cancelled;
  return c.stats.total ? Math.round((finished / c.stats.total) * 100) : 0;
}

export function CampaignsPage() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [rows, setRows] = useState<CampaignDto[] | null>(null);

  useEffect(() => {
    api<CampaignDto[]>('/campaigns')
      .then(setRows)
      .catch((e) => message.error(describeError(e)));
  }, [message]);

  return (
    <Card
      title="Chiến dịch gọi ra"
      extra={
        <Space>
          <Button icon={<StopOutlined />} onClick={() => navigate('/campaigns/dnc')}>
            Danh sách không gọi (DNC)
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/campaigns/new')}>
            Tạo chiến dịch
          </Button>
        </Space>
      }
    >
      <Table<CampaignDto>
        rowKey="id"
        loading={!rows}
        dataSource={rows ?? []}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: 'Chưa có chiến dịch nào' }}
        columns={[
          {
            title: 'Chiến dịch',
            key: 'name',
            render: (_: unknown, c) => (
              <Space direction="vertical" size={0}>
                <Link to={`/campaigns/${c.id}`}>{c.name}</Link>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {PURPOSE_LABEL[c.purpose]} · {MODE_LABEL[c.mode]}
                </Typography.Text>
              </Space>
            ),
          },
          {
            title: 'Trạng thái',
            dataIndex: 'status',
            width: 130,
            render: (s: CampaignDto['status']) => <Tag color={CAMPAIGN_STATUS_TAG[s].color}>{CAMPAIGN_STATUS_TAG[s].label}</Tag>,
          },
          {
            title: 'Tiến độ',
            key: 'progress',
            width: 220,
            render: (_: unknown, c) => (
              <Space direction="vertical" size={0} style={{ width: '100%' }}>
                <Progress percent={progressOf(c)} size="small" />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {c.stats.byStatus.done} hoàn tất / {c.stats.total} khách
                </Typography.Text>
              </Space>
            ),
          },
          { title: 'Khung giờ', key: 'window', width: 120, render: (_: unknown, c) => `${c.windowStart}–${c.windowEnd}` },
          { title: 'Tạo lúc', dataIndex: 'createdAt', width: 170, render: formatDateTime },
        ]}
      />
    </Card>
  );
}
