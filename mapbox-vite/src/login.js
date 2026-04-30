import './style.css';
import './login.css';
import { authApi } from './api-auth.js';

const loginForm = document.getElementById('loginForm');
const loginUserEl = document.getElementById('loginUser');
const loginPassEl = document.getElementById('loginPass');
const loginMsgEl = document.getElementById('loginMsg');
const registerForm = document.getElementById('registerForm');
const regUserEl = document.getElementById('regUser');
const regPassEl = document.getElementById('regPass');
const registerMsgEl = document.getElementById('registerMsg');

function setLoginMsg(text) {
  if (loginMsgEl) loginMsgEl.textContent = text || '';
}

function setRegisterMsg(text) {
  if (registerMsgEl) registerMsgEl.textContent = text || '';
}

function safeNext() {
  const raw = new URLSearchParams(window.location.search).get('next');
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

void (async function redirectIfAlreadyAuthed() {
  try {
    const r = await fetch('/api/auth/whoami', { credentials: 'include' });
    if (r.ok) window.location.replace(safeNext());
  } catch {
    /* */
  }
})();

loginForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  setLoginMsg('');
  setRegisterMsg('');
  const username = loginUserEl instanceof HTMLInputElement ? loginUserEl.value.trim() : '';
  const password = loginPassEl instanceof HTMLInputElement ? loginPassEl.value : '';
  if (!username || !password) {
    setLoginMsg('Identifiant et mot de passe requis.');
    return;
  }
  try {
    await authApi('POST', '/api/auth/login', { username, password });
    window.location.href = safeNext();
  } catch (err) {
    setLoginMsg(String(err && err instanceof Error ? err.message : err));
  }
});

registerForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  setLoginMsg('');
  setRegisterMsg('');
  const username = regUserEl instanceof HTMLInputElement ? regUserEl.value.trim() : '';
  const password = regPassEl instanceof HTMLInputElement ? regPassEl.value : '';
  if (!username || !password) {
    setRegisterMsg('Identifiant et mot de passe requis.');
    return;
  }
  if (password.length < 8) {
    setRegisterMsg('Mot de passe trop court (8 caractères minimum).');
    return;
  }
  try {
    await authApi('POST', '/api/auth/register', { username, password });
    await authApi('POST', '/api/auth/login', { username, password });
    window.location.href = safeNext();
  } catch (err) {
    setRegisterMsg(String(err && err instanceof Error ? err.message : err));
  }
});
