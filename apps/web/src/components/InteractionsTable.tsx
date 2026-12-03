import { formatPhone, Permission, type InteractionDto, type Page } from '@crm/shared';
import { App, Button, Table, Tag, Tooltip } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, describeError } from '../api';
import { CHANNEL_TAG, directionLabel, formatDateTime, formatDuration, stateTag } from '../format';
import { useCan } from '../me';
import { RecordingButton } from './RecordingButton';

/** Call history with keyset pagination. Used on its own page and inside Customer 360. */
export function InteractionsTable({
  customerId,
  caseId,
  campaignId,
  mine,
  showCustomer = true,
  reloadKey,
}: {
  customerId?: string;
  caseId?: string;
  campaignId?: string;
  mine?: boolean;
  showCustomer?: boolean;
  reloadKey?: unknown;
}) {
  const { message } = App.useApp();
  const canListen = useCan()(Permission.RecordingListen);
  const [rows, setRows] = useState<InteractionDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    (from: string | null) => {
      const qs = new URLSearchParams({ limit: '25' });
      if (customerId) qs.set('customerId', customerId);
      if (caseId) qs.set('caseId', caseId);
      if (campaignId) qs.set('campaignId', campaignId);
      if (mine) qs.set('mine', '1');
      if (from) qs.set('cursor', from);
      setLoading(true);
      api<Page<InteractionDto>>(`/interactions?${qs}`)
        .then((p) => {
          setRows((prev) => (from ? [...prev, ...p.items] : p.items));
          setCursor(p.nextCursor);
        })
        .catch((e) => message.error(describeError(e)))
        .finally(() => setLoading(false));
    },
    [customerId, caseId, campaignId, mine, message],
  );

  useEffect(() => load(null), [load, reloadKey]);

  return (
    <>
      <Table<InteractionDto>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 900 }}
        columns={[
          { title: 'Thời gian', dataIndex: 'startedAt', width: 165, render: formatDateTime },
          {
            title: 'Kênh',
            dataIndex: 'channel',
            width: 80,
            render: (ch: InteractionDto['channel']) => <Tag color={CHANNEL_TAG[ch].color}>{CHANNEL_TAG[ch].label}</Tag>,
          },
          {
            title: 'Loại',
            key: 'dir',
            width: 130,
            render: (_: unknown, r) => (
              <>
                {directionLabel(r.channel, r.direction)}
                {r.campaignId && (
                  <Tooltip title="Cuộc gọi chiến dịch">
                    <Tag color="orange" style={{ marginLeft: 4 }}>
                      CD
                    </Tag>
                  </Tooltip>
                )}
                {r.simulated && (
                  <Tooltip title="Liên hệ giả lập">
                    <Tag color="purple" style={{ marginLeft: 4 }}>
                      SIM
                    </Tag>
                  </Tooltip>
                )}
              </>
            ),
          },
          {
            title: 'Số / địa chỉ',
            key: 'endpoint',
            width: 170,
            render: (_: unknown, r) => {
              const v = r.customerEndpoint;
              const text = v ? (v.startsWith('+') ? formatPhone(v) : v) : '—';
              return r.summary ? (
                <Tooltip title={<span style={{ whiteSpace: 'pre-wrap' }}>{r.summary}</span>}>
                  <span style={{ borderBottom: '1px dotted' }}>{text === '—' ? 'Nội dung' : text}</span>
                </Tooltip>
              ) : (
                text
              );
            },
          },
          ...(showCustomer
            ? [
                {
                  title: 'Khách hàng',
                  key: 'customer',
                  render: (_: unknown, r: InteractionDto) =>
                    r.customerId ? <Link to={`/customers/${r.customerId}`}>{r.customerName}</Link> : '—',
                },
              ]
            : []),
          { title: 'Agent', dataIndex: 'agentName', render: (v: string | null) => v ?? '—' },
          { title: 'Hàng chờ', dataIndex: 'queueName', render: (v: string | null) => v ?? '—' },
          { title: 'Thời lượng', dataIndex: 'durationSec', width: 90, render: formatDuration },
          {
            title: 'Trạng thái',
            key: 'state',
            width: 120,
            render: (_: unknown, r) => {
              const t = stateTag(r.channel, r.state);
              return <Tag color={t.color}>{t.label}</Tag>;
            },
          },
          {
            title: 'Kết quả',
            key: 'disposition',
            render: (_: unknown, r) =>
              r.disposition ? (
                <Tooltip title={r.dispositionNote}>
                  <Tag color="blue">{r.disposition.label}</Tag>
                </Tooltip>
              ) : (
                '—'
              ),
          },
          ...(canListen
            ? [
                {
                  title: 'Ghi âm',
                  key: 'recording',
                  width: 70,
                  render: (_: unknown, r: InteractionDto) =>
                    r.hasRecording ? <RecordingButton interactionId={r.id} /> : '—',
                },
              ]
            : []),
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
