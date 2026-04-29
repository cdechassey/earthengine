'use strict';

const http = require('http');
const https = require('https');

/**
 * Proxifie `/api/map` et `/api/session` vers l’API FastAPI OAuth (`npm run map:oauth`).
 *
 * @param {import('express').Application} app
 * @param {string} baseUrl ex. http://127.0.0.1:3050
 */
function mountPythonMapProxy(app, baseUrl) {
  const target = new URL(baseUrl);
  const port = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80;
  const useHttps = target.protocol === 'https:';
  const client = useHttps ? https : http;

  const pipe = (req, res) => {
    const opts = {
      hostname: target.hostname,
      port,
      path: req.originalUrl,
      method: req.method,
      headers: { ...req.headers, host: target.host },
    };

    const p = client.request(opts, (upstream) => {
      res.statusCode = upstream.statusCode || 502;
      const sh = upstream.headers;
      Object.keys(sh).forEach((k) => {
        if (k === 'connection' || k === 'transfer-encoding') return;
        const v = sh[k];
        if (v !== undefined) res.setHeader(k, v);
      });
      upstream.pipe(res);
    });
    p.on('error', (err) => {
      console.error('Proxy OAuth →', baseUrl, req.originalUrl, err.message);
      if (!res.headersSent) {
        res.status(502).json({
          error: `API OAuth indisponible (${baseUrl}). Lancez « npm run map:oauth ».`,
        });
      }
    });
    req.pipe(p);
  };

  app.use('/api/map', pipe);
  app.use('/api/session', pipe);
}

module.exports = { mountPythonMapProxy };
