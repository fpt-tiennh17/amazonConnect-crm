-- P0 foundation: tenants, users, connect instances, append-only audit log.
-- Every tenant-owned table is protected by Row-Level Security keyed on the
-- transaction-local setting app.tenant_id (set by TenantDb). The app role owns
-- these tables, so FORCE ROW LEVEL SECURITY is required for policies to apply.

CREATE TABLE tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  keycloak_sub  text NOT NULL,
  email         text,
  display_name  text,
  roles         text[] NOT NULL DEFAULT '{}',
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_tenant_sub_uq ON users (tenant_id, keycloak_sub);

CREATE TABLE connect_instances (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenants(id),
  name                    text NOT NULL,
  region                  text NOT NULL,
  instance_arn            text NOT NULL,
  ccp_url                 text NOT NULL,
  ctr_stream_arn          text,
  agent_event_stream_arn  text,
  recording_bucket        text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX connect_instances_tenant_arn_uq ON connect_instances (tenant_id, instance_arn);

CREATE TABLE audit_logs (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid REFERENCES tenants(id),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_user_id  uuid,
  actor_label    text,
  action         text NOT NULL,
  target_type    text,
  target_id      text,
  status_code    integer,
  ip             text,
  user_agent     text,
  request_id     text,
  metadata       jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_logs_tenant_id_idx ON audit_logs (tenant_id, id);

-- Audit log is append-only: block UPDATE, DELETE and TRUNCATE for everyone,
-- including the table owner.
CREATE FUNCTION audit_logs_block_change() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$fn$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_block_change();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_block_change();

-- Row-Level Security helpers.
CREATE FUNCTION crm_current_tenant() RETURNS uuid LANGUAGE sql STABLE AS $fn$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$fn$;
CREATE FUNCTION crm_bypass_rls() RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT coalesce(current_setting('app.bypass_rls', true), '') = 'on'
$fn$;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON users
  USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
  WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant());

ALTER TABLE connect_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect_instances FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON connect_instances
  USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
  WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant());

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_logs
  USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
  WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant());
