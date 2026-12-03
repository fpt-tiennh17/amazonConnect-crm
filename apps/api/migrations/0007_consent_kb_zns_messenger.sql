-- P6: marketing consent, national DNC sync, knowledge base, Zalo ZNS, Facebook Messenger.

-- ---------------------------------------------------------------------------
-- Marketing consent (Decree 91/2020: advertising calls/messages need prior consent)
-- ---------------------------------------------------------------------------
-- Append-only history; the current state of a (phone, channel) is its latest row.
CREATE TABLE marketing_consents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  phone_e164      text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  channel         text NOT NULL CHECK (channel IN ('voice', 'sms', 'zalo')),
  status          text NOT NULL CHECK (status IN ('granted', 'withdrawn')),
  -- How it was obtained: signed form, recorded call, web form, SMS reply, list import, other.
  source          text NOT NULL CHECK (source IN ('form', 'call', 'web', 'sms', 'import', 'other')),
  note            text,
  customer_id     uuid REFERENCES customers(id) ON DELETE SET NULL,
  interaction_id  uuid REFERENCES interactions(id) ON DELETE SET NULL,
  recorded_by     uuid REFERENCES users(id),
  recorded_at     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX marketing_consents_lookup_idx ON marketing_consents (tenant_id, phone_e164, channel, recorded_at DESC);
CREATE INDEX marketing_consents_recent_idx ON marketing_consents (tenant_id, recorded_at DESC);

CREATE FUNCTION marketing_consents_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'marketing_consents is append-only';
END $$;
CREATE TRIGGER marketing_consents_no_update BEFORE UPDATE OR DELETE ON marketing_consents
  FOR EACH ROW EXECUTE FUNCTION marketing_consents_immutable();

-- true = granted, false = withdrawn, null = never recorded.
CREATE FUNCTION crm_consent(t uuid, phone text, ch text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT status = 'granted' FROM marketing_consents
   WHERE tenant_id = t AND phone_e164 = phone AND channel = ch
   ORDER BY recorded_at DESC LIMIT 1
$$;

ALTER TABLE tenants
  -- When on, advertising campaigns only call numbers with granted voice consent.
  ADD COLUMN require_marketing_consent boolean NOT NULL DEFAULT false;

ALTER TABLE campaign_contacts DROP CONSTRAINT IF EXISTS campaign_contacts_status_check;
ALTER TABLE campaign_contacts ADD CONSTRAINT campaign_contacts_status_check
  CHECK (status IN ('pending', 'reserved', 'dialing', 'done', 'exhausted', 'dnc', 'no_consent', 'cancelled'));

-- ---------------------------------------------------------------------------
-- National DNC list: full sync per import (rows of the last run are kept, the rest removed)
-- ---------------------------------------------------------------------------
ALTER TABLE dnc_numbers DROP CONSTRAINT IF EXISTS dnc_numbers_source_check;
ALTER TABLE dnc_numbers
  ADD CONSTRAINT dnc_numbers_source_check CHECK (source IN ('manual', 'import', 'agent', 'national')),
  ADD COLUMN sync_run_id uuid;
CREATE INDEX dnc_numbers_national_idx ON dnc_numbers (tenant_id, sync_run_id) WHERE source = 'national';

CREATE TABLE dnc_sync_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  file_name    text,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed', 'abandoned')),
  received     integer NOT NULL DEFAULT 0,
  invalid      integer NOT NULL DEFAULT 0,
  added        integer NOT NULL DEFAULT 0,
  removed      integer NOT NULL DEFAULT 0,
  total        integer,
  created_by   uuid REFERENCES users(id),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);
CREATE INDEX dnc_sync_runs_tenant_idx ON dnc_sync_runs (tenant_id, started_at DESC);

-- ---------------------------------------------------------------------------
-- Knowledge base
-- ---------------------------------------------------------------------------
CREATE TABLE kb_articles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  body          text NOT NULL,
  category      text,
  tags          text[] NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  -- Accent-free, lower-case copy of title/tags/body built by the API (Vietnamese search
  -- without the unaccent extension); indexed for full-text search.
  search_text   text NOT NULL DEFAULT '',
  search_tsv    tsvector GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED,
  views         integer NOT NULL DEFAULT 0,
  helpful       integer NOT NULL DEFAULT 0,
  not_helpful   integer NOT NULL DEFAULT 0,
  created_by    uuid REFERENCES users(id),
  updated_by    uuid REFERENCES users(id),
  published_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kb_articles_tenant_idx ON kb_articles (tenant_id, status, updated_at DESC);
CREATE INDEX kb_articles_search_idx ON kb_articles USING gin (search_tsv);

-- ---------------------------------------------------------------------------
-- Facebook Messenger (shares interactions/messages with Zalo)
-- ---------------------------------------------------------------------------
ALTER TABLE interactions DROP CONSTRAINT IF EXISTS interactions_channel_check;
ALTER TABLE interactions
  ADD CONSTRAINT interactions_channel_check CHECK (channel IN ('VOICE', 'CHAT', 'SMS', 'TASK', 'EMAIL', 'ZALO', 'MESSENGER'));

CREATE TABLE fb_pages (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  name                 text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  page_id              text NOT NULL,
  app_id               text,
  -- AES-256-GCM (CRM_DATA_KEY), like Zalo secrets.
  app_secret_enc       text,
  page_token_enc       text,
  -- Facebook calls GET <webhook>?hub.verify_token=... once when the webhook is set up.
  verify_token         text NOT NULL,
  webhook_token        text NOT NULL UNIQUE,
  simulated            boolean NOT NULL DEFAULT false,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'error', 'disabled')),
  last_error           text,
  last_event_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX fb_pages_tenant_page_uq ON fb_pages (tenant_id, page_id);

-- A Messenger user as seen by one page (page-scoped id, PSID).
CREATE TABLE fb_users (
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  fb_page_id        uuid NOT NULL REFERENCES fb_pages(id) ON DELETE CASCADE,
  psid              text NOT NULL,
  customer_id       uuid REFERENCES customers(id) ON DELETE SET NULL,
  display_name      text,
  last_inbound_at   timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fb_page_id, psid)
);
CREATE INDEX fb_users_customer_idx ON fb_users (tenant_id, customer_id);

CREATE INDEX interactions_open_messenger_idx ON interactions (tenant_id, customer_endpoint)
  WHERE channel = 'MESSENGER' AND state IN ('incoming', 'connected');

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['marketing_consents', 'dnc_sync_runs', 'kb_articles', 'fb_pages', 'fb_users']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
         WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant())', t);
  END LOOP;
END $$;
