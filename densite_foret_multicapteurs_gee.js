/**
 * densite_foret_multicapteurs_gee.js
 *
 * Croissance saisonnière (fin hiver → période actuelle) : **Δ indices agronomiques** sur S2
 * (+ Δ Dynamic World arbres, Δ NDVI Landsat, Δ rapport radar S1).
 * Palette Δ : rouge (forte baisse) → jaune (faible variation) → vert (forte hausse / « accélération » verte).
 *
 * Panneau **« Légende / stretch »** : réglage min / max / opacité. Le **stretch** associe toujours la
 * couleur rouge au **curseur minimum** et le **vert au maximum** ; les valeurs **en dehors** de [min,max]
 * prennent la **couleur de la borne** (sous le min → même teinte que le min, au-dessus du max → même teinte que le max).
 *
 * **Dynamic World Δ** : un curseur fixe la P(arbre) **actuelle** minimum ; au-dessous le pixel reste transparent
 * (pour ne pas colorier champs/villes avec le Δ alors que DW n’est pas arboré à cette date).
 *
 * `filterDate` : fin **excluse** — AUJOURD_HUI_EXCLUSIVE = lendemain du jour d’analyse.
 */

var POINT_GPS_WGS84 = [2.7907361870012926, 49.20642222349894];
var point = ee.Geometry.Point(POINT_GPS_WGS84);
var roi = point.buffer(2000);

var FIN_HIVER_DEB = '2026-03-01';
var FIN_HIVER_FIN = '2026-03-24';
var AUJOURD_HUI_EXCLUSIVE = '2026-04-29';
var PRINTEMPS_RECENT_DEB = '2026-04-01';

var USER_IGN_SURFACE_IMAGE_ID = '';

/** Indices 0→4 : valeur **min curseur→rouge**, **max curseur→vert** ; points intermédiaires sur l’échelle Δ */
var PALETTE_DELTA = ['#a50026', '#f46d43', '#fee08b', '#a6d96a', '#1a9850'];

/**
 * Δ en RGB ; `probMaskOptional` (image binaire EE) intersecte le masque (ex. P(arbre) actuelle ≥ seuil).
 */
function deltaRgbSaturateExtents(singleBand, vmin, vmax, probMaskOptional) {
  var v = ee.Image(singleBand).float();
  if (probMaskOptional !== undefined && probMaskOptional !== null) {
    v = v.updateMask(probMaskOptional);
  }
  var lo = ee.Number(vmin);
  var hi = ee.Number(vmax);
  var vSat = v.clamp(lo, hi);
  return vSat.visualize({
    min: vmin,
    max: vmax,
    palette: PALETTE_DELTA,
    forceRgbOutput: true
  });
}

/** Raster Δ à partir de l’entrée légende ; pour DW masque avec P(arbre) période actuelle (voir slider). */
function buildRgbForDelta(ent, mn, mx, dwTreeProbMinJs) {
  var maskDw = ent.id === 'dw' ? dwAct.gte(ee.Number(dwTreeProbMinJs)) : null;
  return deltaRgbSaturateExtents(ent.image, mn, mx, maskDw);
}

function printMeanStd(img, geom, scale, titre) {
  print(titre, img.reduceRegion({
    reducer: ee.Reducer.mean().combine({ reducer2: ee.Reducer.stdDev(), sharedInputs: true }),
    geometry: geom,
    scale: scale,
    maxPixels: 1e9,
    tileScale: 2
  }));
}

function maskS2Sr(img) {
  var qa = img.select('QA60');
  var noCloud = qa.bitwiseAnd(1 << 10).eq(0).and(qa.bitwiseAnd(1 << 11).eq(0));
  var scl = img.select('SCL');
  var ok = scl.eq(4).or(scl.eq(5)).or(scl.eq(6)).or(scl.eq(7));
  return img.updateMask(noCloud).updateMask(ok);
}

function s2MedianComposite(geom, deb, fin) {
  var col = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
    .filterBounds(geom)
    .filterDate(deb, fin)
    .filter(ee.Filter.lte('CLOUDY_PIXEL_PERCENTAGE', 85))
    .map(maskS2Sr);
  return { med: col.median().clip(geom), nb: col.size() };
}

/**
 * Indices « usuels » sur un composite médian S2 (réflectances BOA × 1e-4).
 * Bandes : NDVI, EVI, SAVI, OSAVI, MSAVI2, GNDVI, NDMI, NDRE, NDWI_McF, CIgreen
 */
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
  var msavi2 = t.subtract(
    t.pow(2).subtract(nir.subtract(red).multiply(8)).max(0).sqrt()
  ).divide(2).rename('MSAVI2');

  var gndvi = nir.subtract(green).divide(nir.add(green)).rename('GNDVI');
  var ndmi = nir.subtract(swir).divide(nir.add(swir)).rename('NDMI');
  var ndre = nir.subtract(re).divide(nir.add(re)).rename('NDRE');
  var ndwiMcf = green.subtract(nir).divide(green.add(nir)).rename('NDWI_McF');
  var ciGreen = nir.divide(green).subtract(1).rename('CIgreen');

  return ee.Image.cat([ndvi, evi, savi, osavi, msavi2, gndvi, ndmi, ndre, ndwiMcf, ciGreen]).float();
}

function dwTreesMeanBetween(geom, deb, fin) {
  return ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(geom)
    .filterDate(deb, fin)
    .select('trees')
    .mean()
    .clip(geom)
    .rename('tree_prob');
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
    hillshade: ee.Terrain.hillshade(img.select('MNT'), 315, 45)
  };
}

function printIgnEtLidarHdAuPoint(pt) {
  var p93 = ee.Geometry(pt).transform('EPSG:2154');
  var xy = ee.List(p93.coordinates());
  var e = ee.Number(xy.get(0));
  var n = ee.Number(xy.get(1));
  var iEk = e.divide(1000).floor();
  var iNk = n.divide(1000).floor();
  print('════════ Repérage IGN / LiDAR HD pour le point GPS ════════');
  print('1) WGS84 (deg) :', pt);
  print('2) Lambert‑93 (m) :', { E: e, N: n });
  print('3) Indices grille km (dalles ~1 km LiDAR HD) :', { indice_E_km: iEk, indice_N_km: iNk });
  var ign1 = ee.Image('IGN/RGE_ALTI/1M/2_0/FXX');
  print('4) RGE ALTI 1 m au point (MNT, SRC, DST) :',
    ign1.select(['MNT', 'SRC', 'DST']).reduceRegion({
      reducer: ee.Reducer.first(),
      geometry: pt.buffer(1.5),
      scale: 1,
      maxPixels: 1e6
    }));
  var adm = ee.FeatureCollection('FAO/GAUL/2015/level2')
    .filterBounds(p93.buffer(4000))
    .limit(8);
  print('5) Unités ADM2 (GAUL) intersectant le point :', adm);
  print('6) Tuiles COPC : voir lidar_hd_copc_urls.txt (0684_6901 …)');
  print('7) Code Editor EE ne lit pas les .laz → CHM importé via USER_IGN_SURFACE_IMAGE_ID');
}

// ═══ Composites ═══════════════════════════════════════════════════════════
var s2Hi = s2MedianComposite(roi, FIN_HIVER_DEB, FIN_HIVER_FIN);
var s2Act = s2MedianComposite(roi, PRINTEMPS_RECENT_DEB, AUJOURD_HUI_EXCLUSIVE);

var idxHi = s2AgronomicIndices(s2Hi.med);
var idxAct = s2AgronomicIndices(s2Act.med);

var maskCommon = idxHi.mask().and(idxAct.mask());
var deltaS2 = idxAct.subtract(idxHi).updateMask(maskCommon);

var nameS2 = ['NDVI', 'EVI', 'SAVI', 'OSAVI', 'MSAVI2', 'GNDVI', 'NDMI', 'NDRE', 'NDWI_McF', 'CIgreen'];
var defaultsS2 = {
  NDVI: { min: -0.15, max: 0.42 },
  EVI: { min: -0.12, max: 0.35 },
  SAVI: { min: -0.14, max: 0.4 },
  OSAVI: { min: -0.14, max: 0.38 },
  MSAVI2: { min: -0.18, max: 0.48 },
  GNDVI: { min: -0.14, max: 0.38 },
  NDMI: { min: -0.18, max: 0.22 },
  NDRE: { min: -0.15, max: 0.25 },
  NDWI_McF: { min: -0.2, max: 0.15 },
  CIgreen: { min: -0.35, max: 0.9 }
};

var dwHi = dwTreesMeanBetween(roi, FIN_HIVER_DEB, FIN_HIVER_FIN);
var dwAct = dwTreesMeanBetween(roi, PRINTEMPS_RECENT_DEB, AUJOURD_HUI_EXCLUSIVE);
var dDw = dwAct.subtract(dwHi).rename('delta_trees').updateMask(dwHi.mask().and(dwAct.mask()));

var s1Hi = s1MedianRatioBetween(roi, FIN_HIVER_DEB, FIN_HIVER_FIN);
var s1Act = s1MedianRatioBetween(roi, PRINTEMPS_RECENT_DEB, AUJOURD_HUI_EXCLUSIVE);
var dS1 = s1Act.subtract(s1Hi).rename('delta_VH_VV').updateMask(s1Hi.mask().and(s1Act.mask()));

var lsHi = landsatNdviMedian(roi, FIN_HIVER_DEB, FIN_HIVER_FIN);
var lsAct = landsatNdviMedian(roi, PRINTEMPS_RECENT_DEB, AUJOURD_HUI_EXCLUSIVE);
var dLs = lsAct.subtract(lsHi).rename('delta_NDVI_LS').updateMask(lsHi.mask().and(lsAct.mask()));

var ign = ignRgeAlti(roi);

var woodPal = ['f7f7f7', 'd9f0d1', '7fbc41', '2d731d', '#0d3d0d'];

/** Entrées pour la légende interactive : { id, label, eeImage, vis, layerRef rempli après add } */
var legendEntries = [];

function visDelta(def) {
  return { min: def.min, max: def.max, palette: PALETTE_DELTA };
}

function pushEntry(id, label, img, def) {
  legendEntries.push({
    id: id,
    label: label,
    image: img,
    vis: visDelta(def),
    defaultVis: def,
    opacity: 0.92
  });
}

nameS2.forEach(function (key) {
  pushEntry('s2_' + key, 'Δ S2 ' + key, deltaS2.select(key), defaultsS2[key]);
});
pushEntry('dw', 'Δ Dynamic World P(arbre)', dDw, { min: -0.15, max: 0.25 });
pushEntry('s1', 'Δ S1 VH/VV (ratio)', dS1, { min: -0.12, max: 0.15 });
pushEntry('ls', 'Δ Landsat NDVI', dLs, { min: -0.12, max: 0.28 });

// ═══ Carte : couches Δ en premier (contrôlées par le panneau) ═════════════════
Map.centerObject(roi, 13);

legendEntries.forEach(function (e, i) {
  e.layer = Map.addLayer(
    deltaRgbSaturateExtents(e.image, e.vis.min, e.vis.max),
    null,
    e.label,
    i === 0,
    e.opacity
  );
});

var selectLayer = ui.Select({
  items: legendEntries.map(function (e) {
    return e.label;
  }),
  value: legendEntries[0].label,
  style: { stretch: 'horizontal' }
});

var sliderMin = ui.Slider({
  min: -0.6,
  max: 0.6,
  value: legendEntries[0].vis.min,
  step: 0.01,
  style: { stretch: 'horizontal' }
});

var sliderMax = ui.Slider({
  min: -0.6,
  max: 0.8,
  value: legendEntries[0].vis.max,
  step: 0.01,
  style: { stretch: 'horizontal' }
});

var sliderOpacity = ui.Slider({
  min: 0,
  max: 1,
  value: 0.92,
  step: 0.02,
  style: { stretch: 'horizontal' }
});

function entryByLabel(label) {
  for (var j = 0; j < legendEntries.length; j++) {
    if (legendEntries[j].label === label) {
      return legendEntries[j];
    }
  }
  return legendEntries[0];
}

function applyVisToEntry(ent) {
  var mn = sliderMin.getValue();
  var mx = sliderMax.getValue();
  if (mn >= mx) {
    mx = mn + 0.01;
    sliderMax.setValue(mx);
  }
  ent.vis.min = mn;
  ent.vis.max = mx;
  ent.vis.palette = PALETTE_DELTA;
  ent.opacity = sliderOpacity.getValue();
  var rgb = deltaRgbSaturateExtents(ent.image, mn, mx);
  ent.layer.setEeObject(rgb);
  ent.layer.setOpacity(ent.opacity);
}

function syncSlidersFromEntry(ent) {
  sliderMin.setValue(ent.vis.min);
  sliderMax.setValue(ent.vis.max);
  sliderOpacity.setValue(ent.opacity);
}

selectLayer.onChange(function (label) {
  var ent = entryByLabel(label);
  syncSlidersFromEntry(ent);
  legendEntries.forEach(function (e) {
    e.layer.setShown(e.label === label);
  });
  applyVisToEntry(ent);
});

function currentEntry() {
  return entryByLabel(selectLayer.getValue());
}

sliderMin.onChange(function () {
  applyVisToEntry(currentEntry());
});

sliderMax.onChange(function () {
  applyVisToEntry(currentEntry());
});

sliderOpacity.onChange(function () {
  var ent = currentEntry();
  ent.opacity = sliderOpacity.getValue();
  ent.layer.setOpacity(ent.opacity);
});

var btnReset = ui.Button('Réinit. défaut', function () {
  var ent = currentEntry();
  ent.vis = visDelta(ent.defaultVis);
  ent.opacity = 0.92;
  syncSlidersFromEntry(ent);
  applyVisToEntry(ent);
});

var legendPanel = ui.Panel([
  ui.Label('Légende Δ (ajuster stretch)', { fontWeight: 'bold' }),
  ui.Label('Couleurs hors plage : saturées à rouge (min) ou à vert (max)', { fontSize: '11px' }),
  ui.Label('Couche active', { fontSize: '11px' }),
  selectLayer,
  ui.Label('Minimum (Δ)'),
  sliderMin,
  ui.Label('Maximum (Δ)'),
  sliderMax,
  ui.Label('Opacité'),
  sliderOpacity,
  btnReset
], ui.Panel.Layout.flow('vertical'), { position: 'bottom-left', width: '320px' });

Map.add(legendPanel);

// ═══ Autres couches (hors panneau) ═══════════════════════════════════════════
Map.addLayer(s2Act.med, { bands: ['B4', 'B3', 'B2'], min: 0, max: 2600 }, 'RGB S2 — période actuelle', false);

Map.addLayer(idxHi.select('NDVI'), { min: 0.08, max: 0.72, palette: woodPal }, 'NDVI S2 — fin hiver seul', false, 0.75);
Map.addLayer(idxAct.select('NDVI'), { min: 0.1, max: 0.85, palette: woodPal }, 'NDVI S2 — actuel seul', false, 0.78);

Map.addLayer(s1Act, { min: 0.05, max: 0.65, palette: ['#2c1810', '#daa96a', '#2b6dff'] }, 'S1 VH/VV — actuel (absolu)', false, 0.65);

Map.addLayer(lsAct, { min: 0.1, max: 0.82, palette: woodPal }, 'NDVI Landsat — actuel', false, 0.65);

Map.addLayer(ign.mnt,
  { min: 60, max: 220, palette: ['#2d5016', '#7d9f5c', '#c4c4a8', '#988f82'] },
  'IGN RGE ALTI MNT 1 m',
  false,
  0.72
);
Map.addLayer(ign.hillshade, { min: 0, max: 255 }, '   └─ Omnibrage MNT IGN', false, 1);
Map.addLayer(ign.slope, { min: 0, max: 28, palette: ['#f7f7f7', '#d9a441', '#8b2500'] },
  '   └─ Pente', false, 0.65);
Map.addLayer(ign.src, {}, '   └─ SRC', false, 0.55);

if (USER_IGN_SURFACE_IMAGE_ID) {
  var chm = ee.Image(USER_IGN_SURFACE_IMAGE_ID).clip(roi);
  Map.addLayer(chm, { min: 0, max: 40, palette: ['#fff7ea', '#2d8628', '#0d3d0d'] },
    'CHM / MNS import', false, 0.88);
  printMeanStd(chm, roi, 10, 'Raster perso IGN (1re bande)');
} else {
  print('Option : USER_IGN_SURFACE_IMAGE_ID pour surcouche hauteur depuis LAZ importé.');
}

Map.addLayer(
  ee.Feature(point, { name: 'Point GPS' }),
  { color: 'FF0022', pointSize: 12 },
  '0 — Point GPS',
  true
);

printIgnEtLidarHdAuPoint(point);

print('════════ Fenêtres ════════');
print('Fin hiver :', FIN_HIVER_DEB, '→', FIN_HIVER_FIN);
print('Actuel :', PRINTEMPS_RECENT_DEB, '→', AUJOURD_HUI_EXCLUSIVE);

print('──────── Stats buffer 2 km (Δ principaux) ────────');
printMeanStd(deltaS2.select('NDVI'), roi, 20, 'Δ NDVI');
printMeanStd(deltaS2.select('EVI'), roi, 20, 'Δ EVI');
printMeanStd(deltaS2.select('NDMI'), roi, 20, 'Δ NDMI');
printMeanStd(dDw, roi, 10, 'Δ DW trees');
printMeanStd(dS1, roi, 10, 'Δ S1 ratio');
printMeanStd(dLs, roi, 30, 'Δ Landsat NDVI');

printMeanStd(idxHi.select('NDVI'), roi, 20, 'NDVI fin hiver');
printMeanStd(idxAct.select('NDVI'), roi, 20, 'NDVI actuel');

print('Nb S2 fin hiver :', s2Hi.nb);
print('Nb S2 actuel :', s2Act.nb);
print('Nb DW actuel :',
  ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(roi)
    .filterDate(PRINTEMPS_RECENT_DEB, AUJOURD_HUI_EXCLUSIVE)
    .size());

printMeanStd(ign.mnt, roi, 10, 'IGN MNT (m)');
printMeanStd(ign.slope, roi, 10, 'Pente (°)');
print('IGN SRC (histogramme)', ign.src.reduceRegion({
  reducer: ee.Reducer.frequencyHistogram(),
  geometry: roi,
  scale: 10,
  maxPixels: 1e9,
  tileScale: 2
}));
