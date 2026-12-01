import { PlusOutlined, SettingOutlined } from '@ant-design/icons';
import { CASE_PRIORITIES, CASE_STATUSES, Permission, type UserRef } from '@crm/shared';
import { Button, Card, Input, Select, Space, Switch, Typography } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { CasesTable } from '../components/CasesTable';
import { CASE_PRIORITY_TAG, CASE_STATUS_TAG } from '../format';
import { useCan } from '../me';

const OPEN = 'new,open,pending';

export function CasesPage() {
  const navigate = useNavigate();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const [assignees, setAssignees] = useState<UserRef[]>([]);
  const [q, setQ] = useState(params.get('q') ?? '');

  useEffect(() => {
    api<UserRef[]>('/cases/assignees').then(setAssignees).catch(() => setAssignees([]));
  }, []);

  const status = params.get('status') ?? OPEN;
  const assignee = params.get('assignee') ?? '';
  const priority = params.get('priority') ?? '';
  const overdue = params.get('overdue') === '1';

  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const query = useMemo(() => {
    const out: Record<string, string> = {};
    if (status !== 'all') out.status = status;
    if (assignee) out.assignee = assignee;
    if (priority) out.priority = priority;
    if (overdue) out.overdue = '1';
    const term = params.get('q');
    if (term) out.q = term;
    return out;
  }, [status, assignee, priority, overdue, params]);

  return (
    <Card
      title="Case"
      extra={
        <Space>
          {can(Permission.CaseSupervise) && (
            <Button icon={<SettingOutlined />} onClick={() => navigate('/admin/sla')}>
              SLA
            </Button>
          )}
          {can(Permission.CaseManage) && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/cases/new')}>
              Tạo case
            </Button>
          )}
        </Space>
      }
    >
      <Space wrap style={{ marginBottom: 16 }}>
        <Input.Search
          placeholder="Mã case, tiêu đề, tên khách hàng"
          allowClear
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onSearch={(v) => set('q', v.trim() || null)}
          style={{ width: 280 }}
        />
        <Select
          value={status}
          onChange={(v) => set('status', v === OPEN ? null : v)}
          style={{ width: 190 }}
          aria-label="Trạng thái"
          options={[
            { value: OPEN, label: 'Đang mở (mới, xử lý, chờ)' },
            { value: 'all', label: 'Tất cả trạng thái' },
            ...CASE_STATUSES.map((s) => ({ value: s, label: CASE_STATUS_TAG[s].label })),
          ]}
        />
        <Select
          value={assignee}
          onChange={(v) => set('assignee', v || null)}
          style={{ width: 200 }}
          aria-label="Người xử lý"
          showSearch
          optionFilterProp="label"
          options={[
            { value: '', label: 'Mọi người xử lý' },
            { value: 'me', label: 'Của tôi' },
            { value: 'unassigned', label: 'Chưa giao' },
            ...assignees.map((u) => ({ value: u.id, label: u.name })),
          ]}
        />
        <Select
          value={priority}
          onChange={(v) => set('priority', v || null)}
          style={{ width: 160 }}
          aria-label="Mức ưu tiên"
          options={[
            { value: '', label: 'Mọi mức ưu tiên' },
            ...CASE_PRIORITIES.map((p) => ({ value: p, label: CASE_PRIORITY_TAG[p].label })),
          ]}
        />
        <Space>
          <Switch checked={overdue} onChange={(v) => set('overdue', v ? '1' : null)} aria-label="Chỉ case quá hạn" />
          <Typography.Text>Quá hạn xử lý</Typography.Text>
        </Space>
      </Space>
      <CasesTable query={query} />
    </Card>
  );
}
