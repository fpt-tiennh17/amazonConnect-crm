-- P3: outbound campaigns (self-built dialer), DNC list, omnichannel (SMS, Task).

-- ---------------------------------------------------------------------------
-- Omnichannel
-- ---------------------------------------------------------------------------
ALTER TABLE interactions DROP CONSTRAINT IF EXISTS interactions_channel_check;
ALTER TABLE interactions
  ADD CONSTRAINT interactions_channel_check CHECK (channel IN ('VOICE', 'CHAT', 'SMS', 'TASK', 'EMAIL')),
  -- SMS text or Task description written from the CRM.
  ADD COLUMN summary text;
CREATE INDEX interactions_tenant_email_idx ON interactions (tenant_id, lower(customer_endpoint)) WHERE channel = 'EMAIL';

ALTER TABLE connect_instances
  -- Contact flow that routes Tasks created from the CRM (StartTaskContact).
  ADD COLUMN task_flow_id text,
  -- AWS End User Messaging origination identity: phone number, sender ID or their ARN.
  ADD COLUMN sms_origination_identity text,
  ADD COLUMN sms_configuration_set text;

-- ---------------------------------------------------------------------------
-- Do-not-call list (per tenant). Applies to every campaign of the tenant.
-- ---------------------------------------------------------------------------
CREATE TABLE dnc_numbers (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  phone_e164  text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  reason      text,
  source      text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import', 'agent')),
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, phone_e164)
);

-- ---------------------------------------------------------------------------
-- Campaigns
-- ---------------------------------------------------------------------------
CREATE TABLE campaigns (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  name                     text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  purpose                  text NOT NULL CHECK (purpose IN ('advertising', 'service')),
  mode                     text NOT NULL CHECK (mode IN ('preview', 'progressive')),
  status                   text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'running', 'paused', 'completed')),
  description              text,
  script                   text,
  connect_instance_id      uuid REFERENCES connect_instances(id) ON DELETE SET NULL,
  queue_id                 text,
  contact_flow_id          text,
  source_phone             text CHECK (source_phone IS NULL OR source_phone ~ '^\+[1-9][0-9]{6,14}$'),
  window_start             text NOT NULL DEFAULT '08:00' CHECK (window_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  window_end               text NOT NULL DEFAULT '17:00' CHECK (window_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  call_days                integer[] NOT NULL DEFAULT '{1,2,3,4,5}',
  max_attempts             integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  retry_delay_minutes      integer NOT NULL DEFAULT 120 CHECK (retry_delay_minutes BETWEEN 5 AND 10080),
  retry_disposition_codes  text[] NOT NULL DEFAULT '{NO_ANSWER,FOLLOW_UP}',
  dial_ratio               numeric(3,1) NOT NULL DEFAULT 1.0 CHECK (dial_ratio BETWEEN 1.0 AND 3.0),
  last_error               text,
  created_by               uuid REFERENCES users(id),
  started_at               timestamptz,
  completed_at             timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (window_start < window_end)
);
CREATE INDEX campaigns_tenant_idx ON campaigns (tenant_id, created_at DESC);
CREATE INDEX campaigns_running_idx ON campaigns (status) WHERE status = 'running';

CREATE TABLE campaign_contacts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  campaign_id      uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  phone_e164       text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  name             text,
  customer_id      uuid REFERENCES customers(id) ON DELETE SET NULL,
  data             jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'reserved', 'dialing', 'done', 'exhausted', 'dnc', 'cancelled')),
  attempts         integer NOT NULL DEFAULT 0,
  reserved_by      uuid REFERENCES users(id),
  reserved_at      timestamptz,
  last_attempt_at  timestamptz,
  next_attempt_at  timestamptz,
  last_result      text,
  last_disposition text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX campaign_contacts_phone_uq ON campaign_contacts (campaign_id, phone_e164);
CREATE INDEX campaign_contacts_queue_idx ON campaign_contacts (campaign_id, status, next_attempt_at NULLS FIRST, created_at);

CREATE TABLE campaign_attempts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  campaign_id          uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  campaign_contact_id  uuid NOT NULL REFERENCES campaign_contacts(id) ON DELETE CASCADE,
  phone_e164           text NOT NULL,
  attempt_no           integer NOT NULL,
  contact_id           text,
  interaction_id       uuid REFERENCES interactions(id) ON DELETE SET NULL,
  agent_user_id        uuid REFERENCES users(id),
  -- Simulator: the agent the dialer offered this call to.
  offered_user_id      uuid REFERENCES users(id),
  result               text NOT NULL DEFAULT 'dialing'
                       CHECK (result IN ('dialing', 'offered', 'connected', 'no_answer', 'busy', 'failed', 'abandoned', 'unknown')),
  disposition_code     text,
  error                text,
  -- Advertising campaigns: used for the 24-hour rule across the tenant's campaigns.
  purpose              text NOT NULL,
  simulated            boolean NOT NULL DEFAULT false,
  started_at           timestamptz NOT NULL DEFAULT now(),
  connected_at         timestamptz,
  ended_at             timestamptz,
  -- Disposition has been applied to the campaign contact.
  settled_at           timestamptz
);
CREATE UNIQUE INDEX campaign_attempts_contact_uq ON campaign_attempts (tenant_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX campaign_attempts_campaign_idx ON campaign_attempts (campaign_id, started_at DESC);
CREATE INDEX campaign_attempts_inflight_idx ON campaign_attempts (result) WHERE result IN ('dialing', 'offered');
CREATE INDEX campaign_attempts_phone_idx ON campaign_attempts (tenant_id, phone_e164, started_at DESC);
CREATE INDEX campaign_attempts_interaction_idx ON campaign_attempts (interaction_id);

-- Agents need a "do not call" outcome; existing tenants get it once.
INSERT INTO dispositions (tenant_id, code, label, requires_note, sort_order)
SELECT t.id, 'DO_NOT_CALL', 'Yêu cầu không gọi lại', false, 80 FROM tenants t
WHERE EXISTS (SELECT 1 FROM dispositions d WHERE d.tenant_id = t.id)
ON CONFLICT (tenant_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dnc_numbers', 'campaigns', 'campaign_contacts', 'campaign_attempts']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
         WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant())', t);
  END LOOP;
END $$;
