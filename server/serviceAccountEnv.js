'use strict';

const fs = require('fs');
const path = require('path');

/** Référence vers le JSON IAM (pour EE en Node uniquement). */
function pickCredentialPathRaw() {
  const a = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  const b = (process.env.EE_PRIVATE_KEY_PATH || '').trim();
  const p = a || b || '';
  if (!p || p.startsWith('#')) return '';
  return p;
}

function resolveCredentialAbsPath(raw) {
  if (!raw) return null;
  return path.isAbsolute(raw) ? raw : path.join(process.cwd(), raw);
}

/** True si un fichier JSON compte de service existe (mode densiteMapApi / eeAuth). Sinon → proxy Python OAuth. */
function hasServiceAccountJsonConfigured() {
  const raw = pickCredentialPathRaw();
  if (!raw) return false;
  const abs = resolveCredentialAbsPath(raw);
  try {
    return fs.existsSync(abs) && fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

module.exports = { pickCredentialPathRaw, resolveCredentialAbsPath, hasServiceAccountJsonConfigured };
