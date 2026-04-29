'use strict';

const path = require('path');
const express = require('express');
const { loadEnv } = require('./loadEnv');
const { ensureEE } = require('./eeAuth');
const { buildMapSession } = require('./eePipeline');
const mountDensiteMap = require('./densiteMapApi');
const { mountPythonMapProxy } = require('./pythonMapProxy');
const { hasServiceAccountJsonConfigured } = require('./serviceAccountEnv');

loadEnv();

const app = express();

const hasNodeEECreds = hasServiceAccountJsonConfigured();
const pythonEeUrl =
  process.env.PYTHON_EE_URL ||
  process.env.VITE_PYTHON_EE_URL ||
  process.env.VITE_EE_API_URL ||
  'http://127.0.0.1:3050';

if (hasNodeEECreds) {
  mountDensiteMap(app);
} else {
  mountPythonMapProxy(app, pythonEeUrl);
}

const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'earthengine-web' });
});

if (hasNodeEECreds) {
  app.get('/api/session', async (_req, res, next) => {
    try {
      await ensureEE();
      const session = await buildMapSession();
      res.json(session);
    } catch (e) {
      next(e);
    }
  });
}

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: String(err && err.message ? err.message : err) });
});

const port = Number(process.env.PORT || 3040);
app.listen(port, () => {
  const mode = hasNodeEECreds
    ? 'EE Node (compte de service)'
    : `proxy /api/map + /api/session → ${pythonEeUrl} (OAuth Python)`;
  console.error(
    `Earth Engine API — http://127.0.0.1:${port}/  | MAP/SESSION → OAuth si sans JSON | Leaflet : /public | ${mode}`
  );
});
