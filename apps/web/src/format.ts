import type { CasePriority, CaseSource, CaseStatus, Direction, InteractionState } from '@crm/shared';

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
