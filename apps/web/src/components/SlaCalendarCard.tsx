import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { DEFAULT_BUSINESS_HOURS, type BusinessHours, type SlaSettings, type TimeRange } from '@crm/shared';
import { Alert, App, Button, Card, Checkbox, Input, Radio, Space, Switch, Table, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { api, describeError } from '../api';

type Day = keyof BusinessHours['week'];
const DAYS: { key: Day; label: string }[] = [
  { key: '1', label: 'Thứ 2' },
  { key: '2', label: 'Thứ 3' },
  { key: '3', label: 'Thứ 4' },
  { key: '4', label: 'Thứ 5' },
  { key: '5', label: 'Thứ 6' },
  { key: '6', label: 'Thứ 7' },
  { key: '7', label: 'Chủ nhật' },
];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar vs business-hours SLA, working week, holidays and pause-while-pending. */
export function SlaCalendarCard() {
  const { message } = App.useApp();
  const [s, setS] = useState<SlaSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [holiday, setHoliday] = useState('');

  useEffect(() => {
    api<SlaSettings>('/cases/sla-settings')
      .then(setS)
      .catch((e) => message.error(describeError(e)));
  }, [message]);

  if (!s) return <Card loading title="Lịch tính SLA" style={{ maxWidth: 860, marginTop: 16 }} />;

  const setDay = (day: Day, ranges: TimeRange[]) =>
    setS({ ...s, hours: { ...s.hours, week: { ...s.hours.week, [day]: ranges } } });

  const addHoliday = () => {
    const v = holiday.trim();
    if (!DATE.test(v) || Number.isNaN(new Date(`${v}T00:00:00Z`).getTime())) {
      message.warning('Nhập ngày dạng YYYY-MM-DD, ví dụ 2027-02-06');
      return;
    }
    if (!s.hours.holidays.includes(v)) {
      setS({ ...s, hours: { ...s.hours, holidays: [...s.hours.holidays, v].sort() } });
    }
    setHoliday('');
  };

  const invalid = DAYS.some((d) =>
    (s.hours.week[d.key] ?? []).some((r) => !HHMM.test(r.start) || !HHMM.test(r.end) || r.start >= r.end),
  );

  const save = async () => {
    setSaving(true);
    try {
      setS(await api<SlaSettings>('/cases/sla-settings', { method: 'PUT', body: JSON.stringify(s) }));
      message.success('Đã lưu lịch tính SLA');
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Lịch tính SLA" style={{ maxWidth: 860, marginTop: 16 }}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Radio.Group
          value={s.mode}
          onChange={(e) => setS({ ...s, mode: e.target.value })}
          options={[
            { value: 'calendar', label: 'Giờ lịch (24/7)' },
            { value: 'business', label: 'Chỉ tính giờ làm việc' },
          ]}
          optionType="button"
        />
        <Space>
          <Switch
            checked={s.pauseWhenPending}
            onChange={(v) => setS({ ...s, pauseWhenPending: v })}
            aria-label="Tạm dừng SLA khi chờ phản hồi"
          />
          <Typography.Text>
            Tạm dừng hạn giải quyết khi case ở trạng thái <Tag>Chờ phản hồi</Tag>(đang chờ khách bổ sung)
          </Typography.Text>
        </Space>

        {s.mode === 'business' && (
          <>
            <Table
              size="small"
              rowKey="key"
              pagination={false}
              dataSource={DAYS}
              columns={[
                {
                  title: 'Ngày',
                  key: 'day',
                  width: 130,
                  render: (_: unknown, d) => {
                    const on = (s.hours.week[d.key] ?? []).length > 0;
                    return (
                      <Checkbox
                        checked={on}
                        onChange={(e) =>
                          setDay(d.key, e.target.checked ? [{ start: '08:00', end: '17:00' }] : [])
                        }
                      >
                        {d.label}
                      </Checkbox>
                    );
                  },
                },
                {
                  title: 'Giờ làm việc',
                  key: 'ranges',
                  render: (_: unknown, d) => {
                    const ranges = s.hours.week[d.key] ?? [];
                    if (!ranges.length) return <Typography.Text type="secondary">Nghỉ</Typography.Text>;
                    return (
                      <Space wrap>
                        {ranges.map((r, i) => {
                          const update = (patch: Partial<TimeRange>) =>
                            setDay(d.key, ranges.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                          const bad = !HHMM.test(r.start) || !HHMM.test(r.end) || r.start >= r.end;
                          return (
                            <Space.Compact key={i}>
                              <Input
                                style={{ width: 70 }}
                                value={r.start}
                                status={bad ? 'error' : undefined}
                                onChange={(e) => update({ start: e.target.value })}
                                aria-label={`${d.label} bắt đầu ${i + 1}`}
                              />
                              <Input
                                style={{ width: 70 }}
                                value={r.end}
                                status={bad ? 'error' : undefined}
                                onChange={(e) => update({ end: e.target.value })}
                                aria-label={`${d.label} kết thúc ${i + 1}`}
                              />
                              <Button
                                icon={<DeleteOutlined />}
                                aria-label="Bỏ khoảng giờ"
                                onClick={() => setDay(d.key, ranges.filter((_, j) => j !== i))}
                              />
                            </Space.Compact>
                          );
                        })}
                        {ranges.length < 4 && (
                          <Button
                            size="small"
                            icon={<PlusOutlined />}
                            onClick={() => setDay(d.key, [...ranges, { start: '13:00', end: '17:00' }])}
                          >
                            Thêm ca
                          </Button>
                        )}
                      </Space>
                    );
                  },
                },
              ]}
            />
            <Button size="small" onClick={() => setS({ ...s, hours: { ...DEFAULT_BUSINESS_HOURS, holidays: s.hours.holidays } })}>
              Dùng lịch mẫu (T2–T6 8:00–12:00, 13:00–17:30; T7 sáng)
            </Button>

            <div>
              <Typography.Text strong>Ngày nghỉ lễ</Typography.Text>
              <div style={{ margin: '8px 0' }}>
                {s.hours.holidays.length === 0 && <Typography.Text type="secondary">Chưa có. </Typography.Text>}
                {s.hours.holidays.map((h) => (
                  <Tag
                    key={h}
                    closable
                    onClose={() => setS({ ...s, hours: { ...s.hours, holidays: s.hours.holidays.filter((x) => x !== h) } })}
                  >
                    {h}
                  </Tag>
                ))}
              </div>
              <Space.Compact>
                <Input
                  placeholder="YYYY-MM-DD"
                  value={holiday}
                  onChange={(e) => setHoliday(e.target.value)}
                  onPressEnter={addHoliday}
                  style={{ width: 160 }}
                  aria-label="Ngày nghỉ lễ"
                />
                <Button onClick={addHoliday}>Thêm ngày nghỉ</Button>
              </Space.Compact>
              <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
                Tết Nguyên đán, Giỗ Tổ theo âm lịch: nhập từng ngày nghỉ theo thông báo hằng năm.
              </Typography.Paragraph>
            </div>
          </>
        )}

        <Alert
          type="info"
          showIcon
          message="Áp dụng cho case tạo mới, đổi mức ưu tiên hoặc tiếp tục sau khi chờ khách từ bây giờ. Hạn của case cũ không đổi."
        />
        <Button type="primary" loading={saving} disabled={invalid} onClick={() => void save()}>
          Lưu lịch
        </Button>
      </Space>
    </Card>
  );
}
