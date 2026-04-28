/**
 * Initialise Google Earth Engine (compte de service) — même prérequis que scripts/ee-run.js.
 */
const fs = require('fs');
const path = require('path');
const ee = require('@google/earthengine');
const { loadEnv } = require('./loadEnv');

loadEnv();

function loadPrivateKey() {
  const p = process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.EE_PRIVATE_KEY_PATH;
  if (!p) {
    throw new Error('GOOGLE_APPLICATION_CREDENTIALS ou EE_PRIVATE_KEY_PATH requis (JSON compte de service EE).');
  }
  const abs = path.isAbsolute(p) ? p : path.join(process.cwd(), p);
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

function projectId() {
  const project = process.env.EE_PROJECT_ID || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) {
    throw new Error('EE_PROJECT_ID requis (projet GCP avec Earth Engine API).');
  }
  return project;
}

let initPromise = null;

function authenticateAndInitialize(onReady, onFail) {
  const key = loadPrivateKey();
  const project = projectId();
  ee.data.authenticateViaPrivateKey(
    key,
    () => ee.initialize(null, null, onReady, onFail, null, project),
    onFail
  );
}

function ensureEE() {
  if (!initPromise) {
    initPromise = new Promise((resolve, reject) => {
      authenticateAndInitialize(
        () => resolve(),
        (e) => {
          initPromise = null;
          reject(e);
        }
      );
    });
  }
  return initPromise;
}

module.exports = { ee, ensureEE, projectId };
