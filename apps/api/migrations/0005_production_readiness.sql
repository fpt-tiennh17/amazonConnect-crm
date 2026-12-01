-- P4: production readiness.
--   * Tamper-evident audit log (per-tenant hash chain).
--   * SLA on business hours, paused while a case waits for the customer.
--   * In-app (and e-mail) notifications.
--   * Health of background components (worker, backups).

-- ---------------------------------------------------------------------------
-- Audit hash chain
-- ---------------------------------------------------------------------------
-- Every audit row stores the hash of the previous row of the same tenant and its own
-- hash over its content. Editing, deleting or reordering a row breaks the chain from
-- that point on, which GET /audit-logs/verify reports. The trigger computes the hash,
-- so every writer (API, worker) is covered.

ALTER TABLE audit_logs
  ADD COLUMN chain_seq  bigint,
  ADD COLUMN prev_hash  text,
  ADD COLUMN hash       text;

-- Head of each chain (tenant id, or the zero uuid for platform events). Holds only
-- hashes, no tenant data; the row lock serialises appends per tenant.
CREATE TABLE audit_chain_heads (
  chain_key  uuid PRIMARY KEY,
  seq        bigint NOT NULL,
  hash       text NOT NULL
);

CREATE FUNCTION crm_audit_hash(prev text, r audit_logs) RETURNS text
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT encode(sha256(convert_to(concat_ws('|',
    quote_nullable(prev),
    quote_nullable(r.chain_seq),
    quote_nullable(r.tenant_id),
    quote_nullable(to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')),
    quote_nullable(r.actor_user_id),
    quote_nullable(r.actor_label),
    quote_nullable(r.action),
    quote_nullable(r.target_type),
    quote_nullable(r.target_id),
    quote_nullable(r.status_code),
    quote_nullable(r.ip),
    quote_nullable(r.user_agent),
    quote_nullable(r.request_id),
    quote_nullable(r.metadata::text)
  ), 'UTF8')), 'hex')
$fn$;

CREATE FUNCTION audit_logs_chain() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  k uuid := coalesce(NEW.tenant_id, '00000000-0000-0000-0000-000000000000');
  h audit_chain_heads%ROWTYPE;
BEGIN
  INSERT INTO audit_chain_heads (chain_key, seq, hash) VALUES (k, 0, '') ON CONFLICT DO NOTHING;
  SELECT * INTO h FROM audit_chain_heads WHERE chain_key = k FOR UPDATE;
  NEW.chain_seq := h.seq + 1;
  NEW.prev_hash := nullif(h.hash, '');
  NEW.hash := crm_audit_hash(NEW.prev_hash, NEW);
  UPDATE audit_chain_heads SET seq = NEW.chain_seq, hash = NEW.hash WHERE chain_key = k;
  RETURN NEW;
END;
$fn$;

-- Chain the rows written before this migration, oldest first.
ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update;
DO $$
DECLARE
  r audit_logs%ROWTYPE;
  k uuid;
  s bigint;
  p text;
  hx text;
BEGIN
  FOR r IN SELECT * FROM audit_logs ORDER BY id LOOP
    k := coalesce(r.tenant_id, '00000000-0000-0000-0000-000000000000');
    SELECT seq, nullif(hash, '') INTO s, p FROM audit_chain_heads WHERE chain_key = k;
    IF NOT FOUND THEN
      s := 0;
      p := NULL;
      INSERT INTO audit_chain_heads (chain_key, seq, hash) VALUES (k, 0, '');
    END IF;
    r.chain_seq := s + 1;
    r.prev_hash := p;
    hx := crm_audit_hash(p, r);
    UPDATE audit_logs SET chain_seq = r.chain_seq, prev_hash = p, hash = hx WHERE id = r.id;
    UPDATE audit_chain_heads SET seq = r.chain_seq, hash = hx WHERE chain_key = k;
  END LOOP;
END $$;
ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update;

ALTER TABLE audit_logs ALTER COLUMN chain_seq SET NOT NULL, ALTER COLUMN hash SET NOT NULL;
CREATE UNIQUE INDEX audit_logs_chain_uq ON audit_logs (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'), chain_seq);

CREATE TRIGGER audit_logs_chain BEFORE INSERT ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_chain();

-- ---------------------------------------------------------------------------
-- Tenant settings: SLA calendar and notification e-mail
-- ---------------------------------------------------------------------------
-- sla_settings: { mode: 'calendar' | 'business', pauseWhenPending: bool,
--                 hours: { week: { "1": [{start,end}], ... "7": [] }, holidays: ["YYYY-MM-DD"] } }
ALTER TABLE tenants
  ADD COLUMN sla_settings  jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN notify_email  boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- Case SLA pause and notification bookkeeping
-- ---------------------------------------------------------------------------
ALTER TABLE cases
  -- Set while the case is "pending" (waiting on the customer) and the tenant pauses SLA.
  ADD COLUMN sla_paused_at                 timestamptz,
  -- Paused time already accumulated, in the SLA's own minutes (business or calendar).
  ADD COLUMN sla_paused_minutes            integer NOT NULL DEFAULT 0,
  -- Set by the worker once the matching notification went out; reset when the due time moves.
  ADD COLUMN sla_warned_at                 timestamptz,
  ADD COLUMN sla_breach_notified_at        timestamptz,
  ADD COLUMN first_response_breach_notified_at timestamptz;

CREATE INDEX cases_sla_watch_idx ON cases (resolution_due_at)
  WHERE status IN ('new', 'open', 'pending') AND sla_paused_at IS NULL;

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------
CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('case_assigned', 'case_sla_at_risk', 'case_sla_breached',
                                              'case_first_response_breached', 'campaign_paused', 'system')),
  title         text NOT NULL,
  body          text,
  link          text,
  read_at       timestamptz,
  -- pending -> sent | failed | skipped (no SMTP, no address, or tenant turned e-mail off)
  email_status  text NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending', 'sent', 'failed', 'skipped')),
  email_error   text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (tenant_id, user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (tenant_id, user_id) WHERE read_at IS NULL;
CREATE INDEX notifications_email_idx ON notifications (created_at) WHERE email_status = 'pending';

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notifications
  USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
  WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant());

-- ---------------------------------------------------------------------------
-- Background component health (platform-wide, no tenant data)
-- ---------------------------------------------------------------------------
CREATE TABLE system_components (
  component   text PRIMARY KEY CHECK (length(component) BETWEEN 1 AND 64),
  ok          boolean NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
