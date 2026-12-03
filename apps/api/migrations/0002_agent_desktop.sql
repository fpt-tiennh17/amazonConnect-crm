-- P1 Agent Desktop: customers (Customer 360), dispositions, interactions (call history).

ALTER TABLE tenants
  ADD COLUMN default_country text NOT NULL DEFAULT 'VN' CHECK (default_country ~ '^[A-Z]{2}$');

-- IdP-initiated SAML URL used by the CCP for single sign-on (optional).
ALTER TABLE connect_instances ADD COLUMN sso_login_url text;

CREATE TABLE customers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  kind          text NOT NULL DEFAULT 'individual' CHECK (kind IN ('individual', 'business')),
  full_name     text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 200),
  email         text,
  segment       text,
  -- Core banking CIF, loyalty id, ERP customer code...
  external_ref  text,
  notes         text,
  attributes    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customers_tenant_name_idx ON customers (tenant_id, lower(full_name));
CREATE INDEX customers_tenant_email_idx ON customers (tenant_id, lower(email));
CREATE UNIQUE INDEX customers_tenant_extref_uq ON customers (tenant_id, external_ref) WHERE external_ref IS NOT NULL;

CREATE TABLE customer_phones (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  customer_id  uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  phone_e164   text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  label        text,
  is_primary   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customer_phones_customer_phone_uq ON customer_phones (customer_id, phone_e164);
CREATE INDEX customer_phones_lookup_idx ON customer_phones (tenant_id, phone_e164);

CREATE TABLE dispositions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  parent_id      uuid REFERENCES dispositions(id),
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9_]{2,40}$'),
  label          text NOT NULL,
  requires_note  boolean NOT NULL DEFAULT false,
  active         boolean NOT NULL DEFAULT true,
  sort_order     integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX dispositions_tenant_code_uq ON dispositions (tenant_id, code);

CREATE TABLE interactions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  connect_instance_id  uuid REFERENCES connect_instances(id) ON DELETE SET NULL,
  contact_id           text NOT NULL,
  initial_contact_id   text,
  previous_contact_id  text,
  channel              text NOT NULL DEFAULT 'VOICE' CHECK (channel IN ('VOICE', 'CHAT', 'TASK', 'EMAIL')),
  direction            text NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND', 'TRANSFER', 'CALLBACK', 'API', 'OTHER')),
  customer_id          uuid REFERENCES customers(id) ON DELETE SET NULL,
  customer_endpoint    text,
  queue_name           text,
  agent_user_id        uuid REFERENCES users(id),
  agent_login          text,
  state                text NOT NULL DEFAULT 'incoming' CHECK (state IN ('incoming', 'connected', 'ended', 'missed')),
  started_at           timestamptz NOT NULL DEFAULT now(),
  connected_at         timestamptz,
  ended_at             timestamptz,
  duration_sec         integer,
  disposition_id       uuid REFERENCES dispositions(id),
  disposition_note     text,
  disposed_at          timestamptz,
  disposed_by          uuid REFERENCES users(id),
  recording_location   text,
  ctr_received_at      timestamptz,
  simulated            boolean NOT NULL DEFAULT false,
  attributes           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX interactions_tenant_contact_uq ON interactions (tenant_id, contact_id);
CREATE INDEX interactions_tenant_started_idx ON interactions (tenant_id, started_at DESC, id DESC);
CREATE INDEX interactions_tenant_customer_idx ON interactions (tenant_id, customer_id, started_at DESC);
CREATE INDEX interactions_tenant_agent_idx ON interactions (tenant_id, agent_user_id, started_at DESC);
CREATE INDEX interactions_tenant_endpoint_idx ON interactions (tenant_id, customer_endpoint);

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers
  USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
  WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant());

ALTER TABLE customer_phones ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_phones FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customer_phones
  USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
  WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant());

ALTER TABLE dispositions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispositions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dispositions
  USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
  WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant());

ALTER TABLE interactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE interactions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON interactions
  USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
  WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant());
