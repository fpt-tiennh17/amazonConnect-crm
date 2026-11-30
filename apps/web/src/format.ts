import type { Direction, InteractionState } from '@crm/shared';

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
