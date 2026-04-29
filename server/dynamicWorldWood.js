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
  return ee
    .ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(geom)
    .filterDate(deb, fin)
    .map(mapDwWoodProb)
    .mean()
    .clip(geom)
    .rename('tree_prob');
}

function dwWoodProbMeanWindow(geom, t0, t1) {
  return ee
    .ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(geom)
    .filterDate(t0, t1)
    .map(mapDwWoodProb)
    .mean()
    .clip(geom)
    .rename('tree_prob');
}

module.exports = { mapDwWoodProb, dwWoodMeanBetween, dwWoodProbMeanWindow };
