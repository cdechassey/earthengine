'use strict';

const mirror = require('./densiteEeMirror');
const { ensureEE } = require('./eeAuth');

function mountDensiteMap(app) {
  app.get('/api/map/config', async (_req, res, next) => {
    try {
      await ensureEE();
      res.json(mirror.getConfig());
    } catch (e) {
      next(e);
    }
  });

  app.get('/api/map/tiles/aux', async (req, res, next) => {
    const year = req.query.year;
    try {
      await ensureEE();
      res.json(await mirror.getAuxiliaryStack(year));
    } catch (e) {
      next(e);
    }
  });

  app.get('/api/map/timeline/weeks', async (req, res, next) => {
    const year = Number(req.query.year);
    try {
      await ensureEE();
      const y = Number.isFinite(year) ? year : mirror.ANNEE_DEFAUT;
      res.json(mirror.getTimelineWeeksMeta(y));
    } catch (e) {
      next(e);
    }
  });

  app.get('/api/map/tiles/delta/thumb', async (req, res, next) => {
    const year = Number(req.query.year);
    const isoWeekRaw = req.query.isoWeek != null ? String(req.query.isoWeek) : '';
    const layerId = String(req.query.layerId || 's2_NDVI');
    const vminRaw = req.query.vmin;
    const vmaxRaw = req.query.vmax;
    const dwProbMinPct = req.query.dwMin != null ? Number(req.query.dwMin) : 60;

    try {
      await ensureEE();
      const vmin = vminRaw !== undefined && vminRaw !== '' ? Number(vminRaw) : NaN;
      const vmax = vmaxRaw !== undefined && vmaxRaw !== '' ? Number(vmaxRaw) : NaN;

      let defMin = vmin;
      let defMax = vmax;
      const defaults = mirror.createLegendSchemas();
      for (let i = 0; i < defaults.length; i++) {
        if (defaults[i].id === layerId) {
          if (!Number.isFinite(defMin)) defMin = defaults[i].defaultVis.min;
          if (!Number.isFinite(defMax)) defMax = defaults[i].defaultVis.max;
          break;
        }
      }

      const payload = await mirror.getDeltaThumbUrl({
        year: Number.isFinite(year) ? year : mirror.ANNEE_DEFAUT,
        layerId,
        vmin: defMin,
        vmax: defMax,
        dwProbMinPct,
        isoWeek: isoWeekRaw,
      });

      res.json(payload);
    } catch (e) {
      next(e);
    }
  });

  app.get('/api/map/tiles/delta', async (req, res, next) => {
    const year = Number(req.query.year);
    const isoWeekRaw = req.query.isoWeek != null && String(req.query.isoWeek).trim() !== ''
      ? String(req.query.isoWeek)
      : null;
    const layerId = String(req.query.layerId || 's2_NDVI');
    const vminRaw = req.query.vmin;
    const vmaxRaw = req.query.vmax;
    const dwProbMinPct = req.query.dwMin != null ? Number(req.query.dwMin) : 60;

    try {
      await ensureEE();
      const vmin = vminRaw !== undefined && vminRaw !== '' ? Number(vminRaw) : NaN;
      const vmax = vmaxRaw !== undefined && vmaxRaw !== '' ? Number(vmaxRaw) : NaN;

      let defMin = vmin;
      let defMax = vmax;
      const defaults = mirror.createLegendSchemas();
      for (let i = 0; i < defaults.length; i++) {
        if (defaults[i].id === layerId) {
          if (!Number.isFinite(defMin)) defMin = defaults[i].defaultVis.min;
          if (!Number.isFinite(defMax)) defMax = defaults[i].defaultVis.max;
          break;
        }
      }

      const payload = await mirror.getDeltaTileStack({
        year: Number.isFinite(year) ? year : mirror.ANNEE_DEFAUT,
        layerId,
        vmin: defMin,
        vmax: defMax,
        dwProbMinPct,
        isoWeek: isoWeekRaw,
      });

      res.json(payload);
    } catch (e) {
      next(e);
    }
  });
}

module.exports = mountDensiteMap;
