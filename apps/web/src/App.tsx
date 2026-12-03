import {
  ApartmentOutlined,
  BookOutlined,
  AuditOutlined,
  BarChartOutlined,
  CommentOutlined,
  MessageOutlined,
  StarOutlined,
  CloudServerOutlined,
  MonitorOutlined,
  UsergroupAddOutlined,
  DashboardOutlined,
  HistoryOutlined,
  ProfileOutlined,
  HomeOutlined,
  LogoutOutlined,
  NotificationOutlined,
  PhoneOutlined,
  TagsOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Permission, type MeResponse } from '@crm/shared';
import { Alert, Avatar, Dropdown, Layout, Menu, Select, Space, Spin, Typography } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, setActiveTenant } from './api';
import { logout } from './auth';
import { NotificationBell } from './components/NotificationBell';
import { MeContext } from './me';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { CampaignDetailPage } from './pages/CampaignDetailPage';
import { MessagingChannelsPage } from './pages/MessengerChannelsPage';
import { CampaignFormPage } from './pages/CampaignFormPage';
import { CampaignsPage } from './pages/CampaignsPage';
import { CampaignWorkPage } from './pages/CampaignWorkPage';
import { CaseDetailPage } from './pages/CaseDetailPage';
import { CaseFormPage } from './pages/CaseFormPage';
import { CasesPage } from './pages/CasesPage';
import { ConnectInstancesPage } from './pages/ConnectInstancesPage';
import { Customer360Page } from './pages/Customer360Page';
import { CustomerFormPage } from './pages/CustomerFormPage';
import { CustomersPage } from './pages/CustomersPage';
import { DashboardPage } from './pages/DashboardPage';
import { DispositionsPage } from './pages/DispositionsPage';
import { CompliancePage } from './pages/CompliancePage';
import { HomePage } from './pages/HomePage';
import { InteractionsPage } from './pages/InteractionsPage';
import { MyQaPage, QaPage } from './pages/QaPage';
import { QaEvaluationPage } from './pages/QaEvaluationPage';
import { ReportsPage } from './pages/ReportsPage';
import { SlaPoliciesPage } from './pages/SlaPoliciesPage';
import { SystemPage } from './pages/SystemPage';
import { TenantsPage } from './pages/TenantsPage';
import { UsersPage } from './pages/UsersPage';
import { InboxPage } from './pages/InboxPage';
import { KbPage } from './pages/KbPage';
import { SoftphoneProvider } from './softphone/SoftphoneContext';
import { SoftphoneDock } from './softphone/SoftphoneDock';

const { Header, Sider, Content } = Layout;

export function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<MeResponse>('/me')
      .then(setMe)
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) {
    return (
      <div style={{ padding: 48 }}>
        <Alert
          type="error"
          showIcon
          message="Không tải được thông tin tài khoản"
          description={error}
          action={<a onClick={() => void logout()}>Đăng xuất</a>}
        />
      </div>
    );
  }
  if (!me) return <Spin fullscreen tip="Đang tải..." />;

  const softphone = me.permissions.includes(Permission.SoftphoneUse);
  return (
    <MeContext.Provider value={me}>
      <SoftphoneProvider enabled={softphone}>
        <Shell me={me} softphone={softphone} />
      </SoftphoneProvider>
    </MeContext.Provider>
  );
}

function Shell({ me, softphone }: { me: MeResponse; softphone: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const can = (p: Permission) => me.permissions.includes(p);

  const items = [
    { key: '/', icon: <HomeOutlined />, label: 'Tổng quan' },
    can(Permission.DashboardView) && { key: '/dashboard', icon: <DashboardOutlined />, label: 'Dashboard' },
    can(Permission.CaseRead) && { key: '/cases', icon: <ProfileOutlined />, label: 'Case' },
    can(Permission.CustomerRead) && { key: '/customers', icon: <TeamOutlined />, label: 'Khách hàng' },
    can(Permission.ChannelSend) && { key: '/inbox/zalo', icon: <MessageOutlined />, label: 'Zalo' },
    can(Permission.ChannelSend) && { key: '/inbox/messenger', icon: <MessageOutlined />, label: 'Messenger' },
    can(Permission.KbRead) && { key: '/kb', icon: <BookOutlined />, label: 'Tri thức' },
    can(Permission.InteractionRead) && { key: '/interactions', icon: <HistoryOutlined />, label: 'Lịch sử tương tác' },
    can(Permission.CampaignWork) && { key: '/campaigns/work', icon: <PhoneOutlined />, label: 'Gọi chiến dịch' },
    can(Permission.CampaignManage) && { key: '/campaigns', icon: <NotificationOutlined />, label: 'Chiến dịch' },
    can(Permission.ReportView) && { key: '/reports', icon: <BarChartOutlined />, label: 'Báo cáo' },
    can(Permission.QaEvaluate) && { key: '/qa', icon: <StarOutlined />, label: 'Chất lượng (QA)' },
    can(Permission.QaSelf) &&
      !can(Permission.QaEvaluate) && { key: '/qa/mine', icon: <StarOutlined />, label: 'Đánh giá của tôi' },
    can(Permission.DispositionManage) && { key: '/admin/dispositions', icon: <TagsOutlined />, label: 'Kết quả cuộc gọi' },
    can(Permission.ConnectInstanceRead) && {
      key: '/admin/connect-instances',
      icon: <CloudServerOutlined />,
      label: 'Amazon Connect',
    },
    can(Permission.ChannelManage) && { key: '/admin/channels', icon: <CommentOutlined />, label: 'Kênh nhắn tin' },
    can(Permission.UserManage) && { key: '/admin/users', icon: <UsergroupAddOutlined />, label: 'Người dùng' },
    can(Permission.AuditRead) && { key: '/admin/audit-logs', icon: <AuditOutlined />, label: 'Nhật ký kiểm toán' },
    can(Permission.SystemView) && { key: '/admin/system', icon: <MonitorOutlined />, label: 'Hệ thống' },
    can(Permission.TenantManage) && { key: '/platform/tenants', icon: <ApartmentOutlined />, label: 'Tenant' },
  ].filter(Boolean) as { key: string; icon: ReactNode; label: string }[];

  // Longest matching key wins (/campaigns/work vs /campaigns).
  const selected = items
    .map((i) => i.key)
    .filter((k) => (k === '/' ? location.pathname === '/' : location.pathname.startsWith(k)))
    .sort((a, b) => b.length - a.length)
    .slice(0, 1);

  const switchTenant = (slug: string) => {
    setActiveTenant(slug);
    window.location.assign('/');
  };

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider breakpoint="lg" collapsedWidth={64} theme="light" width={220}>
        <div style={{ padding: '16px 20px', fontWeight: 600, fontSize: 16 }}>amazonConnect CRM</div>
        <Menu mode="inline" selectedKeys={selected} items={items} onClick={({ key }) => navigate(key)} />
      </Sider>
      <Layout>
        <Header
          style={{
            background: '#fff',
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
            gap: 16,
            paddingInline: 24,
          }}
        >
          {me.tenants.length > 1 && (
            <Select
              value={me.tenant.slug}
              options={me.tenants.map((t) => ({ value: t, label: t }))}
              onChange={switchTenant}
              style={{ minWidth: 160 }}
              aria-label="Chọn tenant"
            />
          )}
          <NotificationBell />
          <Dropdown
            menu={{
              items: [{ key: 'logout', icon: <LogoutOutlined />, label: 'Đăng xuất', onClick: () => void logout() }],
            }}
          >
            <Space style={{ cursor: 'pointer' }}>
              <Avatar size="small" icon={<UserOutlined />} />
              <Typography.Text>{me.user.displayName ?? me.user.email}</Typography.Text>
            </Space>
          </Dropdown>
        </Header>
        <Content style={{ padding: 24 }}>
          <Routes>
            <Route path="/" element={<HomePage me={me} />} />
            {can(Permission.CustomerRead) && (
              <>
                <Route path="/customers" element={<CustomersPage canManage={can(Permission.CustomerManage)} />} />
                {can(Permission.CustomerManage) && <Route path="/customers/new" element={<CustomerFormPage />} />}
                {can(Permission.CustomerManage) && <Route path="/customers/:id/edit" element={<CustomerFormPage />} />}
                <Route path="/customers/:id" element={<Customer360Page canManage={can(Permission.CustomerManage)} />} />
              </>
            )}
            {can(Permission.InteractionRead) && <Route path="/interactions" element={<InteractionsPage />} />}
            {can(Permission.DashboardView) && <Route path="/dashboard" element={<DashboardPage />} />}
            {can(Permission.CaseRead) && (
              <>
                <Route path="/cases" element={<CasesPage />} />
                {can(Permission.CaseManage) && <Route path="/cases/new" element={<CaseFormPage />} />}
                <Route path="/cases/:id" element={<CaseDetailPage />} />
              </>
            )}
            {can(Permission.CampaignWork) && <Route path="/campaigns/work" element={<CampaignWorkPage />} />}
            {can(Permission.CampaignManage) && (
              <>
                <Route path="/campaigns" element={<CampaignsPage />} />
                <Route path="/campaigns/new" element={<CampaignFormPage />} />
                <Route path="/campaigns/dnc" element={<CompliancePage />} />
                <Route path="/campaigns/:id" element={<CampaignDetailPage />} />
                <Route path="/campaigns/:id/edit" element={<CampaignFormPage />} />
              </>
            )}
            {can(Permission.CaseSupervise) && <Route path="/admin/sla" element={<SlaPoliciesPage />} />}
            {can(Permission.DispositionManage) && <Route path="/admin/dispositions" element={<DispositionsPage />} />}
            {can(Permission.ConnectInstanceRead) && (
              <Route
                path="/admin/connect-instances"
                element={<ConnectInstancesPage canManage={can(Permission.ConnectInstanceManage)} />}
              />
            )}
            {can(Permission.AuditRead) && <Route path="/admin/audit-logs" element={<AuditLogsPage />} />}
            {can(Permission.UserManage) && <Route path="/admin/users" element={<UsersPage />} />}
            {can(Permission.ChannelManage) && <Route path="/admin/channels" element={<MessagingChannelsPage />} />}
            {can(Permission.ChannelSend) && <Route path="/inbox/zalo" element={<InboxPage key="zalo" provider="zalo" />} />}
            {can(Permission.ChannelSend) && <Route path="/inbox/messenger" element={<InboxPage key="messenger" provider="messenger" />} />}
            {can(Permission.KbRead) && <Route path="/kb" element={<KbPage />} />}
            {can(Permission.ReportView) && <Route path="/reports" element={<ReportsPage />} />}
            {can(Permission.QaEvaluate) && <Route path="/qa" element={<QaPage />} />}
            {can(Permission.QaSelf) && <Route path="/qa/mine" element={<MyQaPage />} />}
            {(can(Permission.QaEvaluate) || can(Permission.QaSelf)) && (
              <Route path="/qa/evaluations/:id" element={<QaEvaluationPage />} />
            )}
            {can(Permission.SystemView) && <Route path="/admin/system" element={<SystemPage />} />}
            {can(Permission.TenantManage) && <Route path="/platform/tenants" element={<TenantsPage />} />}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Content>
      </Layout>
      {softphone && (
        <Sider theme="light" width={360} style={{ borderLeft: '1px solid #f0f0f0' }} aria-label="Softphone">
          <SoftphoneDock />
        </Sider>
      )}
    </Layout>
  );
}
