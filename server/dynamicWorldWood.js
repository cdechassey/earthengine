'use strict';

const { ee } = require('./eeAuth');

/**
 * Arbres + végétation arbustive (shrub/scrub) + végétation inondée (dont mangrove).
 * Somme des probabilités postérieures (classes mutuellement exclusives, valeur ≤ 1).
 */
function mapDwWoodProb(img) {
  return img
    .select('trees')
    .add(img.select('shrub_and_scrub'))
    .add(img.select('flooded_vegetation'))
    .rename('tree_prob');
}

function dwWoodMeanBetween(geom, deb, fin) {
  var col = ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(geom)
    .filterDate(deb, fin)
    .map(mapDwWoodProb);
  var meanImg = col.mean().clip(geom).rename('tree_prob');
  var emptyImg = ee
    .Image(0)
    .float()
    .rename('tree_prob')
    .mask(ee.Image(0))
    .clip(geom);
  return ee.Image(ee.Algorithms.If(col.size().gt(0), meanImg, emptyImg));
}

function dwWoodProbMeanWindow(geom, t0, t1) {
  var col = ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(geom)
    .filterDate(t0, t1)
    .map(mapDwWoodProb);
  var meanImg = col.mean().clip(geom).rename('tree_prob');
  var emptyImg = ee
    .Image(0)
    .float()
    .rename('tree_prob')
    .mask(ee.Image(0))
    .clip(geom);
  return ee.Image(ee.Algorithms.If(col.size().gt(0), meanImg, emptyImg));
}

module.exports = { mapDwWoodProb, dwWoodMeanBetween, dwWoodProbMeanWindow };
