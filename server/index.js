'use strict';

const path = require('path');
const express = require('express');
const { loadEnv } = require('./loadEnv');
const { ensureEE } = require('./eeAuth');
const { buildMapSession } = require('./eePipeline');

loadEnv();

const app = express();
const publicDir = path.join(__dirname, '..', 'public');

app.use(express.static(publicDir));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'earthengine-web' });
});

app.get('/api/session', async (_req, res, next) => {
  try {
    await ensureEE();
    const session = await buildMapSession();
    res.json(session);
  } catch (e) {
    next(e);
  }
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: String(err && err.message ? err.message : err) });
});

const port = Number(process.env.PORT || 3040);
app.listen(port, () => {
  console.error(`Carte EE — http://127.0.0.1:${port}/  (copie les couches via /api/session)`);
});
