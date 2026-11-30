import { App as AntApp, ConfigProvider } from 'antd';
import viVN from 'antd/locale/vi_VN';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { initAuth } from './auth';

const root = createRoot(document.getElementById('root')!);

initAuth()
  .then(() => {
    root.render(
      <StrictMode>
        <ConfigProvider locale={viVN} theme={{ token: { colorPrimary: '#0b6bcb' } }}>
          <AntApp>
            <BrowserRouter>
              <App />
            </BrowserRouter>
          </AntApp>
        </ConfigProvider>
      </StrictMode>,
    );
  })
  .catch((err: unknown) => {
    console.error(err);
    root.render(<p style={{ padding: 24 }}>Không kết nối được máy chủ đăng nhập. Vui lòng thử lại sau.</p>);
  });
