/**
 * Initialise Google Earth Engine (compte de service) — même prérequis que scripts/ee-run.js.
 */
const fs = require('fs');
const path = require('path');
const ee = require('@google/earthengine');
const { loadEnv } = require('./loadEnv');
const { pickCredentialPathRaw, resolveCredentialAbsPath } = require('./serviceAccountEnv');

loadEnv();

/** Paramètre `key=` des URLs de tuiles EE. Désactivé par défaut : une clé restreinte peut provoquer des 403 Discovery (même logique que EE Python). Activer avec EE_APPLY_CLOUD_API_KEY=1. */
function applyCloudApiKeyFromEnv() {
  const v = String(process.env.EE_APPLY_CLOUD_API_KEY || '').toLowerCase();
  if (v !== '1' && v !== 'true' && v !== 'yes') return;
  const k =
    process.env.GOOGLE_CLOUD_API_KEY ||
    process.env.GCLOUD_API_KEY ||
    process.env.EE_CLOUD_API_KEY;
  if (k) {
    ee.data.setApiKey(String(k));
  }
}
applyCloudApiKeyFromEnv();

function loadPrivateKey() {
  const raw = pickCredentialPathRaw();
  if (!raw) {
    throw new Error('GOOGLE_APPLICATION_CREDENTIALS ou EE_PRIVATE_KEY_PATH requis (JSON compte de service EE).');
  }
  const abs = resolveCredentialAbsPath(raw);
  if (!abs || !fs.existsSync(abs)) {
    throw new Error(`Fichier compte de service introuvable : ${abs || raw}`);
  }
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
