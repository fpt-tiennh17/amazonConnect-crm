import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { formatPhone, type CustomerSummary } from '@crm/shared';
import { App, Button, Card, Input, Table, Tag } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { CallButton } from '../components/CallButton';

export function CustomersPage({ canManage }: { canManage: boolean }) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [rows, setRows] = useState<CustomerSummary[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api<CustomerSummary[]>(`/customers?limit=50${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      .then(setRows)
      .catch((e) => message.error(describeError(e)))
      .finally(() => setLoading(false));
  }, [q, message]);

  useEffect(load, [load]);

  return (
    <Card
      title="Khách hàng"
      extra={
        canManage && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/customers/new')}>
            Thêm khách hàng
          </Button>
        )
      }
    >
      <Input.Search
        allowClear
        enterButton={<SearchOutlined />}
        placeholder="Tìm theo tên, số điện thoại, email, mã khách hàng (CIF)"
        defaultValue={q}
        onSearch={(v) => setParams(v ? { q: v } : {})}
        style={{ maxWidth: 520, marginBottom: 16 }}
      />
      <Table<CustomerSummary>
        rowKey="id"
        loading={loading}
        dataSource={rows}
        pagination={false}
        columns={[
          { title: 'Họ tên', dataIndex: 'fullName', render: (v: string, r) => <Link to={`/customers/${r.id}`}>{v}</Link> },
          {
            title: 'Điện thoại',
            dataIndex: 'primaryPhone',
            render: (v: string | null) =>
              v ? (
                <>
                  {formatPhone(v)} <CallButton phone={v} />
                </>
              ) : (
                '—'
              ),
          },
          { title: 'Email', dataIndex: 'email', render: (v: string | null) => v ?? '—' },
          { title: 'Mã KH', dataIndex: 'externalRef', render: (v: string | null) => v ?? '—' },
          { title: 'Phân khúc', dataIndex: 'segment', render: (v: string | null) => (v ? <Tag>{v}</Tag> : '—') },
        ]}
      />
    </Card>
  );
}
