#!/usr/bin/env node
/**
 * Exécute un script style Code Editor (.js) hors navigateur avec @google/earthengine.
 *
 * Auth (obligatoire en Node.js) — compte de service GCP :
 *   1. Créer une clé JSON (IAM → compte de service → clés).
 *   2. Soumettre l’email du SA au formulaire Earth Engine (voir doc Google EE / service_account).
 *   3. Exporter GOOGLE_APPLICATION_CREDENTIALS=/chemin/vers/cle.json
 *      ou EE_PRIVATE_KEY_PATH (équivalent).
 *
 * Optionnel : GOOGLE_CLOUD_API_KEY + EE_APPLY_CLOUD_API_KEY=1 (sinon ignoré ; évite 403 Discovery si clé trop restreinte).
 *
 * Projet GCP (EE API activée) :
 *   export EE_PROJECT_ID=mon-projet-cloud
 *
 * Usage :
 *   node scripts/ee-run.js densite_foret_multicapteurs_gee.js
 *   npm run ee -- sentinel2_foret_densite.js
 */

const fs = require('fs');
const path = require('path');

const ee = require('@google/earthengine');

/** Charge `.env` à la racine (sans dépendance « dotenv »). */
function loadDotEnv() {
  try {
    const envPath = path.join(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq < 1) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (process.env[k] == null || process.env[k] === '') process.env[k] = v;
    }
  } catch (_) {
    /* ignore */
  }
}
loadDotEnv();

{
  const applied = String(process.env.EE_APPLY_CLOUD_API_KEY || '').toLowerCase();
  const want = applied === '1' || applied === 'true' || applied === 'yes';
  const ak =
    process.env.GOOGLE_CLOUD_API_KEY || process.env.GCLOUD_API_KEY || process.env.EE_CLOUD_API_KEY;
  if (want && ak) ee.data.setApiKey(String(ak));
}

/** @typedef {{ mapid?: string; token?: string }} MapId */

function stringifyArg(v) {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/**
 * Compatible Code Editor `print(...)` — objets EE → getInfo (async).
 */
function print(...args) {
  args.forEach((a) => {
    if (a != null && typeof a.getInfo === 'function') {
      a.getInfo((info, err) => {
        if (err) {
          console.error('[print EE]', err);
          return;
        }
        console.log(info);
      });
    } else {
      console.log(stringifyArg(a));
    }
  });
}

/** Stubs carte : tile URLs dans la console (pas d’interface graphique EE). */
const Map = {
  /**
   * @param {unknown} obj
   * @param {number} [zoom]
   */
  centerObject(obj, zoom) {
    if (obj && typeof obj === 'object' && typeof obj.getInfo === 'function') {
      obj.getInfo((info, err) => {
        if (err) console.error('[Map.centerObject]', err);
        else console.log('[Map] centerObject — zoom=', zoom ?? '(auto)', 'info=', info);
      });
    } else {
      console.log('[Map] centerObject', obj, 'zoom=', zoom);
    }
  },
  /**
   * @param {unknown} eeObject
   * @param {Record<string, unknown>} [visParams]
   * @param {string} [name]
   * @param {boolean} [_shown]
   * @param {number} [_opacity]
   */
  addLayer(eeObject, visParams, name, _shown, _opacity) {
    const label = name || 'layer';
    if (!eeObject || typeof eeObject.getMap !== 'function') {
      console.log('[Map.addLayer]', label, '(non-Image/Feature/Collection — ignoré)');
      return;
    }
    eeObject.getMap(visParams || {}, (/** @type {MapId} */ map, err) => {
      if (err) {
        console.error('[Map.addLayer]', label, err);
        return;
      }
      const tokenShort = map && map.token ? `${String(map.token).slice(0, 12)}…` : '';
      console.log('[Map.addLayer]', label, { mapid: map?.mapid, token: tokenShort });
      if (map && map.mapid && map.token) {
        const z = 2;
        const x = 0;
        const y = 0;
        const url = ee.data.getTileUrl(map, x, y, z);
        console.log('    → tuile exemple (z/x/y=2/0/0):', url);
      }
    });
  },
};

function loadPrivateKey() {
  const p = process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.EE_PRIVATE_KEY_PATH;
  if (!p) {
    console.error(
      'Définir GOOGLE_APPLICATION_CREDENTIALS (ou EE_PRIVATE_KEY_PATH) vers le JSON du compte de service EE.'
    );
    process.exit(1);
  }
  const abs = path.isAbsolute(p) ? p : path.join(process.cwd(), p);
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    console.error('Impossible de lire le fichier de clés:', abs, '\n', e.message);
    process.exit(1);
  }
}

function initProject() {
  const project = process.env.EE_PROJECT_ID || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) {
    console.error('Définir EE_PROJECT_ID (projet GCP avec Earth Engine API activée).');
    process.exit(1);
  }
  return project;
}

function authenticateAndInitialize(project, onReady, onFail) {
  const key = loadPrivateKey();
  ee.data.authenticateViaPrivateKey(
    key,
    () =>
      ee.initialize(null, null, onReady, onFail, null, project),
    onFail
  );
}

function runScript(scriptPath) {
  const resolved = path.isAbsolute(scriptPath) ? scriptPath : path.join(process.cwd(), scriptPath);
  if (!fs.existsSync(resolved)) {
    console.error('Fichier introuvable:', resolved);
    process.exit(1);
  }
  const code = fs.readFileSync(resolved, 'utf8');
  /** @type {(...a: unknown[]) => void} */
  const scopedPrint = (...a) => print(...a);

  /**
   * Même scope global que le Code Editor (un fichier = un bloc de fonction).
   * Hors strict pour laisser le style `var`.
   */
  try {
    const run = new Function('ee', 'Map', 'print', 'console', code);
    run(ee, Map, scopedPrint, console);
  } catch (e) {
    console.error('Erreur exécution script:', e);
    process.exit(1);
  }
}

function smoke(onDone) {
  ee.Image('srtm90_v4')
    .getInfo((info, err) => {
      if (err) {
        console.error('Smoke test:', err);
        process.exit(1);
      }
      console.log('OK — Earth Engine répond (métadonnées image démo):', info?.id || info);
      onDone();
    });
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--smoke' || args[0] === '-s') {
    const project = initProject();
    authenticateAndInitialize(
      project,
      () => smoke(() => process.exit(0)),
      (e) => {
        console.error('Init EE:', e);
        process.exit(1);
      }
    );
    return;
  }
  const scriptPath = args[0];
  if (!scriptPath) {
    console.error('Usage: node scripts/ee-run.js [--smoke] <script-gee.js>');
    process.exit(1);
  }
  const project = initProject();
  authenticateAndInitialize(
    project,
    () => {
      console.error('Earth Engine initialisé — projet', project);
      console.error('—');
      runScript(scriptPath);
    },
    (e) => {
      console.error('Init EE:', e);
      process.exit(1);
    }
  );
}

main();
