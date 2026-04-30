/** Appels API authentifiés Django (CSRF cookie + session). */

let _csrfToken = null;

async function fetchCsrfToken() {
  const r = await fetch('/api/auth/csrf', { credentials: 'include' });
  if (!r.ok) throw new Error('CSRF indisponible');
  const j = /** @type {{ csrfToken?: string }} */ (await r.json());
  _csrfToken = j.csrfToken || null;
  return _csrfToken;
}

/** @param {string} method @param {string} path @param {unknown} [body] */
export async function authApi(method, path, body) {
  const token = await fetchCsrfToken();
  if (!token) throw new Error('Jeton CSRF manquant');
  const headers = {
    'Content-Type': 'application/json',
    'X-CSRFToken': token,
  };
  const init = /** @type {RequestInit} */ ({
    method,
    credentials: 'include',
    headers,
  });
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await fetch(path, init);
  const raw = await r.text();
  if (!r.ok) {
    let msg = raw;
    try {
      const j = JSON.parse(raw);
      const d = j && typeof j === 'object' ? j.detail : null;
      msg = typeof d === 'string' ? d : raw;
    } catch {
      /* */
    }
    throw new Error(msg || r.statusText);
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
