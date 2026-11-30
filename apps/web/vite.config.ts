import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development, run the Docker stack (deploy/) and let Vite proxy API and Keycloak
// calls to it, so the browser sees a single origin just like in production.
const stack = process.env.CRM_DEV_STACK_URL ?? 'http://localhost:8088';

export default defineConfig({
  plugins: [react()],
  // @crm/shared is a CommonJS workspace package; let Vite convert it like a dependency.
  optimizeDeps: { include: ['@crm/shared'] },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: stack, changeOrigin: false },
      '/auth': { target: stack, changeOrigin: false },
    },
  },
  build: {
    sourcemap: true,
    commonjsOptions: { include: [/packages[\\/]shared/, /node_modules/] },
  },
});
