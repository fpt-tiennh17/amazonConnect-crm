import { slaState, type CaseSummaryDto } from '@crm/shared';
import { Tag, Tooltip } from 'antd';
import { formatDateTime, formatSpan } from '../format';

/** The SLA that matters now: first response until it is given, then resolution. */
export function SlaTag({ c, now = new Date() }: { c: CaseSummaryDto; now?: Date }) {
  const awaitingResponse = !c.firstRespondedAt && !c.resolvedAt;
  const due = awaitingResponse ? c.firstResponseDueAt : c.resolutionDueAt;
  const done = awaitingResponse ? null : c.resolvedAt;
  const state = slaState(due, done, c.createdAt, now, awaitingResponse ? null : c.slaPausedAt);
  const what = awaitingResponse ? 'Phản hồi' : 'Xử lý';
  if (state === 'none' || !due) return <>—</>;

  const left = new Date(due).getTime() - now.getTime();
  const view = {
    met: { color: 'success', text: `${what}: đạt` },
    breached: { color: 'error', text: done ? `${what}: trễ` : `${what}: trễ ${formatSpan(left)}` },
    at_risk: { color: 'warning', text: `${what}: còn ${formatSpan(left)}` },
    on_track: { color: 'default', text: `${what}: còn ${formatSpan(left)}` },
    paused: { color: 'purple', text: `${what}: tạm dừng` },
  }[state];

  return (
    <Tooltip title={`Hạn ${what.toLowerCase()}: ${formatDateTime(due)}`}>
      <Tag color={view.color}>{view.text}</Tag>
    </Tooltip>
  );
}
