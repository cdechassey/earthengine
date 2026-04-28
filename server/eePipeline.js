/**
 * Pipeline cartographique aligné sur densite_foret_multicapteurs_gee.js (même logique EE).
 * Si tu modifies les couches / période / zone dans ce fichier GEE, mets ce module à jour en parallèle.
 */
const { ee } = require('./eeAuth');

const T0 = '2025-01-01';
const T1 = '2027-01-01';

const DEFAULT_LON = 2.7907361870012926;
const DEFAULT_LAT = 49.20642222349894;
const DEFAULT_BUFFER_M = 2000;

function siteContext() {
  const lon = parseFloat(process.env.EE_LON || '', 10) || DEFAULT_LON;
  const lat = parseFloat(process.env.EE_LAT || '', 10) || DEFAULT_LAT;
  const bufferM = parseInt(process.env.EE_BUFFER_M || `${DEFAULT_BUFFER_M}`, 10) || DEFAULT_BUFFER_M;
  const point = ee.Geometry.Point([lon, lat]);
  const roi = point.buffer(bufferM);
  return { lon, lat, bufferM, point, roi };
}

const USER_IGN_SURFACE_TEMPLATE = (process.env.USER_IGN_SURFACE_IMAGE_ID || '').trim();

function maskS2Sr(img) {
  var qa = img.select('QA60');
  var noCloud = qa.bitwiseAnd(1 << 10).eq(0).and(qa.bitwiseAnd(1 << 11).eq(0));
  var scl = img.select('SCL');
  var ok = scl.eq(4).or(scl.eq(5)).or(scl.eq(6)).or(scl.eq(7));
  return img.updateMask(noCloud).updateMask(ok);
}

function s2MedianNdviEvi(geom) {
  var col = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
    .filterBounds(geom)
    .filterDate(T0, T1)
    .filter(ee.Filter.lte('CLOUDY_PIXEL_PERCENTAGE', 70))
    .map(maskS2Sr);
  var med = col.median().clip(geom);
  var ndvi = med.normalizedDifference(['B8', 'B4']).rename('NDVI');
  var r = 0.0001;
  var nir = med.select('B8').multiply(r);
  var red = med.select('B4').multiply(r);
  var blue = med.select('B2').multiply(r);
  var evi = nir.subtract(red)
    .divide(nir.add(red.multiply(6)).subtract(blue.multiply(7.5)).add(1))
    .multiply(2.5)
    .rename('EVI');
  return { rgb: med, ndvi: ndvi, evi: evi };
}

function dwTreeProbMean(geom) {
  var dw = ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(geom)
    .filterDate(T0, T1)
    .select('trees');
  return dw.mean().clip(geom).rename('tree_prob');
}

function s1MedianVhvV(geom) {
  var col = ee.ImageCollection('COPERNICUS/S1_GRD')
    .filterBounds(geom)
    .filterDate(T0, T1)
    .filter(ee.Filter.listContains('transmitterReceiverPolarisation', 'VH'))
    .filter(ee.Filter.eq('instrumentMode', 'IW'));
  var toLin = function (im) {
    var vh = ee.Image(10).pow(im.select('VH').float().divide(10.0)).rename('vh');
    var vv = ee.Image(10).pow(im.select('VV').float().divide(10.0)).rename('vv');
    return vh.addBands(vv).copyProperties(im, ['system:time_start']);
  };
  var med = col.map(toLin).median().clip(geom);
  var ratio = med.select('vh').divide(med.select('vv').max(1e-6)).rename('vh_vv');
  return { vh: med.select('vh'), vv: med.select('vv'), ratio: ratio };
}

function maskL8L9sr(image) {
  var qa = image.select('QA_PIXEL');
  var cloud = qa.bitwiseAnd(1 << 3).eq(0);
  var shadow = qa.bitwiseAnd(1 << 4).eq(0);
  return image.updateMask(cloud).updateMask(shadow);
}

function landsatNdviMedian(geom) {
  var col = ee.ImageCollection('LANDSAT/LC09/C02/T1_L2')
    .merge(ee.ImageCollection('LANDSAT/LC08/C02/T1_L2'))
    .filterBounds(geom)
    .filterDate(T0, T1)
    .map(maskL8L9sr);
  var med = col.median().clip(geom);
  return med.normalizedDifference(['SR_B5', 'SR_B4']).rename('NDVI');
}

function ignRgeAlti(geom) {
  var img = ee.Image('IGN/RGE_ALTI/1M/2_0/FXX').clip(geom);
  return {
    mnt: img.select('MNT'),
    src: img.select('SRC'),
    dst: img.select('DST'),
    slope: ee.Terrain.slope(img.select('MNT')),
    hillshade: ee.Terrain.hillshade(img.select('MNT'), 315, 45)
  };
}

function hydrateUrlFormat(map) {
  ee.data.getTileUrl(map, 0, 0, 0);
  if (!map.urlFormat) throw new Error('urlFormat EE manquant');
  return map.urlFormat;
}

/**
 * @param {import('@google/earthengine').Image|import('@google/earthengine').Feature|import('@google/earthengine').FeatureCollection|import('@google/earthengine').ImageCollection} eeObject
 * @param {Record<string, unknown>} visParams
 */
function getMapUrlFormat(eeObject, visParams) {
  return new Promise((resolve, reject) => {
    eeObject.getMap(visParams || {}, (map, err) => {
      if (err) return reject(err);
      try {
        resolve(hydrateUrlFormat(map));
      } catch (e) {
        reject(e);
      }
    });
  });
}

/**
 * @returns {Promise<{ center: [number, number], zoom: number, bounds: [[number, number], [number, number]], layers: Array<{ id: string, name: string, tileUrl: string, opacity: number, visible: boolean, zIndex: number }> }>}
 */
async function buildMapSession() {
  const { lon, lat, bufferM, point, roi } = siteContext();
  const USER_IGN_SURFACE_IMAGE_ID = USER_IGN_SURFACE_TEMPLATE;
  const woodPal = ['f7f7f7', 'd9f0d1', '7fbc41', '2d731d', '#0d3d0d'];

  const s2 = s2MedianNdviEvi(roi);
  const dwTrees = dwTreeProbMean(roi);
  const s1 = s1MedianVhvV(roi);
  const lsNdvi = landsatNdviMedian(roi);
  const ign = ignRgeAlti(roi);

  /** @type {Array<{ id: string, name: string, eeObject: unknown, vis: Record<string, unknown>, opacity: number, visible: boolean }>} */
  const stack = [
    { id: 's2-ndvi', name: '1 — NDVI médian S2 (2025–2026)', eeObject: s2.ndvi, vis: { min: 0.1, max: 0.88, palette: woodPal }, opacity: 0.92, visible: true },
    { id: 's2-evi', name: '2 — EVI médian S2 (2025–2026)', eeObject: s2.evi, vis: { min: 0, max: 0.85, palette: ['#5c4033', '#a3d95c', '#1a5c1a'] }, opacity: 0.88, visible: false },
    { id: 's2-rgb', name: 'RGB S2 médian', eeObject: s2.rgb, vis: { bands: ['B4', 'B3', 'B2'], min: 0, max: 2800 }, opacity: 1, visible: false },
    { id: 'dw-trees', name: '3 — Dynamic World P(arbre), moy. 2025–2026 (10 m)', eeObject: dwTrees, vis: { min: 0.05, max: 0.85, palette: ['#fdf7e7', '#5b8f22', '#1d3d10'] }, opacity: 0.88, visible: true },
    { id: 's1-ratio', name: '4 — S1 VH/VV médian (proxy structure radar, 2025–2026)', eeObject: s1.ratio, vis: { min: 0.05, max: 0.6, palette: ['#2c1810', '#c2a068', '#4a90d9'] }, opacity: 0.82, visible: false },
    { id: 'ls-ndvi', name: '5 — NDVI médian Landsat 8/9 (2025–2026)', eeObject: lsNdvi, vis: { min: 0.1, max: 0.85, palette: woodPal }, opacity: 0.85, visible: false },
    { id: 'ign-mnt', name: '6 — IGN RGE ALTI MNT 1 m', eeObject: ign.mnt, vis: { min: 60, max: 220, palette: ['#2d5016', '#5a8a3a', '#c4c4a8', '#a89f91'] }, opacity: 0.9, visible: true },
    { id: 'ign-hill', name: 'Omnibrage MNT IGN', eeObject: ign.hillshade, vis: { min: 0, max: 255 }, opacity: 1, visible: true },
    { id: 'ign-slope', name: '7 — Pente terrain (deriv. MNT IGN)', eeObject: ign.slope, vis: { min: 0, max: 28, palette: ['#f7f7f7', '#d9a441', '#8b2500'] }, opacity: 0.75, visible: false },
    { id: 'ign-src', name: '8 — IGN RGE ALTI SRC', eeObject: ign.src, vis: {}, opacity: 0.65, visible: false }
  ];

  if (USER_IGN_SURFACE_IMAGE_ID) {
    const chm = ee.Image(USER_IGN_SURFACE_IMAGE_ID).clip(roi);
    stack.push({
      id: 'user-chm',
      name: '9 — CHM / MNS perso (asset)',
      eeObject: chm,
      vis: { min: 0, max: 40, palette: ['#fff7ea', '#2d8628', '#0d3d0d'] },
      opacity: 0.9,
      visible: false
    });
  }

  stack.push({
    id: 'gps-point',
    name: '0 — Point GPS',
    eeObject: ee.Feature(point, { name: 'Point GPS (WGS84)' }),
    vis: { color: 'FF0022', pointSize: 12 },
    opacity: 1,
    visible: true
  });

  const layers = [];
  let z = 0;
  for (const row of stack) {
    const tileUrl = await getMapUrlFormat(row.eeObject, row.vis);
    layers.push({
      id: row.id,
      name: row.name,
      tileUrl,
      opacity: row.opacity,
      visible: row.visible,
      zIndex: z++
    });
  }

  const boundsInfo = await new Promise((resolve, reject) => {
    roi.bounds().getInfo((info, err) => (err ? reject(err) : resolve(info)));
  });
  const coords = boundsInfo.coordinates[0];
  const xs = coords.map((c) => c[0]);
  const ys = coords.map((c) => c[1]);
  const west = Math.min(...xs);
  const east = Math.max(...xs);
  const south = Math.min(...ys);
  const north = Math.max(...ys);

  return {
    meta: {
      period: [T0, T1],
      bufferMeters: bufferM,
      lon,
      lat,
      userAsset: USER_IGN_SURFACE_IMAGE_ID || null
    },
    center: [lat, lon],
    zoom: 13,
    bounds: [
      [south, west],
      [north, east]
    ],
    layers
  };
}

module.exports = { buildMapSession, siteContext, T0, T1 };
