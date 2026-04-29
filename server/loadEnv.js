/** Charge `.env` à la racine puis `mapbox-vite/.env` (ne remplit que les clés encore vides — aligné avec py_map/load_env). */
const fs = require('fs');
const path = require('path');

function parseEnvFile(contents) {
  for (const line of contents.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq < 1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[k] == null || process.env[k] === '') process.env[k] = v;
  }
}

function stripEmptyCredKeys() {
  const credKeys = ['GOOGLE_APPLICATION_CREDENTIALS', 'EE_PRIVATE_KEY_PATH'];
  for (const k of credKeys) {
    if (process.env[k] !== undefined && String(process.env[k]).trim() === '') {
      delete process.env[k];
    }
  }
}

function loadEnv() {
  try {
    const root = path.join(__dirname, '..');
    const paths = [path.join(root, '.env'), path.join(root, 'mapbox-vite', '.env')];
    for (const envPath of paths) {
      if (!fs.existsSync(envPath)) continue;
      parseEnvFile(fs.readFileSync(envPath, 'utf8'));
    }
    stripEmptyCredKeys();
  } catch (_) {
    /* ignore */
  }
}

module.exports = { loadEnv };
