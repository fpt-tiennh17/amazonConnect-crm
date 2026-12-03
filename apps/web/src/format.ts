import type {
  AttemptResult,
  CampaignContactStatus,
  CampaignStatus,
  CasePriority,
  CaseSource,
  CaseStatus,
  Channel,
  Direction,
  InteractionState,
} from '@crm/shared';

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString('vi-VN') : '—';
}

export const DIRECTION_LABEL: Record<Direction, string> = {
  INBOUND: 'Gọi vào',
  OUTBOUND: 'Gọi ra',
  TRANSFER: 'Chuyển tiếp',
  CALLBACK: 'Gọi lại',
  API: 'API',
  OTHER: 'Khác',
};

export const STATE_TAG: Record<InteractionState, { color: string; label: string }> = {
  incoming: { color: 'gold', label: 'Đang đổ chuông' },
  connected: { color: 'green', label: 'Đang đàm thoại' },
  ended: { color: 'default', label: 'Đã kết thúc' },
  missed: { color: 'red', label: 'Nhỡ' },
};

export const CASE_STATUS_TAG: Record<CaseStatus, { color: string; label: string }> = {
  new: { color: 'magenta', label: 'Mới' },
  open: { color: 'processing', label: 'Đang xử lý' },
  pending: { color: 'warning', label: 'Chờ phản hồi' },
  resolved: { color: 'success', label: 'Đã giải quyết' },
  closed: { color: 'default', label: 'Đã đóng' },
};

export const CASE_PRIORITY_TAG: Record<CasePriority, { color: string; label: string }> = {
  urgent: { color: 'red', label: 'Khẩn cấp' },
  high: { color: 'orange', label: 'Cao' },
  normal: { color: 'blue', label: 'Bình thường' },
  low: { color: 'default', label: 'Thấp' },
};

export const CASE_SOURCE_LABEL: Record<CaseSource, string> = {
  manual: 'Tạo tay',
  phone: 'Cuộc gọi',
  chat: 'Chat',
  email: 'Email',
};

/** "2 giờ 5 phút", "45 phút", "3 ngày 2 giờ". */
export function formatSpan(ms: number): string {
  const min = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d) return h ? `${d} ngày ${h} giờ` : `${d} ngày`;
  if (h) return m ? `${h} giờ ${m} phút` : `${h} giờ`;
  return `${m} phút`;
}

export function formatMinutes(min: number): string {
  return formatSpan(min * 60_000);
}

export const CHANNEL_TAG: Record<Channel, { color: string; label: string }> = {
  VOICE: { color: 'blue', label: 'Thoại' },
  CHAT: { color: 'cyan', label: 'Chat' },
  SMS: { color: 'geekblue', label: 'SMS' },
  TASK: { color: 'purple', label: 'Task' },
  EMAIL: { color: 'magenta', label: 'Email' },
  ZALO: { color: 'blue', label: 'Zalo' },
};

export const CAMPAIGN_STATUS_TAG: Record<CampaignStatus, { color: string; label: string }> = {
  draft: { color: 'default', label: 'Nháp' },
  running: { color: 'green', label: 'Đang chạy' },
  paused: { color: 'orange', label: 'Tạm dừng' },
  completed: { color: 'blue', label: 'Đã kết thúc' },
};

export const CONTACT_STATUS_TAG: Record<CampaignContactStatus, { color: string; label: string }> = {
  pending: { color: 'default', label: 'Chờ gọi' },
  reserved: { color: 'gold', label: 'Agent đang giữ' },
  dialing: { color: 'processing', label: 'Đang gọi' },
  done: { color: 'green', label: 'Hoàn tất' },
  exhausted: { color: 'orange', label: 'Hết lượt gọi' },
  dnc: { color: 'red', label: 'Không gọi (DNC)' },
  no_consent: { color: 'volcano', label: 'Chưa đồng ý QC' },
  cancelled: { color: 'default', label: 'Đã hủy' },
};

export const ATTEMPT_RESULT_LABEL: Record<AttemptResult, string> = {
  dialing: 'Đang quay số',
  offered: 'Đang chờ agent',
  connected: 'Gặp agent',
  no_answer: 'Không nghe máy',
  busy: 'Máy bận',
  failed: 'Lỗi cuộc gọi',
  abandoned: 'Khách gác máy khi chờ',
  unknown: 'Không rõ',
};

/** Direction in words that fit the channel (a message is sent, not called). */
export function directionLabel(channel: Channel, direction: Direction): string {
  if (direction === 'API') return 'Tạo từ CRM';
  if (channel === 'VOICE') return DIRECTION_LABEL[direction];
  if (direction === 'INBOUND') return 'Khách gửi đến';
  if (direction === 'OUTBOUND') return 'Gửi đi';
  return DIRECTION_LABEL[direction];
}

/** State in words that fit the channel. */
export function stateTag(channel: Channel, state: InteractionState): { color: string; label: string } {
  if (channel === 'VOICE') return STATE_TAG[state];
  const labels: Record<InteractionState, string> = {
    incoming: 'Chờ nhận',
    connected: 'Đang xử lý',
    ended: 'Đã xong',
    missed: 'Không ai nhận',
  };
  return { color: STATE_TAG[state].color, label: labels[state] };
}

/** "12,5%" or "—". */
export function formatPercent(v: number | null | undefined, digits = 1): string {
  return v == null ? '—' : `${(v * 100).toLocaleString('vi-VN', { maximumFractionDigits: digits })}%`;
}

/** Downloads rows as a CSV that Excel opens with Vietnamese text intact (UTF-8 BOM). */
export function downloadCsv(filename: string, header: string[], rows: (string | number | null | undefined)[][]): void {
  const cell = (v: string | number | null | undefined) => {
    const s = v == null ? '' : String(v);
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  const blob = new Blob(['\ufeff', text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
