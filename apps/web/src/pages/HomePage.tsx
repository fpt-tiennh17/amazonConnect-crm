import type { MeResponse } from '@crm/shared';
import { Card, Descriptions, Space, Tag, Typography } from 'antd';

export function HomePage({ me }: { me: MeResponse }) {
  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        Xin chào, {me.user.displayName ?? me.user.email}
      </Typography.Title>
      <Card title="Phiên làm việc">
        <Descriptions column={1} size="small">
          <Descriptions.Item label="Tenant">
            {me.tenant.name} <Typography.Text type="secondary">({me.tenant.slug})</Typography.Text>
          </Descriptions.Item>
          <Descriptions.Item label="Email">{me.user.email ?? '—'}</Descriptions.Item>
          <Descriptions.Item label="Vai trò">
            {me.roles.length ? me.roles.map((r) => <Tag key={r}>{r}</Tag>) : <Tag color="warning">Chưa gán vai trò</Tag>}
          </Descriptions.Item>
          <Descriptions.Item label="Quyền">
            {me.permissions.map((p) => (
              <Tag key={p} color="blue">
                {p}
              </Tag>
            ))}
          </Descriptions.Item>
        </Descriptions>
      </Card>
      <Card title="Sắp ra mắt (P1 – Agent Desktop)">
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          Embedded CCP, Screen Pop, Click-to-Call, Call History, Customer 360 và Call Disposition.
        </Typography.Paragraph>
      </Card>
    </Space>
  );
}
