'use strict';

// The account shared by the user's PCs, against a fake Google (sign-in,
// tokens and the Drive app folder kept in memory).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../src/shared/protocol');
const { loadIdentity, Contacts } = require('../src/core/store');
const { Account } = require('../src/core/account');
const trust = require('../src/core/account-trust');
const { DRIVE_SCOPE } = require('../src/core/google');

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

function fakeGoogle() {
  const g = { drives: new Map(), revoked: new Set(), noDrive: false, n: 0, tick: 0 };
  const drive = (sub) => {
    if (!g.drives.has(sub)) g.drives.set(sub, new Map());
    return g.drives.get(sub);
  };
  const res = (status, body, text) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => (body === undefined ? JSON.parse(text) : body),
    text: async () => (text !== undefined ? text : JSON.stringify(body)),
  });
  const stamp = () => new Date(Date.UTC(2026, 0, 1) + ++g.tick * 1000).toISOString();
  g.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    if (u.href === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(init.body);
      if (form.get('grant_type') === 'authorization_code') {
        const sub = form.get('code').replace(/^code-/, '');
        g.revoked.delete(sub);
        return res(200, {
          access_token: `acc-${sub}-${++g.n}`,
          expires_in: 3600,
          refresh_token: `ref-${sub}`,
          scope: g.noDrive ? 'openid email profile' : `openid email profile ${DRIVE_SCOPE}`,
          id_token: `${b64url({ alg: 'none' })}.${b64url({ sub, email: `${sub}@example.com`, name: sub })}.x`,
        });
      }
      const sub = form.get('refresh_token').replace(/^ref-/, '');
      if (g.revoked.has(sub)) return res(400, { error: 'invalid_grant' });
      return res(200, { access_token: `acc-${sub}-${++g.n}`, expires_in: 3600 });
    }
    if (u.href.startsWith('https://oauth2.googleapis.com/revoke')) {
      g.revoked.add(new URLSearchParams(init.body).get('token').replace(/^ref-/, ''));
      return res(200, {});
    }
    const sub = String(init.headers.authorization || '').replace(/^Bearer acc-/, '').replace(/-\d+$/, '');
    if (g.revoked.has(sub)) return res(401, { error: { message: 'revoked' } });
    const files = drive(sub);
    const m = /^\/(upload\/)?drive\/v3\/files(?:\/([^/]+))?$/.exec(u.pathname);
    const meta = (f) => ({ id: f.id, name: f.name, modifiedTime: f.modifiedTime, createdTime: f.createdTime });
    if (!m) return res(404, {});
    const [, upload, id] = m;
    if (!id && method === 'GET') return res(200, { files: [...files.values()].map(meta) });
    if (!id && method === 'POST' && upload) {
      const parts = String(init.body).split(/--wd[0-9a-f]+/).filter((x) => x.includes('{'));
      const body = (p) => p.slice(p.indexOf('\r\n\r\n') + 4).trim();
      const name = JSON.parse(body(parts[0])).name;
      const f = { id: `f${++g.n}`, name, content: body(parts[1]), createdTime: stamp() };
      f.modifiedTime = f.createdTime;
      files.set(f.id, f);
      return res(200, meta(f));
    }
    const f = files.get(id);
    if (!f) return res(404, { error: { message: 'not found' } });
    if (method === 'GET') return res(200, undefined, f.content);
    if (method === 'PATCH') {
      f.content = init.body;
      f.modifiedTime = stamp();
      return res(200, meta(f));
    }
    if (method === 'DELETE') {
      files.delete(id);
      return res(204, null);
    }
    return res(400, {});
  };
  // The browser: Google sends the user straight back with a code.
  g.browser = (sub) => async (url) => {
    const u = new URL(url);
    const back = `${u.searchParams.get('redirect_uri')}/?code=code-${sub}&state=${u.searchParams.get('state')}`;
    setTimeout(() => fetch(back).catch(() => {}), 5);
  };
  g.files = (sub) => [...drive(sub).values()].map((f) => f.name).sort();
  return g;
}

const clock = { t: Date.UTC(2026, 11, 1) };
const now = () => clock.t;
const later = (ms = 1000) => (clock.t += ms);

function pc(g, name, prefs = {}, sub = 'matteo') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-account-'));
  const identity = loadIdentity(dir);
  const contacts = new Contacts(dir, identity);
  const local = { 'p.name': name, 'p.color': 1, 'p.avatar': '', 's.theme': 'system', 's.sound': true, ...prefs };
  const account = new Account({
    file: path.join(dir, 'account.json'),
    client: { id: 'client', secret: 'secret' },
    openUrl: g.browser(sub),
    identity,
    contacts,
    device: () => ({ name: local['p.name'], platform: 'win32' }),
    local: { read: () => ({ ...local }), apply: (changes) => Object.assign(local, changes) },
    fetchImpl: g.fetch,
    now,
  });
  return { dir, identity, contacts, local, account, id: identity.id };
}

function stranger(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-account-x-'));
  const identity = loadIdentity(dir);
  return { id: identity.id, pk: P.b64(identity.pk), name, platform: 'win32', kind: 'pc' };
}

test('the first PC creates the account; the next takes its profile and settings, and adds its own contacts', async () => {
  const g = fakeGoogle();
  const x = stranger('Matt');
  const y = stranger('Ufficio');
  const a = pc(g, 'Matteo', { 'p.color': 3, 's.theme': 'dark' });
  a.contacts.upsert({ ...x, trusted: true });
  const b = pc(g, 'M4Bot', { 'p.color': 6, 's.theme': 'light', 's.sound': false });
  b.contacts.upsert(y);

  assert.ok(await a.account.signIn());
  assert.deepEqual(g.files('matteo'), ['account-key.json', `device-${a.id}.json`]);
  later();
  assert.ok(await b.account.signIn());
  assert.equal(b.local['p.name'], 'Matteo', 'the account profile wins on joining');
  assert.equal(b.local['p.color'], 3);
  assert.equal(b.local['s.theme'], 'dark');
  assert.equal(b.local['s.sound'], true);
  assert.ok(b.contacts.get(x.id), "A's contact is B's too");
  assert.equal(b.contacts.get(x.id).trusted, true);
  assert.ok(b.contacts.get(y.id), 'its own stays');

  later();
  await a.account.sync();
  assert.ok(a.contacts.get(y.id), "B's contact reaches A");
  assert.equal(a.local['p.name'], 'Matteo');

  // The two PCs know each other: trusted, "mine", with the account's key.
  const ab = a.contacts.get(b.id);
  const ba = b.contacts.get(a.id);
  assert.ok(ab && ab.mine && ab.trusted && ba && ba.mine && ba.trusted);
  const ca = a.account.cert();
  const cb = b.account.cert();
  assert.equal(ca.ac, cb.ac);
  assert.equal(ab.account, ca.ac);
  assert.ok(trust.verifyCert(ca.ac, a.identity.pk, ca.ce));
  assert.ok(trust.verifyCert(cb.ac, b.identity.pk, cb.ce));
  assert.deepEqual(
    a.account.view().devices.map((d) => [d.id, !!d.isThis]),
    [
      [a.id, true],
      [b.id, false],
    ],
  );
});

test('a change on one PC reaches the others, and the most recent one wins', async () => {
  const g = fakeGoogle();
  const a = pc(g, 'Matteo');
  const b = pc(g, 'Matteo');
  await a.account.signIn();
  later();
  await b.account.signIn();

  later();
  a.local['p.name'] = 'Teo';
  await a.account.sync();
  later();
  await b.account.sync();
  assert.equal(b.local['p.name'], 'Teo');

  // Both change the theme while apart: B did it later, A synced later.
  later();
  a.local['s.theme'] = 'light';
  a.account.touched();
  later();
  b.local['s.theme'] = 'dark';
  b.account.touched();
  later();
  await b.account.sync();
  later();
  await a.account.sync();
  await b.account.sync();
  assert.equal(a.local['s.theme'], 'dark');
  assert.equal(b.local['s.theme'], 'dark');
  // The same, the other way round.
  later();
  b.local['s.theme'] = 'light';
  b.account.touched();
  later();
  a.local['s.theme'] = 'system';
  a.account.touched();
  await b.account.sync();
  await a.account.sync();
  await b.account.sync();
  assert.equal(a.local['s.theme'], 'system');
  assert.equal(b.local['s.theme'], 'system');
  // Nothing new: nothing uploaded again.
  const before = [...g.drives.get('matteo').values()].map((f) => f.modifiedTime).join();
  await a.account.sync();
  await b.account.sync();
  assert.equal([...g.drives.get('matteo').values()].map((f) => f.modifiedTime).join(), before);
});

test('a contact removed on one PC goes from the others; a renamed one is renamed', async () => {
  const g = fakeGoogle();
  const x = stranger('Matt');
  const a = pc(g, 'Matteo');
  a.contacts.upsert({ ...x, trusted: true });
  const b = pc(g, 'Matteo');
  await a.account.signIn();
  later();
  await b.account.signIn();
  assert.ok(b.contacts.get(x.id));

  later();
  b.contacts.update(x.id, { nickname: 'Matt (casa)' });
  await b.account.sync();
  await a.account.sync();
  assert.equal(a.contacts.get(x.id).nickname, 'Matt (casa)');

  later();
  a.contacts.remove(x.id);
  await a.account.sync();
  await b.account.sync();
  assert.equal(b.contacts.get(x.id), null);
  assert.ok(b.contacts.get(a.id), 'the other PC itself stays');
});

test('a PC taken out of the account by another signs itself out', async () => {
  const g = fakeGoogle();
  const a = pc(g, 'Matteo');
  const b = pc(g, 'Matteo');
  await a.account.signIn();
  later();
  await b.account.signIn();
  await a.account.sync();

  const removed = new Promise((resolve) => b.account.once('removed', resolve));
  assert.ok(await a.account.removeDevice(b.id));
  assert.equal(a.contacts.get(b.id), null);
  await b.account.sync();
  assert.equal(await removed, 'REMOVED');
  assert.equal(b.account.signedIn, false);
  assert.equal(b.account.cert(), null, 'it stops showing the certificate');
  assert.equal(b.contacts.get(a.id), null, 'and stops trusting the account PCs');
  assert.equal(b.account.view().error, 'REMOVED');
  assert.deepEqual(g.files('matteo'), ['account-key.json', `device-${a.id}.json`]);
});

test('signing out takes this PC out of the account', async () => {
  const g = fakeGoogle();
  const a = pc(g, 'Matteo');
  const b = pc(g, 'Matteo');
  await a.account.signIn();
  later();
  await b.account.signIn();
  await a.account.sync();
  assert.ok(a.contacts.get(b.id));

  await b.account.signOut();
  assert.equal(b.account.signedIn, false);
  assert.equal(b.contacts.get(a.id), null);
  // Revoking would revoke WaveDrop for the whole Google account: A must go on.
  assert.ok(!g.revoked.has('matteo'), 'the access is not revoked for the other PCs');
  a.account.access = null;
  await a.account.sync();
  assert.equal(a.account.signedIn, true);
  assert.equal(a.contacts.get(b.id), null, 'B is no longer one of the PCs');
  assert.deepEqual(g.files('matteo'), ['account-key.json', `device-${a.id}.json`]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'account.json'), 'utf8')).refresh, undefined, 'no token left on disk');
});

test('access revoked from the Google account: this PC signs out by itself', async () => {
  const g = fakeGoogle();
  const a = pc(g, 'Matteo');
  await a.account.signIn();
  g.revoked.add('matteo');
  a.account.access = null; // the hour of the access token is over
  const removed = new Promise((resolve) => a.account.once('removed', resolve));
  await a.account.sync();
  assert.equal(await removed, 'REVOKED');
  assert.equal(a.account.signedIn, false);
});

test('without the Drive permission there is no account', async () => {
  const g = fakeGoogle();
  g.noDrive = true;
  const a = pc(g, 'Matteo');
  await assert.rejects(a.account.signIn(), (err) => err.code === 'DRIVE_SCOPE');
  assert.equal(a.account.signedIn, false);
  assert.equal(a.account.view().error, 'DRIVE_SCOPE');
  assert.deepEqual(g.files('matteo'), []);
});

test('two PCs creating the account at the same moment end up in the same one', async () => {
  const g = fakeGoogle();
  const a = pc(g, 'Matteo');
  const b = pc(g, 'Matteo');
  await Promise.all([a.account.signIn(), b.account.signIn()]);
  later();
  await a.account.sync();
  await b.account.sync();
  assert.equal(a.account.cert().ac, b.account.cert().ac);
  assert.ok(a.contacts.get(b.id) && b.contacts.get(a.id));
});

test('the refresh token is kept wrapped, and another Google account starts afresh', async () => {
  const g = fakeGoogle();
  const a = pc(g, 'Matteo');
  a.account.protect = (buf) => Buffer.from(buf.toString('utf8').split('').reverse().join(''));
  a.account.unprotect = (buf) => Buffer.from(buf.toString('utf8').split('').reverse().join(''));
  await a.account.signIn();
  const saved = JSON.parse(fs.readFileSync(path.join(a.dir, 'account.json'), 'utf8'));
  assert.equal(saved.protected, true);
  assert.ok(!Buffer.from(saved.refresh, 'base64').toString().includes('ref-matteo'));
  a.account.access = null;
  await a.account.sync(); // the wrapped token still works
  assert.equal(a.account.view().error, null);

  await a.account.signOut();
  a.account.openUrl = g.browser('lavoro');
  await a.account.signIn();
  assert.equal(a.account.view().user.email, 'lavoro@example.com');
  assert.deepEqual(g.files('lavoro'), ['account-key.json', `device-${a.id}.json`]);
});
