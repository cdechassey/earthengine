/**
 * Miroir de la logique densite_foret_multicapteurs_gee.js (versions Δ saisonnières).
 * Mettre à jour ce fichier quand le script GEE change.
 */
'use strict';

const { ee } = require('./eeAuth');
const { dwWoodMeanBetween } = require('./dynamicWorldWood');
const timelineWeeks = require('./timelineWeeks');

const PALETTE_DELTA = ['#a50026', '#f46d43', '#fee08b', '#a6d96a', '#1a9850'];

const DEFAULT_LON = 2.7907361870012926;
const DEFAULT_LAT = 49.20642222349894;
const DEFAULT_BUFFER_M = 2000;

const ANNEE_DEFAUT = 2026;
const ANNEES_DISPONIBLES = [2020, 2021, 2022, 2023, 2024, 2025, 2026];

const nameS2 = ['NDVI', 'EVI', 'SAVI', 'OSAVI', 'MSAVI2', 'GNDVI', 'NDMI', 'NDRE', 'NDWI_McF', 'CIgreen'];

const defaultsS2 = {
  NDVI: { min: -0.15, max: 0.42 },
  EVI: { min: -0.12, max: 0.35 },
  SAVI: { min: -0.14, max: 0.4 },
  OSAVI: { min: -0.14, max: 0.38 },
  MSAVI2: { min: -0.18, max: 0.48 },
  GNDVI: { min: -0.14, max: 0.38 },
  NDMI: { min: -0.18, max: 0.22 },
  NDRE: { min: -0.15, max: 0.25 },
  NDWI_McF: { min: -0.2, max: 0.15 },
  CIgreen: { min: -0.35, max: 0.9 },
};

function visDelta(def) {
  return { min: def.min, max: def.max, palette: PALETTE_DELTA };
}

function siteContext() {
  const lon = parseFloat(process.env.EE_LON || '', 10) || DEFAULT_LON;
  const lat = parseFloat(process.env.EE_LAT || '', 10) || DEFAULT_LAT;
  const bufferM = parseInt(process.env.EE_BUFFER_M || `${DEFAULT_BUFFER_M}`, 10) || DEFAULT_BUFFER_M;
  const point = ee.Geometry.Point([lon, lat]);
  const roi = point.buffer(bufferM);
  return { lon, lat, bufferM, point, roi };
}

function seasonDatesForYear(year) {
  var y = String(year);
  return {
    finHiverDeb: y + '-03-01',
    finHiverFinExcl: y + '-03-24',
    printempsDeb: y + '-04-01',
    printempsFinExcl: y + '-04-29',
  };
}

function maskS2Sr(img) {
  var qa = img.select('QA60');
  var noCloud = qa.bitwiseAnd(1 << 10).eq(0).and(qa.bitwiseAnd(1 << 11).eq(0));
  var scl = img.select('SCL');
  var ok = scl.eq(4).or(scl.eq(5)).or(scl.eq(6)).or(scl.eq(7));
  return img.updateMask(noCloud).updateMask(ok);
}

function s2FilteredStackedCollection(geom, deb, fin) {
  return ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
    .filterBounds(geom)
    .filterDate(deb, fin)
    .filter(ee.Filter.lte('CLOUDY_PIXEL_PERCENTAGE', 85))
    .map(maskS2Sr);
}

function s2MedianComposite(geom, deb, fin) {
  var col = s2FilteredStackedCollection(geom, deb, fin);
  return { med: col.median().clip(geom), nb: col.size() };
}

/** Nb de scènes S2 après mêmes filtres que [`s2MedianComposite`]. */
function s2SceneCountMasked(geom, deb, fin) {
  return s2FilteredStackedCollection(geom, deb, fin).size();
}

/** Nb d’instantanés Dynamic World (couverture « dw » pour la timeline). */
function dwSceneCountBetween(geom, deb, fin) {
  return ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1').filterBounds(geom).filterDate(deb, fin).size();
}

function s2AgronomicIndices(med) {
  var r = 0.0001;
  var green = med.select('B3').multiply(r);
  var red = med.select('B4').multiply(r);
  var re = med.select('B5').multiply(r);
  var nir = med.select('B8').multiply(r);
  var swir = med.select('B11').multiply(r);
  var blue = med.select('B2').multiply(r);
  var ndvi = nir.subtract(red).divide(nir.add(red)).rename('NDVI');
  var evi = nir.subtract(red)
    .divide(nir.add(red.multiply(6)).subtract(blue.multiply(7.5)).add(1))
    .multiply(2.5)
    .rename('EVI');
  var L = 0.5;
  var savi = nir.subtract(red).divide(nir.add(red).add(L)).multiply(1 + L).rename('SAVI');
  var osavi = nir.subtract(red).divide(nir.add(red).add(0.16)).rename('OSAVI');
  var t = nir.multiply(2).add(1);
  var msavi2 = t
    .subtract(t.pow(2).subtract(nir.subtract(red).multiply(8)).max(0).sqrt())
    .divide(2)
    .rename('MSAVI2');
  var gndvi = nir.subtract(green).divide(nir.add(green)).rename('GNDVI');
  var ndmi = nir.subtract(swir).divide(nir.add(swir)).rename('NDMI');
  var ndre = nir.subtract(re).divide(nir.add(re)).rename('NDRE');
  var ndwiMcf = green.subtract(nir).divide(green.add(nir)).rename('NDWI_McF');
  var ciGreen = nir.divide(green).subtract(1).rename('CIgreen');
  return ee.Image.cat([ndvi, evi, savi, osavi, msavi2, gndvi, ndmi, ndre, ndwiMcf, ciGreen]).float();
}

function s1MedianRatioBetween(geom, deb, fin) {
  var col = ee.ImageCollection('COPERNICUS/S1_GRD')
    .filterBounds(geom)
    .filterDate(deb, fin)
    .filter(ee.Filter.listContains('transmitterReceiverPolarisation', 'VH'))
    .filter(ee.Filter.eq('instrumentMode', 'IW'));
  var toLin = function (im) {
    var vh = ee.Image(10).pow(im.select('VH').float().divide(10.0)).rename('vh');
    var vv = ee.Image(10).pow(im.select('VV').float().divide(10.0)).rename('vv');
    return vh.addBands(vv).copyProperties(im, ['system:time_start']);
  };
  var med = col.map(toLin).median().clip(geom);
  return med.select('vh').divide(med.select('vv').max(1e-6)).rename('vh_vv');
}

function maskL8L9sr(image) {
  var qa = image.select('QA_PIXEL');
  return image.updateMask(qa.bitwiseAnd(1 << 3).eq(0)).updateMask(qa.bitwiseAnd(1 << 4).eq(0));
}

function landsatNdviMedian(geom, deb, fin) {
  var col = ee.ImageCollection('LANDSAT/LC09/C02/T1_L2')
    .merge(ee.ImageCollection('LANDSAT/LC08/C02/T1_L2'))
    .filterBounds(geom)
    .filterDate(deb, fin)
    .map(maskL8L9sr);
  return col.median().clip(geom).normalizedDifference(['SR_B5', 'SR_B4']).rename('NDVI');
}

function ignRgeAlti(geom) {
  var img = ee.Image('IGN/RGE_ALTI/1M/2_0/FXX').clip(geom);
  return {
    mnt: img.select('MNT'),
    src: img.select('SRC'),
    dst: img.select('DST'),
    slope: ee.Terrain.slope(img.select('MNT')),
    hillshade: ee.Terrain.hillshade(img.select('MNT'), 315, 45),
  };
}

/** Fenêtre « actuelle » au choix ; référence hiver inchangée (fin mars). */
function computeSeasonStateActWindow(geom, year, actDeb, actFinExcl) {
  var d = seasonDatesForYear(year);
  var s2Hi = s2MedianComposite(geom, d.finHiverDeb, d.finHiverFinExcl);
  var s2Act = s2MedianComposite(geom, actDeb, actFinExcl);
  var idxHi = s2AgronomicIndices(s2Hi.med);
  var idxAct = s2AgronomicIndices(s2Act.med);
  var maskCommon = idxHi.mask().and(idxAct.mask());
  var deltaS2 = idxAct.subtract(idxHi).updateMask(maskCommon);

  var dwHi = dwWoodMeanBetween(geom, d.finHiverDeb, d.finHiverFinExcl);
  var dwAct = dwWoodMeanBetween(geom, actDeb, actFinExcl);
  var dDw = dwAct.subtract(dwHi).rename('delta_trees').updateMask(dwHi.mask().and(dwAct.mask()));

  var s1Hi = s1MedianRatioBetween(geom, d.finHiverDeb, d.finHiverFinExcl);
  var s1Act = s1MedianRatioBetween(geom, actDeb, actFinExcl);
  var dS1 = s1Act.subtract(s1Hi).rename('delta_VH_VV').updateMask(s1Hi.mask().and(s1Act.mask()));

  var lsHi = landsatNdviMedian(geom, d.finHiverDeb, d.finHiverFinExcl);
  var lsAct = landsatNdviMedian(geom, actDeb, actFinExcl);
  var dLs = lsAct.subtract(lsHi).rename('delta_NDVI_LS').updateMask(lsHi.mask().and(lsAct.mask()));

  var datesMerged = Object.assign({}, d, { deltaActDeb: actDeb, deltaActFinExcl: actFinExcl });

  return {
    year: year,
    dates: datesMerged,
    s2Hi: s2Hi,
    s2Act: s2Act,
    idxHi: idxHi,
    idxAct: idxAct,
    deltaS2: deltaS2,
    dwHi: dwHi,
    dwAct: dwAct,
    dDw: dDw,
    s1Act: s1Act,
    dS1: dS1,
    lsAct: lsAct,
    dLs: dLs,
  };
}

function computeSeasonState(geom, year) {
  var d = seasonDatesForYear(year);
  return computeSeasonStateActWindow(geom, year, d.printempsDeb, d.printempsFinExcl);
}

function createLegendSchemas() {
  /** @type {Array<{ bandKey?: string; id: string; label: string; vis: Record<string, unknown>; defaultVis: Record<string, number>; opacity: number }>} */
  const entries = [];
  nameS2.forEach(function (key) {
    entries.push({
      bandKey: key,
      id: 's2_' + key,
      label: 'Δ S2 ' + key,
      vis: visDelta(defaultsS2[key]),
      defaultVis: defaultsS2[key],
      opacity: 0.92,
    });
  });
  entries.push({
    id: 'dw',
    label: 'Δ DW P(arbres, arbustif, vég. inondée) — pts de %',
    vis: visDelta({ min: -15, max: 28 }),
    defaultVis: { min: -15, max: 28 },
    opacity: 0.92,
  });
  entries.push({
    id: 's1',
    label: 'Δ S1 VH/VV',
    vis: visDelta({ min: -0.12, max: 0.15 }),
    defaultVis: { min: -0.12, max: 0.15 },
    opacity: 0.92,
  });
  entries.push({
    id: 'ls',
    label: 'Δ Landsat NDVI',
    vis: visDelta({ min: -0.12, max: 0.28 }),
    defaultVis: { min: -0.12, max: 0.28 },
    opacity: 0.92,
  });
  return entries.map(function (e) {
    return Object.assign({}, e);
  });
}

function bindLegendImages(state, /** @type {ReturnType<createLegendSchemas>} */ entries) {
  entries.forEach(function (e) {
    if (e.bandKey) {
      e.image = state.deltaS2.select(e.bandKey);
    } else if (e.id === 'dw') {
      e.image = state.dDw.multiply(100).rename('DW_delta_pp');
    } else if (e.id === 's1') {
      e.image = state.dS1;
    } else if (e.id === 'ls') {
      e.image = state.dLs;
    }
  });
}

function deltaRgbSaturateExtents(singleBand, vmin, vmax, probMaskOptional) {
  var v = ee.Image(singleBand).float();
  if (probMaskOptional != null && probMaskOptional !== undefined) {
    v = v.updateMask(probMaskOptional);
  }
  var lo = ee.Number(vmin);
  var hi = ee.Number(vmax);
  var vSat = v.clamp(lo, hi);
  return vSat.visualize({
    min: vmin,
    max: vmax,
    palette: PALETTE_DELTA,
    forceRgbOutput: true,
  });
}

function buildRgbForDelta(ent, mn, mx, dwTreeProbMinPct, state) {
  var maskDw =
    ent.id === 'dw' && state
      ? state.dwAct.gte(ee.Number(dwTreeProbMinPct).divide(100))
      : null;
  return deltaRgbSaturateExtents(ent.image, mn, mx, maskDw);
}

function hydrateUrlFormat(map) {
  ee.data.getTileUrl(map, 0, 0, 0);
  if (!map.urlFormat) throw new Error('urlFormat EE manquant');
  return map.urlFormat;
}

/**
 * @returns {boolean}
 */
function actDatesInYear(actDebStr, actFinStr, calendarYearStr) {
  return (
    actDebStr.length >= 10 &&
    actFinStr.length >= 10 &&
    String(actDebStr).slice(0, 4) === calendarYearStr &&
    String(actFinStr).slice(0, 4) === calendarYearStr &&
    actDebStr < actFinStr
  );
}

function formatInclusiveActWeekLabel(actDebStr, actFinExclStr) {
  try {
    var fmt = new Intl.DateTimeFormat('fr-FR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    var end = new Date(String(actFinExclStr).slice(0, 10) + 'T00:00:00.000Z');
    end.setUTCDate(end.getUTCDate() - 1);
    return (
      fmt.format(new Date(actDebStr.slice(0, 10) + 'T00:00:00.000Z')) +
      ' → ' +
      fmt.format(end)
    );
  } catch (e) {
    return '';
  }
}

/**
 * @param {{
 *   actDeb?: string;
 *   actFinExcl?: string;
 *   isoWeekStart?: number | null;
 *   isoWeekEnd?: number | null;
 * } | undefined | null} actWindowOpts
 *
 * Δ pour une fenêtre « actuelle » (printemps défaut, semaine ISO, ou fenêtre explicite).
 * @returns {{
 *   state: Record<string, unknown>,
 *   isoWeek: number|null,
 *   weekLabel: string|null,
 *   actDeb?: string,
 *   actFinExcl?: string,
 *   isoWeekStart?: number|null,
 *   isoWeekEnd?: number|null,
 * }}
 */
function computeStateForDeltaParams(roi, year, isoWeekRaw, actWindowOpts) {
  var y = parseInt(String(year), 10) || ANNEE_DEFAUT;
  var ys = String(y);
  if (actWindowOpts && typeof actWindowOpts.actDeb === 'string' && typeof actWindowOpts.actFinExcl === 'string') {
    var deb = actWindowOpts.actDeb.trim();
    var fin = actWindowOpts.actFinExcl.trim();
    if (
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(deb) &&
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(fin) &&
      actDatesInYear(deb, fin, ys)
    ) {
      var wlab = formatInclusiveActWeekLabel(deb, fin);
      return {
        state: computeSeasonStateActWindow(roi, y, deb, fin),
        isoWeek: null,
        weekLabel: wlab ? 'Δ fenêtre · ' + wlab : null,
        actDeb: deb,
        actFinExcl: fin,
        isoWeekStart:
          typeof actWindowOpts.isoWeekStart === 'number'
            ? actWindowOpts.isoWeekStart
            : null,
        isoWeekEnd:
          typeof actWindowOpts.isoWeekEnd === 'number' ? actWindowOpts.isoWeekEnd : null,
      };
    }
  }
  var raw = isoWeekRaw != null ? String(isoWeekRaw).trim() : '';
  var iw = raw !== '' ? parseInt(raw, 10) : NaN;
  if (Number.isFinite(iw) && iw >= 1 && iw <= 53) {
    var aw = timelineWeeks.actWindowFromIsoWeek(y, iw);
    return {
      state: computeSeasonStateActWindow(roi, y, aw.actDeb, aw.actFinExcl),
      isoWeek: iw,
      weekLabel: timelineWeeks.formatWeekLabel(y, iw),
      actDeb: aw.actDeb,
      actFinExcl: aw.actFinExcl,
      isoWeekStart: iw,
      isoWeekEnd: iw,
    };
  }
  return {
    state: computeSeasonState(roi, y),
    isoWeek: null,
    weekLabel: null,
    actDeb: null,
    actFinExcl: null,
    isoWeekStart: null,
    isoWeekEnd: null,
  };
}

/** @param {{ actDeb?: unknown; actFinExcl?: unknown; isoWeekStart?: unknown; isoWeekEnd?: unknown }} [p]
 * @returns {{ actDeb: string; actFinExcl: string; isoWeekStart?: number; isoWeekEnd?: number } | null}
 */
function resolveActWindowFromParams(p) {
  if (!p || typeof p.actDeb !== 'string' || typeof p.actFinExcl !== 'string') return null;
  var deb = p.actDeb.trim();
  var fin = p.actFinExcl.trim();
  if (!deb || !fin) return null;
  var o = { actDeb: deb, actFinExcl: fin };
  var ws =
    p.isoWeekStart != null && String(p.isoWeekStart).trim() !== ''
      ? parseInt(String(p.isoWeekStart), 10)
      : NaN;
  var we =
    p.isoWeekEnd != null && String(p.isoWeekEnd).trim() !== ''
      ? parseInt(String(p.isoWeekEnd), 10)
      : NaN;
  if (Number.isFinite(ws)) o.isoWeekStart = ws;
  if (Number.isFinite(we)) o.isoWeekEnd = we;
  return /** @type {(typeof o) | null} */ (o);
}

function getRgbThumbUrl(rgbImage, roi) {
  return new Promise(function (resolve, reject) {
    rgbImage.getThumbURL({ dimensions: '200', region: roi, format: 'png' }, function (url, err) {
      if (err != null && err !== '') reject(new Error(String(err)));
      else resolve(url);
    });
  });
}

function getMapUrlFormat(eeObject, visParams) {
  return new Promise(function (resolve, reject) {
    eeObject.getMap(visParams || {}, function (map, err) {
      if (err) return reject(err);
      try {
        resolve(hydrateUrlFormat(map));
      } catch (e) {
        reject(e);
      }
    });
  });
}

function findLegendEntry(schemas, layerId) {
  for (let i = 0; i < schemas.length; i++) {
    if (schemas[i].id === layerId) return schemas[i];
  }
  return schemas[0];
}

function getConfig() {
  const { lon, lat, bufferM } = siteContext();
  return {
    defaultYear: ANNEE_DEFAUT,
    years: ANNEES_DISPONIBLES,
    defaultDeltaLayerId: 'dw',
    timelineIsoWeekMin: timelineWeeks.isoWeekBoundMin(),
    timelineIsoWeekMax: timelineWeeks.isoWeekBoundMax(),
    lon,
    lat,
    bufferM,
    paletteDelta: PALETTE_DELTA,
    dwProbDefaultPct: 60,
    legend: createLegendSchemas().map(function (e) {
      return {
        id: e.id,
        label: e.label,
        defaultMin: e.defaultVis.min,
        defaultMax: e.defaultVis.max,
        opacity: e.opacity,
      };
    }),
    ignitionAsset: (process.env.USER_IGN_SURFACE_IMAGE_ID || '').trim() || null,
    timelineMode: (process.env.MAP_TIMELINE_MODE || 'iso').trim().toLowerCase() === 'coverage' ? 'coverage' : 'iso',
    timelineCoverageSourceDefault:
      (process.env.MAP_TIMELINE_COVERAGE_SOURCE || 's2').trim().toLowerCase() === 'dw' ? 'dw' : 's2',
  };
}

/**
 * Tuiles couches « absolues » + relief + GPS (+ CHM optionnel).
 */
async function tileStackAuxiliary(state, roi, point, userAssetId) {
  const ign = ignRgeAlti(roi);
  const rgbVisS2Spr = { bands: ['B4', 'B3', 'B2'], min: 0, max: 2600 };
  const specs = [
    {
      id: 'rgb-s2-spring',
      name: 'RGB S2 — printemps',
      eeObject: state.s2Act.med,
      vis: rgbVisS2Spr,
      opacity: 1,
      visible: false,
    },
    {
      id: 'ndvi-hiver',
      name: 'NDVI S2 — fin hiver',
      eeObject: state.idxHi.select('NDVI'),
      vis: { min: 0.08, max: 0.72, palette: ['f7f7f7', 'd9f0d1', '7fbc41', '2d731d', '#0d3d0d'] },
      opacity: 0.75,
      visible: false,
    },
    {
      id: 'ndvi-printemps',
      name: 'NDVI S2 — printemps',
      eeObject: state.idxAct.select('NDVI'),
      vis: { min: 0.1, max: 0.85, palette: ['f7f7f7', 'd9f0d1', '7fbc41', '2d731d', '#0d3d0d'] },
      opacity: 0.78,
      visible: false,
    },
    {
      id: 's1-abs',
      name: 'S1 VH/VV — printemps',
      eeObject: state.s1Act,
      vis: { min: 0.05, max: 0.65, palette: ['#2c1810', '#daa96a', '#2b6dff'] },
      opacity: 0.65,
      visible: false,
    },
    {
      id: 'ls-abs',
      name: 'NDVI Landsat — printemps',
      eeObject: state.lsAct,
      vis: { min: 0.1, max: 0.82, palette: ['f7f7f7', 'd9f0d1', '7fbc41', '2d731d', '#0d3d0d'] },
      opacity: 0.65,
      visible: false,
    },
    {
      id: 'ign-mnt',
      name: 'IGN RGE ALTI MNT',
      eeObject: ign.mnt,
      vis: { min: 60, max: 220, palette: ['#2d5016', '#7d9f5c', '#c4c4a8', '#988f82'] },
      opacity: 0.72,
      visible: false,
    },
    {
      id: 'ign-hill',
      name: 'Omnibrage MNT IGN',
      eeObject: ign.hillshade,
      vis: { min: 0, max: 255 },
      opacity: 1,
      visible: false,
    },
    {
      id: 'ign-slope',
      name: 'Pente',
      eeObject: ign.slope,
      vis: { min: 0, max: 28, palette: ['#f7f7f7', '#d9a441', '#8b2500'] },
      opacity: 0.65,
      visible: false,
    },
    {
      id: 'ign-src',
      name: 'SRC',
      eeObject: ign.src,
      vis: {},
      opacity: 0.55,
      visible: false,
    },
    {
      id: 'gps',
      name: 'Point GPS',
      eeObject: ee.Feature(point, { name: 'Point GPS' }),
      vis: { color: 'FF0022', pointSize: 12 },
      opacity: 1,
      visible: true,
    },
  ];

  if (userAssetId) {
    specs.push({
      id: 'chm',
      name: 'CHM / MNS import',
      eeObject: ee.Image(userAssetId).clip(roi),
      vis: { min: 0, max: 40, palette: ['#fff7ea', '#2d8628', '#0d3d0d'] },
      opacity: 0.88,
      visible: false,
    });
  }

  const out = [];
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    const tileUrl = await getMapUrlFormat(s.eeObject, s.vis);
    out.push({
      id: s.id,
      name: s.name,
      tileUrl,
      opacity: s.opacity,
      visible: s.visible,
      zIndex: i,
    });
  }
  return out;
}

async function metaBounds(roi) {
  const boundsInfo = await new Promise(function (resolve, reject) {
    roi.bounds().getInfo(function (info, err) {
      if (err) reject(err);
      else resolve(info);
    });
  });
  const coords = boundsInfo.coordinates[0];
  const xs = coords.map(function (c) {
    return c[0];
  });
  const ys = coords.map(function (c) {
    return c[1];
  });
  return {
    bounds: [
      [Math.min.apply(null, ys), Math.min.apply(null, xs)],
      [Math.max.apply(null, ys), Math.max.apply(null, xs)],
    ],
  };
}

/**
 * @param {number} year
 */
async function getAuxiliaryStack(year) {
  const { point, roi } = siteContext();
  const y = parseInt(String(year), 10) || ANNEE_DEFAUT;
  const state = computeSeasonState(roi, y);
  const userAsset = (process.env.USER_IGN_SURFACE_IMAGE_ID || '').trim();
  const layers = await tileStackAuxiliary(state, roi, point, userAsset);
  const { bounds } = await metaBounds(roi);
  const center = [siteContext().lat, siteContext().lon];
  return {
    year: y,
    dates: state.dates,
    center,
    zoom: 13,
    bounds,
    layers,
  };
}

/**
 * @param {{ year: number; layerId: string; vmin: number; vmax: number; dwProbMinPct: number; isoWeek?: string|number|null }} p
 */
async function getDeltaTileStack(p) {
  const { roi } = siteContext();
  const y = parseInt(String(p.year), 10) || ANNEE_DEFAUT;
  const resolved = computeStateForDeltaParams(roi, y, p.isoWeek, resolveActWindowFromParams(p));
  const state = resolved.state;
  const schemas = createLegendSchemas();
  bindLegendImages(state, schemas);
  const ent = findLegendEntry(schemas, p.layerId || 's2_NDVI');
  const mn = Number(p.vmin);
  const mx = Number(p.vmax);
  const dwMin = Number(p.dwProbMinPct != null ? p.dwProbMinPct : 60);
  const rgb = buildRgbForDelta(ent, mn, mx, dwMin, state);
  const tileUrl = await getMapUrlFormat(rgb, {});
  return {
    year: y,
    layerId: ent.id,
    label: ent.label,
    tileUrl,
    opacity: ent.opacity,
    bounds: (await metaBounds(roi)).bounds,
    center: [siteContext().lat, siteContext().lon],
    zoom: 13,
    isoWeek: resolved.isoWeek,
    weekLabel: resolved.weekLabel,
    actDeb: resolved.actDeb,
    actFinExcl: resolved.actFinExcl,
    isoWeekStart: resolved.isoWeekStart,
    isoWeekEnd: resolved.isoWeekEnd,
  };
}

/** @param {Parameters<typeof getDeltaTileStack>[0]} p */
async function getDeltaThumbUrl(p) {
  const { roi } = siteContext();
  const y = parseInt(String(p.year), 10) || ANNEE_DEFAUT;
  const resolved = computeStateForDeltaParams(roi, y, p.isoWeek, resolveActWindowFromParams(p));
  const state = resolved.state;
  const schemas = createLegendSchemas();
  bindLegendImages(state, schemas);
  const ent = findLegendEntry(schemas, p.layerId || 's2_NDVI');
  const mn = Number(p.vmin);
  const mx = Number(p.vmax);
  const dwMin = Number(p.dwProbMinPct != null ? p.dwProbMinPct : 60);
  const rgb = buildRgbForDelta(ent, mn, mx, dwMin, state);
  const thumbUrl = await getRgbThumbUrl(rgb, roi);
  return {
    year: y,
    layerId: ent.id,
    label: ent.label,
    thumbUrl,
    isoWeek: resolved.isoWeek,
    weekLabel: resolved.weekLabel,
    actDeb: resolved.actDeb,
    actFinExcl: resolved.actFinExcl,
    isoWeekStart: resolved.isoWeekStart,
    isoWeekEnd: resolved.isoWeekEnd,
  };
}

/** TTL résultats couverture EE (secondes). */
function coverageCacheTtlSec() {
  var t = Number.parseInt(process.env.MAP_TIMELINE_COVERAGE_CACHE_SEC || '21600', 10);
  return Number.isFinite(t) ? Math.max(60, t) : 21600;
}

/** Cache mémoire des séries `{ isoWeek, imageCount… }`. */
/** @type {Map<string, { exp: number, rows: unknown[] }>} */
var timelineCoverageMemCache = new Map();

/**
 * Construit un segment fusionné avec extrémités alignées timeline ISO.
 */
function timelineSegmentMerged(year, isoStart, isoEnd) {
  var awS = timelineWeeks.actWindowFromIsoWeek(year, isoStart);
  var awE = timelineWeeks.actWindowFromIsoWeek(year, isoEnd);
  var count = isoEnd - isoStart + 1;
  var label =
    isoStart === isoEnd
      ? timelineWeeks.formatWeekLabel(year, isoStart)
      : 'S' +
        isoStart +
        '–S' +
        isoEnd +
        ' · ' +
        count +
        ' sem. · ' +
        formatInclusiveActWeekLabel(awS.actDeb, awE.actFinExcl);
  return {
    isoWeekStart: isoStart,
    isoWeekEnd: isoEnd,
    actDeb: awS.actDeb,
    actFinExcl: awE.actFinExcl,
    weekCount: count,
    label: label,
  };
}

/**
 * Une entrée timeline par semaine ISO couverte (pas de fusion S12–Sn) pour grille semaine-par-semaine.
 * @param {number} year
 * @param {Array<{ isoWeek?: unknown; imageCount?: unknown }>} rows résultats `getInfo` FC
 */
function timelineSegmentsFromCountedWeeks(year, rows) {
  /** @type {Array<{ isoWeek: number }>} */
  var valid = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var iw = typeof r.isoWeek === 'number' ? r.isoWeek : parseInt(String(r.isoWeek), 10);
    var ic = Number(r.imageCount);
    if (!Number.isFinite(iw) || iw < 1 || iw > 53) continue;
    if (!Number.isFinite(ic) || ic <= 0) continue;
    valid.push(/** @type {{ isoWeek: number }} */ ({ isoWeek: iw }));
  }
  valid.sort(function (a, b) {
    return a.isoWeek - b.isoWeek;
  });
  /** @type {Array<ReturnType<typeof timelineSegmentMerged>>} */
  var segments = [];
  for (var j = 0; j < valid.length; j++) {
    segments.push(timelineSegmentMerged(year, valid[j].isoWeek, valid[j].isoWeek));
  }
  return segments;
}

/**
 * Nb de scènes par semaine ISO (une agrégation EE).
 * @param {string} coverageSource `'s2'|'dw'`
 */
function fetchWeekCoverageRows(roi, year, isoLo, isoHi, coverageSource) {
  var src =
    typeof coverageSource === 'string' && coverageSource.trim().toLowerCase() === 'dw'
      ? 'dw'
      : 's2';
  var feats = [];
  var y = parseInt(String(year), 10);
  for (var w = isoLo; w <= isoHi; w++) {
    var aw = timelineWeeks.actWindowFromIsoWeek(y, w);
    var cnt =
      src === 'dw'
        ? dwSceneCountBetween(roi, aw.actDeb, aw.actFinExcl)
        : s2SceneCountMasked(roi, aw.actDeb, aw.actFinExcl);
    feats.push(
      ee.Feature(null, {
        isoWeek: w,
        actDeb: aw.actDeb,
        actFinExcl: aw.actFinExcl,
        imageCount: cnt,
      })
    );
  }
  var fc = ee.FeatureCollection(feats);
  return new Promise(function (resolve, reject) {
    fc.getInfo(function (info, err) {
      if (err) return reject(err);
      if (!info || !info.features) reject(new Error('Réponse EE vide (timeline/coverage).'));
      else {
        var rows = info.features.map(function (ft) {
          var pr = ft.properties || {};
          return {
            isoWeek: typeof pr.isoWeek === 'number' ? pr.isoWeek : parseInt(String(pr.isoWeek), 10),
            actDeb: String(pr.actDeb || ''),
            actFinExcl: String(pr.actFinExcl || ''),
            imageCount:
              typeof pr.imageCount === 'number' ? pr.imageCount : Number(pr.imageCount) || 0,
          };
        });
        resolve(rows);
      }
    });
  });
}

/** @returns {Promise<Object>} **/
async function getTimelineCoverage(year, coverageSourceRaw, opts) {
  opts = opts || {};
  var { roi, lon, lat, bufferM } = siteContext();
  var y = parseInt(String(year), 10) || ANNEE_DEFAUT;
  var src =
    typeof coverageSourceRaw === 'string' &&
    coverageSourceRaw.trim().toLowerCase() === 'dw'
      ? 'dw'
      : 's2';
  var lo = timelineWeeks.isoWeekBoundMin();
  var hi = timelineWeeks.isoWeekBoundMax();
  if (lo > hi) {
    var tmp = lo;
    lo = hi;
    hi = tmp;
  }
  var cacheKey =
    lon + '|' + lat + '|' + bufferM + '|' + y + '|' + lo + '|' + hi + '|' + src;
  var nowMs = Date.now();
  var hit = timelineCoverageMemCache.get(cacheKey);
  if (
    hit &&
    typeof hit.exp === 'number' &&
    hit.exp > nowMs &&
    Array.isArray(hit.rows)
  ) {
    var rowsHit = /** @type {Array<{ isoWeek:number; imageCount:number}>} */ (
      /** @type {unknown} **/ (hit.rows)
    );
    var outCached = {
      year: y,
      coverageSource: src,
      segments: timelineSegmentsFromCountedWeeks(y, rowsHit),
    };
    if (opts.includeWeeksDetail) /** @type {any} **/ (outCached).weeksDetail = rowsHit;
    return outCached;
  }
  var rowsNew = await fetchWeekCoverageRows(roi, y, lo, hi, src);
  timelineCoverageMemCache.set(cacheKey, {
    exp: nowMs + coverageCacheTtlSec() * 1000,
    rows: rowsNew,
  });
  var fresh = {
    year: y,
    coverageSource: src,
    segments: timelineSegmentsFromCountedWeeks(y, rowsNew),
  };
  if (opts.includeWeeksDetail) /** @type {any} **/ (fresh).weeksDetail = rowsNew;
  return fresh;
}

/**
 * @param {number|string} year
 */
function getTimelineWeeksMeta(year) {
  var y = parseInt(String(year), 10) || ANNEE_DEFAUT;
  var d = seasonDatesForYear(y);
  return {
    year: y,
    season: {
      printempsDeb: d.printempsDeb,
      printempsFinExcl: d.printempsFinExcl,
      finHiverDeb: d.finHiverDeb,
      finHiverFinExcl: d.finHiverFinExcl,
    },
    weeks: timelineWeeks.listTimelineWeeks(y),
  };
}

module.exports = {
  getConfig,
  getAuxiliaryStack,
  getDeltaTileStack,
  getDeltaThumbUrl,
  getTimelineWeeksMeta,
  getTimelineCoverage,
  createLegendSchemas,
  ANNEE_DEFAUT,
};
