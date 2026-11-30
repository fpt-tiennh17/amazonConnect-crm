import { AuditOutlined, CloudServerOutlined, HomeOutlined, LogoutOutlined, UserOutlined } from '@ant-design/icons';
import { Permission, type MeResponse } from '@crm/shared';
import { Alert, Avatar, Dropdown, Layout, Menu, Select, Space, Spin, Typography } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, setActiveTenant } from './api';
import { logout } from './auth';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { ConnectInstancesPage } from './pages/ConnectInstancesPage';
import { HomePage } from './pages/HomePage';

const { Header, Sider, Content } = Layout;

export function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const location = useLocation();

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

  const can = (p: Permission) => me.permissions.includes(p);
  const items = [
    { key: '/', icon: <HomeOutlined />, label: 'Tổng quan' },
    can(Permission.ConnectInstanceRead) && {
      key: '/admin/connect-instances',
      icon: <CloudServerOutlined />,
      label: 'Amazon Connect',
    },
    can(Permission.AuditRead) && { key: '/admin/audit-logs', icon: <AuditOutlined />, label: 'Nhật ký kiểm toán' },
  ].filter(Boolean) as { key: string; icon: ReactNode; label: string }[];

  const switchTenant = (slug: string) => {
    setActiveTenant(slug);
    window.location.assign('/');
  };

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider breakpoint="lg" collapsedWidth={64} theme="light" width={232}>
        <div style={{ padding: '16px 20px', fontWeight: 600, fontSize: 16 }}>amazonConnect CRM</div>
        <Menu
          mode="inline"
          selectedKeys={[location.pathname]}
          items={items}
          onClick={({ key }) => navigate(key)}
        />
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
            {can(Permission.ConnectInstanceRead) && (
              <Route
                path="/admin/connect-instances"
                element={<ConnectInstancesPage canManage={can(Permission.ConnectInstanceManage)} />}
              />
            )}
            {can(Permission.AuditRead) && <Route path="/admin/audit-logs" element={<AuditLogsPage />} />}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Content>
      </Layout>
    </Layout>
  );
}
