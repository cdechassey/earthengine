import { defineConfig } from 'vite';

/** API cartes Δ : FastAPI OAuth (`npm run map:oauth`) ; le reste (/api/health, …) reste sur Node (3040). */
const pythonEe =
  process.env.VITE_EE_API_URL || process.env.VITE_PYTHON_EE_URL || 'http://127.0.0.1:3050';

export default defineConfig({
  server: {
    port: 5173,
    strictPort: true,
    /** HMR WebSocket (défaut) + overlay erreurs */
    hmr: {
      overlay: true,
    },
    watch: {
      ignored: ['**/node_modules/**', '**/.git/**'],
    },
    proxy: {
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
});
