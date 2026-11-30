import { PhoneOutlined } from '@ant-design/icons';
import { App, Button, Tooltip } from 'antd';
import { useState } from 'react';
import { useSoftphone } from '../softphone/SoftphoneContext';

/** Click-to-call: dials through the embedded CCP (or the simulator). */
export function CallButton({ phone, label }: { phone: string; label?: string }) {
  const sp = useSoftphone();
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  if (!sp.enabled) return null;

  const ready = sp.status === 'ready' || (!sp.config?.instance && !!sp.config?.simulatorEnabled);
  const disabledReason = !ready ? 'Softphone chưa sẵn sàng' : sp.contact ? 'Đang có cuộc gọi' : null;

  const call = async () => {
    setBusy(true);
    try {
      await sp.dial(phone);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Tooltip title={disabledReason ?? `Gọi ${phone}`}>
      <Button
        size="small"
        type="primary"
        ghost
        icon={<PhoneOutlined />}
        loading={busy}
        disabled={!!disabledReason}
        onClick={() => void call()}
        aria-label={`Gọi ${phone}`}
      >
        {label}
      </Button>
    </Tooltip>
  );
}
