/**
 * densite_foret_multicapteurs_gee.js
 *
 * Croissance saisonnière (fin hiver → période actuelle) : **Δ indices agronomiques** sur S2
 * (+ Δ Dynamic World arbres+arbustif+vég.&nbsp;inondée, Δ NDVI Landsat, Δ rapport radar S1).
 * Palette Δ : rouge (forte baisse) → jaune (faible variation) → vert (forte hausse / « accélération » verte).
 *
 * Panneau **« Légende / stretch »** : réglage min / max / opacité. Le **stretch** associe toujours la
 * couleur rouge au **curseur minimum** et le **vert au maximum** ; les valeurs **en dehors** de [min,max]
 * prennent la **couleur de la borne** (sous le min → même teinte que le min, au-dessus du max → même teinte que le max).
 *
 * **Dynamic World** : les bandes sont des **probabilités posterieures du modèle** (0 à 1) par pixel,
 * pas une densité biométrique mesurée in situ. Pour un rendu lisible et proche d’usage courant (`%`),
 * on utilise la **somme** `P(trees)+P(shrub_and_scrub)+P(flooded_vegetation)` puis **`× 100`** (%) pour le seuil masque ;
 * le **Δ entre fenêtre hiver et printemps**
 * en **points de pourcentage** (pp) = différence entre deux pourcentages. Rappel : cela reflète la
 * sémantique du modèle (vue satellitaire), pas une valeur terrain réglementaire.
 *
 * **Plages** : défaut = fin mars (hiver) / avril (printemps), comme avant ; **MM‑JJ** éditables + année,
 * puis « Appliquer les plages ». Sélecteur d’année relance aussi le calcul avec les MM‑JJ courants.
 */

var POINT_GPS_WGS84 = [2.7907361870012926, 49.20642222349894];
var point = ee.Geometry.Point(POINT_GPS_WGS84);
var roi = point.buffer(2000);

/**
 * Suffixes **MM-JJ** (année = sélecteur) — défaut = anciennes valeurs en dur du script.
 * Fins exclusives EE : `*_FinExcl` = lendemain du dernier jour voulu (ex. 24 → couvre jusqu’au 23 inclus).
 */
var DATE_FIN_HIVER_DEB_DEF = '03-01';
var DATE_FIN_HIVER_FIN_EXCL_DEF = '03-24';
var DATE_PRINTEMPS_DEB_DEF = '04-01';
var DATE_PRINTEMPS_FIN_EXCL_DEF = '04-29';

function seasonDatesForYear(year, seasonMd) {
  var y = String(year);
  var md = seasonMd || {};
  var fh = (md.finHiverDeb && String(md.finHiverDeb).trim()) || DATE_FIN_HIVER_DEB_DEF;
  var fhex = (md.finHiverFinExcl && String(md.finHiverFinExcl).trim()) || DATE_FIN_HIVER_FIN_EXCL_DEF;
  var pd = (md.printempsDeb && String(md.printempsDeb).trim()) || DATE_PRINTEMPS_DEB_DEF;
  var pex = (md.printempsFinExcl && String(md.printempsFinExcl).trim()) || DATE_PRINTEMPS_FIN_EXCL_DEF;
  return {
    finHiverDeb: y + '-' + fh,
    finHiverFinExcl: y + '-' + fhex,
    printempsDeb: y + '-' + pd,
    printempsFinExcl: y + '-' + pex
  };
}

/** État saisonnier Δ + couches auxiliaires (recalculé année / plages). */
function computeSeasonState(geom, year, seasonMd) {
  var d = seasonDatesForYear(year, seasonMd);
  var s2Hi = s2MedianComposite(geom, d.finHiverDeb, d.finHiverFinExcl);
  var s2Act = s2MedianComposite(geom, d.printempsDeb, d.printempsFinExcl);
  var idxHi = s2AgronomicIndices(s2Hi.med);
  var idxAct = s2AgronomicIndices(s2Act.med);
  var maskCommon = idxHi.mask().and(idxAct.mask());
  var deltaS2 = idxAct.subtract(idxHi).updateMask(maskCommon);

  var dwHi = dwTreesMeanBetween(geom, d.finHiverDeb, d.finHiverFinExcl);
  var dwAct = dwTreesMeanBetween(geom, d.printempsDeb, d.printempsFinExcl);
  var dDw = dwAct.subtract(dwHi).rename('delta_trees').updateMask(dwHi.mask().and(dwAct.mask()));

  var s1Hi = s1MedianRatioBetween(geom, d.finHiverDeb, d.finHiverFinExcl);
  var s1Act = s1MedianRatioBetween(geom, d.printempsDeb, d.printempsFinExcl);
  var dS1 = s1Act.subtract(s1Hi).rename('delta_VH_VV').updateMask(s1Hi.mask().and(s1Act.mask()));

  var lsHi = landsatNdviMedian(geom, d.finHiverDeb, d.finHiverFinExcl);
  var lsAct = landsatNdviMedian(geom, d.printempsDeb, d.printempsFinExcl);
  var dLs = lsAct.subtract(lsHi).rename('delta_NDVI_LS').updateMask(lsHi.mask().and(lsAct.mask()));

  return {
    year: year,
    dates: d,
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
    dLs: dLs
  };
}

var USER_IGN_SURFACE_IMAGE_ID = '';
var currentSeasonState = null;

/** Indices 0→4 : valeur **min curseur→rouge**, **max curseur→vert** ; points intermédiaires sur l’échelle Δ */
var PALETTE_DELTA = ['#a50026', '#f46d43', '#fee08b', '#a6d96a', '#1a9850'];

/**
 * Δ en RGB ; `probMaskOptional` intersecte le masque (somme DW bois/actuelle ≥ seuil).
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

/** Masque Δ DW : seuil lu en **% somme prob. printemps** (0–100) ; interne EE = /100 pour comparer à `dwAct`. */
function buildRgbForDelta(ent, mn, mx, dwTreeProbMinPct) {
  var maskDw = null;
  if (ent.id === 'dw' && currentSeasonState) {
    maskDw = currentSeasonState.dwAct.gte(ee.Number(dwTreeProbMinPct).divide(100));
  }
  return deltaRgbSaturateExtents(ent.image, mn, mx, maskDw);
}

function bindLegendImages(state) {
  legendEntries.forEach(function (e) {
    if (e.bandKey) e.image = state.deltaS2.select(e.bandKey);
    /** Δ en pp = (P_printemps − P_hiver) × 100 — même carte qu’avec probas 0–1, échelle % */
    else if (e.id === 'dw') {
      e.image = state.dDw.multiply(100).rename('DW_delta_pp');
    }
    else if (e.id === 's1') e.image = state.dS1;
    else if (e.id === 'ls') e.image = state.dLs;
  });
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

function dwWoodProbImage(im) {
  return im.select('trees')
    .add(im.select('shrub_and_scrub'))
    .add(im.select('flooded_vegetation'))
    .rename('tree_prob');
}

function dwTreesMeanBetween(geom, deb, fin) {
  return ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(geom)
    .filterDate(deb, fin)
    .map(dwWoodProbImage)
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

/** Années disponibles dans le sélecteur (ajuster selon besoin). Dynamic World depuis ~été 2020. */
var ANNEE_DEFAUT = 2026;
var ANNEES_DISPONIBLES = [2020, 2021, 2022, 2023, 2024, 2025, 2026];

var ign = ignRgeAlti(roi);
var woodPal = ['f7f7f7', 'd9f0d1', '7fbc41', '2d731d', '#0d3d0d'];

/** Entrées légende : `bandKey` pour S2, sinon id dw / s1 / ls */
var legendEntries = [];

function visDelta(def) {
  return { min: def.min, max: def.max, palette: PALETTE_DELTA };
}

nameS2.forEach(function (key) {
  legendEntries.push({
    bandKey: key,
    id: 's2_' + key,
    label: 'Δ S2 ' + key,
    image: null,
    vis: visDelta(defaultsS2[key]),
    defaultVis: defaultsS2[key],
    opacity: 0.92
  });
});
legendEntries.push({
  id: 'dw',
  label: 'Δ DW P(arbres, arbustif, vég. inondée) — pts de % (posterior modèle)',
  image: null,
  vis: visDelta({ min: -15, max: 28 }),
  defaultVis: { min: -15, max: 28 },
  opacity: 0.92
});
legendEntries.push({
  id: 's1',
  label: 'Δ S1 VH/VV (ratio)',
  image: null,
  vis: visDelta({ min: -0.12, max: 0.15 }),
  defaultVis: { min: -0.12, max: 0.15 },
  opacity: 0.92
});
legendEntries.push({
  id: 'ls',
  label: 'Δ Landsat NDVI',
  image: null,
  vis: visDelta({ min: -0.12, max: 0.28 }),
  defaultVis: { min: -0.12, max: 0.28 },
  opacity: 0.92
});

currentSeasonState = computeSeasonState(roi, ANNEE_DEFAUT, null);
bindLegendImages(currentSeasonState);

// ═══ Carte : couches Δ en premier (contrôlées par le panneau) ═════════════════
Map.centerObject(roi, 13);

/** Masque carte : seuil minimal sur **% somme prob. DW** (fenêtre printemps), 0 à 80 %. */
var DW_SPRING_PROBA_MIN_PCENT = 60;
var sliderDwTreeProb = ui.Slider({
  min: 0,
  max: 80,
  value: DW_SPRING_PROBA_MIN_PCENT,
  step: 1,
  style: { stretch: 'horizontal' }
});

var selectYear = ui.Select({
  items: ANNEES_DISPONIBLES.map(function (y) {
    return String(y);
  }),
  value: String(ANNEE_DEFAUT),
  style: { stretch: 'horizontal' }
});

var tbFinHiverDeb = ui.Textbox({
  placeholder: DATE_FIN_HIVER_DEB_DEF,
  value: DATE_FIN_HIVER_DEB_DEF,
  style: { stretch: 'horizontal' }
});
var tbFinHiverFinExcl = ui.Textbox({
  placeholder: DATE_FIN_HIVER_FIN_EXCL_DEF,
  value: DATE_FIN_HIVER_FIN_EXCL_DEF,
  style: { stretch: 'horizontal' }
});
var tbPrintempsDeb = ui.Textbox({
  placeholder: DATE_PRINTEMPS_DEB_DEF,
  value: DATE_PRINTEMPS_DEB_DEF,
  style: { stretch: 'horizontal' }
});
var tbPrintempsFinExcl = ui.Textbox({
  placeholder: DATE_PRINTEMPS_FIN_EXCL_DEF,
  value: DATE_PRINTEMPS_FIN_EXCL_DEF,
  style: { stretch: 'horizontal' }
});

function seasonMdFromTextboxes() {
  return {
    finHiverDeb: tbFinHiverDeb.getValue().trim() || DATE_FIN_HIVER_DEB_DEF,
    finHiverFinExcl: tbFinHiverFinExcl.getValue().trim() || DATE_FIN_HIVER_FIN_EXCL_DEF,
    printempsDeb: tbPrintempsDeb.getValue().trim() || DATE_PRINTEMPS_DEB_DEF,
    printempsFinExcl: tbPrintempsFinExcl.getValue().trim() || DATE_PRINTEMPS_FIN_EXCL_DEF
  };
}

function redrawAllDeltaLayers() {
  legendEntries.forEach(function (e) {
    var rgb = buildRgbForDelta(e, e.vis.min, e.vis.max, sliderDwTreeProb.getValue());
    e.layer.setEeObject(rgb);
    e.layer.setOpacity(e.opacity);
  });
}

legendEntries.forEach(function (e, i) {
  e.layer = Map.addLayer(
    buildRgbForDelta(e, e.vis.min, e.vis.max, sliderDwTreeProb.getValue()),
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
  min: -100,
  max: 100,
  value: legendEntries[0].vis.min,
  step: 0.01,
  style: { stretch: 'horizontal' }
});

var sliderMax = ui.Slider({
  min: -100,
  max: 100,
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
  var rgb = buildRgbForDelta(ent, mn, mx, sliderDwTreeProb.getValue());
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

sliderDwTreeProb.onChange(function () {
  redrawAllDeltaLayers();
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
  ui.Label(
    'Année + plages MM-JJ (combinées à l’année ci‑dessus). Fins « excl. » = jour EE exclus (comme avant).',
    { fontSize: '11px' }
  ),
  selectYear,
  ui.Label('Fin hiver — début (MM-JJ)', { fontSize: '11px' }),
  tbFinHiverDeb,
  ui.Label('Fin hiver — fin excl. (MM-JJ)', { fontSize: '11px' }),
  tbFinHiverFinExcl,
  ui.Label('Printemps — début (MM-JJ)', { fontSize: '11px' }),
  tbPrintempsDeb,
  ui.Label('Printemps — fin excl. (MM-JJ)', { fontSize: '11px' }),
  tbPrintempsFinExcl,
  ui.Button('Appliquer les plages', function () {
    reloadSeasonFromUi();
  }),
  ui.Label('Couleurs hors plage : saturées à rouge (min) ou à vert (max)', { fontSize: '11px' }),
  ui.Label('Couche Δ active', { fontSize: '11px' }),
  selectLayer,
  ui.Label('Min/max stretch : indices S2 sans unité ; Δ Dynamic World en points de % (pp).', {
    fontSize: '11px'
  }),
  ui.Label('Minimum (Δ)'),
  sliderMin,
  ui.Label('Maximum (Δ)'),
  sliderMax,
  ui.Label('Opacité'),
  sliderOpacity,
  ui.Label(
    'Seuil min somme prob. DW printemps (% sur pixel, masque Δ)',
    { fontSize: '11px' }
  ),
  sliderDwTreeProb,
  btnReset
], ui.Panel.Layout.flow('vertical'), { position: 'bottom-left', width: '360px' });

Map.add(legendPanel);

// ═══ Autres couches (hors panneau) ═══════════════════════════════════════════
var rgbVisS2Spr = { bands: ['B4', 'B3', 'B2'], min: 0, max: 2600 };
var layerRgbS2Spring = Map.addLayer(
  currentSeasonState.s2Act.med,
  rgbVisS2Spr,
  'RGB S2 — fenêtre printemps (année liste)',
  false,
  1
);
var layerNdviWinter = Map.addLayer(
  currentSeasonState.idxHi.select('NDVI'),
  { min: 0.08, max: 0.72, palette: woodPal },
  'NDVI S2 — fin hiver',
  false,
  0.75
);
var layerNdviSpring = Map.addLayer(
  currentSeasonState.idxAct.select('NDVI'),
  { min: 0.1, max: 0.85, palette: woodPal },
  'NDVI S2 — printemps',
  false,
  0.78
);
var layerS1Abs = Map.addLayer(
  currentSeasonState.s1Act,
  { min: 0.05, max: 0.65, palette: ['#2c1810', '#daa96a', '#2b6dff'] },
  'S1 VH/VV — fenêtre printemps',
  false,
  0.65
);
var layerLsAbs = Map.addLayer(
  currentSeasonState.lsAct,
  { min: 0.1, max: 0.82, palette: woodPal },
  'NDVI Landsat — fenêtre printemps',
  false,
  0.65
);

function refreshAuxiliaryLayers(state) {
  layerRgbS2Spring.setEeObject(state.s2Act.med);
  layerRgbS2Spring.setVisParams(rgbVisS2Spr);
  layerNdviWinter.setEeObject(state.idxHi.select('NDVI'));
  layerNdviWinter.setVisParams({ min: 0.08, max: 0.72, palette: woodPal });
  layerNdviSpring.setEeObject(state.idxAct.select('NDVI'));
  layerNdviSpring.setVisParams({ min: 0.1, max: 0.85, palette: woodPal });
  layerS1Abs.setEeObject(state.s1Act);
  layerS1Abs.setVisParams({ min: 0.05, max: 0.65, palette: ['#2c1810', '#daa96a', '#2b6dff'] });
  layerLsAbs.setEeObject(state.lsAct);
  layerLsAbs.setVisParams({ min: 0.1, max: 0.82, palette: woodPal });
}

function reloadSeasonFromUi() {
  var y = parseInt(selectYear.getValue(), 10);
  currentSeasonState = computeSeasonState(roi, y, seasonMdFromTextboxes());
  bindLegendImages(currentSeasonState);
  redrawAllDeltaLayers();
  refreshAuxiliaryLayers(currentSeasonState);
}

selectYear.onChange(function () {
  reloadSeasonFromUi();
});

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

print('════════ Fenêtre calendaires (identiques chaque année, année = liste) ════════');
var _d = currentSeasonState.dates;
print('Fin hiver :', _d.finHiverDeb, '→', _d.finHiverFinExcl, '(fin excl.)');
print('Printemps comparé :', _d.printempsDeb, '→', _d.printempsFinExcl, '(fin excl.)');
print('Année courante carte :', currentSeasonState.year);

print('──────── Stats buffer 2 km (Δ principaux) — même année que la liste ────────');
printMeanStd(currentSeasonState.deltaS2.select('NDVI'), roi, 20, 'Δ NDVI');
printMeanStd(currentSeasonState.deltaS2.select('EVI'), roi, 20, 'Δ EVI');
printMeanStd(currentSeasonState.deltaS2.select('NDMI'), roi, 20, 'Δ NDMI');
printMeanStd(
  currentSeasonState.dDw.multiply(100).rename('DW_delta_pp'),
  roi,
  10,
  'Δ DW P(arbres, arbustif, vég. inondée) — points de % (pp)'
);
printMeanStd(currentSeasonState.dS1, roi, 10, 'Δ S1 ratio');
printMeanStd(currentSeasonState.dLs, roi, 30, 'Δ Landsat NDVI');

printMeanStd(currentSeasonState.idxHi.select('NDVI'), roi, 20, 'NDVI fin hiver');
printMeanStd(currentSeasonState.idxAct.select('NDVI'), roi, 20, 'NDVI printemps');

print('Nb S2 fin hiver :', currentSeasonState.s2Hi.nb);
print('Nb S2 fenêtre printemps :', currentSeasonState.s2Act.nb);
print(
  'Nb DW fenêtre printemps :',
  ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(roi)
    .filterDate(_d.printempsDeb, _d.printempsFinExcl)
    .size()
);

printMeanStd(ign.mnt, roi, 10, 'IGN MNT (m)');
printMeanStd(ign.slope, roi, 10, 'Pente (°)');
print('IGN SRC (histogramme)', ign.src.reduceRegion({
  reducer: ee.Reducer.frequencyHistogram(),
  geometry: roi,
  scale: 10,
  maxPixels: 1e9,
  tileScale: 2
}));
