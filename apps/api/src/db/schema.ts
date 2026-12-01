import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/**
 * Query-side mirror of migrations/*.sql.
 * The SQL files are the source of truth (they also hold RLS policies and triggers).
 */

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  status: text('status').notNull().default('active'),
  defaultCountry: text('default_country').notNull().default('VN'),
  timezone: text('timezone').notNull().default('Asia/Ho_Chi_Minh'),
  slaSettings: jsonb('sla_settings').$type<Record<string, unknown>>().notNull().default({}),
  notifyEmail: boolean('notify_email').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    keycloakSub: text('keycloak_sub').notNull(),
    email: text('email'),
    displayName: text('display_name'),
    roles: text('roles').array().notNull().default(sql`'{}'::text[]`),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_tenant_sub_uq').on(t.tenantId, t.keycloakSub)],
);

export const connectInstances = pgTable(
  'connect_instances',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    name: text('name').notNull(),
    region: text('region').notNull(),
    instanceArn: text('instance_arn').notNull(),
    ccpUrl: text('ccp_url').notNull(),
    ctrStreamArn: text('ctr_stream_arn'),
    agentEventStreamArn: text('agent_event_stream_arn'),
    recordingBucket: text('recording_bucket'),
    ssoLoginUrl: text('sso_login_url'),
    taskFlowId: text('task_flow_id'),
    smsOriginationIdentity: text('sms_origination_identity'),
    smsConfigurationSet: text('sms_configuration_set'),
    metricsCollectedAt: timestamp('metrics_collected_at', { withTimezone: true }),
    metricsError: text('metrics_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('connect_instances_tenant_arn_uq').on(t.tenantId, t.instanceArn)],
);

export const customers = pgTable('customers', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  kind: text('kind').notNull().default('individual'),
  fullName: text('full_name').notNull(),
  email: text('email'),
  segment: text('segment'),
  externalRef: text('external_ref'),
  notes: text('notes'),
  attributes: jsonb('attributes').$type<Record<string, unknown>>().notNull().default({}),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const customerPhones = pgTable('customer_phones', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id, { onDelete: 'cascade' }),
  phoneE164: text('phone_e164').notNull(),
  label: text('label'),
  isPrimary: boolean('is_primary').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dispositions = pgTable('dispositions', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  parentId: uuid('parent_id'),
  code: text('code').notNull(),
  label: text('label').notNull(),
  requiresNote: boolean('requires_note').notNull().default(false),
  active: boolean('active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const interactions = pgTable('interactions', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  connectInstanceId: uuid('connect_instance_id'),
  contactId: text('contact_id').notNull(),
  initialContactId: text('initial_contact_id'),
  previousContactId: text('previous_contact_id'),
  channel: text('channel').notNull().default('VOICE'),
  direction: text('direction').notNull(),
  customerId: uuid('customer_id'),
  customerEndpoint: text('customer_endpoint'),
  queueName: text('queue_name'),
  agentUserId: uuid('agent_user_id'),
  agentLogin: text('agent_login'),
  state: text('state').notNull().default('incoming'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  connectedAt: timestamp('connected_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  durationSec: integer('duration_sec'),
  dispositionId: uuid('disposition_id'),
  dispositionNote: text('disposition_note'),
  disposedAt: timestamp('disposed_at', { withTimezone: true }),
  disposedBy: uuid('disposed_by'),
  recordingLocation: text('recording_location'),
  ctrReceivedAt: timestamp('ctr_received_at', { withTimezone: true }),
  simulated: boolean('simulated').notNull().default(false),
  attributes: jsonb('attributes').$type<Record<string, string>>().notNull().default({}),
  summary: text('summary'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const caseSlaPolicies = pgTable('case_sla_policies', {
  tenantId: uuid('tenant_id').notNull(),
  priority: text('priority').notNull(),
  firstResponseMinutes: integer('first_response_minutes').notNull(),
  resolutionMinutes: integer('resolution_minutes').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.priority] })]);

export const caseCounters = pgTable('case_counters', {
  tenantId: uuid('tenant_id').primaryKey(),
  lastNumber: bigint('last_number', { mode: 'number' }).notNull(),
});

export const cases = pgTable('cases', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull(),
  number: bigint('number', { mode: 'number' }).notNull(),
  subject: text('subject').notNull(),
  description: text('description'),
  customerId: uuid('customer_id'),
  category: text('category'),
  priority: text('priority').notNull().default('normal'),
  status: text('status').notNull().default('new'),
  source: text('source').notNull().default('manual'),
  assigneeUserId: uuid('assignee_user_id'),
  createdBy: uuid('created_by'),
  firstResponseDueAt: timestamp('first_response_due_at', { withTimezone: true }),
  firstRespondedAt: timestamp('first_responded_at', { withTimezone: true }),
  resolutionDueAt: timestamp('resolution_due_at', { withTimezone: true }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  slaPausedAt: timestamp('sla_paused_at', { withTimezone: true }),
  slaPausedMinutes: integer('sla_paused_minutes').notNull().default(0),
  slaWarnedAt: timestamp('sla_warned_at', { withTimezone: true }),
  slaBreachNotifiedAt: timestamp('sla_breach_notified_at', { withTimezone: true }),
  firstResponseBreachNotifiedAt: timestamp('first_response_breach_notified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  body: text('body'),
  link: text('link'),
  readAt: timestamp('read_at', { withTimezone: true }),
  emailStatus: text('email_status').notNull().default('pending'),
  emailError: text('email_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Platform-wide health of background components (no RLS, no tenant data). */
export const systemComponents = pgTable('system_components', {
  component: text('component').primaryKey(),
  ok: boolean('ok').notNull(),
  detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const caseInteractions = pgTable('case_interactions', {
  tenantId: uuid('tenant_id').notNull(),
  caseId: uuid('case_id').notNull(),
  interactionId: uuid('interaction_id').notNull(),
  linkedBy: uuid('linked_by'),
  linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.caseId, t.interactionId] })]);

export const caseActivities = pgTable('case_activities', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull(),
  caseId: uuid('case_id').notNull(),
  kind: text('kind').notNull(),
  body: text('body'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  actorUserId: uuid('actor_user_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const agentPresence = pgTable('agent_presence', {
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  state: text('state').notNull(),
  stateSince: timestamp('state_since', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.userId] })]);

export const connectQueueMetrics = pgTable('connect_queue_metrics', {
  tenantId: uuid('tenant_id').notNull(),
  connectInstanceId: uuid('connect_instance_id').notNull(),
  queueId: text('queue_id').notNull(),
  queueName: text('queue_name').notNull(),
  agentsOnline: integer('agents_online').notNull(),
  agentsAvailable: integer('agents_available').notNull(),
  agentsOnContact: integer('agents_on_contact').notNull(),
  agentsAfterContactWork: integer('agents_after_contact_work').notNull(),
  contactsInQueue: integer('contacts_in_queue').notNull(),
  oldestContactAgeSec: integer('oldest_contact_age_sec'),
  collectedAt: timestamp('collected_at', { withTimezone: true }).notNull(),
}, (t) => [primaryKey({ columns: [t.connectInstanceId, t.queueId] })]);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    actorUserId: uuid('actor_user_id'),
    actorLabel: text('actor_label'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    statusCode: integer('status_code'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    // chain_seq, prev_hash, hash: filled by the audit_logs_chain trigger, read with raw SQL only.
  },
  (t) => [index('audit_logs_tenant_id_idx').on(t.tenantId, t.id)],
);
