/**
 * Thin wrapper over Amazon Connect Streams. Keeps every `connect.*` call in one file
 * so the rest of the app works with plain data (and with the simulator).
 */
import type { Channel, Direction } from '@crm/shared';

export interface CcpContactInfo {
  contactId: string;
  initialContactId: string | null;
  channel: Channel;
  direction: Direction;
  /** Phone number (voice, SMS) or e-mail address of the customer. */
  endpoint: string | null;
  queueName: string | null;
  attributes: Record<string, string>;
}

export interface CcpHandlers {
  onReady(): void;
  onAgentState(state: string): void;
  onIncoming(info: CcpContactInfo): void;
  onConnected(info: CcpContactInfo): void;
  /** Contact is over for the customer; agent is in After Contact Work. */
  onEnded(info: CcpContactInfo): void;
  /** Contact removed from the CCP (agent cleared ACW). */
  onDestroyed(contactId: string): void;
}

export interface CcpOptions {
  container: HTMLElement;
  ccpUrl: string;
  region: string;
  ssoLoginUrl: string | null;
}

export interface CcpSession {
  dial(phoneE164: string): Promise<void>;
  clearContact(contactId: string): Promise<void>;
}

let initialised: Promise<CcpSession> | null = null;

const CHANNELS: Record<string, Channel> = { voice: 'VOICE', queue_callback: 'VOICE', chat: 'CHAT', task: 'TASK', email: 'EMAIL' };

function describe(contact: connect.Contact): CcpContactInfo {
  const customerConn = contact
    .getConnections()
    .find(
      (c) => c.getType() === connect.ConnectionType.INBOUND || c.getType() === connect.ConnectionType.OUTBOUND,
    );
  const attributes: Record<string, string> = {};
  for (const [k, v] of Object.entries(contact.getAttributes() ?? {})) {
    if (v && typeof v.value === 'string') attributes[k] = v.value;
  }
  const type = String(contact.getType());
  const ep = customerConn?.getEndpoint() as { phoneNumber?: string; emailAddress?: string } | undefined;
  const subtype = (contact as unknown as { getContactSubtype?: () => string }).getContactSubtype?.() ?? '';
  let channel: Channel = CHANNELS[type] ?? 'VOICE';
  if (channel === 'CHAT' && subtype === 'connect:SMS') channel = 'SMS';
  return {
    contactId: contact.getContactId(),
    initialContactId: contact.getInitialContactId?.() ?? null,
    channel,
    direction: type === 'queue_callback' ? 'CALLBACK' : contact.isInbound() ? 'INBOUND' : 'OUTBOUND',
    endpoint: ep?.phoneNumber || ep?.emailAddress || attributes.email || attributes.customerPhone || null,
    queueName: contact.getQueue()?.name ?? null,
    attributes,
  };
}

/** Loads Streams and the CCP iframe once per page (React StrictMode mounts twice). */
export function startCcp(options: CcpOptions, handlers: CcpHandlers): Promise<CcpSession> {
  if (initialised) return initialised;
  initialised = (async () => {
    await import('amazon-connect-streams');
    let agentRef: connect.Agent | null = null;
    const contacts = new Map<string, connect.Contact>();

    connect.core.initCCP(options.container, {
      ccpUrl: options.ccpUrl,
      region: options.region,
      loginPopup: true,
      loginPopupAutoClose: true,
      ...(options.ssoLoginUrl ? { loginUrl: options.ssoLoginUrl } : {}),
      softphone: { allowFramedSoftphone: true },
      pageOptions: { enableAudioDeviceSettings: true, enablePhoneTypeSettings: true },
    });

    connect.agent((agent) => {
      agentRef = agent;
      handlers.onReady();
      handlers.onAgentState(agent.getState().name);
      agent.onStateChange((change) => handlers.onAgentState(change.newState));
    });

    connect.contact((contact) => {
      const id = contact.getContactId();
      contacts.set(id, contact);
      contact.onConnecting(() => handlers.onIncoming(describe(contact)));
      contact.onConnected(() => handlers.onConnected(describe(contact)));
      contact.onACW(() => handlers.onEnded(describe(contact)));
      contact.onMissed(() => handlers.onEnded(describe(contact)));
      contact.onDestroy(() => {
        contacts.delete(id);
        handlers.onDestroyed(id);
      });
    });

    return {
      dial: (phone) =>
        new Promise<void>((resolve, reject) => {
          if (!agentRef) return reject(new Error('CCP chưa sẵn sàng'));
          agentRef.connect(connect.Endpoint.byPhoneNumber(phone), {
            success: () => resolve(),
            failure: (err) => reject(new Error(typeof err === 'string' ? err : 'Không thể thực hiện cuộc gọi')),
          });
        }),
      clearContact: (contactId) =>
        new Promise<void>((resolve, reject) => {
          const c = contacts.get(contactId);
          if (!c) return resolve();
          c.clear({ success: () => resolve(), failure: () => reject(new Error('Không thể kết thúc ACW')) });
        }),
    };
  })();
  initialised.catch(() => {
    initialised = null;
  });
  return initialised;
}
