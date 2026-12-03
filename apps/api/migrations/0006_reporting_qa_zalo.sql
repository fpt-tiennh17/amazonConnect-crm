-- P5: reporting, quality assurance (QA) with Contact Lens, Zalo Official Account.

-- ---------------------------------------------------------------------------
-- Reporting: indexes for date-range aggregates
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS cases_tenant_created_idx ON cases (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS cases_tenant_resolved_idx ON cases (tenant_id, resolved_at) WHERE resolved_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS interactions_tenant_customer_inbound_idx
  ON interactions (tenant_id, customer_id, started_at) WHERE direction = 'INBOUND' AND customer_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Quality assurance
-- ---------------------------------------------------------------------------
-- A scorecard: sections of weighted criteria (yes/no or 1-5 scale; yes/no ones may be
-- "critical": failing one sets the score to 0).
CREATE TABLE qa_forms (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description  text,
  sections     jsonb NOT NULL,
  active       boolean NOT NULL DEFAULT true,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX qa_forms_tenant_idx ON qa_forms (tenant_id, active, name);

CREATE TABLE qa_evaluations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  interaction_id   uuid NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
  agent_user_id    uuid REFERENCES users(id),
  evaluator_id     uuid NOT NULL REFERENCES users(id),
  form_id          uuid REFERENCES qa_forms(id) ON DELETE SET NULL,
  -- The form as it was when evaluated, so later edits do not change past scores.
  form_snapshot    jsonb NOT NULL,
  answers          jsonb NOT NULL DEFAULT '{}'::jsonb,
  score            numeric(5,2),
  critical_failed  boolean NOT NULL DEFAULT false,
  comment          text,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'acknowledged', 'disputed')),
  agent_comment    text,
  submitted_at     timestamptz,
  responded_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX qa_evaluations_tenant_idx ON qa_evaluations (tenant_id, updated_at DESC);
CREATE INDEX qa_evaluations_agent_idx ON qa_evaluations (tenant_id, agent_user_id, submitted_at DESC);
CREATE INDEX qa_evaluations_interaction_idx ON qa_evaluations (tenant_id, interaction_id);

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (
  'case_assigned', 'case_sla_at_risk', 'case_sla_breached', 'case_first_response_breached',
  'campaign_paused', 'qa_submitted', 'qa_disputed', 'system'));

-- Contact Lens post-call analysis read from the recording bucket, cached.
CREATE TABLE interaction_analyses (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  interaction_id  uuid PRIMARY KEY REFERENCES interactions(id) ON DELETE CASCADE,
  source_key      text,
  -- found | not_found | error
  status          text NOT NULL CHECK (status IN ('found', 'not_found', 'error')),
  data            jsonb,
  error           text,
  fetched_at      timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Zalo Official Account
-- ---------------------------------------------------------------------------
ALTER TABLE interactions DROP CONSTRAINT IF EXISTS interactions_channel_check;
ALTER TABLE interactions
  ADD CONSTRAINT interactions_channel_check CHECK (channel IN ('VOICE', 'CHAT', 'SMS', 'TASK', 'EMAIL', 'ZALO'));

-- Secrets and tokens are encrypted by the application (AES-256-GCM, CRM_DATA_KEY).
CREATE TABLE zalo_accounts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  oa_id              text NOT NULL,
  app_id             text NOT NULL,
  app_secret_enc     text,
  oa_secret_key_enc  text,
  access_token_enc   text,
  refresh_token_enc  text,
  token_expires_at   timestamptz,
  -- OAuth v4 with PKCE ("Kết nối Zalo OA"): pending state and its code verifier.
  oauth_state        text UNIQUE,
  oauth_verifier_enc text,
  oauth_started_at   timestamptz,
  -- Random path segment of the webhook URL; the account is found from it, then the
  -- request signature is checked with the OA secret key.
  webhook_token      text NOT NULL UNIQUE,
  simulated          boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'error', 'disabled')),
  last_error         text,
  last_event_at      timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX zalo_accounts_tenant_oa_uq ON zalo_accounts (tenant_id, oa_id);

-- A Zalo user as seen by one OA (user ids are per app/OA).
CREATE TABLE zalo_users (
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  zalo_account_id   uuid NOT NULL REFERENCES zalo_accounts(id) ON DELETE CASCADE,
  zalo_user_id      text NOT NULL,
  customer_id       uuid REFERENCES customers(id) ON DELETE SET NULL,
  display_name      text,
  followed          boolean,
  last_inbound_at   timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (zalo_account_id, zalo_user_id)
);
CREATE INDEX zalo_users_customer_idx ON zalo_users (tenant_id, customer_id);

-- Messages of a conversation (an interaction with channel ZALO).
CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  interaction_id  uuid NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
  direction       text NOT NULL CHECK (direction IN ('in', 'out')),
  body            text,
  attachments     jsonb NOT NULL DEFAULT '[]'::jsonb,
  external_id     text,
  status          text NOT NULL CHECK (status IN ('received', 'sent', 'failed', 'simulated')),
  error           text,
  sender_user_id  uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX messages_interaction_idx ON messages (tenant_id, interaction_id, created_at);
CREATE UNIQUE INDEX messages_external_uq ON messages (tenant_id, external_id) WHERE external_id IS NOT NULL;

-- Conversation lookup: the open ZALO interaction of a user.
CREATE INDEX interactions_open_zalo_idx ON interactions (tenant_id, customer_endpoint)
  WHERE channel = 'ZALO' AND state IN ('incoming', 'connected');

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['qa_forms', 'qa_evaluations', 'interaction_analyses', 'zalo_accounts', 'zalo_users', 'messages']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (crm_bypass_rls() OR tenant_id = crm_current_tenant())
         WITH CHECK (crm_bypass_rls() OR tenant_id = crm_current_tenant())', t);
  END LOOP;
END $$;

-- Default scorecard for every existing tenant (new tenants get it from the API).
INSERT INTO qa_forms (tenant_id, name, description, sections)
SELECT t.id, 'Phiếu chấm điểm cuộc gọi chuẩn', 'Mẫu mặc định, có thể sửa hoặc tạo phiếu mới',
'[
  {"id":"s1","title":"Mở đầu","criteria":[
    {"id":"c1","label":"Chào khách, xưng tên và đơn vị","kind":"yes_no","weight":5,"critical":false},
    {"id":"c2","label":"Xác thực khách hàng đúng quy trình","kind":"yes_no","weight":10,"critical":true}]},
  {"id":"s2","title":"Xử lý yêu cầu","criteria":[
    {"id":"c3","label":"Nắm đúng nhu cầu của khách","kind":"scale","weight":20,"critical":false},
    {"id":"c4","label":"Thông tin chính xác, đầy đủ","kind":"scale","weight":25,"critical":false},
    {"id":"c5","label":"Không cung cấp thông tin bảo mật sai quy định","kind":"yes_no","weight":10,"critical":true}]},
  {"id":"s3","title":"Thái độ và kết thúc","criteria":[
    {"id":"c6","label":"Thái độ lịch sự, kiên nhẫn","kind":"scale","weight":15,"critical":false},
    {"id":"c7","label":"Tóm tắt và hỏi khách còn cần hỗ trợ gì","kind":"yes_no","weight":10,"critical":false},
    {"id":"c8","label":"Ghi nhận kết quả cuộc gọi đúng","kind":"yes_no","weight":5,"critical":false}]}
]'::jsonb
FROM tenants t;
