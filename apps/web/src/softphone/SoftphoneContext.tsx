import {
  ATTEMPT_ATTRIBUTE,
  CAMPAIGN_ATTRIBUTE,
  normalizePhone,
  PRESENCE_HEARTBEAT_SEC,
  type CampaignCallContext,
  type Channel,
  type ContactEvent,
  type ContactEventInput,
  type ContactEventResponse,
  type CustomerSummary,
  type Direction,
  type InteractionDto,
  type SimOffer,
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
  channel: Channel;
  /** Phone number (voice, SMS) or e-mail address. */
  phone: string | null;
  direction: Direction;
  phase: ContactPhase;
  simulated: boolean;
  interaction: InteractionDto | null;
  matches: CustomerSummary[];
  campaign: CampaignCallContext | null;
  caseId: string | null;
}

type Status = 'off' | 'loading' | 'ready' | 'error';

interface SoftphoneApi {
  enabled: boolean;
  config: SoftphoneConfig | null;
  status: Status;
  error: string | null;
  agentState: string | null;
  /** Every contact the agent is handling (one call plus chats, tasks, e-mails). */
  contacts: ActiveContact[];
  /** The contact shown in the dock. */
  contact: ActiveContact | null;
  select(contactId: string): void;
  /** True while a voice contact is ringing, live or in ACW. */
  onCall: boolean;
  /** Mount point for the CCP iframe (rendered by the dock). */
  ccpContainer: (el: HTMLDivElement | null) => void;
  dial(phone: string, campaign?: CampaignCallContext): Promise<void>;
  simulateIncoming(endpoint: string, channel?: Channel): Promise<void>;
  simulateAnswer(): Promise<void>;
  simulateHangup(): Promise<void>;
  submitDisposition(dispositionId: string, note: string | null, callbackAt?: string | null): Promise<void>;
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

const SIM_OFFER_POLL_MS = 3_000;

export function SoftphoneProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [config, setConfig] = useState<SoftphoneConfig | null>(null);
  const [status, setStatus] = useState<Status>('off');
  const [error, setError] = useState<string | null>(null);
  const [agentState, setAgentState] = useState<string | null>(null);
  const [contacts, setContacts] = useState<ActiveContact[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const session = useRef<CcpSession | null>(null);
  const contactsRef = useRef<ActiveContact[]>([]);
  contactsRef.current = contacts;
  /** Preview dialling through the real CCP: the attempt the next outbound call belongs to. */
  const pendingAttempt = useRef<string | null>(null);
  const attemptOf = useRef(new Map<string, string>());

  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  const active = () => contactsRef.current.find((c) => c.contactId === activeIdRef.current) ?? contactsRef.current[0] ?? null;
  const patch = useCallback((id: string, fn: (c: ActiveContact) => ActiveContact) => {
    setContacts((list) => list.map((c) => (c.contactId === id ? fn(c) : c)));
  }, []);

  useEffect(() => {
    if (!enabled) return;
    api<SoftphoneConfig>('/softphone/config')
      .then(setConfig)
      .catch((e: Error) => {
        setStatus('error');
        setError(e.message);
      });
  }, [enabled]);

  /** Reports an event to the API and keeps the contact list in sync. */
  const report = useCallback(
    async (event: ContactEvent, info: Omit<ContactEventInput, 'event'>, phase: ContactPhase) => {
      const existing = contactsRef.current.find((c) => c.contactId === info.contactId);
      const next: ActiveContact = {
        contactId: info.contactId,
        channel: info.channel ?? existing?.channel ?? 'VOICE',
        phone: info.customerEndpoint ?? existing?.phone ?? null,
        direction: info.direction ?? existing?.direction ?? 'INBOUND',
        phase,
        simulated: !!info.simulated,
        interaction: existing?.interaction ?? null,
        matches: existing?.matches ?? [],
        campaign: existing?.campaign ?? null,
        caseId: existing?.caseId ?? null,
      };
      setContacts((list) => (existing ? list.map((c) => (c.contactId === info.contactId ? next : c)) : [...list, next]));
      if (!existing) setActiveId(info.contactId);
      try {
        const res = await api<ContactEventResponse>('/interactions/events', {
          method: 'POST',
          body: JSON.stringify({ ...info, event, occurredAt: new Date().toISOString() }),
        });
        const matches = event === 'incoming' ? res.matches : next.matches;
        patch(info.contactId, (c) => ({
          ...c,
          interaction: res.interaction,
          matches,
          campaign: res.campaign ?? c.campaign,
          caseId: res.caseId ?? c.caseId,
        }));
        return { ...res, matches };
      } catch (e) {
        message.error(`Không ghi nhận được sự kiện liên hệ: ${(e as Error).message}`);
        return null;
      }
    },
    [message, patch],
  );

  /**
   * Screen pop: a case Task opens the case; a campaign call opens its customer; an
   * inbound contact with one match opens Customer 360, none opens the new-customer form.
   */
  const screenPop = useCallback(
    (res: ContactEventResponse | null, endpoint: string | null, direction: Direction) => {
      if (!res) return;
      if (res.caseId) return navigate(`/cases/${res.caseId}`);
      const linked = res.interaction.customerId;
      if (res.campaign) {
        if (linked) navigate(`/customers/${linked}`);
        return;
      }
      if (direction === 'OUTBOUND') return;
      if (linked) navigate(`/customers/${linked}`);
      else if (res.matches.length === 0 && endpoint) {
        const key = endpoint.includes('@') ? 'email' : 'phone';
        navigate(`/customers/new?${key}=${encodeURIComponent(endpoint)}`);
      }
      // Several matches: the dock lists them and the agent picks one.
    },
    [navigate],
  );

  const toInput = useCallback(
    (info: CcpContactInfo): Omit<ContactEventInput, 'event'> => {
      let attemptId = attemptOf.current.get(info.contactId) ?? null;
      if (!attemptId && pendingAttempt.current && info.channel === 'VOICE' && info.direction === 'OUTBOUND') {
        attemptId = pendingAttempt.current;
        pendingAttempt.current = null;
        attemptOf.current.set(info.contactId, attemptId);
      }
      return {
        contactId: info.contactId,
        initialContactId: info.initialContactId,
        channel: info.channel,
        direction: info.direction,
        customerEndpoint: info.endpoint,
        queueName: info.queueName,
        attributes: info.attributes,
        connectInstanceId: config?.instance?.id ?? null,
        campaignAttemptId: attemptId,
      };
    },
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
          void report('incoming', toInput(info), 'ringing').then((r) => screenPop(r, info.endpoint, info.direction)),
        onConnected: (info) => void report('connected', toInput(info), 'connected'),
        onEnded: (info) => void report('ended', toInput(info), 'acw'),
        onDestroyed: (id) => {
          attemptOf.current.delete(id);
          setContacts((list) => list.filter((c) => c.contactId !== id));
        },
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

  const onCall = contacts.some((c) => c.channel === 'VOICE');
  const requireNoCall = () => {
    if (contactsRef.current.some((c) => c.channel === 'VOICE')) {
      throw new Error('Đang có cuộc gọi. Hoàn tất cuộc gọi hiện tại trước.');
    }
  };

  const dial = useCallback(
    async (raw: string, campaign?: CampaignCallContext) => {
      const phone = normalizePhone(raw, config?.defaultCountry ?? 'VN');
      if (!phone) throw new Error('Số điện thoại không hợp lệ');
      requireNoCall();
      if (session.current) {
        pendingAttempt.current = campaign?.attemptId ?? null;
        try {
          await session.current.dial(phone);
        } catch (e) {
          pendingAttempt.current = null;
          throw e;
        }
        return;
      }
      if (config?.simulatorEnabled) {
        const contactId = simContactId();
        const base = {
          contactId,
          direction: 'OUTBOUND' as const,
          customerEndpoint: phone,
          simulated: true,
          channel: 'VOICE' as const,
          campaignAttemptId: campaign?.attemptId ?? null,
        };
        const res = await report('incoming', base, 'ringing');
        await report('connected', base, 'connected');
        if (res?.campaign?.contact.customerId) navigate(`/customers/${res.campaign.contact.customerId}`);
        return;
      }
      throw new Error('Softphone chưa sẵn sàng');
    },
    [config, report, navigate],
  );

  const simulateIncoming = useCallback(
    async (raw: string, channel: Channel = 'VOICE') => {
      if (channel === 'VOICE') requireNoCall();
      const isEmail = raw.includes('@');
      const endpoint = isEmail ? raw.trim().toLowerCase() : (normalizePhone(raw, config?.defaultCountry ?? 'VN') ?? raw);
      const res = await report(
        'incoming',
        {
          contactId: simContactId(),
          direction: 'INBOUND',
          customerEndpoint: endpoint,
          simulated: true,
          channel,
          queueName: 'Simulator',
        },
        'ringing',
      );
      screenPop(res, endpoint, 'INBOUND');
    },
    [config, report, screenPop],
  );

  const simEvent = useCallback(
    async (event: ContactEvent, phase: ContactPhase) => {
      const c = active();
      if (!c?.simulated) return;
      await report(
        event,
        {
          contactId: c.contactId,
          direction: c.direction,
          customerEndpoint: c.phone,
          simulated: true,
          channel: c.channel,
          campaignAttemptId: c.campaign?.attemptId ?? null,
        },
        phase,
      );
    },
    [report],
  );

  const submitDisposition = useCallback(
    async (dispositionId: string, note: string | null, callbackAt?: string | null) => {
      const c = active();
      if (!c?.interaction) throw new Error('Chưa có tương tác để phân loại');
      const updated = await api<InteractionDto>(`/interactions/${c.interaction.id}/disposition`, {
        method: 'PUT',
        body: JSON.stringify({ dispositionId, note, callbackAt: callbackAt ?? null }),
      });
      patch(c.contactId, (cur) => ({ ...cur, interaction: updated }));
    },
    [patch],
  );

  const linkCustomer = useCallback(
    async (customerId: string) => {
      const c = active();
      if (!c?.interaction) return;
      const updated = await api<InteractionDto>(`/interactions/${c.interaction.id}/customer`, {
        method: 'PUT',
        body: JSON.stringify({ customerId }),
      });
      patch(c.contactId, (cur) => ({ ...cur, interaction: updated, matches: [] }));
    },
    [patch],
  );

  const finishContact = useCallback(async () => {
    const c = active();
    if (!c) return;
    if (!c.interaction?.disposition) throw new Error('Chọn kết quả trước khi kết thúc');
    if (!c.simulated && session.current) await session.current.clearContact(c.contactId);
    setContacts((list) => list.filter((x) => x.contactId !== c.contactId));
    setActiveId((id) => (id === c.contactId ? (contactsRef.current.find((x) => x.contactId !== c.contactId)?.contactId ?? null) : id));
  }, []);

  // Simulator: take calls the progressive dialer offers while the agent is free.
  const simulator = !config?.instance && !!config?.simulatorEnabled;
  useEffect(() => {
    if (!enabled || !simulator || onCall) return;
    let stopped = false;
    const poll = async () => {
      try {
        const { offer } = await api<{ offer: (SimOffer['context'] & { contactId: string }) | null }>('/softphone/sim-offer');
        if (stopped || !offer || contactsRef.current.some((c) => c.channel === 'VOICE')) return;
        const res = await report(
          'incoming',
          {
            contactId: offer.contactId,
            channel: 'VOICE',
            direction: 'OUTBOUND',
            customerEndpoint: offer.contact.phone,
            simulated: true,
            queueName: offer.campaignName,
            attributes: { [CAMPAIGN_ATTRIBUTE]: offer.campaignId, [ATTEMPT_ATTRIBUTE]: offer.attemptId },
          },
          'ringing',
        );
        screenPop(res, offer.contact.phone, 'OUTBOUND');
      } catch {
        // Next poll retries.
      }
    };
    const t = setInterval(() => void poll(), SIM_OFFER_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [enabled, simulator, onCall, report, screenPop]);

  // Presence for the supervisor dashboard and the simulated dialer.
  const voice = contacts.find((c) => c.channel === 'VOICE');
  const presenceState = !enabled
    ? null
    : config?.instance
      ? status === 'ready'
        ? agentState
        : null
      : config?.simulatorEnabled
        ? voice
          ? voice.phase === 'acw'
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

  const contact = contacts.find((c) => c.contactId === activeId) ?? contacts[0] ?? null;

  const value = useMemo<SoftphoneApi>(
    () => ({
      enabled,
      config,
      status: config?.instance ? status : config ? 'off' : status,
      error,
      agentState: config?.instance ? agentState : config?.simulatorEnabled ? 'Simulator' : null,
      contacts,
      contact,
      select: setActiveId,
      onCall,
      ccpContainer: setContainer,
      dial,
      simulateIncoming,
      simulateAnswer: () => simEvent('connected', 'connected'),
      simulateHangup: () => simEvent('ended', 'acw'),
      submitDisposition,
      linkCustomer,
      finishContact,
    }),
    [enabled, config, status, error, agentState, contacts, contact, onCall, dial, simulateIncoming, simEvent, submitDisposition, linkCustomer, finishContact],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
