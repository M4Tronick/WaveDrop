'use strict';

// "Accedi con Google": OAuth 2.0 for installed apps (system browser, loopback
// redirect, PKCE) and the few Google Drive calls the account sync needs. Only
// the app's hidden folder in Drive (appDataFolder) is used: WaveDrop cannot
// see the user's files, and the user does not see WaveDrop's.
//
// The OAuth client (a "Desktop app" client from Google Cloud) is read from
// google-oauth.json, the file Google's console downloads, or from the
// WAVEDROP_GOOGLE_CLIENT_ID / WAVEDROP_GOOGLE_CLIENT_SECRET variables. For an
// installed app the "secret" is not a secret (Google says so); it is kept out
// of the public repository only so that GitHub's secret scanning stays quiet.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const SCOPES = ['openid', 'email', 'profile', DRIVE_SCOPE];
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function codeError(code, detail) {
  const err = new Error(detail || code);
  err.code = code;
  return err;
}

// { id, secret } or null when this build has no Google client.
function loadClient({ dirs = [], env = process.env } = {}) {
  if (env.WAVEDROP_GOOGLE_CLIENT_ID) {
    return { id: env.WAVEDROP_GOOGLE_CLIENT_ID, secret: env.WAVEDROP_GOOGLE_CLIENT_SECRET || '' };
  }
  for (const dir of dirs) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'google-oauth.json'), 'utf8'));
      const c = raw.installed || raw.web || raw;
      if (typeof c.client_id === 'string' && c.client_id) return { id: c.client_id, secret: c.client_secret || '' };
    } catch {
      // Not there: try the next place.
    }
  }
  return null;
}

// What the ID token says about the user. It comes straight from Google's
// token endpoint over TLS, so its signature need not be checked again.
function idClaims(idToken) {
  try {
    const claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
    return { sub: String(claims.sub || ''), email: String(claims.email || ''), name: String(claims.name || ''), picture: String(claims.picture || '') };
  } catch {
    return { sub: '', email: '', name: '', picture: '' };
  }
}

const PAGE = (title, text) =>
  `<!doctype html><meta charset="utf-8"><title>WaveDrop</title><body style="font:16px system-ui,sans-serif;display:grid;place-items:center;height:90vh;margin:0;color:#222"><div style="text-align:center"><h2>${title}</h2><p>${text}</p></div></body>`;

// Opens Google's sign-in in the browser and waits for the answer on
// 127.0.0.1. Resolves with the tokens and who signed in.
async function signIn({ client, openUrl, fetchImpl = fetch, signal, timeoutMs = SIGN_IN_TIMEOUT_MS }) {
  if (!client) throw codeError('NOT_CONFIGURED');
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(18));

  let finish;
  const answer = new Promise((resolve, reject) => (finish = { resolve, reject }));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/' || (!url.searchParams.has('code') && !url.searchParams.has('error'))) {
      res.writeHead(404).end();
      return;
    }
    if (url.searchParams.get('state') !== state) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Richiesta non valida', 'Riprova da WaveDrop.'));
      return;
    }
    const error = url.searchParams.get('error');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      error
        ? PAGE('Accesso annullato', 'Puoi chiudere questa scheda e tornare a WaveDrop.')
        : PAGE('Accesso completato ✓', 'Puoi chiudere questa scheda e tornare a WaveDrop.'),
    );
    if (error) finish.reject(codeError(error === 'access_denied' ? 'DENIED' : 'GOOGLE', error));
    else finish.resolve(url.searchParams.get('code'));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const timer = setTimeout(() => finish.reject(codeError('TIMEOUT')), timeoutMs);
  const onAbort = () => finish.reject(codeError('CANCELLED'));
  signal?.addEventListener('abort', onAbort);
  try {
    const params = new URLSearchParams({
      client_id: client.id,
      redirect_uri: redirect,
      response_type: 'code',
      scope: SCOPES.join(' '),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      access_type: 'offline',
      prompt: 'consent select_account',
    });
    await openUrl(`${AUTH_URL}?${params}`);
    const code = await answer;
    const tokens = await tokenRequest(fetchImpl, {
      code,
      client_id: client.id,
      client_secret: client.secret,
      redirect_uri: redirect,
      code_verifier: verifier,
      grant_type: 'authorization_code',
    });
    // On the consent screen the Drive box can be left unticked.
    if (!String(tokens.scope || '').split(' ').includes(DRIVE_SCOPE)) throw codeError('DRIVE_SCOPE');
    if (!tokens.refresh_token) throw codeError('GOOGLE', 'no refresh token');
    return {
      refresh: tokens.refresh_token,
      access: tokens.access_token,
      expires: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
      user: idClaims(tokens.id_token),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    server.close();
    server.closeAllConnections?.();
  }
}

async function tokenRequest(fetchImpl, form) {
  let res;
  try {
    res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
  } catch (err) {
    throw codeError('OFFLINE', err.message);
  }
  const body = await res.json().catch(() => ({}));
  if (res.ok) return body;
  // invalid_grant: the access was revoked (or the password changed).
  throw codeError(body.error === 'invalid_grant' ? 'REVOKED' : 'GOOGLE', body.error_description || body.error || `HTTP ${res.status}`);
}

async function refreshAccess({ client, refresh, fetchImpl = fetch }) {
  const t = await tokenRequest(fetchImpl, { client_id: client.id, client_secret: client.secret, refresh_token: refresh, grant_type: 'refresh_token' });
  return { access: t.access_token, expires: Date.now() + (Number(t.expires_in) || 3600) * 1000 };
}

async function revoke({ refresh, fetchImpl = fetch }) {
  try {
    await fetchImpl(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refresh }).toString(),
    });
  } catch {
    // Offline: the token stays valid until the user removes WaveDrop from
    // https://myaccount.google.com/permissions; nothing else to do here.
  }
}

// The app's hidden Drive folder. `token(force)` gives an access token (a new
// one when force is true, after a 401).
class AppData {
  constructor({ token, fetchImpl = fetch }) {
    this.token = token;
    this.fetch = fetchImpl;
  }

  async _call(url, init = {}, raw = false) {
    for (let attempt = 0; ; attempt++) {
      const access = await this.token(attempt > 0);
      let res;
      try {
        res = await this.fetch(url, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${access}` } });
      } catch (err) {
        throw codeError('OFFLINE', err.message);
      }
      if (res.status === 401 && attempt === 0) continue;
      if (res.status === 404) throw codeError('NOT_FOUND');
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw codeError('DRIVE', (body.error && body.error.message) || `HTTP ${res.status}`);
      }
      if (raw) return res;
      return res.status === 204 ? null : res.json();
    }
  }

  async list() {
    const files = [];
    let pageToken = '';
    do {
      const q = new URLSearchParams({ spaces: 'appDataFolder', pageSize: '1000', fields: 'nextPageToken,files(id,name,modifiedTime,createdTime)' });
      if (pageToken) q.set('pageToken', pageToken);
      const r = await this._call(`${DRIVE}/files?${q}`);
      files.push(...(r.files || []));
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  async read(id) {
    const res = await this._call(`${DRIVE}/files/${encodeURIComponent(id)}?alt=media`, {}, true);
    return JSON.parse(await res.text());
  }

  async create(name, data) {
    const boundary = `wd${crypto.randomBytes(12).toString('hex')}`;
    const body =
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: ['appDataFolder'] })}\r\n` +
      `--${boundary}\r\ncontent-type: application/json\r\n\r\n${JSON.stringify(data)}\r\n--${boundary}--`;
    return this._call(`${UPLOAD}/files?uploadType=multipart&fields=id,name,modifiedTime,createdTime`, {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  async write(id, data) {
    return this._call(`${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=media&fields=id,name,modifiedTime,createdTime`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
  }

  async remove(id) {
    try {
      await this._call(`${DRIVE}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
      if (err.code !== 'NOT_FOUND') throw err;
    }
  }
}

module.exports = { loadClient, signIn, refreshAccess, revoke, AppData, idClaims, DRIVE_SCOPE, SCOPES };
