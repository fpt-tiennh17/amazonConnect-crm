-- P2: case management (with SLA), recording access, real-time dashboard.

-- "Today" on the dashboard and SLA displays use the tenant's local time.
ALTER TABLE tenants ADD COLUMN timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh';

-- ---------------------------------------------------------------------------
-- Case management
-- ---------------------------------------------------------------------------

-- Per-tenant SLA targets by priority, in calendar minutes.
CREATE TABLE case_sla_policies (
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  priority                 text NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  first_response_minutes   integer NOT NULL CHECK (first_response_minutes > 0),
  resolution_minutes       integer NOT NULL CHECK (resolution_minutes > 0),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, priority)
);

-- Human-friendly case numbers (CASE-000123), sequential per tenant.
CREATE TABLE case_counters (
  tenant_id    uuid PRIMARY KEY REFERENCES tenants(id),
  last_number  bigint NOT NULL
);

CREATE TABLE cases (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenants(id),
  number                  bigint NOT NULL,
  subject                 text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  description             text,
  customer_id             uuid REFERENCES customers(id) ON DELETE SET NULL,
  category                text,
  priority                text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status                  text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'open', 'pending', 'resolved', 'closed')),
  source                  text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'phone', 'chat', 'email')),
  assignee_user_id        uuid REFERENCES users(id),
  created_by              uuid REFERENCES users(id),
  first_response_due_at   timestamptz,
  first_responded_at      timestamptz,
  resolution_due_at       timestamptz,
  resolved_at             timestamptz,
  closed_at               timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX cases_tenant_number_uq ON cases (tenant_id, number);
CREATE INDEX cases_tenant_status_due_idx ON cases (tenant_id, status, resolution_due_at);
CREATE INDEX cases_tenant_assignee_idx ON cases (tenant_id, assignee_user_id, status);
CREATE INDEX cases_tenant_customer_idx ON cases (tenant_id, customer_id, created_at DESC);
CREATE INDEX cases_tenant_updated_idx ON cases (tenant_id, updated_at DESC, id DESC);

-- Calls (and later chats/emails) that belong to a case.
CREATE TABLE case_interactions (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  case_id         uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  interaction_id  uuid NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
  linked_by       uuid REFERENCES users(id),
  linked_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, interaction_id)
);
CREATE INDEX case_interactions_interaction_idx ON case_interactions (tenant_id, interaction_id);

-- Timeline: internal comments and every change of status, priority or assignee.
CREATE TABLE case_activities (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  case_id        uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('created', 'comment', 'status', 'priority', 'assignee', 'link_interaction', 'update')),
  body           text,
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id  uuid REFERENCES users(id),
  -- clock_timestamp(): several entries written in one transaction keep their order.
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX case_activities_case_idx ON case_activities (tenant_id, case_id, created_at);

-- The timeline is a record of what happened: no edits, no deletes (except with the case).
CREATE FUNCTION case_activities_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'case_activities is append-only';
END $$;
CREATE TRIGGER case_activities_no_update BEFORE UPDATE ON case_activities
  FOR EACH ROW EXECUTE FUNCTION case_activities_immutable();

-- ---------------------------------------------------------------------------
-- Real-time dashboard
-- ---------------------------------------------------------------------------

-- Agent state as reported by each agent's embedded CCP (heartbeat).
CREATE TABLE agent_presence (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state        text NOT NULL CHECK (length(state) BETWEEN 1 AND 64),
  state_since  timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

-- Latest queue snapshot from Amazon Connect GetCurrentMetricData (written by the worker).
CREATE TABLE connect_queue_metrics (
  tenant_id                  uuid NOT NULL REFERENCES tenants(id),
  connect_instance_id        uuid NOT NULL REFERENCES connect_instances(id) ON DELETE CASCADE,
  queue_id                   text NOT NULL,
  queue_name                 text NOT NULL,
  agents_online              integer NOT NULL DEFAULT 0,
  agents_available           integer NOT NULL DEFAULT 0,
  agents_on_contact          integer NOT NULL DEFAULT 0,
  agents_after_contact_work  integer NOT NULL DEFAULT 0,
  contacts_in_queue          integer NOT NULL DEFAULT 0,
  oldest_contact_age_sec     integer,
  collected_at               timestamptz NOT NULL,
  PRIMARY KEY (connect_instance_id, queue_id)
);
CREATE INDEX connect_queue_metrics_tenant_idx ON connect_queue_metrics (tenant_id);

ALTER TABLE connect_instances
  ADD COLUMN metrics_collected_at timestamptz,
  ADD COLUMN metrics_error text;

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['case_sla_policies', 'case_counters', 'cases', 'case_interactions',
                           'case_activities', 'agent_presence', 'connect_queue_metrics']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
         WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant())', t);
  END LOOP;
END $$;
