import {
  normalizePhone,
  PRESENCE_HEARTBEAT_SEC,
  type ContactEvent,
  type ContactEventInput,
  type ContactEventResponse,
  type CustomerSummary,
  type Direction,
  type InteractionDto,
  type SoftphoneConfig,
} from '@crm/shared';
import { App } from 'antd';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { startCcp, type CcpContactInfo, type CcpSession } from './ccp';

export type ContactPhase = 'ringing' | 'connected' | 'acw';

export interface ActiveContact {
  contactId: string;
  phone: string | null;
  direction: Direction;
  phase: ContactPhase;
  simulated: boolean;
  interaction: InteractionDto | null;
  matches: CustomerSummary[];
}

type Status = 'off' | 'loading' | 'ready' | 'error';

interface SoftphoneApi {
  enabled: boolean;
  config: SoftphoneConfig | null;
  status: Status;
  error: string | null;
  agentState: string | null;
  contact: ActiveContact | null;
  /** Mount point for the CCP iframe (rendered by the dock). */
  ccpContainer: (el: HTMLDivElement | null) => void;
  dial(phone: string): Promise<void>;
  simulateIncoming(phone: string): Promise<void>;
  simulateAnswer(): Promise<void>;
  simulateHangup(): Promise<void>;
  submitDisposition(dispositionId: string, note: string | null): Promise<void>;
  linkCustomer(customerId: string): Promise<void>;
  finishContact(): Promise<void>;
}

const Ctx = createContext<SoftphoneApi | null>(null);

export function useSoftphone(): SoftphoneApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSoftphone outside SoftphoneProvider');
  return v;
}

function simContactId(): string {
  return `sim-${crypto.randomUUID()}`;
}

export function SoftphoneProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [config, setConfig] = useState<SoftphoneConfig | null>(null);
  const [status, setStatus] = useState<Status>('off');
  const [error, setError] = useState<string | null>(null);
  const [agentState, setAgentState] = useState<string | null>(null);
  const [contact, setContact] = useState<ActiveContact | null>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const session = useRef<CcpSession | null>(null);
  const contactRef = useRef<ActiveContact | null>(null);
  contactRef.current = contact;

  useEffect(() => {
    if (!enabled) return;
    api<SoftphoneConfig>('/softphone/config')
      .then(setConfig)
      .catch((e: Error) => {
        setStatus('error');
        setError(e.message);
      });
  }, [enabled]);

  /** Reports an event to the API and keeps the active contact in sync. */
  const report = useCallback(
    async (event: ContactEvent, info: Omit<ContactEventInput, 'event'>, phase: ContactPhase) => {
      const base: ActiveContact = {
        contactId: info.contactId,
        phone: info.customerEndpoint ?? null,
        direction: info.direction ?? 'INBOUND',
        phase,
        simulated: !!info.simulated,
        interaction: contactRef.current?.contactId === info.contactId ? contactRef.current.interaction : null,
        matches: contactRef.current?.contactId === info.contactId ? contactRef.current.matches : [],
      };
      setContact(base);
      try {
        const res = await api<ContactEventResponse>('/interactions/events', {
          method: 'POST',
          body: JSON.stringify({ ...info, event, occurredAt: new Date().toISOString() }),
        });
        const matches = event === 'incoming' ? res.matches : base.matches;
        setContact((c) => (c?.contactId === info.contactId ? { ...c, interaction: res.interaction, matches } : c));
        return { ...res, matches };
      } catch (e) {
        message.error(`Không ghi nhận được sự kiện cuộc gọi: ${(e as Error).message}`);
        return null;
      }
    },
    [message],
  );

  /** Screen pop: one match opens Customer 360, none opens the new-customer form. */
  const screenPop = useCallback(
    (res: ContactEventResponse | null, phone: string | null, direction: Direction) => {
      if (!res || direction === 'OUTBOUND') return;
      const linked = res.interaction.customerId;
      if (linked) navigate(`/customers/${linked}`);
      else if (res.matches.length === 0) navigate(`/customers/new${phone ? `?phone=${encodeURIComponent(phone)}` : ''}`);
      // Several matches: the dock lists them and the agent picks one.
    },
    [navigate],
  );

  const toInput = useCallback(
    (info: CcpContactInfo): Omit<ContactEventInput, 'event'> => ({
      contactId: info.contactId,
      initialContactId: info.initialContactId,
      channel: info.channel,
      direction: info.direction,
      customerEndpoint: info.phone,
      queueName: info.queueName,
      attributes: info.attributes,
      connectInstanceId: config?.instance?.id ?? null,
    }),
    [config],
  );

  // Real CCP.
  useEffect(() => {
    const instance = config?.instance;
    if (!instance || !container) return;
    setStatus('loading');
    startCcp(
      { container, ccpUrl: instance.ccpUrl, region: instance.region, ssoLoginUrl: instance.ssoLoginUrl },
      {
        onReady: () => setStatus('ready'),
        onAgentState: setAgentState,
        onIncoming: (info) =>
          void report('incoming', toInput(info), 'ringing').then((r) => screenPop(r, info.phone, info.direction)),
        onConnected: (info) => void report('connected', toInput(info), 'connected'),
        onEnded: (info) => void report('ended', toInput(info), 'acw'),
        onDestroyed: (id) => setContact((c) => (c?.contactId === id ? null : c)),
      },
    )
      .then((s) => {
        session.current = s;
      })
      .catch((e: Error) => {
        setStatus('error');
        setError(e.message);
      });
  }, [config, container, report, screenPop, toInput]);

  const requireIdle = () => {
    if (contactRef.current) throw new Error('Đang có cuộc gọi. Hoàn tất cuộc gọi hiện tại trước.');
  };

  const dial = useCallback(
    async (raw: string) => {
      const phone = normalizePhone(raw, config?.defaultCountry ?? 'VN');
      if (!phone) throw new Error('Số điện thoại không hợp lệ');
      requireIdle();
      if (session.current) return session.current.dial(phone);
      if (config?.simulatorEnabled) {
        const contactId = simContactId();
        await report(
          'incoming',
          { contactId, direction: 'OUTBOUND', customerEndpoint: phone, simulated: true, channel: 'VOICE' },
          'ringing',
        );
        await report('connected', { contactId, direction: 'OUTBOUND', customerEndpoint: phone, simulated: true }, 'connected');
        return;
      }
      throw new Error('Softphone chưa sẵn sàng');
    },
    [config, report],
  );

  const simulateIncoming = useCallback(
    async (raw: string) => {
      requireIdle();
      const phone = normalizePhone(raw, config?.defaultCountry ?? 'VN') ?? raw;
      const res = await report(
        'incoming',
        { contactId: simContactId(), direction: 'INBOUND', customerEndpoint: phone, simulated: true, channel: 'VOICE', queueName: 'Simulator' },
        'ringing',
      );
      screenPop(res, phone, 'INBOUND');
    },
    [config, report, screenPop],
  );

  const simEvent = useCallback(
    async (event: ContactEvent, phase: ContactPhase) => {
      const c = contactRef.current;
      if (!c?.simulated) return;
      await report(event, { contactId: c.contactId, direction: c.direction, customerEndpoint: c.phone, simulated: true }, phase);
    },
    [report],
  );

  const submitDisposition = useCallback(async (dispositionId: string, note: string | null) => {
    const c = contactRef.current;
    if (!c?.interaction) throw new Error('Chưa có tương tác để phân loại');
    const updated = await api<InteractionDto>(`/interactions/${c.interaction.id}/disposition`, {
      method: 'PUT',
      body: JSON.stringify({ dispositionId, note }),
    });
    setContact((cur) => (cur?.contactId === c.contactId ? { ...cur, interaction: updated } : cur));
  }, []);

  const linkCustomer = useCallback(async (customerId: string) => {
    const c = contactRef.current;
    if (!c?.interaction) return;
    const updated = await api<InteractionDto>(`/interactions/${c.interaction.id}/customer`, {
      method: 'PUT',
      body: JSON.stringify({ customerId }),
    });
    setContact((cur) => (cur?.contactId === c.contactId ? { ...cur, interaction: updated, matches: [] } : cur));
  }, []);

  const finishContact = useCallback(async () => {
    const c = contactRef.current;
    if (!c) return;
    if (!c.interaction?.disposition) throw new Error('Chọn kết quả cuộc gọi trước khi kết thúc');
    if (!c.simulated && session.current) await session.current.clearContact(c.contactId);
    setContact(null);
  }, []);

  // Presence for the supervisor dashboard: the CCP agent state, or a derived one in simulator mode.
  const presenceState = !enabled
    ? null
    : config?.instance
      ? status === 'ready'
        ? agentState
        : null
      : config?.simulatorEnabled
        ? contact
          ? contact.phase === 'acw'
            ? 'AfterCallWork'
            : 'Busy'
          : 'Available'
        : null;

  useEffect(() => {
    if (!presenceState) return;
    const send = () =>
      api('/softphone/presence', { method: 'PUT', body: JSON.stringify({ state: presenceState }) }).catch(() => undefined);
    void send();
    const t = setInterval(() => void send(), PRESENCE_HEARTBEAT_SEC * 1000);
    return () => clearInterval(t);
  }, [presenceState]);

  const value = useMemo<SoftphoneApi>(
    () => ({
      enabled,
      config,
      status: config?.instance ? status : config ? 'off' : status,
      error,
      agentState: config?.instance ? agentState : config?.simulatorEnabled ? 'Simulator' : null,
      contact,
      ccpContainer: setContainer,
      dial,
      simulateIncoming,
      simulateAnswer: () => simEvent('connected', 'connected'),
      simulateHangup: () => simEvent('ended', 'acw'),
      submitDisposition,
      linkCustomer,
      finishContact,
    }),
    [enabled, config, status, error, agentState, contact, dial, simulateIncoming, simEvent, submitDisposition, linkCustomer, finishContact],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
