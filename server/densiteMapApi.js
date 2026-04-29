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

  app.get('/api/map/timeline/coverage', async (req, res, next) => {
    const year = Number(req.query.year);
    try {
      await ensureEE();
      const y = Number.isFinite(year) ? year : mirror.ANNEE_DEFAUT;
      const covRaw = req.query.coverageSource != null ? String(req.query.coverageSource).trim() : 's2';
      const cov = covRaw.toLowerCase() === 'dw' ? 'dw' : 's2';
      const debug =
        req.query.debug === '1' || String(req.query.debug).toLowerCase() === 'true';
      const payload = await mirror.getTimelineCoverage(y, cov, {
        includeWeeksDetail: debug,
      });
      res.json(payload);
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
    const actDebRaw = req.query.actDeb != null ? String(req.query.actDeb).trim() : '';
    const actFinRaw = req.query.actFinExcl != null ? String(req.query.actFinExcl).trim() : '';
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

      const hasAct = actDebRaw !== '' && actFinRaw !== '';
      const iwS = req.query.isoWeekStart != null ? String(req.query.isoWeekStart).trim() : '';
      const iwE = req.query.isoWeekEnd != null ? String(req.query.isoWeekEnd).trim() : '';

      const payload = await mirror.getDeltaThumbUrl(
        Object.assign(
          {
            year: Number.isFinite(year) ? year : mirror.ANNEE_DEFAUT,
            layerId,
            vmin: defMin,
            vmax: defMax,
            dwProbMinPct,
          },
          hasAct
            ? {
                actDeb: actDebRaw,
                actFinExcl: actFinRaw,
                isoWeekStart: iwS !== '' ? iwS : undefined,
                isoWeekEnd: iwE !== '' ? iwE : undefined,
              }
            : { isoWeek: isoWeekRaw || null }
        )
      );

      res.json(payload);
    } catch (e) {
      next(e);
    }
  });

  app.get('/api/map/tiles/delta', async (req, res, next) => {
    const year = Number(req.query.year);
    const isoWeekRaw =
      req.query.isoWeek != null && String(req.query.isoWeek).trim() !== ''
        ? String(req.query.isoWeek)
        : null;
    const actDebRaw =
      req.query.actDeb != null && String(req.query.actDeb).trim() !== ''
        ? String(req.query.actDeb).trim()
        : '';
    const actFinRaw =
      req.query.actFinExcl != null && String(req.query.actFinExcl).trim() !== ''
        ? String(req.query.actFinExcl).trim()
        : '';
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

      const hasAct = actDebRaw !== '' && actFinRaw !== '';
      const iwS =
        req.query.isoWeekStart != null && String(req.query.isoWeekStart).trim() !== ''
          ? String(req.query.isoWeekStart).trim()
          : '';
      const iwE =
        req.query.isoWeekEnd != null && String(req.query.isoWeekEnd).trim() !== ''
          ? String(req.query.isoWeekEnd).trim()
          : '';

      const payload = await mirror.getDeltaTileStack(
        Object.assign(
          {
            year: Number.isFinite(year) ? year : mirror.ANNEE_DEFAUT,
            layerId,
            vmin: defMin,
            vmax: defMax,
            dwProbMinPct,
          },
          hasAct
            ? {
                actDeb: actDebRaw,
                actFinExcl: actFinRaw,
                isoWeekStart: iwS !== '' ? iwS : undefined,
                isoWeekEnd: iwE !== '' ? iwE : undefined,
              }
            : { isoWeek: isoWeekRaw || null }
        )
      );

      res.json(payload);
    } catch (e) {
      next(e);
    }
  });
}

module.exports = mountDensiteMap;
