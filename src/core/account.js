'use strict';

// The WaveDrop account: the user's PCs share one profile through a Google
// account. Google Drive's hidden app folder holds:
//
//   account-key.json   the account's Ed25519 key (see account-trust.js),
//                      created by the first PC that signs in;
//   device-<id>.json   one per PC, written only by that PC: its public key,
//                      its certificate, and the profile, settings and
//                      contacts as that PC knows them, each value stamped with
//                      when it last changed and on which PC.
//
// Every PC reads the others' files and keeps, key by key, the most recent
// value (ties go to the larger device id, so all PCs agree). Since nobody
// writes another PC's file, two PCs syncing at the same time never undo each
// other. A PC joining the account takes the account's values; what it alone
// has (its contacts, say) is added for everyone.
//
// The PCs of the account also become contacts of each other ("mine"):
// trusted, and accepting each other's files without asking.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const P = require('../shared/protocol');
const google = require('./google');
const trust = require('./account-trust');

const SYNC_MS = 2 * 60_000;
const SOON_MS = 3000;
const KEY_FILE = 'account-key.json';
const DEVICE_FILE = /^device-([A-Za-z0-9_-]{1,64})\.json$/;
const VALID_KEY = /^(p\.(name|color|avatar)|s\.[A-Za-z]{1,32}|c\.[A-Za-z0-9_-]{1,64})$/;

// JSON with sorted keys: equal values give equal strings.
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}
const same = (a, b) => stable(a) === stable(b);

// What of a contact travels between the PCs of the account (not when it was
// last seen, nor its photo, which each PC fetches from the device itself).
function contactValue(c) {
  return {
    pk: c.pk,
    name: c.name || '',
    nickname: c.nickname || '',
    platform: c.platform || '',
    color: c.color || 0,
    trusted: !!c.trusted,
    account: c.account || '',
    pairedAt: c.pairedAt || 0,
  };
}

const newer = (e, m) => !m || e.at > m.at || (e.at === m.at && String(e.by) > String(m.by));

class Account extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.file                 where this PC keeps its account state
   * @param {object|null} o.client          the Google OAuth client ({ id, secret }), null when not configured
   * @param {(url: string) => any} o.openUrl opens the browser
   * @param {{ id: string, pk: Uint8Array }} o.identity
   * @param {object} o.contacts             the Contacts store
   * @param {() => { name, platform }} o.device
   * @param {{ read: () => object, apply: (changes: object) => void }} o.local
   *        profile and settings as flat keys ('p.name', 's.theme'…)
   * @param {(b: Buffer) => Buffer} [o.protect]   wraps the refresh token on disk
   * @param {(b: Buffer) => Buffer} [o.unprotect]
   */
  constructor(o) {
    super();
    this.file = o.file;
    this.client = o.client || null;
    this.openUrl = o.openUrl;
    this.identity = o.identity;
    this.contacts = o.contacts;
    this.device = o.device;
    this.local = o.local;
    this.protect = o.protect || null;
    this.unprotect = o.unprotect || null;
    this.fetch = o.fetchImpl || fetch;
    this.now = o.now || Date.now;
    this.status = 'idle'; // idle | signing | syncing
    this.access = null; // { token, expires }
    this.cache = new Map(); // Drive file id -> { modifiedTime, data }
    this.others = []; // the account's other PCs, as their files say
    this.files = [];
    this.running = null;
    this.again = false;
    this.applying = false;
    this.drive = new google.AppData({ token: (force) => this._token(force), fetchImpl: this.fetch });

    this.state = {};
    try {
      this.state = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {};
    } catch {
      // Never signed in on this PC.
    }
    // A new identity (Sicurezza → Rigenera) is a new device for the account.
    if (this.state.refresh && this.state.deviceId && this.state.deviceId !== this.identity.id) {
      this.state.staleFileId = this.state.fileId || null;
      this.state.fileId = null;
      this.state.cert = null;
      this.state.uploaded = null;
    }
    this.state.deviceId = this.identity.id;
  }

  get signedIn() {
    return !!this.state.refresh;
  }

  // { ac, ce } to show to other devices, or null when not signed in.
  cert() {
    return this.signedIn && this.state.accountPk && this.state.cert ? { ac: this.state.accountPk, ce: this.state.cert } : null;
  }

  view() {
    const me = this.device();
    return {
      configured: !!this.client,
      status: this.status,
      signedIn: this.signedIn,
      user: this.signedIn ? this.state.user || null : null,
      lastSync: this.state.lastSync || 0,
      error: this.state.lastError || null,
      devices: this.signedIn
        ? [
            { id: this.identity.id, name: me.name, host: os.hostname(), platform: me.platform, isThis: true },
            ...this.others.map((d) => ({ id: d.id, name: d.name, host: d.host || '', platform: d.platform, updated: d.updated, online: false })),
          ]
        : [],
    };
  }

  start() {
    if (!this.signedIn) return;
    clearTimeout(this.firstTimer);
    this.firstTimer = setTimeout(() => this.sync(), SOON_MS);
    this.firstTimer.unref?.();
    this._every();
  }

  stop() {
    clearTimeout(this.firstTimer);
    clearTimeout(this.soonTimer);
    clearInterval(this.timer);
    this.timer = null;
  }

  _every() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.sync(), SYNC_MS);
    this.timer.unref?.();
  }

  // Something changed here, now. What changed is found at the next sync, but
  // it carries this time: a PC that was offline does not overwrite with its
  // older change what another PC did after it.
  touched() {
    if (!this.signedIn || this.applying) return;
    if (!this.dirtyAt) this.dirtyAt = this.now();
  }

  // Something changed here: sync in a moment (changes come in bursts).
  soon() {
    if (!this.signedIn || this.applying) return;
    this.touched();
    clearTimeout(this.soonTimer);
    this.soonTimer = setTimeout(() => this.sync(), SOON_MS);
    this.soonTimer.unref?.();
  }

  // ───────────── signing in and out ─────────────

  async signIn() {
    if (!this.client) throw Object.assign(new Error('NOT_CONFIGURED'), { code: 'NOT_CONFIGURED' });
    if (this.status === 'signing') return false;
    this.signAbort = new AbortController();
    this._status('signing');
    let r;
    try {
      r = await google.signIn({ client: this.client, openUrl: this.openUrl, fetchImpl: this.fetch, signal: this.signAbort.signal });
    } catch (err) {
      this.state.lastError = err.code === 'CANCELLED' ? null : err.code || 'GOOGLE';
      this._status('idle');
      if (err.code === 'CANCELLED') return false;
      throw err;
    } finally {
      this.signAbort = null;
    }
    const sameUser = this.state.user && this.state.user.sub && this.state.user.sub === r.user.sub;
    this.state = {
      deviceId: this.identity.id,
      user: r.user,
      ...this._wrap(r.refresh),
      // Back in the same account: what was merged before still holds.
      merged: sameUser ? this.state.merged || null : null,
      joinedAt: this.now(),
    };
    this.access = { token: r.access, expires: r.expires };
    this.cache.clear();
    this._save();
    this._status('idle');
    this._every();
    await this.sync();
    return true;
  }

  cancelSignIn() {
    this.signAbort?.abort();
  }

  // Leaves the account on this PC. `removed`: another PC took it out, or the
  // access was revoked; there is nothing to tidy up in Drive.
  //
  // The token is only forgotten, not given back to Google: revoking it would
  // revoke WaveDrop's access for the whole Google account, and sign out the
  // user's other PCs too.
  async signOut({ removed = null } = {}) {
    if (!this.signedIn) return;
    const fileId = this.state.fileId;
    this.stop();
    if (!removed && fileId) await this.drive.remove(fileId).catch(() => {});
    this.state = { deviceId: this.identity.id, user: removed ? this.state.user || null : null, lastError: removed };
    this.access = null;
    this.cache.clear();
    this.others = [];
    this._save();
    this._dropMine();
    this.emit('identity');
    this._status('idle');
    if (removed) this.emit('removed', removed);
  }

  // Takes another PC out of the account (its file goes; it notices and signs out).
  async removeDevice(id) {
    if (!this.signedIn || id === this.identity.id) return false;
    const f = this.files.find((x) => x.name === `device-${id}.json`);
    if (f) await this.drive.remove(f.id);
    this.others = this.others.filter((d) => d.id !== id);
    const c = this.contacts.get(id);
    if (c && c.mine) {
      this.contacts.remove(id);
      this.emit('contacts');
    }
    this._status(this.status);
    return true;
  }

  // ───────────── sync ─────────────

  sync() {
    if (!this.signedIn) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this._sync()
      .catch((err) => this._failed(err))
      .finally(() => {
        this.running = null;
        if (this.again && this.signedIn) {
          this.again = false;
          this.soon();
        }
      });
    return this.running;
  }

  async _sync() {
    this._status('syncing');
    const id = this.identity.id;
    const files = await this.drive.list();
    this.files = files;

    // This PC's file vanished: another PC took it out of the account (asked
    // directly, in case the list was just late to show a new file).
    if (this.state.fileId && !files.some((f) => f.id === this.state.fileId)) {
      try {
        await this.drive.read(this.state.fileId);
      } catch (err) {
        if (err.code === 'NOT_FOUND') return this.signOut({ removed: 'REMOVED' });
        throw err;
      }
    }
    if (this.state.staleFileId) {
      await this.drive.remove(this.state.staleFileId).catch(() => {});
      this.state.staleFileId = null;
    }

    const key = await this._accountKey(files);
    const cert = trust.certify(key.sk, this.identity.pk);
    if (this.state.accountPk !== key.pk || this.state.cert !== cert) {
      this.state.accountPk = key.pk;
      this.state.cert = cert;
      this.emit('identity');
    }

    // The other PCs' files (downloaded again only when they changed).
    const remote = [];
    for (const f of files) {
      const m = DEVICE_FILE.exec(f.name);
      if (!m || m[1] === id) continue;
      let c = this.cache.get(f.id);
      if (!c || c.modifiedTime !== f.modifiedTime) {
        try {
          c = { modifiedTime: f.modifiedTime, data: await this.drive.read(f.id) };
        } catch (err) {
          if (err.code === 'NOT_FOUND') continue; // removed meanwhile
          throw err;
        }
        this.cache.set(f.id, c);
      }
      if (c.data && c.data.device && c.data.device.id === m[1]) remote.push({ file: f, data: c.data });
    }
    for (const fid of this.cache.keys()) if (!files.some((f) => f.id === fid)) this.cache.delete(fid);

    // What changed here since last time. Joining an account that has data
    // already: its values win, so ours are stamped as older than anything.
    const now = this.now();
    const dirty = this.dirtyAt;
    const changedAt = Math.min(dirty || now, now);
    const fresh = !this.state.merged;
    const merged = this.state.merged || {};
    const local = this._collect();
    for (const [k, v] of Object.entries(local)) {
      const m = merged[k];
      if (!m || !same(m.v, v)) merged[k] = { v, at: fresh && remote.length ? 0 : changedAt, by: id };
    }
    for (const k of Object.keys(merged)) {
      if (k.startsWith('c.') && !(k in local) && merged[k].v !== null && !this._isMine(k.slice(2))) merged[k] = { v: null, at: changedAt, by: id };
    }

    // The newest value of each key, wherever it was made.
    const changes = {};
    for (const { data } of remote) {
      for (const [k, e] of Object.entries(data.entries || {})) {
        if (!VALID_KEY.test(k) || !e || typeof e.at !== 'number' || typeof e.by !== 'string') continue;
        if (newer(e, merged[k])) {
          merged[k] = { v: e.v === undefined ? null : e.v, at: e.at, by: e.by };
          changes[k] = merged[k].v;
        }
      }
    }
    const apply = {};
    for (const [k, v] of Object.entries(changes)) if (!same(k in local ? local[k] : null, v)) apply[k] = v;
    this.state.merged = merged;
    if (Object.keys(apply).length) this._apply(apply);

    this._syncMine(remote, key.pk);

    // Our own file, written only when something in it changed.
    const me = this.device();
    const device = { id, pk: P.b64(this.identity.pk), name: me.name, platform: me.platform, host: os.hostname(), cert };
    const body = { v: 1, device, entries: merged };
    const digest = stable(body);
    if (!this.state.fileId) {
      const own = files.find((f) => f.name === `device-${id}.json`);
      if (own) this.state.fileId = own.id;
    }
    if (!this.state.fileId) {
      const f = await this.drive.create(`device-${id}.json`, body);
      this.state.fileId = f.id;
      this.state.uploaded = digest;
    } else if (this.state.uploaded !== digest) {
      try {
        await this.drive.write(this.state.fileId, body);
      } catch (err) {
        if (err.code === 'NOT_FOUND') return this.signOut({ removed: 'REMOVED' });
        throw err;
      }
      this.state.uploaded = digest;
    }
    if (this.dirtyAt === dirty) this.dirtyAt = null;
    this.state.lastSync = this.now();
    this.state.lastError = null;
    this._save();
    this._status('idle');
  }

  async _accountKey(files) {
    // Two PCs signing in at the same moment may both create one: the oldest wins.
    const keys = files.filter((f) => f.name === KEY_FILE).sort((a, b) => String(a.createdTime).localeCompare(String(b.createdTime)) || a.id.localeCompare(b.id));
    if (keys.length) {
      const c = this.cache.get(keys[0].id);
      const data = c && c.modifiedTime === keys[0].modifiedTime ? c.data : await this.drive.read(keys[0].id);
      this.cache.set(keys[0].id, { modifiedTime: keys[0].modifiedTime, data });
      if (data && typeof data.sk === 'string' && trust.accountPkOf(data.sk) === data.pk) return data;
      throw Object.assign(new Error('bad account key'), { code: 'DRIVE' });
    }
    const key = trust.newAccountKey();
    const f = await this.drive.create(KEY_FILE, { v: 1, ...key, createdAt: this.now() });
    this.cache.set(f.id, { modifiedTime: f.modifiedTime, data: { v: 1, ...key } });
    this.files.push(f);
    return key;
  }

  _collect() {
    const out = { ...this.local.read() };
    for (const c of this.contacts.list()) {
      if (c.kind === 'phone' || c.mine || c.id === this.identity.id) continue;
      out[`c.${c.id}`] = contactValue(c);
    }
    return out;
  }

  _isMine(id) {
    const c = this.contacts.get(id);
    return !!(c && c.mine);
  }

  _apply(changes) {
    this.applying = true;
    try {
      const rest = {};
      let contactsChanged = false;
      for (const [k, v] of Object.entries(changes)) {
        if (!k.startsWith('c.')) {
          rest[k] = v;
          continue;
        }
        const cid = k.slice(2);
        if (cid === this.identity.id) continue;
        const c = this.contacts.get(cid);
        if (v === null) {
          if (c && !c.mine) {
            this.contacts.remove(cid);
            contactsChanged = true;
          }
          continue;
        }
        if (!v || typeof v.pk !== 'string' || (c && c.mine)) continue;
        try {
          if (P.deviceId(P.unb64(v.pk)) !== cid) continue; // the id must match the key
        } catch {
          continue;
        }
        const value = contactValue(v);
        this.contacts.upsert({ id: cid, kind: 'pc', ...value, account: value.account || undefined, lastSeen: c ? c.lastSeen : 0 });
        contactsChanged = true;
      }
      if (Object.keys(rest).length) this.local.apply(rest);
      if (contactsChanged) this.emit('contacts');
    } finally {
      this.applying = false;
    }
  }

  // The account's other PCs as contacts: trusted, "mine".
  _syncMine(remote, accountPk) {
    const devices = [];
    for (const { file, data } of remote) {
      const d = data.device;
      let pk;
      try {
        pk = P.unb64(d.pk);
      } catch {
        continue;
      }
      if (pk.length !== 32 || P.deviceId(pk) !== d.id || !trust.verifyCert(accountPk, pk, d.cert)) continue;
      devices.push({
        id: d.id,
        pk: d.pk,
        name: String(d.name || 'PC').slice(0, 40),
        platform: String(d.platform || '').slice(0, 16),
        host: String(d.host || '').slice(0, 64),
        updated: Date.parse(file.modifiedTime) || 0,
      });
    }
    let changed = false;
    for (const d of devices) {
      const c = this.contacts.get(d.id);
      if (c && c.mine && c.pk === d.pk && c.trusted && c.name === d.name && c.account === accountPk && c.host === d.host) continue;
      this.contacts.upsert({ id: d.id, pk: d.pk, name: d.name, platform: d.platform, host: d.host, kind: 'pc', trusted: true, mine: true, account: accountPk });
      changed = true;
    }
    for (const c of this.contacts.list()) {
      if (c.mine && !devices.some((d) => d.id === c.id)) {
        this.contacts.remove(c.id);
        changed = true;
      }
    }
    this.others = devices;
    if (changed) this.emit('contacts');
  }

  _dropMine() {
    let changed = false;
    for (const c of this.contacts.list()) {
      if (c.mine) {
        this.contacts.remove(c.id);
        changed = true;
      }
    }
    if (changed) this.emit('contacts');
  }

  _failed(err) {
    if (err && err.code === 'REVOKED') return this.signOut({ removed: 'REVOKED' });
    this.state.lastError = (err && err.code) || 'GOOGLE';
    this.lastErrorDetail = err && err.message;
    this._save();
    this._status('idle');
  }

  // ───────────── tokens ─────────────

  _wrap(refresh) {
    if (this.protect) return { refresh: this.protect(Buffer.from(refresh)).toString('base64'), protected: true };
    return { refresh: Buffer.from(refresh).toString('base64'), protected: false };
  }

  _refresh() {
    const raw = Buffer.from(this.state.refresh || '', 'base64');
    return (this.state.protected ? this.unprotect(raw) : raw).toString();
  }

  async _token(force) {
    if (!force && this.access && this.access.expires - 60_000 > this.now()) return this.access.token;
    let refresh;
    try {
      refresh = this._refresh();
    } catch {
      // The token cannot be read here (copied settings folder): sign in again.
      throw Object.assign(new Error('token unreadable'), { code: 'REVOKED' });
    }
    const t = await google.refreshAccess({ client: this.client, refresh, fetchImpl: this.fetch });
    this.access = { token: t.access, expires: t.expires };
    return t.access;
  }

  _status(s) {
    this.status = s;
    this.emit('change', this.view());
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Account, stable, contactValue };
