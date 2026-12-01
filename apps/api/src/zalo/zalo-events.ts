/** Parses Zalo OA webhook events into what the CRM stores. */

export type ZaloEvent =
  | {
      kind: 'message';
      userId: string;
      oaId: string | null;
      text: string | null;
      attachments: { type: string; url: string | null; name: string | null; thumbnail: string | null }[];
      msgId: string | null;
      at: Date;
    }
  | { kind: 'echo'; userId: string; oaId: string | null; text: string | null; msgId: string | null; at: Date }
  | { kind: 'follow' | 'unfollow'; userId: string; oaId: string | null; at: Date }
  | { kind: 'ignore'; event: string };

interface RawEvent {
  app_id?: string;
  oa_id?: string;
  event_name?: string;
  timestamp?: string | number;
  sender?: { id?: string };
  recipient?: { id?: string };
  follower?: { id?: string };
  message?: {
    msg_id?: string;
    text?: string;
    attachments?: { type?: string; payload?: { url?: string; thumbnail?: string; name?: string; description?: string } }[];
  };
}

const ATTACHMENT_LABEL: Record<string, string> = {
  image: 'Hình ảnh',
  gif: 'GIF',
  sticker: 'Sticker',
  file: 'Tệp',
  link: 'Liên kết',
  audio: 'Ghi âm',
  video: 'Video',
  location: 'Vị trí',
};

export function attachmentLabel(type: string): string {
  return ATTACHMENT_LABEL[type] ?? type;
}

export function parseZaloEvent(raw: RawEvent): ZaloEvent {
  const name = raw.event_name ?? '';
  const ts = Number(raw.timestamp);
  const at = Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date();
  if (name.startsWith('user_send_')) {
    const userId = raw.sender?.id;
    if (!userId) return { kind: 'ignore', event: name };
    const atts = (raw.message?.attachments ?? []).map((a) => ({
      type: a.type ?? name.replace('user_send_', ''),
      url: a.payload?.url ?? null,
      name: a.payload?.name ?? a.payload?.description ?? null,
      thumbnail: a.payload?.thumbnail ?? null,
    }));
    return {
      kind: 'message',
      userId,
      oaId: raw.recipient?.id ?? raw.oa_id ?? null,
      text: raw.message?.text ?? null,
      attachments: atts,
      msgId: raw.message?.msg_id ?? null,
      at,
    };
  }
  if (name === 'oa_send_text' || name === 'oa_send_image' || name === 'oa_send_file') {
    const userId = raw.recipient?.id;
    if (!userId) return { kind: 'ignore', event: name };
    return { kind: 'echo', userId, oaId: raw.sender?.id ?? raw.oa_id ?? null, text: raw.message?.text ?? null, msgId: raw.message?.msg_id ?? null, at };
  }
  if (name === 'follow' || name === 'unfollow') {
    const userId = raw.follower?.id ?? raw.sender?.id;
    if (!userId) return { kind: 'ignore', event: name };
    return { kind: name, userId, oaId: raw.oa_id ?? null, at };
  }
  return { kind: 'ignore', event: name };
}
