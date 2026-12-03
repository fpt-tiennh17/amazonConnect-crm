/**
 * Realm roles defined in Keycloak (deploy/keycloak/realm-crm.json).
 * Keep this list in sync with the realm file.
 */
export const Role = {
  PlatformAdmin: 'platform_admin',
  TenantAdmin: 'tenant_admin',
  Supervisor: 'supervisor',
  Agent: 'agent',
  QualityAnalyst: 'qa',
} as const;

export type Role = (typeof Role)[keyof typeof Role];

export const ALL_ROLES: readonly Role[] = Object.values(Role);

/** Fine-grained permissions checked by the API and used to shape the UI. */
export const Permission = {
  TenantRead: 'tenant:read',
  TenantManage: 'tenant:manage',
  ConnectInstanceRead: 'connect-instance:read',
  ConnectInstanceManage: 'connect-instance:manage',
  AuditRead: 'audit:read',
  UserRead: 'user:read',
  SoftphoneUse: 'softphone:use',
  CustomerRead: 'customer:read',
  CustomerManage: 'customer:manage',
  InteractionRead: 'interaction:read',
  InteractionWrite: 'interaction:write',
  DispositionManage: 'disposition:manage',
  CaseRead: 'case:read',
  CaseManage: 'case:manage',
  /** Reassign any case, reopen closed cases, edit SLA policies. */
  CaseSupervise: 'case:supervise',
  RecordingListen: 'recording:listen',
  DashboardView: 'dashboard:view',
  /** Create and run outbound campaigns, manage the DNC list. */
  CampaignManage: 'campaign:manage',
  /** Take preview-campaign calls. */
  CampaignWork: 'campaign:work',
  /** Send SMS and create Amazon Connect Tasks from the CRM. */
  ChannelSend: 'channel:send',
  /** Create users of the tenant, change their roles, disable them, reset passwords. */
  UserManage: 'user:manage',
  /** System health: worker components, backups, database. */
  SystemView: 'system:view',
  /** Reports and analytics (interactions, agents, campaigns, SLA). */
  ReportView: 'report:view',
  /** Evaluate interactions and manage QA scorecards. */
  QaEvaluate: 'qa:evaluate',
  /** See and respond to one's own QA evaluations. */
  QaSelf: 'qa:self',
  /** Configure messaging channels (Zalo OA). */
  ChannelManage: 'channel:manage',
  /** Read published knowledge-base articles. */
  KbRead: 'kb:read',
  /** Write, publish and archive knowledge-base articles. */
  KbManage: 'kb:manage',
} as const;

export type Permission = (typeof Permission)[keyof typeof Permission];

const P = Permission;

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  platform_admin: Object.values(P),
  tenant_admin: [
    P.TenantRead,
    P.ConnectInstanceRead,
    P.ConnectInstanceManage,
    P.AuditRead,
    P.UserRead,
    P.CustomerRead,
    P.CustomerManage,
    P.InteractionRead,
    P.DispositionManage,
    P.CaseRead,
    P.CaseManage,
    P.CaseSupervise,
    P.RecordingListen,
    P.DashboardView,
    P.CampaignManage,
    P.ChannelSend,
    P.UserManage,
    P.SystemView,
    P.ReportView,
    P.QaEvaluate,
    P.ChannelManage,
    P.KbRead,
    P.KbManage,
  ],
  supervisor: [
    P.TenantRead,
    P.ConnectInstanceRead,
    P.UserRead,
    P.SoftphoneUse,
    P.CustomerRead,
    P.CustomerManage,
    P.InteractionRead,
    P.InteractionWrite,
    P.CaseRead,
    P.CaseManage,
    P.CaseSupervise,
    P.RecordingListen,
    P.DashboardView,
    P.CampaignManage,
    P.CampaignWork,
    P.ChannelSend,
    P.ReportView,
    P.QaEvaluate,
    P.KbRead,
    P.KbManage,
  ],
  agent: [
    P.TenantRead,
    P.SoftphoneUse,
    P.CustomerRead,
    P.CustomerManage,
    P.InteractionRead,
    P.InteractionWrite,
    P.CaseRead,
    P.CaseManage,
    P.CampaignWork,
    P.ChannelSend,
    P.QaSelf,
    P.KbRead,
  ],
  qa: [
    P.TenantRead,
    P.UserRead,
    P.CustomerRead,
    P.InteractionRead,
    P.CaseRead,
    P.RecordingListen,
    P.ReportView,
    P.QaEvaluate,
    P.KbRead,
    P.KbManage,
  ],
};

/** Keep only roles this product knows about (Keycloak adds default-roles-*, offline_access, ...). */
export function knownRoles(roles: readonly string[] | undefined): Role[] {
  if (!roles) return [];
  return roles.filter((r): r is Role => (ALL_ROLES as readonly string[]).includes(r));
}

export function permissionsFor(roles: readonly Role[]): Permission[] {
  const set = new Set<Permission>();
  for (const role of roles) for (const p of ROLE_PERMISSIONS[role]) set.add(p);
  return [...set];
}

export function hasPermission(roles: readonly Role[], permission: Permission): boolean {
  return roles.some((r) => ROLE_PERMISSIONS[r].includes(permission));
}
