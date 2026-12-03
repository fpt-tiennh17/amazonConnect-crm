import { formatCaseNumber, type CaseSummaryDto, type Page } from '@crm/shared';
import { App, Button, Table, Tag } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, describeError } from '../api';
import { CASE_PRIORITY_TAG, CASE_STATUS_TAG, formatDateTime } from '../format';
import { SlaTag } from './SlaTag';

/** Case list with keyset pagination. `query` is the API filter (without cursor). */
export function CasesTable({
  query,
  showCustomer = true,
  reloadKey,
}: {
  query: Record<string, string>;
  showCustomer?: boolean;
  reloadKey?: unknown;
}) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<CaseSummaryDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const qs = new URLSearchParams(query).toString();

  const load = useCallback(
    (from: string | null) => {
      const params = new URLSearchParams(qs);
      params.set('limit', '25');
      if (from) params.set('cursor', from);
      setLoading(true);
      api<Page<CaseSummaryDto>>(`/cases?${params}`)
        .then((p) => {
          setRows((prev) => (from ? [...prev, ...p.items] : p.items));
          setCursor(p.nextCursor);
          setNow(new Date());
        })
        .catch((e) => message.error(describeError(e)))
        .finally(() => setLoading(false));
    },
    [qs, message],
  );

  useEffect(() => load(null), [load, reloadKey]);

  return (
    <>
      <Table<CaseSummaryDto>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 900 }}
        columns={[
          {
            title: 'Mã',
            dataIndex: 'number',
            width: 120,
            render: (n: number, r) => <Link to={`/cases/${r.id}`}>{formatCaseNumber(n)}</Link>,
          },
          { title: 'Tiêu đề', dataIndex: 'subject', ellipsis: true },
          ...(showCustomer
            ? [
                {
                  title: 'Khách hàng',
                  key: 'customer',
                  render: (_: unknown, r: CaseSummaryDto) =>
                    r.customer ? <Link to={`/customers/${r.customer.id}`}>{r.customer.name}</Link> : '—',
                },
              ]
            : []),
          {
            title: 'Ưu tiên',
            dataIndex: 'priority',
            width: 110,
            render: (p: CaseSummaryDto['priority']) => <Tag color={CASE_PRIORITY_TAG[p].color}>{CASE_PRIORITY_TAG[p].label}</Tag>,
          },
          {
            title: 'Trạng thái',
            dataIndex: 'status',
            width: 130,
            render: (s: CaseSummaryDto['status']) => <Tag color={CASE_STATUS_TAG[s].color}>{CASE_STATUS_TAG[s].label}</Tag>,
          },
          { title: 'Người xử lý', key: 'assignee', render: (_: unknown, r) => r.assignee?.name ?? <Tag>Chưa giao</Tag> },
          { title: 'SLA', key: 'sla', width: 190, render: (_: unknown, r) => <SlaTag c={r} now={now} /> },
          { title: 'Cập nhật', dataIndex: 'updatedAt', width: 165, render: formatDateTime },
        ]}
      />
      {cursor && (
        <div style={{ textAlign: 'center', marginTop: 12 }}>
          <Button onClick={() => load(cursor)} loading={loading}>
            Tải thêm
          </Button>
        </div>
      )}
    </>
  );
}
