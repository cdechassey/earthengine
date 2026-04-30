import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Mode unifié (Docker / Django) : définir VITE_DJANGO_API_URL=http://127.0.0.1:8010
 * pour proxifier tout `/api` vers Django.
 * Sinon (legacy) : `/api/map` et `/api/session` → FastAPI OAuth ; le reste → Node (3040).
 *
 * HMR / watch : `CHOKIDAR_USEPOLLING=true` ou `VITE_WATCH_POLLING=1` (volumes Docker).
 * Derrière reverse-proxy : `VITE_HMR_HOST`, `VITE_HMR_CLIENT_PORT`.
 */
const djangoAll = process.env.VITE_DJANGO_API_URL || '';
const pythonEe =
  process.env.VITE_EE_API_URL || process.env.VITE_PYTHON_EE_URL || 'http://127.0.0.1:3050';

const usePolling =
  process.env.VITE_WATCH_POLLING === '1' ||
  process.env.CHOKIDAR_USEPOLLING === 'true';

const hmrHost = process.env.VITE_HMR_HOST;
const hmrClientPort = process.env.VITE_HMR_CLIENT_PORT
  ? Number(process.env.VITE_HMR_CLIENT_PORT)
  : undefined;

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        login: resolve(__dirname, 'login.html'),
      },
    },
  },
  server: {
    host: true,
    /** HMR : http://localhost:8080 (Docker dev : publier 8080:8080). */
    port: 8080,
    strictPort: true,
    /** WebSocket HMR : même host que la page sauf override (proxy, LAN, Docker). */
    hmr: {
      overlay: true,
      ...(hmrHost ? { host: hmrHost } : {}),
      ...(hmrClientPort ? { clientPort: hmrClientPort } : {}),
    },
    watch: {
      ignored: ['**/node_modules/**', '**/.git/**'],
      ...(usePolling ? { usePolling: true, interval: 300 } : {}),
    },
    proxy: djangoAll
      ? {
          '/api': {
            target: djangoAll,
            changeOrigin: true,
          },
        }
      : {
          '/api/map': {
            target: pythonEe,
            changeOrigin: true,
          },
          '/api/session': {
            target: pythonEe,
            changeOrigin: true,
          },
          '/api': {
            target: 'http://127.0.0.1:3040',
            changeOrigin: true,
          },
        },
  },
  preview: {
    host: true,
    port: 4173,
    strictPort: true,
  },
});
