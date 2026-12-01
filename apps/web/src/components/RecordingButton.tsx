import { SoundOutlined } from '@ant-design/icons';
import type { RecordingTicket } from '@crm/shared';
import { App, Button, Modal, Tooltip, Typography } from 'antd';
import { useState } from 'react';
import { api, describeError } from '../api';

/**
 * Plays a call recording. Asking for a ticket is the audited access; the <audio>
 * element then streams from the API with that short-lived link.
 */
export function RecordingButton({ interactionId, label }: { interactionId: string; label?: string }) {
  const { message } = App.useApp();
  const [ticket, setTicket] = useState<RecordingTicket | null>(null);
  const [loading, setLoading] = useState(false);

  const open = async () => {
    setLoading(true);
    try {
      setTicket(await api<RecordingTicket>(`/interactions/${interactionId}/recording-ticket`, { method: 'POST' }));
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Tooltip title="Nghe ghi âm">
        <Button size="small" icon={<SoundOutlined />} loading={loading} onClick={() => void open()} aria-label="Nghe ghi âm">
          {label}
        </Button>
      </Tooltip>
      <Modal
        open={!!ticket}
        title="Ghi âm cuộc gọi"
        footer={null}
        onCancel={() => setTicket(null)}
        destroyOnHidden
      >
        {ticket && (
          <>
            <audio
              src={ticket.url}
              controls
              autoPlay
              style={{ width: '100%' }}
              onError={() => message.error('Không phát được ghi âm')}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Lượt nghe này được ghi vào nhật ký kiểm toán. Không chia sẻ đường dẫn.
            </Typography.Text>
          </>
        )}
      </Modal>
    </>
  );
}
