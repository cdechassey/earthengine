// ============================================
// SENTINEL-2 FORÊT — DENSITÉ (corrigé pour Code Editor GEE)
// Point : 49.2064°N, 2.7907°E
// ============================================

var point = ee.Geometry.Point([2.7907361870012926, 49.20642222349894]);
var region = point.buffer(2000);

// Harmonized SR est en DN refléctance × 10000 — requis pour EVI / SAVI
var SCALE = 0.0001;

function maskS2SrHarmonized(img) {
  var qa = img.select('QA60');
  var cloud = qa.bitwiseAnd(1 << 10);
  var cirrus = qa.bitwiseAnd(1 << 11);
  var qaClear = cloud.eq(0).and(cirrus.eq(0));
  // SCL : garder végétation / sol clair / eau (pas nuages / ombre / cirrus)
  var scl = img.select('SCL');
  var sclOk = scl.eq(4) // végétation
    .or(scl.eq(5))
    .or(scl.eq(6))
    .or(scl.eq(7)); // non classé parfois acceptable
  return img.updateMask(qaClear).updateMask(sclOk);
}

// Période élargie ; fin du filterDate est EXCLUSE → utiliser le lendemain du dernier jour voulu
var start = '2026-03-01';
var end = '2026-05-01';

var s2Filtered = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
  .filterBounds(region)
  .filterDate(start, end)
  .filter(ee.Filter.lte('CLOUDY_PIXEL_PERCENTAGE', 35))
  .map(maskS2SrHarmonized);

/** Image « vide » (masque 0) avec les bandes minimales si aucune S2 ne correspond. */
function emptyS2Harmonized() {
  var z = ee.Image(0).float();
  return ee.Image.cat(
    z.rename('B2'),
    z.rename('B3'),
    z.rename('B4'),
    z.rename('B5'),
    z.rename('B8'),
    z.rename('QA60'),
    z.rename('SCL')
  ).updateMask(ee.Image(0)).clip(region);
}

// Médiane plus stable qu’une seule scène pour la structure de canopée
var s2 = ee.Image(ee.Algorithms.If(
  s2Filtered.size().gt(0),
  s2Filtered.median().clip(region),
  emptyS2Harmonized()
));

// Bandes en réflectance surface 0–1 (EVI, SAVI, affichage RGB)
var refl = {
  NIR: s2.select('B8').multiply(SCALE),
  RED: s2.select('B4').multiply(SCALE),
  GREEN: s2.select('B3').multiply(SCALE),
  BLUE: s2.select('B2').multiply(SCALE)
};

// NDVI / NDRE / GNDVI : ratio → inchangé si on multiplie num/den par la même constante
var ndvi = s2.normalizedDifference(['B8', 'B4']).rename('NDVI');

// EVI (coeffs pour réflexions 0–1)
var evi = refl.NIR.subtract(refl.RED)
  .divide(refl.NIR.add(refl.RED.multiply(6))
    .subtract(refl.BLUE.multiply(7.5))
    .add(1))
  .multiply(2.5)
  .rename('EVI');

var ndre = s2.normalizedDifference(['B8', 'B5']).rename('NDRE');
var gndvi = s2.normalizedDifference(['B8', 'B3']).rename('GNDVI');

// SAVI (L = 0.5 pour réflexions 0–1)
var savi = refl.NIR.subtract(refl.RED)
  .divide(refl.NIR.add(refl.RED).add(0.5))
  .multiply(1.5)
  .rename('SAVI');

// Grille 5 classes (faible → très dense), basée sur NDVI typique tempéré
var classes = ndvi
  .where(ndvi.lt(0.25), 1)
  .where(ndvi.gte(0.25).and(ndvi.lt(0.45)), 2)
  .where(ndvi.gte(0.45).and(ndvi.lt(0.60)), 3)
  .where(ndvi.gte(0.60).and(ndvi.lt(0.75)), 4)
  .where(ndvi.gte(0.75), 5)
  .rename('classe_densite');

// Hansen : couvert arboré 2000 (% couronne) — 30 m (référence structure forêt)
var hansen = ee.Image('UMD/hansen/global_forest_change_2024_v1_12');
var treeCover = hansen.select('treecover2000').clip(region).rename('treecover2000');

Map.centerObject(region, 14);

// Couvert couronne 2000 (référence « biomasse structurée »)
Map.addLayer(treeCover, {
  min: 0,
  max: 100,
  palette: ['f7f7f7', 'ccebc5', '7fbc41', '#4d9221', '#276419']
}, 'Densité/Hansen — treecover2000 (%)', true, 0.85);

// NDVI avec palette type forêt
var paletteForet = [
  '8B4513', 'D2691E', 'CD853F', '228B22', '006400', '004d00', '003300'
];
Map.addLayer(ndvi, {
  min: 0.15,
  max: 0.85,
  palette: paletteForet
}, 'NDVI (proxy densité canopée)', true, 0.95);

Map.addLayer(classes, {
  min: 1,
  max: 5,
  palette: ['8B4513', 'D2691E', 'CD853F', '228B22', '003300']
}, 'Classes densité (NDVI)', false, 0.9);

Map.addLayer(evi, {
  min: 0,
  max: 0.85,
  palette: ['brown', 'tan', 'lightgreen', 'green', 'darkgreen', 'navy']
}, 'EVI (forêt dense)', false);

Map.addLayer(ndre, {
  min: 0.1,
  max: 0.55,
  palette: ['white', 'yellow', 'lime', 'green', 'darkgreen', 'black']
}, 'NDRE (chlorophylle)', false);

Map.addLayer(s2, {
  bands: ['B4', 'B3', 'B2'],
  min: 0,
  max: 3500
}, 'RGB référence', false);

Map.addLayer(s2, {
  bands: ['B8', 'B4', 'B3'],
  min: 0,
  max: 4500
}, 'Fausse couleur IR', false);

// ----- Stats
print('Scènes retenues dans la fenêtre :', s2Filtered.size());
print('Échantillon collection (0 ou 1 élément) :', s2Filtered.limit(1));

print('NDVI moy / écart-type (région) :', ndvi.reduceRegion({
  reducer: ee.Reducer.mean().combine({
    reducer2: ee.Reducer.stdDev(),
    sharedInputs: true
  }),
  geometry: region,
  scale: 20,
  maxPixels: 1e9
}));

print('Hansen treecover2000 (moy) :', treeCover.reduceRegion({
  reducer: ee.Reducer.mean().combine({
    reducer2: ee.Reducer.stdDev(),
    sharedInputs: true
  }),
  geometry: region,
  scale: 30,
  maxPixels: 1e9
}));
