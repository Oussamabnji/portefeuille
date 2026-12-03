// Google sign-in and Google Drive access from the iPhone app.
// Sign-in: OAuth 2.0 for client-side web apps (redirect, access token valid about one hour), scope
// drive.file: the app only sees the files created by Portefeuille (same Google Cloud project as
// the PC). The redirect URI is the app's own address (to declare in the Web client).
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DEFAULTS = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  api: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3'
};
// Tests point the app to a local fake Google.
function ep() { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('pf-google-endpoints') || '{}') }; } catch { return DEFAULTS; } }

export class NeedLogin extends Error {
  constructor(message = 'Connexion Google expirée.') { super(message); this.name = 'NeedLogin'; }
}

export const redirectUri = () => `${location.origin}${location.pathname}`;

/** Leaves the app for Google's sign-in page; Google sends the user back with a token in the URL. */
export function login({ clientId, hint = '', consent = false }) {
  const state = crypto.getRandomValues(new Uint32Array(4)).join('-');
  localStorage.setItem('pf-oauth-state', state);
  const p = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri(), response_type: 'token', scope: SCOPE, include_granted_scopes: 'true', state });
  if (hint) p.set('login_hint', hint);
  if (consent) p.set('prompt', 'consent');
  location.assign(`${ep().auth}?${p}`);
}

/** Reads Google's answer after the redirect: { token, exp } | { error } | null. */
export function takeRedirect() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.has('access_token') && !h.has('error')) return null;
  const expected = localStorage.getItem('pf-oauth-state');
  localStorage.removeItem('pf-oauth-state');
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  if (!expected || h.get('state') !== expected) return { error: 'Réponse de Google inattendue : recommence la connexion.' };
  if (h.has('error')) return { error: h.get('error') === 'access_denied' ? 'Tu as refusé l’accès à Google Drive.' : `Google : ${h.get('error')}` };
  return { token: h.get('access_token'), exp: Date.now() + ((Number(h.get('expires_in')) || 3600) - 120) * 1000 };
}

const FOLDER = 'application/vnd.google-apps.folder';
const quote = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** Drive calls with an access token. A 401 means the token expired: NeedLogin. */
export function drive(token) {
  async function call(url, { method = 'GET', body = null, headers = {}, as = 'json' } = {}) {
    let r;
    try {
      r = await fetch(url, { method, body, headers: { Authorization: `Bearer ${token}`, ...headers }, cache: 'no-store' });
    } catch {
      throw new Error('Pas de connexion à Internet (ou Google injoignable).');
    }
    if (r.status === 401) throw new NeedLogin();
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error?.message ? `Google Drive : ${j.error.message}` : `Google Drive a répondu ${r.status}`);
    }
    return as === 'text' ? r.text() : r.json();
  }
  const list = async (q) => (await call(`${ep().api}/files?${new URLSearchParams({ q, fields: 'files(id,name,modifiedTime)', pageSize: '200', spaces: 'drive' })}`)).files || [];
  return {
    about: () => call(`${ep().api}/about?fields=user(emailAddress,displayName)`),
    /** Folders created by Portefeuille on the PC (one per session: « Portefeuille - Nom »). */
    folders: () => list(`mimeType = '${FOLDER}' and name contains 'Portefeuille' and trashed = false`),
    find: async (parent, name) => (await list(`'${quote(parent)}' in parents and name = '${quote(name)}' and trashed = false`))[0] || null,
    download: (id) => call(`${ep().api}/files/${encodeURIComponent(id)}?alt=media`, { as: 'text' }),
    create(parent, name, text) {
      const boundary = `pf${Date.now().toString(36)}`;
      const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent], mimeType: 'application/octet-stream' })}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n${text}\r\n--${boundary}--`;
      return call(`${ep().upload}/files?uploadType=multipart&fields=id,name`, { method: 'POST', body, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` } });
    }
  };
}
