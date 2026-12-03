import { UploadOutlined } from '@ant-design/icons';
import {
  CONSENT_CHANNELS,
  DNC_SYNC_CHUNK,
  formatPhone,
  type ComplianceSettings,
  type ConsentChannel,
  type ConsentEvent,
  type ConsentImportRow,
  type ConsentSource,
  type DncSyncRun,
} from '@crm/shared';
import { Alert, App, Button, Card, Input, Modal, Progress, Space, Switch, Table, Tabs, Tag, Typography } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { CONSENT_CHANNEL_LABEL, CONSENT_SOURCE_LABEL } from '../components/ConsentCard';
import { parseCsv } from '../csv';
import { formatDateTime } from '../format';
import { DncPage } from './DncPage';

const RUN_STATUS: Record<DncSyncRun['status'], { color: string; label: string }> = {
  running: { color: 'processing', label: 'Đang chạy' },
  done: { color: 'green', label: 'Hoàn tất' },
  failed: { color: 'red', label: 'Lỗi' },
  abandoned: { color: 'default', label: 'Bỏ dở' },
};

/** One number per line, or the first column of a CSV; header lines are skipped. */
export function numbersFromText(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const first = line.split(/[,;\t]/)[0]?.trim().replace(/^"|"$/g, '') ?? '';
    if (/\d{6,}/.test(first.replace(/[\s.()-]/g, ''))) out.push(first);
  }
  return out;
}

function NationalDncTab() {
  const { message, modal } = App.useApp();
  const [runs, setRuns] = useState<DncSyncRun[] | null>(null);
  const [progress, setProgress] = useState<{ sent: number; total: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api<DncSyncRun[]>('/compliance/dnc-sync')
      .then(setRuns)
      .catch(() => setRuns([]));
  }, []);
  useEffect(load, [load]);

  const sync = async (file: File) => {
    const numbers = numbersFromText(await file.text());
    if (!numbers.length) {
      message.error('Không tìm thấy số điện thoại nào trong tệp');
      return;
    }
    const ok = await modal.confirm({
      title: `Đồng bộ ${numbers.length.toLocaleString('vi-VN')} số DNC quốc gia?`,
      content:
        'Số có trong tệp được thêm/giữ; số DNC quốc gia không còn trong tệp sẽ bị xóa khỏi danh sách. DNC do đơn vị tự thêm không bị ảnh hưởng.',
      okText: 'Đồng bộ',
    });
    if (!ok) return;
    let run: DncSyncRun | null = null;
    try {
      run = await api<DncSyncRun>('/compliance/dnc-sync', { method: 'POST', body: JSON.stringify({ fileName: file.name }) });
      setProgress({ sent: 0, total: numbers.length });
      for (let i = 0; i < numbers.length; i += DNC_SYNC_CHUNK) {
        const chunk = numbers.slice(i, i + DNC_SYNC_CHUNK);
        await api(`/compliance/dnc-sync/${run.id}/chunk`, { method: 'POST', body: JSON.stringify({ phones: chunk }) });
        setProgress({ sent: Math.min(numbers.length, i + chunk.length), total: numbers.length });
      }
      const done = await api<DncSyncRun>(`/compliance/dnc-sync/${run.id}/finish`, { method: 'POST' });
      message.success(`Đã đồng bộ: thêm ${done.added}, xóa ${done.removed}, hiện có ${done.total} số`);
    } catch (e) {
      message.error(describeError(e));
      if (run) await api(`/compliance/dnc-sync/${run.id}/abandon`, { method: 'POST' }).catch(() => undefined);
    } finally {
      setProgress(null);
      load();
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message="Danh sách số đã đăng ký không nhận cuộc gọi/tin nhắn quảng cáo (Cục Viễn thông, đầu số 5656)."
        description="Tải tệp mới nhất định kỳ (ví dụ hằng tuần). Tệp .txt mỗi dòng một số, hoặc .csv lấy cột đầu tiên. Mọi chiến dịch đều bỏ qua các số này."
      />
      <input
        ref={fileRef}
        type="file"
        accept=".txt,.csv"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void sync(f);
        }}
      />
      <Space>
        <Button type="primary" icon={<UploadOutlined />} disabled={!!progress} onClick={() => fileRef.current?.click()}>
          Chọn tệp và đồng bộ
        </Button>
        {progress && (
          <Progress
            style={{ width: 320 }}
            percent={Math.round((progress.sent / progress.total) * 100)}
            format={() => `${progress.sent.toLocaleString('vi-VN')}/${progress.total.toLocaleString('vi-VN')}`}
          />
        )}
      </Space>
      <Table<DncSyncRun>
        rowKey="id"
        size="small"
        loading={runs === null}
        dataSource={runs ?? []}
        pagination={false}
        locale={{ emptyText: 'Chưa đồng bộ lần nào' }}
        columns={[
          { title: 'Bắt đầu', dataIndex: 'startedAt', render: (v: string) => formatDateTime(v) },
          { title: 'Tệp', dataIndex: 'fileName', render: (v: string | null) => v ?? '—' },
          { title: 'Trạng thái', dataIndex: 'status', render: (s: DncSyncRun['status']) => <Tag color={RUN_STATUS[s].color}>{RUN_STATUS[s].label}</Tag> },
          { title: 'Số nhận', dataIndex: 'received', align: 'right', render: (v: number) => v.toLocaleString('vi-VN') },
          { title: 'Không hợp lệ', dataIndex: 'invalid', align: 'right' },
          { title: 'Thêm', dataIndex: 'added', align: 'right' },
          { title: 'Xóa', dataIndex: 'removed', align: 'right' },
          { title: 'Tổng sau đồng bộ', dataIndex: 'total', align: 'right', render: (v: number | null) => (v == null ? '—' : v.toLocaleString('vi-VN')) },
          { title: 'Người thực hiện', dataIndex: 'createdBy', render: (v: string | null) => v ?? '—' },
        ]}
      />
    </Space>
  );
}

const CHANNEL_ALIASES: Record<string, ConsentChannel> = { voice: 'voice', call: 'voice', goi: 'voice', 'gọi': 'voice', sms: 'sms', zalo: 'zalo' };

function ConsentTab() {
  const { message } = App.useApp();
  const [settings, setSettings] = useState<ComplianceSettings | null>(null);
  const [data, setData] = useState<{ items: ConsentEvent[]; total: number } | null>(null);
  const [page, setPage] = useState(1);
  const [importing, setImporting] = useState(false);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<{ items: ConsentEvent[]; total: number }>(`/compliance/consents?offset=${(page - 1) * 100}`)
      .then(setData)
      .catch((e) => message.error(describeError(e)));
  }, [page, message]);
  useEffect(load, [load]);
  useEffect(() => {
    api<ComplianceSettings>('/compliance/settings').then(setSettings).catch(() => undefined);
  }, []);

  const parse = (): { rows: ConsentImportRow[]; bad: number } => {
    const rows: ConsentImportRow[] = [];
    let bad = 0;
    for (const r of parseCsv(text)) {
      const [phone, ch, st] = r.map((x) => x.trim().toLowerCase());
      if (!phone || !/\d{6,}/.test(phone.replace(/\D/g, ''))) continue; // header / blank
      const channel = CHANNEL_ALIASES[ch ?? ''];
      const status = ['granted', 'dong y', 'đồng ý', 'yes', '1', 'co', 'có'].includes(st ?? 'granted')
        ? 'granted'
        : ['withdrawn', 'rut', 'rút', 'tu choi', 'từ chối', 'no', '0', 'khong', 'không'].includes(st ?? '')
          ? 'withdrawn'
          : null;
      if (!channel || !status) {
        bad++;
        continue;
      }
      rows.push({ phone: r[0].trim(), channel, status });
    }
    return { rows, bad };
  };

  const doImport = async () => {
    const { rows, bad } = parse();
    if (!rows.length) {
      message.error('Không có dòng hợp lệ (cột: số điện thoại, kênh voice/sms/zalo, đồng ý/rút)');
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ added: number; invalid: string[] }>('/compliance/consents/import', {
        method: 'POST',
        body: JSON.stringify({ rows, note: note || null }),
      });
      message.success(`Đã ghi nhận ${r.added} dòng${r.invalid.length + bad ? `, bỏ qua ${r.invalid.length + bad} dòng không hợp lệ` : ''}`);
      setImporting(false);
      setText('');
      load();
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {settings && (
        <Card size="small">
          <Space align="start">
            <Switch
              checked={settings.requireMarketingConsent}
              onChange={(v) =>
                void api<ComplianceSettings>('/compliance/settings', { method: 'PUT', body: JSON.stringify({ requireMarketingConsent: v }) })
                  .then(setSettings)
                  .catch((e) => message.error(describeError(e)))
              }
              aria-label="Bắt buộc đồng ý"
            />
            <div>
              <Typography.Text strong>Chỉ gọi quảng cáo cho số đã đồng ý</Typography.Text>
              <br />
              <Typography.Text type="secondary">
                Bật: chiến dịch quảng cáo bỏ qua số chưa có đồng ý (trạng thái "Chưa đồng ý QC"). Tắt: chỉ bỏ qua số đã rút đồng ý. Số
                đã rút đồng ý luôn bị chặn; số DNC luôn bị chặn.
              </Typography.Text>
            </div>
          </Space>
        </Card>
      )}
      <Space>
        <Button icon={<UploadOutlined />} onClick={() => setImporting(true)}>
          Nhập danh sách đồng ý
        </Button>
      </Space>
      <Table<ConsentEvent>
        rowKey="id"
        size="small"
        loading={!data}
        dataSource={data?.items ?? []}
        pagination={{ current: page, pageSize: 100, total: data?.total ?? 0, onChange: setPage, hideOnSinglePage: true }}
        columns={[
          { title: 'Thời điểm', dataIndex: 'recordedAt', render: (v: string) => formatDateTime(v) },
          { title: 'Số điện thoại', dataIndex: 'phone', render: (v: string) => formatPhone(v) },
          { title: 'Kênh', dataIndex: 'channel', render: (c: ConsentChannel) => CONSENT_CHANNEL_LABEL[c] },
          { title: 'Trạng thái', dataIndex: 'status', render: (s: string) => (s === 'granted' ? <Tag color="green">Đồng ý</Tag> : <Tag color="red">Rút</Tag>) },
          { title: 'Bằng chứng', dataIndex: 'source', render: (s: ConsentSource) => CONSENT_SOURCE_LABEL[s] },
          { title: 'Ghi chú', dataIndex: 'note', render: (v: string | null) => v ?? '' },
          { title: 'Người ghi', dataIndex: 'recordedBy', render: (v: string | null) => v ?? '—' },
        ]}
      />
      <Modal open={importing} title="Nhập danh sách đồng ý nhận quảng cáo" okText="Nhập" confirmLoading={busy} onOk={() => void doImport()} onCancel={() => setImporting(false)} width={640}>
        <Typography.Paragraph type="secondary">
          Dán CSV 3 cột: <code>số điện thoại, kênh, trạng thái</code>. Kênh: {CONSENT_CHANNELS.join(' / ')}. Trạng thái: đồng ý / rút.
        </Typography.Paragraph>
        <Input.TextArea rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={'0901234567,voice,đồng ý\n0901234567,sms,đồng ý\n0912345678,voice,rút'} aria-label="Danh sách" />
        <Input style={{ marginTop: 8 }} placeholder="Ghi chú nguồn (ví dụ: Phiếu đăng ký tại quầy tháng 11)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Ghi chú nguồn" />
        {text && <Typography.Text type="secondary">{parse().rows.length} dòng hợp lệ</Typography.Text>}
      </Modal>
    </Space>
  );
}

/** DNC (tenant + national) and marketing consent. */
export function CompliancePage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'dnc';
  return (
    <Card title="Tuân thủ: không liên hệ và đồng ý quảng cáo">
      <Tabs
        activeKey={tab}
        onChange={(k) => setParams({ tab: k })}
        items={[
          { key: 'dnc', label: 'DNC của đơn vị', children: <DncPage /> },
          { key: 'national', label: 'DNC quốc gia', children: <NationalDncTab /> },
          { key: 'consent', label: 'Đồng ý quảng cáo', children: <ConsentTab /> },
        ]}
      />
    </Card>
  );
}
