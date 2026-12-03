import { SafetyCertificateOutlined } from '@ant-design/icons';
import type { CheckStatus, ConnectivityReport } from '@crm/shared';
import { Alert, App, Button, Modal, Spin, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { api, describeError } from '../api';
import { formatDateTime } from '../format';

const STATUS: Record<CheckStatus, { color: string; label: string }> = {
  ok: { color: 'green', label: 'Đạt' },
  warn: { color: 'orange', label: 'Cần xem' },
  fail: { color: 'red', label: 'Lỗi' },
  skipped: { color: 'default', label: 'Bỏ qua' },
};

/** Runs the API's read-only AWS probes for one instance and shows what is missing. */
export function ConnectivityCheckButton({ instanceId, name }: { instanceId: string; name: string }) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<ConnectivityReport | null>(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setOpen(true);
    setRunning(true);
    setReport(null);
    try {
      setReport(await api<ConnectivityReport>(`/connect-instances/${instanceId}/check`, { method: 'POST' }));
    } catch (e) {
      message.error(describeError(e));
      setOpen(false);
    } finally {
      setRunning(false);
    }
  };

  const failed = report?.items.filter((i) => i.status === 'fail').length ?? 0;

  return (
    <>
      <Button size="small" icon={<SafetyCertificateOutlined />} onClick={() => void run()}>
        Kiểm tra kết nối
      </Button>
      <Modal
        open={open}
        title={`Kiểm tra kết nối AWS – ${name}`}
        width={900}
        onCancel={() => setOpen(false)}
        footer={[
          <Button key="again" onClick={() => void run()} loading={running}>
            Kiểm tra lại
          </Button>,
          <Button key="close" type="primary" onClick={() => setOpen(false)}>
            Đóng
          </Button>,
        ]}
      >
        {running && !report ? (
          <div style={{ textAlign: 'center', padding: 32 }}>
            <Spin />
            <div style={{ marginTop: 8 }}>Đang gọi AWS...</div>
          </div>
        ) : report ? (
          <>
            <Alert
              type={failed ? 'error' : 'success'}
              showIcon
              style={{ marginBottom: 12 }}
              message={
                failed
                  ? `${failed} mục lỗi – xem cột Chi tiết để biết quyền IAM còn thiếu`
                  : 'Các mục kiểm tra được đều đạt'
              }
              description={`Kiểm tra lúc ${formatDateTime(report.checkedAt)}${
                report.identity ? ` · danh tính AWS: ${report.identity}` : ''
              }`}
            />
            <Table
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={report.items}
              columns={[
                { title: 'Mục', dataIndex: 'label', width: 170 },
                {
                  title: 'Kết quả',
                  dataIndex: 'status',
                  width: 90,
                  render: (s: CheckStatus) => <Tag color={STATUS[s].color}>{STATUS[s].label}</Tag>,
                },
                {
                  title: 'Quyền IAM',
                  dataIndex: 'iamAction',
                  width: 190,
                  render: (v: string | null) => <code>{v ?? '—'}</code>,
                },
                {
                  title: 'Chi tiết',
                  dataIndex: 'detail',
                  render: (v: string) => <Typography.Text style={{ fontSize: 13 }}>{v}</Typography.Text>,
                },
              ]}
            />
            <Typography.Title level={5} style={{ marginTop: 16 }}>
              Không kiểm tra tự động (sẽ phát sinh cuộc gọi/tin nhắn thật)
            </Typography.Title>
            <ul style={{ paddingLeft: 20, marginBottom: 0 }}>
              {report.notChecked.map((n) => (
                <li key={n.label}>
                  <Typography.Text strong>{n.label}</Typography.Text> <code>{n.iamAction}</code> – {n.reason}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Modal>
    </>
  );
}
