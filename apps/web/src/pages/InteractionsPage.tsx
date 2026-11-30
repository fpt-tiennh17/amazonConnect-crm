import { Card, Segmented } from 'antd';
import { useState } from 'react';
import { InteractionsTable } from '../components/InteractionsTable';
import { useSoftphone } from '../softphone/SoftphoneContext';

export function InteractionsPage() {
  const sp = useSoftphone();
  const [scope, setScope] = useState<'mine' | 'all'>(sp.enabled ? 'mine' : 'all');
  return (
    <Card
      title="Lịch sử cuộc gọi"
      extra={
        <Segmented
          value={scope}
          onChange={(v) => setScope(v as 'mine' | 'all')}
          options={[
            { value: 'mine', label: 'Của tôi' },
            { value: 'all', label: 'Tất cả' },
          ]}
        />
      }
    >
      <InteractionsTable mine={scope === 'mine'} reloadKey={sp.contact?.phase ?? 'idle'} />
    </Card>
  );
}
