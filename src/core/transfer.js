'use strict';

// WaveDrop transfer protocol v2 (HTTP on the LAN, end-to-end encrypted).
//
//   GET  /Hello          public announcement (for Bluetooth / unicast probes)
//   GET  /Avatar         profile picture (visibility "everyone" only)
//   POST /Pair/Start     first contact: receiver shows a 6-digit code
//   POST /Pair/Finish    sender proves it typed the code (CPace, 3 attempts)
//   POST /Ask            sealed request (files, text, thumbnail) from a contact;
//                        held open until the receiver accepts or declines
//   POST /Chunk          one sealed 1 MiB chunk per request, in order. With the
//                        last chunk of a file the sender may add h (SHA-256 of
//                        the whole file, hex) and hm (its MAC under the session
//                        key); the receiver compares it with what it wrote and
//                        answers with its own sha256. Receivers that do not know
//                        h ignore it, so older versions and phones still work.
//                        A file the sender cannot read goes as skip=1 (signed
//                        with hm); only receivers whose answer said skip: 1.
//   POST /Cancel         sender aborts (a transfer it may resume later)
//
// Sends to one device queue up; parts and resume: see "sending" below. An
// /Ask may carry rid (this request's resume id), group/part/parts (one part of
// a big selection: the receiver accepts the group once and puts every part in
// the same folders) and resume (rid seen before: the receiver answers with
// what it already has).
//   /m/…                 phone web app and its API (see mobile.js)
//
// Every request after pairing is bound to the pinned public keys, so only the
// two devices can read the files: the network, a router or a second WaveDrop
// on the LAN see sizes and timing only.

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const P = require('../shared/protocol');
const { sanitizeRelPath, collectFiles, uniquePath, isInside, MAX_FILES } = require('./files');
const { vouch, adopt, learnAccount } = require('./account-trust');

const ASK_TIMEOUT_MS = 90_000;
const PAIR_TTL_MS = 3 * 60_000;
const PAIR_ATTEMPTS = 3;
const MAX_PAIRINGS = 5;
const IDLE_TIMEOUT_MS = 60_000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_ASK_BYTES = 48 * 1024 * 1024; // the file list of up to MAX_FILES files
const SPACE_MARGIN = 64 * 1024 * 1024; // leave the receiving disk a little room
const SMALL_FILE = 2 * 1024 * 1024; // up to two chunks: sent several at once
const WINDOW = 16; // chunks of one file the receiver buffers at once (it says so in its answer)
// How much travels at once, by the "Invio parallelo" setting: chunks of one
// file in flight, big files side by side, small files side by side.
const PARALLEL = {
  low: { window: 2, big: 1, small: 4 }, // slow network or a mechanical disk
  auto: { window: 8, big: 2, small: 8 },
  max: { window: 16, big: 4, small: 16 }, // fast wired network, SSD on both sides
};
const PART_FILES = Number(process.env.WAVEDROP_PART_FILES) || 2000; // a bigger selection goes in parts of this many files…
const PART_BYTES = 4 * 1024 ** 3; // …or of this many bytes, one request each
const CHUNK_TIMEOUT_MS = 30_000; // a chunk that gets no answer: the link is gone
const RESUME_KEEP_MS = 7 * 24 * 60 * 60_000; // half-received files wait this long
const CHECKPOINT_MS = 1000; // how often a transfer in progress notes where it is
const CHUNK_RETRIES = 4; // attempts after the first, for one chunk
// Errors worth trying the same chunk again for: the request may not even
// have reached the other side.
const RETRY_ERRORS = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'TIMEOUT', 'ECONNABORTED', 'ECONNREFUSED', 'UNREACHABLE', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sizeOf = (file) => {
  try {
    return fs.statSync(file).size;
  } catch {
    return -1;
  }
};
// Failures of the link rather than of the transfer: the send waits to resume.
const LINK_ERRORS = new Set(['UNREACHABLE', 'CONNECTION', 'TIMEOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'ECONNABORTED']);
const CONNECT_TIMEOUT_MS = 8000; // a LAN device answers in milliseconds; a firewall never
const THUMBNAIL_TIMEOUT_MS = 4000;
const MAX_THUMBNAIL_CHARS = 400_000;
const MAX_TEXT = 100_000;
const PROGRESS_MS = 120;
const KEEP_FINISHED_MS = 60_000;

const ACTIVE = new Set(['queued', 'preparing', 'pairing', 'waiting', 'sending', 'pending', 'receiving']);
const agent = new http.Agent({ keepAlive: true, maxSockets: 72 }); // the "max" level in flight, plus /Cancel

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function codeError(code, message = code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// Every file confirmed by the other side's SHA-256 (false when the receiver
// is a version or a phone that does not check).
const outgoingVerified = (t) => {
  const sent = (t.fileCount || 0) - (t.skippedLate || 0);
  return sent > 0 && t.verifiedFiles === sent;
};
// File f of the part being sent confirmed by the receiver. A set of indexes in
// the whole selection, so a file confirmed before an interruption and listed
// again when the part resumes counts once.
function markVerified(t, f) {
  (t.verifiedSet = t.verifiedSet || new Set()).add((t.base || 0) + f);
  t.verifiedFiles = t.verifiedSet.size;
}
const incomingVerified = (e) => e.files.some((f) => !f.skipped) && e.files.every((f) => f.skipped || f.verified);

// Speed over the last few seconds, in bytes per second, from the running
// total of bytes moved; and the seconds left at that speed.
class Meter {
  constructor(span = 3000) {
    this.span = span;
    this.samples = [];
  }

  add(total, now = Date.now()) {
    this.samples.push([now, total]);
    while (this.samples.length > 2 && now - this.samples[1][0] >= this.span) this.samples.shift();
  }

  rate() {
    if (this.samples.length < 2) return 0;
    const [t0, b0] = this.samples[0];
    const [t1, b1] = this.samples[this.samples.length - 1];
    return t1 > t0 ? ((b1 - b0) * 1000) / (t1 - t0) : 0;
  }

  eta(remaining) {
    const r = this.rate();
    return r > 0 ? Math.ceil(remaining / r) : null;
  }
}

// [from, to) index ranges of a selection, each within PART_FILES / PART_BYTES.
function splitParts(files) {
  const parts = [];
  let from = 0;
  let bytes = 0;
  files.forEach((f, i) => {
    if (i > from && (i - from >= PART_FILES || bytes + f.size > PART_BYTES)) {
      parts.push([from, i]);
      from = i;
      bytes = 0;
    }
    bytes += f.size;
  });
  parts.push([from, files.length]);
  return parts;
}

const withTimeout = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms).unref())]);

// What the UI calls the payload: the top-level items the user picked.
function describe(files, text) {
  if (!files.length && text) return { items: 1, label: null, isFolder: false, isText: true };
  const tops = [...new Set(files.map((f) => f.name.split('/')[0]))];
  return {
    items: tops.length,
    label: tops.length === 1 ? tops[0] : null,
    isFolder: tops.length === 1 && files.some((f) => f.name.includes('/')),
    isText: false,
  };
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(codeError('TOO_LARGE'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit = MAX_JSON_BYTES) {
  return JSON.parse((await readBody(req, limit)).toString('utf8'));
}

// Free bytes on the disk that holds dir (or its nearest existing parent);
// null when the system cannot tell.
async function freeSpace(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    try {
      const st = await fsp.statfs(d);
      return Number(st.bavail) * Number(st.bsize);
    } catch (err) {
      if (err.code !== 'ENOENT' || path.dirname(d) === d) return null;
    }
  }
}


function reply(res, status, body = {}) {
  if (res.headersSent || res.destroyed) return;
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  res.end(data);
}

// Small HTTP client: JSON in, JSON (or {}) out.
// connectTimeout: give up if the device does not even accept the connection
// (a firewall that drops it, a sleeping PC, a wrong address); timeout limits
// the whole exchange and defaults to none, since /Ask waits for a person.
function call(peer, method, route, { json, body, signal, timeout = 0, connectTimeout = CONNECT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const data = json !== undefined ? Buffer.from(JSON.stringify(json)) : body;
    const req = http.request(
      {
        host: peer.address,
        port: peer.port,
        method,
        path: route,
        agent,
        signal,
        timeout,
        headers: {
          'content-type': json !== undefined ? 'application/json' : 'application/octet-stream',
          'content-length': data ? data.length : 0,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let parsed = {};
          if ((res.headers['content-type'] || '').includes('json')) {
            try {
              parsed = JSON.parse(raw.toString('utf8'));
            } catch {}
          }
          resolve({ status: res.statusCode, body: parsed, raw });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(codeError('TIMEOUT')));
    req.on('socket', (socket) => {
      if (!socket.connecting) return; // a kept-alive connection
      const timer = setTimeout(() => req.destroy(codeError('UNREACHABLE')), connectTimeout);
      socket.once('connect', () => clearTimeout(timer));
      socket.once('close', () => clearTimeout(timer));
    });
    req.on('error', reject);
    req.end(data);
  });
}

// ChaCha20-Poly1305 chunks: native where the crypto library has it (Node's
// OpenSSL), otherwise on a pool of worker threads (Electron's BoringSSL lacks
// it); see crypto-pool.js. Both produce exactly the bytes of P.sealChunk.
const { sealChunk, openChunk, sealChunkAsync, openChunkAsync, stopPool } = require('./crypto-pool');

class TransferService extends EventEmitter {
  /**
   * @param {object} o
   * @param {{sk: Uint8Array, pk: Uint8Array, id: string}} o.identity
   * @param {import('./store').Contacts} o.contacts
   * @param {() => {name: string, platform: string, color: number}} o.profile
   * @param {() => 'everyone'|'contacts'|'off'} o.visibility
   * @param {() => object|null} o.hello            public announcement for GET /Hello
   * @param {() => string|null} o.avatarFile       path of our avatar JPEG
   * @param {(file: string) => Promise<string|null>} o.thumbnail
   * @param {(contact: object) => boolean} o.autoAccept
   * @param {(entry: object) => string} o.defaultSaveDir
   * @param {(record: object) => void} [o.onFinished]
   * @param {() => {ac: string, ce: string}|null} [o.accountCert] this PC's account certificate
   */
  constructor(o) {
    super();
    this.identity = o.identity;
    this.contacts = o.contacts;
    this.profile = o.profile;
    this.visibility = o.visibility;
    this.hello = o.hello;
    this.avatarFile = o.avatarFile;
    this.thumbnail = o.thumbnail;
    this.autoAccept = o.autoAccept;
    this.defaultSaveDir = o.defaultSaveDir;
    this.onFinished = o.onFinished || (() => {});
    this.accountCert = o.accountCert || (() => null);
    this.parallel = o.parallel || (() => 'auto'); // low | auto | max
    this.autoResume = o.autoResume || (() => true); // retry broken sends by themselves
    this.findPeer = o.findPeer || (() => null); // where a device is now (it may have moved)
    this.mobile = null; // set by MobileHub
    this.airdrop = null; // AirDropBridge, set by main on Linux (see airdrop.js)
    this.incoming = new Map();
    this.outgoing = new Map();
    this.pairings = new Map();
    this.reserved = new Set();
    this.port = 0;
    this.lanes = new Map(); // device id -> promise of the last job queued for it
    this.groups = new Map(); // "sender|group" -> { saveDir, topDirs, parts, at }: selections accepted
    this.resumeIn = new Map(); // "sender|rid" -> what a broken reception already has
    this.jobsStore = o.jobsStore || null; // { load(), save(list) }: interrupted sends
    this.resumeStore = o.resumeStore || null; // { load(), save(list) }: half receptions
    this.groupsStore = o.groupsStore || null; // { load(), save(list) }: where parts go
    this._loadJobs();
    this._loadResume();
    this._loadGroups();
  }

  // Prefers a fixed port so phones can bookmark the web app; falls back to any.
  async start(preferredPort = 0) {
    this.server = http.createServer((req, res) => {
      this._route(req, res).catch((err) => {
        if (!res.headersSent) reply(res, err.code === 'TOO_LARGE' ? 413 : 500, { error: err.message });
        else res.destroy();
      });
    });
    this.server.requestTimeout = 0; // /Ask waits for a human; /m/events is long-lived
    // Idle connections stay open a good while: with Node's default (5 s) the
    // sender could reuse one just as we closed it ("socket hang up") and the
    // transfer stopped for nothing.
    this.server.keepAliveTimeout = 65_000;
    this.server.headersTimeout = 70_000;
    const listen = (port) =>
      new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        this.server.once('error', onError);
        this.server.listen(port, '0.0.0.0', () => {
          this.server.off('error', onError);
          resolve(this.server.address().port);
        });
      });
    try {
      this.port = await listen(preferredPort);
    } catch (err) {
      if (!preferredPort || err.code !== 'EADDRINUSE') throw err;
      this.port = await listen(0);
    }
    return this.port;
  }

  stop() {
    this.stopping = true;
    // Sends to PCs still queued or running become interrupted, and receptions
    // in progress keep what arrived: the next start offers to continue them.
    for (const t of this.outgoing.values()) {
      if (!ACTIVE.has(t.status)) continue;
      if (this._resumable(t)) {
        t.status = 'interrupted';
        t.reason = 'closed';
      }
      t.abort.abort();
      t.codeWaiter?.reject(codeError('ABORTED'));
    }
    this._saveJobs(true);
    for (const e of this.incoming.values()) {
      if (e.status === 'receiving' && e.rid) {
        e.status = 'interrupted';
        e.error = 'WaveDrop è stato chiuso';
        this._keepForResume(e, true);
      } else if (ACTIVE.has(e.status)) this.cancelIncoming(e.id);
    }
    this._saveGroups(true);
    for (const p of this.pairings.values()) clearTimeout(p.timer); // codes on screen go with the app
    this.mobile?.stop();
    this.server?.close();
    agent.destroy();
    stopPool();
  }

  async _route(req, res) {
    const url = new URL(req.url, 'http://wavedrop');
    if (url.pathname === '/m' || url.pathname.startsWith('/m/')) {
      return this.mobile ? this.mobile.handle(req, res, url) : reply(res, 404);
    }
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /Hello': {
        const hello = this.hello();
        return hello ? reply(res, 200, { app: 'wavedrop', v: P.VERSION, ...hello }) : reply(res, 404);
      }
      case 'GET /Avatar':
        return this._avatar(res);
      case 'POST /Pair/Start':
        return this._pairStart(req, res);
      case 'POST /Pair/Finish':
        return this._pairFinish(req, res);
      case 'POST /Ask':
        return this._ask(req, res);
      case 'POST /Chunk':
        return this._chunk(req, res, url.searchParams);
      case 'POST /Cancel':
        return this._remoteCancel(res, url.searchParams);
      default:
        return reply(res, 404);
    }
  }

  _avatar(res) {
    const file = this.avatarFile();
    if (!file || this.visibility() !== 'everyone' || !fs.existsSync(file)) return reply(res, 404);
    const data = fs.readFileSync(file);
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': data.length, 'cache-control': 'max-age=3600' });
    res.end(data);
  }

  // ───────────── pairing: receiver side ─────────────

  async _pairStart(req, res) {
    const body = await readJson(req);
    if (this.visibility() !== 'everyone') return reply(res, 403, { reason: 'off' });
    let pkA;
    try {
      pkA = P.unb64(body.pk);
    } catch {
      return reply(res, 400);
    }
    if (pkA.length !== 32 || P.deviceId(pkA) !== body.id) return reply(res, 400);
    for (const p of this.pairings.values()) if (p.peer.id === body.id && p.status === 'waiting') this._endPairing(p, 'replaced');
    if ([...this.pairings.values()].filter((p) => p.status === 'waiting').length >= MAX_PAIRINGS) return reply(res, 429);

    const sid = P.randomBytes(16);
    const code = P.randomCode();
    const { y, Y } = P.cpaceStart(code, sid, pkA, this.identity.pk);
    const pairing = {
      id: P.b64(sid),
      sid,
      code,
      y,
      Y,
      pkA,
      peer: { id: body.id, name: clean(body.name, 40) || 'Sconosciuto', platform: clean(body.platform, 16) },
      attempts: PAIR_ATTEMPTS,
      status: 'waiting',
    };
    pairing.timer = setTimeout(() => this._endPairing(pairing, 'expired'), PAIR_TTL_MS);
    this.pairings.set(pairing.id, pairing);
    this.emit('pairing', pairing);
    const me = this.profile();
    reply(res, 200, {
      sid: pairing.id,
      Y: P.b64(Y),
      pk: P.b64(this.identity.pk),
      name: me.name,
      platform: me.platform,
      color: me.color,
    });
  }

  async _pairFinish(req, res) {
    const body = await readJson(req);
    const p = this.pairings.get(body.sid);
    if (!p || p.status !== 'waiting') return reply(res, 410, { reason: p ? p.status : 'unknown' });
    let keys = null;
    let theirMac = null;
    try {
      const YA = P.unb64(body.Y);
      keys = P.cpaceKeys(p.y, YA, p.sid, YA, p.Y, p.pkA, this.identity.pk);
      theirMac = P.unb64(body.mac);
    } catch {}
    if (!keys || !P.sameBytes(keys.macA, theirMac)) {
      p.attempts--;
      if (p.attempts <= 0) this._endPairing(p, 'failed');
      else this.emit('pairing', p);
      return reply(res, 403, { reason: 'bad-code', left: Math.max(0, p.attempts) });
    }
    this.contacts.upsert({ id: p.peer.id, pk: P.b64(p.pkA), name: p.peer.name, platform: p.peer.platform, kind: 'pc' });
    this._endPairing(p, 'done');
    reply(res, 200, { mac: P.b64(keys.macB) });
  }

  _endPairing(p, status) {
    if (p.status !== 'waiting') return;
    clearTimeout(p.timer);
    p.status = status;
    p.y = null;
    this.emit('pairing', p);
    setTimeout(() => this.pairings.delete(p.id), 30_000).unref();
  }

  cancelPairing(id) {
    const p = this.pairings.get(id);
    if (p) this._endPairing(p, 'cancelled');
  }

  viewPairing(p) {
    return {
      id: p.id,
      status: p.status,
      code: p.status === 'waiting' ? p.code : null,
      peer: p.peer,
      attempts: p.attempts,
    };
  }

  // ───────────── pairing: sender side ─────────────

  async _pair(peer, t) {
    const me = this.profile();
    const start = await call(peer, 'POST', '/Pair/Start', {
      json: { id: this.identity.id, pk: P.b64(this.identity.pk), name: me.name, platform: me.platform },
      signal: t.abort.signal,
      timeout: 15_000,
    });
    if (start.status === 403) throw codeError('OFF');
    if (start.status !== 200) throw codeError('PAIR_FAILED');
    const pkB = P.unb64(start.body.pk);
    // The device that answered must be the one we picked.
    if (P.deviceId(pkB) !== peer.id) throw codeError('PAIR_MISMATCH');
    const sid = P.unb64(start.body.sid);
    const YB = P.unb64(start.body.Y);

    t.status = 'pairing';
    t.pairError = null;
    this._out(t, true);
    for (;;) {
      const code = await new Promise((resolve, reject) => {
        t.codeWaiter = { resolve, reject };
      });
      const a = P.cpaceStart(code, sid, this.identity.pk, pkB);
      const keys = P.cpaceKeys(a.y, YB, sid, a.Y, YB, this.identity.pk, pkB);
      const fin = await call(peer, 'POST', '/Pair/Finish', {
        json: { sid: start.body.sid, Y: P.b64(a.Y), mac: P.b64(keys.macA) },
        signal: t.abort.signal,
        timeout: 15_000,
      });
      if (fin.status === 200) {
        let ok = false;
        try {
          ok = P.sameBytes(P.unb64(fin.body.mac), keys.macB);
        } catch {}
        if (!ok) throw codeError('PAIR_FAILED');
        this.contacts.upsert({
          id: peer.id,
          pk: P.b64(pkB),
          name: clean(start.body.name, 40) || peer.name,
          platform: clean(start.body.platform, 16) || peer.platform,
          color: Number.isInteger(start.body.color) ? start.body.color : 0,
          kind: 'pc',
        });
        t.pairError = null;
        this.emit('contacts');
        return;
      }
      if (fin.status === 403 && fin.body.left > 0) {
        t.pairError = { left: fin.body.left };
        this._out(t, true);
        continue;
      }
      throw codeError(fin.status === 403 ? 'PAIR_BAD_CODE' : 'PAIR_FAILED');
    }
  }

  submitCode(transferId, code) {
    const t = this.outgoing.get(transferId);
    if (!t || !t.codeWaiter || !/^\d{6}$/.test(String(code))) return false;
    t.codeWaiter.resolve(String(code));
    t.codeWaiter = null;
    return true;
  }

  // ───────────── receiving ─────────────

  async _ask(req, res) {
    const body = await readJson(req, MAX_ASK_BYTES);
    let contact = typeof body.id === 'string' ? this.contacts.get(body.id) : null;
    if (!contact && this.visibility() !== 'off') {
      // Another PC of an account we know (it shows its certificate): it
      // becomes a contact like its sibling. The sealed request below proves
      // it holds the key the certificate names.
      const sibling = vouch(this.contacts, body);
      if (sibling) {
        contact = adopt(this.contacts, body, sibling);
        this.emit('contacts');
      }
    }
    if (!contact) return reply(res, 401, { reason: 'unpaired' });
    if (this.visibility() === 'off') return reply(res, 403, { accepted: false, reason: 'off' });

    const peerPk = P.unb64(contact.pk);
    let opened;
    try {
      opened = P.askOpen({ sk: this.identity.sk, pk: this.identity.pk, peerPk, msg: body });
    } catch {
      return reply(res, 401, { reason: 'auth' }); // not really that contact
    }
    const r = opened.request || {};
    if (learnAccount(this.contacts, contact, r.acct)) this.emit('contacts');
    const files = Array.isArray(r.files) ? r.files : [];
    const text = typeof r.text === 'string' && r.text.trim() ? r.text.slice(0, MAX_TEXT) : null;
    if (!files.length && !text) return reply(res, 400, { error: 'bad request' });
    if (files.length > MAX_FILES) return reply(res, 413, { reason: 'too-many-files' });
    const list = files.map((f) => ({ name: sanitizeRelPath(f && f.name), size: Number(f && f.size), next: 0, done: false, pending: new Map() }));
    if (list.some((f) => !Number.isSafeInteger(f.size) || f.size < 0)) return reply(res, 400, { error: 'bad size' });

    // Resume and parts (see the header). Text-only requests have neither.
    const rid = typeof r.rid === 'string' && r.rid.length <= 100 ? r.rid : null;
    const group = typeof r.group === 'string' && r.group.length <= 100 ? r.group : null;
    const part = Number.isInteger(r.part) && r.part >= 0 ? r.part : 0;
    const parts = Number.isInteger(r.parts) && r.parts > part ? r.parts : 1;

    this.contacts.touch(contact.id, {
      name: clean(r.name, 40) || contact.name,
      platform: clean(r.platform, 16) || contact.platform,
      color: Number.isInteger(r.color) ? r.color : contact.color,
    });

    const entry = {
      id: crypto.randomUUID(),
      token: crypto.randomBytes(16).toString('hex'),
      contact: {
        id: contact.id,
        name: contact.nickname || clean(r.name, 40) || contact.name,
        platform: clean(r.platform, 16) || contact.platform,
        kind: contact.kind,
        trusted: !!contact.trusted,
        color: Number.isInteger(r.color) ? r.color : contact.color || 0,
        avatarUrl: contact.avatarData || null,
      },
      files: list,
      text,
      totalSize: list.reduce((n, f) => n + f.size, 0),
      received: 0,
      thumbnail:
        typeof r.thumbnail === 'string' &&
        /^data:image\/(png|jpeg);base64,/.test(r.thumbnail) &&
        r.thumbnail.length < MAX_THUMBNAIL_CHARS
          ? r.thumbnail
          : null,
      status: 'pending',
      paths: [],
      topDirs: new Map(),
      k1: opened.k1,
      eA: opened.eA,
      peerPk,
      lastEmit: 0,
      auto: false,
      rid,
      group,
      part,
      parts,
    };
    this.incoming.set(entry.id, entry);

    // The sender may be back before we noticed it had gone (it tries again
    // within seconds, our idle timeout is a minute): the old reception stops
    // here and hands over what it has, rather than both writing the same files.
    if (rid) {
      for (const old of [...this.incoming.values()]) {
        if (old !== entry && old.rid === rid && old.contact.id === contact.id) await this._handOver(old);
      }
    }

    // A send that broke off: take back what we kept, no question asked (the
    // user accepted it the first time).
    const kept = rid && r.resume ? this.resumeIn.get(`${contact.id}|${rid}`) : null;
    const resumed = kept && (await this._restore(entry, kept));
    const groupKey = group ? `${contact.id}|${group}` : null;
    const known = groupKey ? this.groups.get(groupKey) : null;
    const accepted = known && known.parts === parts && Date.now() - known.at < RESUME_KEEP_MS ? known : null;

    let decision;
    if (resumed) {
      entry.auto = true;
      entry.resumed = true;
      decision = { accept: true, saveDir: entry.saveDir };
      this.emit('incoming:new', entry);
    } else if (accepted) {
      // A part of a selection already accepted: same place, same folders,
      // even after a restart of this PC or hours later.
      entry.auto = true;
      entry.topDirs = accepted.topDirs;
      decision = { accept: true, saveDir: accepted.saveDir };
      this.emit('incoming:new', entry);
    } else if (this.autoAccept(contact)) {
      entry.auto = true;
      decision = { accept: true, saveDir: this.defaultSaveDir(entry) };
      this.emit('incoming:new', entry);
    } else {
      decision = await new Promise((resolve) => {
        entry.decide = resolve;
        entry.timer = setTimeout(() => resolve({ accept: false, reason: 'timeout' }), ASK_TIMEOUT_MS);
        res.on('close', () => {
          if (!res.writableFinished) resolve({ accept: false, reason: 'aborted' });
        });
        this.emit('incoming:new', entry);
      });
      clearTimeout(entry.timer);
      entry.decide = null;
    }

    if (decision.accept && !res.destroyed && list.length) {
      // Say so now rather than fail halfway through a big transfer.
      const free = await freeSpace(decision.saveDir);
      if (free != null && free < entry.totalSize - entry.received + SPACE_MARGIN) {
        entry.status = 'failed';
        entry.error = 'Spazio su disco insufficiente per ricevere questi file';
        reply(res, 507, { accepted: false, reason: 'space' });
        this._finishIfOver(entry);
        this.emit('incoming:update', entry);
        return;
      }
    }
    if (decision.accept && !res.destroyed) {
      entry.saveDir = decision.saveDir;
      if (groupKey) this._joinGroup(groupKey, entry);
      if (resumed) this._forgetResume(`${contact.id}|${rid}`);
      const answer = { accepted: true, session: entry.id, token: entry.token, skip: 1, window: WINDOW };
      const acct = this.accountCert();
      if (acct) answer.acct = acct; // which account this PC is in, for the sender
      if (resumed) {
        answer.resume = {
          done: list.flatMap((f, i) => (f.done ? [i] : [])),
          verified: list.flatMap((f, i) => (f.verified ? [i] : [])),
          from: list.flatMap((f, i) => (!f.done && f.next > 0 ? [[i, f.next]] : [])),
        };
      }
      const { key, msg } = P.answerSeal({ k1: entry.k1, eA: entry.eA, peerPk, answer });
      entry.key = Buffer.from(key);
      entry.status = list.length && !list.every((f) => f.done) ? 'receiving' : 'done';
      reply(res, 200, msg);
      if (list.length) this._touchIdle(entry);
    } else {
      entry.status = decision.reason === 'aborted' ? 'cancelled' : 'declined';
      entry.reason = decision.reason || 'declined';
      reply(res, 403, { accepted: false, reason: entry.reason });
    }
    this._finishIfOver(entry);
    this.emit('incoming:update', entry);
  }

  async _destination(entry, relName) {
    const saveDir = entry.saveDir;
    const parts = relName.split('/');
    let target;
    if (parts.length > 1) {
      // Each received folder gets its own unique top-level name, so a second
      // "Foto" folder becomes "Foto (1)" instead of merging into the first.
      // The parts of one big selection share these names (see _joinGroup).
      let top = entry.topDirs.get(parts[0]);
      if (!top) {
        top = uniquePath(path.join(saveDir, parts[0]), this.reserved);
        entry.topDirs.set(parts[0], top);
        if (entry.group) this._saveGroups();
      }
      target = path.join(top, ...parts.slice(1));
    } else {
      target = path.join(saveDir, parts[0]);
    }
    const dest = uniquePath(target, this.reserved);
    if (!isInside(dest, saveDir)) throw new Error('invalid path');
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    return dest;
  }

  // Chunks of one file may arrive up to WINDOW at a time (senders that saw
  // window in our answer keep several in flight). Each request waits until its
  // chunk is written: they are put back in order, written at their place in the
  // file and hashed as they go, so the whole-file check needs no second pass.
  async _chunk(req, res, q) {
    const entry = this.incoming.get(q.get('s'));
    if (!entry) {
      // Not a session of this run (WaveDrop restarted since): the sender
      // resumes with a new /Ask, which finds what was kept.
      req.resume();
      return reply(res, 401, { reason: 'session' });
    }
    if (entry.status === 'done') {
      // A copy sent again after its answer got lost, when everything had
      // already arrived (the other chunks finished the job): all is well.
      const done = entry.files[Number(q.get('f'))];
      req.resume();
      if (done && done.done) return reply(res, 200, q.get('last') === '1' ? { ok: true, dup: true, sha256: done.sha256 } : { ok: true, dup: true });
    }
    if (entry.status !== 'receiving' || !entry.key) {
      req.resume();
      return reply(res, 410, { reason: entry.status });
    }
    const f = Number(q.get('f'));
    if (q.get('skip') === '1') return this._skip(req, res, entry, f, q);
    const c = Number(q.get('c'));
    const last = q.get('last') === '1';
    const file = entry.files[f];
    // A chunk sent again after a network hiccup (its answer was lost): we
    // already have it, say so; the last one of a file brings its SHA-256 again.
    if (file && Number.isInteger(c) && (file.done || c < file.next)) {
      req.resume();
      return reply(res, 200, file.done && last ? { ok: true, dup: true, sha256: file.sha256 } : { ok: true, dup: true });
    }
    if (file && file.pending.has(c)) {
      req.resume();
      return reply(res, 409, { reason: 'busy' }); // the first copy is still being written
    }
    if (!file || !Number.isInteger(c) || c >= file.next + WINDOW) {
      req.resume();
      return reply(res, 409, { reason: 'order' });
    }
    const total = P.chunkCount(file.size);
    if (last !== (c === total - 1)) {
      req.resume();
      return reply(res, 400, { reason: 'framing' });
    }
    const expected = last ? file.size - c * P.CHUNK_SIZE : P.CHUNK_SIZE;
    file.pending.set(c, null); // taken: a copy of this chunk is refused

    let plain = null;
    try {
      const sealed = await readBody(req, P.CHUNK_SIZE + P.TAG_SIZE);
      this._touchIdle(entry);
      plain = await openChunkAsync(entry.key, entry.id, f, c, last, sealed).catch(() => null);
    } catch (err) {
      file.pending.delete(c);
      throw err;
    }
    if (!entry.key || entry.status !== 'receiving') {
      file.pending.delete(c);
      return reply(res, 410, { reason: entry.status });
    }
    if (!plain || plain.length !== expected) {
      file.pending.delete(c);
      await this._failIncoming(entry, 'Dati non autentici: trasferimento interrotto');
      return reply(res, 400, { reason: 'auth' });
    }
    const result = await new Promise((resolve) => {
      file.pending.set(c, { plain, last, h: q.get('h'), hm: q.get('hm'), resolve });
      this._flush(entry, f, file);
    });
    reply(res, result.status, result.body);
    if (result.status !== 200) return;
    if (entry.files.every((x) => x.done)) {
      entry.status = 'done';
      this._finishIfOver(entry);
      this.emit('incoming:update', entry);
    } else {
      this._progress(entry);
    }
  }

  // Writes the chunks of file f that are next in line; one writer per file.
  async _flush(entry, f, file) {
    if (file.flushing) return;
    file.flushing = true;
    try {
      for (;;) {
        const item = file.pending.get(file.next);
        if (!item) break; // not arrived, or still being decrypted
        file.pending.delete(file.next);
        const result = await this._writeChunk(entry, f, file, file.next, item);
        item.resolve(result);
        if (result.status !== 200) {
          for (const other of file.pending.values()) other?.resolve({ status: 410, body: { reason: entry.status } });
          file.pending.clear();
          break;
        }
      }
    } finally {
      file.flushing = false;
    }
  }

  // One chunk, in order: written at its place, hashed; the last one closes,
  // checks and renames the file. Resolves with the HTTP answer for its request.
  async _writeChunk(entry, f, file, c, { plain, last, h, hm }) {
    if (entry.status !== 'receiving') return { status: 410, body: { reason: entry.status } };
    try {
      if (!file.fh) {
        if (!file.dest) {
          file.dest = await this._destination(entry, file.name);
          file.part = `${file.dest}.wavedrop-part`;
        }
        // A resumed file keeps what it had (see _resume); a new one starts empty.
        file.fh = await fsp.open(file.part, c > 0 ? 'r+' : 'w');
        if (!file.hash) file.hash = crypto.createHash('sha256');
      }
      await file.fh.write(plain, 0, plain.length, c * P.CHUNK_SIZE);
      // Stopped while we wrote (WaveDrop closing, another reception taking
      // over): what was kept says where we are, so nothing moves past it.
      if (entry.status !== 'receiving') return { status: 410, body: { reason: entry.status } };
      file.hash.update(plain);
    } catch (err) {
      const space = err.code === 'ENOSPC';
      await this._failIncoming(entry, space ? 'Spazio su disco esaurito sul PC che riceve' : `Impossibile salvare «${file.name}» (${err.code || err.message})`);
      return { status: space ? 507 : 500, body: { reason: space ? 'space' : 'write' } };
    }
    file.next = c + 1;
    file.got = (file.got || 0) + plain.length;
    entry.received += plain.length;
    this._touchIdle(entry);
    // Now and then, note on disk how far we are: if this PC goes off without
    // warning (a crash, a power cut), the transfer can still resume.
    if (entry.rid && Date.now() - (entry.checkpoint || 0) > CHECKPOINT_MS * Math.max(1, entry.files.length / 1000)) {
      entry.checkpoint = Date.now();
      this._keepForResume(entry);
    }
    if (!last) return { status: 200, body: { ok: true } };

    const written = (await file.fh.stat()).size;
    await file.fh.close();
    file.fh = null;
    file.sha256 = file.hash.digest('hex');
    file.hash = null;
    if (written !== file.size) {
      await this._failIncoming(entry, `«${file.name}» non è stato scritto per intero`);
      return { status: 500, body: { reason: 'write' } };
    }
    // End-to-end check: the sender's SHA-256 of what it read against ours of
    // what we wrote. A file that does not match is thrown away.
    if (h) {
      let mac = null;
      try {
        mac = P.unb64(hm || '');
      } catch {}
      if (!P.sameBytes(mac, P.verifyMac(entry.key, entry.id, f, h))) {
        await this._failIncoming(entry, 'Dati non autentici: trasferimento interrotto');
        return { status: 400, body: { reason: 'auth' } };
      }
      if (h !== file.sha256) {
        await fsp.rm(file.part, { force: true }).catch(() => {});
        await this._failIncoming(entry, `I dati di «${file.name}» non coincidono con quelli inviati: file scartato`);
        return { status: 422, body: { reason: 'verify', sha256: file.sha256 } };
      }
      file.verified = true;
    }
    if (entry.status !== 'receiving') return { status: 410, body: { reason: entry.status } }; // see above
    await fsp.rename(file.part, file.dest);
    this.reserved.delete(file.dest);
    file.done = true;
    entry.paths.push(file.dest);
    return { status: 200, body: { ok: true, sha256: file.sha256 } };
  }

  // The sender could not read file f (in use, no permission, changed while
  // read): it is left out, the rest goes on. Signed, so only the sender can.
  async _skip(req, res, entry, f, q) {
    req.resume();
    const file = entry.files[f];
    if (!file || file.done || file.pending.size || file.flushing) return reply(res, 409, { reason: 'order' });
    let mac = null;
    try {
      mac = P.unb64(q.get('hm') || '');
    } catch {}
    if (!P.sameBytes(mac, P.mac(entry.key, P.lv('wd-skip', entry.id, String(f))))) {
      await this._failIncoming(entry, 'Dati non autentici: trasferimento interrotto');
      return reply(res, 400, { reason: 'auth' });
    }
    if (file.fh) await file.fh.close().catch(() => {});
    file.fh = null;
    if (file.part) await fsp.rm(file.part, { force: true }).catch(() => {});
    if (file.dest) this.reserved.delete(file.dest);
    file.done = true;
    file.skipped = true;
    entry.received += file.size - (file.got || 0); // so the progress still reaches the end
    this._touchIdle(entry);
    reply(res, 200, { ok: true });
    if (entry.files.every((x) => x.done)) {
      entry.status = 'done';
      this._finishIfOver(entry);
      this.emit('incoming:update', entry);
    } else {
      this._progress(entry);
    }
  }

  _remoteCancel(res, q) {
    const entry = this.incoming.get(q.get('s'));
    if (!entry || q.get('t') !== entry.token) return reply(res, 401);
    // The sender stopped mid-way: keep what arrived, it may resume.
    if (entry.status === 'receiving' && entry.rid && q.get('discard') !== '1') this._interruptIncoming(entry, `${entry.contact.name} ha messo in pausa l'invio`);
    else {
      this._abortIncoming(entry, 'cancelled');
      if (q.get('discard') === '1') this._forgetGroup(entry); // given up for good: no more parts
    }
    reply(res, 200, { ok: true });
  }

  // An older reception of the same request (see _ask) stops and keeps what it
  // has, as if the link had dropped just now.
  async _handOver(old) {
    if (old.decide) return old.decide({ accept: false, reason: 'aborted' });
    if (old.status !== 'receiving') return;
    // Let a write already under way finish, so what is kept matches the disk.
    for (let i = 0; i < 200 && old.files.some((f) => f.flushing); i++) await sleep(10);
    old.handedOver = true;
    this._interruptIncoming(old, 'La connessione si è interrotta');
  }

  _touchIdle(entry) {
    clearTimeout(entry.idle);
    entry.idle = setTimeout(() => this._interruptIncoming(entry, 'La connessione si è interrotta'), IDLE_TIMEOUT_MS);
    entry.idle.unref?.();
  }

  // The link went away (or the sender paused): a reception that can be
  // resumed keeps its files; one that cannot (older senders) fails.
  _interruptIncoming(entry, message) {
    if (entry.status !== 'receiving') return;
    if (!entry.rid) return this._failIncoming(entry, message);
    entry.status = 'interrupted';
    entry.error = message;
    this._finishIfOver(entry);
    this.emit('incoming:update', entry);
  }

  // What a broken reception has, kept on disk with its half files until the
  // sender comes back (or RESUME_KEEP_MS passes).
  _keepForResume(entry, sync = false) {
    const state = {
      key: `${entry.contact.id}|${entry.rid}`,
      sender: entry.contact.id,
      senderName: entry.contact.name,
      rid: entry.rid,
      saveDir: entry.saveDir,
      topDirs: [...entry.topDirs],
      at: Date.now(),
      size: entry.totalSize,
      received: entry.received,
      files: entry.files.map((f) => ({
        name: f.name,
        size: f.size,
        done: !!f.done,
        skipped: !!f.skipped,
        verified: !!f.verified,
        dest: f.dest || null,
        part: !f.done && f.part ? f.part : null,
        next: f.done ? 0 : f.next || 0,
      })),
    };
    this.resumeIn.set(state.key, state);
    this._saveResume(sync);
  }

  async _restore(entry, state) {
    const files = entry.files;
    if (files.length !== state.files.length || files.some((f, i) => f.name !== state.files[i].name || f.size !== state.files[i].size)) return false;
    entry.saveDir = state.saveDir;
    entry.topDirs = new Map(state.topDirs);
    for (const top of entry.topDirs.values()) this.reserved.add(top);
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const s = state.files[i];
      if (s.done) {
        Object.assign(f, { done: true, skipped: s.skipped, verified: s.verified, dest: s.dest });
        if (!s.skipped && s.dest) entry.paths.push(s.dest);
        entry.received += f.size;
        continue;
      }
      if (s.part && s.dest && !fs.existsSync(s.part) && sizeOf(s.dest) === f.size) {
        // It was finished after this was noted (WaveDrop went off just then):
        // the file is in place under the name this reception chose for it.
        // Checked too: a part becomes the file only once its SHA-256 matched
        // the sender's, and senders that resume (rid) always send it.
        Object.assign(f, { done: true, verified: true, dest: s.dest });
        entry.paths.push(s.dest);
        entry.received += f.size;
        continue;
      }
      if (!s.part || !s.next || !fs.existsSync(s.part)) {
        if (s.part) await fsp.rm(s.part, { force: true }).catch(() => {});
        if (s.dest) this.reserved.delete(s.dest); // it starts again under its own name, not "name (1)"
        continue;
      }
      // Keep the whole chunks that arrived; their SHA-256 is rebuilt from disk
      // so the check at the end still covers the entire file. The last chunk
      // always comes again, even when it had arrived: it brings the sender's
      // SHA-256 and closes the file (a file of exactly so many MiB would
      // otherwise wait for it forever).
      const keep = Math.min(s.next * P.CHUNK_SIZE, f.size);
      const fh = await fsp.open(s.part, 'r+');
      try {
        const have = (await fh.stat()).size;
        const next = Math.min(s.next, Math.floor(have / P.CHUNK_SIZE), P.chunkCount(f.size) - 1);
        const bytes = Math.min(next * P.CHUNK_SIZE, keep);
        await fh.truncate(bytes);
        const hash = crypto.createHash('sha256');
        const buf = Buffer.allocUnsafe(4 * P.CHUNK_SIZE);
        for (let at = 0; at < bytes; ) {
          const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, bytes - at), at);
          if (!bytesRead) break;
          hash.update(buf.subarray(0, bytesRead));
          at += bytesRead;
        }
        Object.assign(f, { dest: s.dest, part: s.part, next, got: bytes, hash });
        this.reserved.add(s.dest);
        entry.received += bytes;
      } finally {
        await fh.close();
      }
    }
    return true;
  }

  _forgetResume(key) {
    if (this.resumeIn.delete(key)) this._saveResume();
  }

  // ───────────── parts of one selection ─────────────
  // A big selection arrives in parts, one request each. All of them go in the
  // same place and the same folders, a faithful copy of what was sent: the
  // first part's "Foto" is where the second part's "Foto/…" files go, never
  // "Foto (1)". Kept on disk, so it holds after a restart of this PC (an
  // update, say) or a send that waits hours to resume.

  _joinGroup(key, entry) {
    const g = this.groups.get(key);
    if (g && g.saveDir === entry.saveDir) {
      // A resumed part brings back the folders it knew: one map for them all.
      if (entry.topDirs !== g.topDirs) {
        for (const [name, top] of entry.topDirs) if (!g.topDirs.has(name)) g.topDirs.set(name, top);
        entry.topDirs = g.topDirs;
      }
      g.at = Date.now();
    } else {
      this.groups.set(key, { key, saveDir: entry.saveDir, topDirs: entry.topDirs, parts: entry.parts, at: Date.now() });
    }
    this._saveGroups();
  }

  _forgetGroup(entry) {
    if (entry.group && this.groups.delete(`${entry.contact.id}|${entry.group}`)) this._saveGroups();
  }

  _loadGroups() {
    for (const g of (this.groupsStore && this.groupsStore.load()) || []) {
      if (!g || !g.key || typeof g.saveDir !== 'string' || Date.now() - g.at > RESUME_KEEP_MS) continue;
      this.groups.set(g.key, { key: g.key, saveDir: g.saveDir, topDirs: new Map(Array.isArray(g.topDirs) ? g.topDirs : []), parts: g.parts, at: g.at });
    }
  }

  _saveGroups(sync = false) {
    if (!this.groupsStore) return;
    const list = [...this.groups.values()].map((g) => ({ ...g, topDirs: [...g.topDirs] }));
    if (sync && this.groupsStore.saveSync) this.groupsStore.saveSync(list);
    else this.groupsStore.save(list);
  }

  /** The user gives up a reception that was waiting to resume: its half files go. */
  async discardIncoming(key) {
    const state = this.resumeIn.get(key);
    if (!state) return;
    for (const f of state.files) if (f.part) await fsp.rm(f.part, { force: true }).catch(() => {});
    this._forgetResume(key);
    this.emit('resume-in');
  }

  listResumeIn() {
    return [...this.resumeIn.values()].map((s) => ({ key: s.key, sender: s.senderName, size: s.size, received: s.received, at: s.at, files: s.files.length }));
  }

  _loadResume() {
    const list = (this.resumeStore && this.resumeStore.load()) || [];
    for (const s of list) {
      if (!s || !s.key) continue;
      if (Date.now() - s.at > RESUME_KEEP_MS) {
        for (const f of s.files || []) if (f.part) fs.rm(f.part, { force: true }, () => {});
        continue;
      }
      this.resumeIn.set(s.key, s);
    }
    if (list.length !== this.resumeIn.size) this._saveResume();
  }

  _saveResume(sync = false) {
    const list = [...this.resumeIn.values()];
    if (sync && this.resumeStore?.saveSync) this.resumeStore.saveSync(list);
    else this.resumeStore?.save(list);
  }

  async _discardPartials(entry) {
    for (const file of entry.files) {
      if (file.done || !file.part) continue;
      try {
        await file.fh?.close();
      } catch {}
      file.fh = null;
      await fsp.rm(file.part, { force: true }).catch(() => {});
      this.reserved.delete(file.dest);
    }
  }

  async _failIncoming(entry, message) {
    if (!ACTIVE.has(entry.status)) return;
    entry.status = 'failed';
    entry.error = message;
    this._finishIfOver(entry);
    this.emit('incoming:update', entry);
  }

  _abortIncoming(entry, status) {
    if (!ACTIVE.has(entry.status)) return;
    if (entry.decide) return entry.decide({ accept: false, reason: status === 'cancelled' ? 'aborted' : 'declined' });
    entry.status = status;
    this._finishIfOver(entry);
    this.emit('incoming:update', entry);
  }

  respond(id, accept, saveDir) {
    this.incoming.get(id)?.decide?.({ accept: !!accept, saveDir, reason: accept ? null : 'declined' });
  }

  cancelIncoming(id) {
    const entry = this.incoming.get(id);
    if (!entry) return;
    this._abortIncoming(entry, 'cancelled-local');
    if (!this.stopping) this._forgetGroup(entry); // the user stopped it: no more parts
  }

  isReceivedPath(p) {
    const resolved = path.resolve(p);
    for (const e of this.incoming.values()) {
      if (e.paths.includes(resolved) || [...e.topDirs.values()].includes(resolved)) return true;
    }
    return false;
  }

  _progress(entry) {
    const now = Date.now();
    (entry.meter = entry.meter || new Meter()).add(entry.received, now);
    if (now - entry.lastEmit < PROGRESS_MS) return;
    entry.lastEmit = now;
    this.emit('incoming:update', entry);
  }

  _finishIfOver(entry) {
    if (ACTIVE.has(entry.status) || entry.endedAt) return;
    entry.endedAt = Date.now();
    clearTimeout(entry.idle);
    entry.key = null;
    if (entry.rid && entry.checkpoint && entry.status !== 'interrupted') this._forgetResume(`${entry.contact.id}|${entry.rid}`);
    if (entry.status === 'interrupted') {
      // Waiting for the sender to come back: files stay, no history yet.
      for (const f of entry.files) {
        if (f.fh) f.fh.close().catch(() => {});
        f.fh = null;
      }
      this._keepForResume(entry);
      setTimeout(() => this.incoming.delete(entry.id), KEEP_FINISHED_MS).unref();
      return;
    }
    if (entry.status !== 'done') this._discardPartials(entry);
    else if (entry.part === entry.parts - 1) this._forgetGroup(entry); // the whole selection is here
    for (const top of entry.topDirs.values()) this.reserved.delete(top);
    this.onFinished({
      direction: 'in',
      peer: entry.contact.name,
      platform: entry.contact.platform,
      summary: describe(entry.files, entry.text),
      size: entry.totalSize,
      status: entry.status,
      verified: entry.status === 'done' && incomingVerified(entry),
      skipped: entry.files.filter((x) => x.skipped).length,
      text: entry.text ? entry.text.slice(0, 500) : null,
      reveal: this.viewIncoming(entry).reveal,
    });
    setTimeout(() => this.incoming.delete(entry.id), KEEP_FINISHED_MS).unref();
  }

  viewIncoming(e) {
    return {
      id: e.id,
      status: e.status,
      sender: e.contact,
      ...describe(e.files, e.text),
      text: e.text,
      totalSize: e.totalSize,
      received: e.received,
      progress: e.totalSize ? e.received / e.totalSize : e.status === 'done' ? 1 : 0,
      rate: e.status === 'receiving' && e.meter ? e.meter.rate() : 0,
      eta: e.status === 'receiving' && e.meter ? e.meter.eta(e.totalSize - e.received) : null,
      thumbnail: e.thumbnail,
      paths: e.paths,
      reveal: e.topDirs.values().next().value || e.paths[0] || null,
      auto: e.auto,
      error: e.error || null,
      verified: incomingVerified(e),
      skipped: e.files.filter((x) => x.skipped).length,
      resumed: !!e.resumed,
      part: e.parts > 1 ? e.part + 1 : null,
      parts: e.parts > 1 ? e.parts : null,
      resumeKey: e.status === 'interrupted' ? `${e.contact.id}|${e.rid}` : null,
    };
  }

  // ───────────── sending ─────────────

  activeFor(peerId) {
    for (const t of this.outgoing.values()) if (t.peerId === peerId && ACTIVE.has(t.status)) return t;
    return null;
  }

  // ───────────── queue, parts, resume ─────────────
  //
  // Every send is a job in its device's queue: jobs to one device go one after
  // the other, to different devices at the same time. A big selection goes in
  // parts (PART_FILES / PART_BYTES), each its own request; the receiver accepts
  // the first and the rest follow. When the link breaks, or the user pauses, a
  // send to a PC becomes 'interrupted' (kept across restarts in jobsStore):
  // once the device is back, resume() asks it what it already has, and only
  // the missing files, and the rest of a half-sent one, go.

  /** Queues a send; resolves with its id once it has finished (or stopped). */
  send(peer, { paths = [], text = null, pairOnly = false } = {}) {
    const t = {
      id: crypto.randomUUID(),
      rid: crypto.randomUUID(),
      peerId: peer.id,
      peerName: peer.name,
      peer: { address: peer.address, port: peer.port },
      transport: peer.transport || 'lan',
      status: 'queued',
      sent: 0,
      total: 0,
      paths,
      text,
      pairOnly,
      // What was picked, until the files are gathered: "«Foto»", "3 elementi".
      summary: pairOnly
        ? { items: 0, label: null, isFolder: false, isText: false, pairOnly: true }
        : paths.length
          ? { items: paths.length, label: paths.length === 1 ? path.basename(paths[0]) : null, isFolder: false, isText: false }
          : describe([], text),
      abort: new AbortController(),
      startedAt: Date.now(),
      lastEmit: 0,
    };
    return this._enqueue(t, peer);
  }

  _enqueue(t, peer) {
    this.outgoing.set(t.id, t);
    this._out(t, true);
    const before = this.lanes.get(t.peerId) || Promise.resolve();
    const job = before.then(() => this._run(t, peer)).then(() => t.id);
    this.lanes.set(t.peerId, job.catch(() => {}));
    return job;
  }

  /** Continues an interrupted send to `peer` (the device is back). */
  resume(id, peer) {
    const t = this.outgoing.get(id);
    if (!t || t.status !== 'interrupted') return null;
    clearTimeout(t.retryTimer);
    Object.assign(t, {
      retryAt: null,
      autoResume: false,
      sentAtResume: t.sent,
      status: 'queued',
      reason: null,
      detail: null,
      endedAt: null,
      peerBack: false,
      resuming: true,
      abort: new AbortController(),
      peer: { address: peer.address, port: peer.port },
      meter: null,
    });
    return this._enqueue(t, peer);
  }

  /** Gives up an interrupted send. */
  discard(id) {
    const t = this.outgoing.get(id);
    if (!t || t.status !== 'interrupted') return;
    clearTimeout(t.retryTimer);
    this.outgoing.delete(id);
    this._saveJobs();
    this.emit('outgoing:update', { ...t, status: 'cancelled' });
  }

  /** Holds an interrupted send that was retrying by itself: it waits for "Riprendi". */
  hold(id) {
    const t = this.outgoing.get(id);
    if (!t || t.status !== 'interrupted') return;
    clearTimeout(t.retryTimer);
    Object.assign(t, { reason: 'paused', retryAt: null, autoResume: false });
    this._saveJobs();
    this._out(t, true);
  }

  // A send cut off by the network tries again by itself: after a pause that
  // grows (3, 6, 12, 24, then every 30 s) while the device is still there,
  // or as soon as it is back (main calls deviceBack). Only a pause the user
  // asked for waits for "Riprendi".
  _scheduleRetry(t) {
    if (!this.autoResume() || this.stopping || t.reason === 'paused' || !this._resumable(t)) return;
    clearTimeout(t.retryTimer);
    t.retries = (t.retries || 0) + 1;
    const delay = Math.min(30_000, 3000 * 2 ** (t.retries - 1));
    t.retryAt = Date.now() + delay;
    t.autoResume = true; // also: resume when the device shows up again
    t.retryTimer = setTimeout(() => {
      if (t.status !== 'interrupted' || this.stopping) return;
      const peer = this.findPeer(t.peerId);
      if (peer) this.resume(t.id, peer);
      else {
        t.retryAt = null; // not on the network now: deviceBack picks it up
        this._out(t, true);
      }
    }, delay);
    t.retryTimer.unref?.();
  }

  /** Marks the interrupted sends to a device that just came back; returns them. */
  deviceBack(peerId) {
    const back = [];
    for (const t of this.outgoing.values()) {
      if (t.peerId === peerId && t.status === 'interrupted' && !t.peerBack) {
        t.peerBack = true;
        back.push(t);
        this._out(t, true);
      }
    }
    return back;
  }

  _resumable(t) {
    return t.transport === 'lan' && !t.pairOnly && !(t.paths.length === 0 && t.text && !t.files);
  }

  async _run(t, peer) {
    if (t.abort.signal.aborted) {
      if (t.status !== 'interrupted') t.status = 'cancelled';
      return this._finish(t);
    }
    t.status = 'preparing';
    this._out(t, true);
    try {
      if (t.pairOnly) {
        if (t.transport === 'mobile') throw codeError('PHONE_QR', 'I telefoni si collegano con il codice QR');
        if (t.transport === 'airdrop') throw codeError('AIRDROP_PAIR', 'I dispositivi Apple non si abbinano');
        await this._pair(peer, t);
        t.status = 'done';
        return;
      }
      if (!t.files) {
        const onProgress = (n) => {
          t.found = n;
          this._out(t);
        };
        const { files, skipped } = t.paths.length ? await collectFiles(t.paths, { onProgress }) : { files: [], skipped: [] };
        t.skipped = skipped;
        t.fileCount = files.length;
        if (!files.length) t.detail = skipped.length ? skipped[0].name : null;
        if (!files.length && !t.text) throw codeError(skipped.length ? 'UNREADABLE' : 'NOTHING', 'Nessun file da inviare');
        t.files = files;
        t.total = files.reduce((n, f) => n + f.size, 0);
        t.summary = describe(files, t.text);
        t.parts = splitParts(files);
        t.partIndex = 0;
      }
      if (t.thumbnail === undefined) {
        t.thumbnail = t.files.length ? await withTimeout(this.thumbnail(t.files[0].abs).catch(() => null), THUMBNAIL_TIMEOUT_MS) : null;
      }
      if (t.abort.signal.aborted) throw codeError('ABORTED');

      if (t.transport === 'mobile') {
        await this.mobile.sendToPhone(t, peer, t.files, t.text, t.thumbnail);
      } else if (t.transport === 'airdrop') {
        await this._sendAirDrop(peer, t, t.files, t.text);
      } else {
        if (!this.contacts.get(peer.id)) await this._pair(peer, t);
        for (let p = t.partIndex || 0; p < t.parts.length; p++) {
          t.partIndex = p;
          await this._askAndUpload(peer, t, p);
          if (t.status === 'declined') return;
        }
        t.status = 'done';
      }
    } catch (err) {
      if (t.status === 'interrupted') return; // stop() already decided
      t.cause = err.message && err.message !== err.code ? `${err.code || ''} ${err.message}`.trim() : err.code || null;
      const paused = t.abort.signal.aborted && t.accepted && !t.cancelForGood;
      if (this._resumable(t) && (paused || LINK_ERRORS.has(err.code))) {
        // Waits for the device (or the user) to continue it.
        t.status = 'interrupted';
        t.reason = paused ? 'paused' : err.code;
        if (paused) this._notifyCancel(t);
      } else if (t.abort.signal.aborted) t.status = 'cancelled';
      else if (err.code === 'REMOTE_CANCELLED') {
        t.status = 'cancelled';
        t.reason = 'remote';
      } else if (err.code === 'OFF') {
        t.status = 'declined';
        t.reason = 'off';
      } else {
        t.status = 'failed';
        t.reason = err.code || err.message;
        this._notifyCancel(t);
      }
    } finally {
      this._finish(t);
    }
  }

  _finish(t) {
    t.codeWaiter = null;
    t.endedAt = Date.now();
    if (t.status === 'done') t.sent = t.total;
    if (t.status === 'interrupted') this._scheduleRetry(t); // before the UI hears of it
    this._out(t, true);
    if (t.status === 'interrupted') {
      this._saveJobs();
      this.emit('log', t);
      return;
    }
    if (t.status === 'failed') this.emit('log', t);
    if (t.resuming || t.accepted) this._saveJobs(); // it was in the list of resumable ones
    this.onFinished({
      direction: 'out',
      peer: t.peerName,
      summary: t.summary,
      size: t.total,
      status: t.status,
      reason: t.reason || null,
      detail: t.detail || null,
      verified: t.status === 'done' && outgoingVerified(t),
      skipped: t.skipped ? t.skipped.length : 0,
      skippedList: (t.skipped || []).slice(0, 50),
      text: t.text ? t.text.slice(0, 500) : null,
      ...(t.transport === 'airdrop' ? { via: 'airdrop' } : {}),
    });
    setTimeout(() => this.outgoing.delete(t.id), KEEP_FINISHED_MS).unref();
  }

  // Interrupted sends (and ones still queued when the app closes) are kept
  // with their file list, so they can resume after a restart.
  _saveJobs(sync = false) {
    if (!this.jobsStore) return;
    const list = [];
    for (const t of this.outgoing.values()) {
      // Running sends to PCs too, as interrupted: after a crash they resume.
      const running = t.accepted && ACTIVE.has(t.status) && this._resumable(t);
      if (t.status !== 'interrupted' && !running) continue;
      list.push({
        id: t.id,
        rid: t.rid,
        peerId: t.peerId,
        peerName: t.peerName,
        transport: t.transport,
        paths: t.paths,
        text: t.text,
        files: t.files ? t.files.map(({ abs, name, size, mtimeMs }) => ({ abs, name, size, mtimeMs })) : null,
        parts: t.parts || null,
        partIndex: t.partIndex || 0,
        verifiedList: t.verifiedSet ? [...t.verifiedSet] : [],
        total: t.total,
        sent: t.sent,
        summary: t.summary,
        skipped: (t.skipped || []).slice(0, 50),
        fileCount: t.fileCount || 0,
        reason: t.reason || null,
        startedAt: t.startedAt,
      });
    }
    if (sync && this.jobsStore.saveSync) this.jobsStore.saveSync(list);
    else this.jobsStore.save(list);
  }

  _loadJobs() {
    for (const j of (this.jobsStore && this.jobsStore.load()) || []) {
      if (!j || !j.id || !j.peerId) continue;
      const verifiedSet = new Set(Array.isArray(j.verifiedList) ? j.verifiedList : []);
      this.outgoing.set(j.id, {
        ...j,
        files: j.files,
        verifiedSet,
        verifiedFiles: verifiedSet.size,
        status: 'interrupted',
        peer: {},
        abort: new AbortController(),
        lastEmit: 0,
        endedAt: Date.now(),
        restored: true,
        autoResume: j.reason !== 'paused' && this.autoResume(),
      });
    }
  }

  async _askAndUpload(peer, t, p, retried = false) {
    const [from, to] = t.parts[p];
    const files = t.files.slice(from, to);
    const text = p === 0 ? t.text : null;
    t.status = 'waiting';
    this._out(t, true);
    const contact = this.contacts.get(peer.id);
    const me = this.profile();
    const acct = this.accountCert();
    const { e, k1, msg } = P.askSeal({
      sk: this.identity.sk,
      pk: this.identity.pk,
      peerPk: P.unb64(contact.pk),
      request: {
        name: me.name,
        platform: me.platform,
        color: me.color,
        files: files.map(({ name, size }) => ({ name, size })),
        text,
        thumbnail: p === 0 ? t.thumbnail : null,
        rid: `${t.rid}:${p}`,
        ...(t.parts.length > 1 ? { group: t.rid, part: p, parts: t.parts.length } : {}),
        ...(t.resuming ? { resume: 1 } : {}),
        ...(acct ? { acct } : {}),
      },
    });
    // With an account, the certificate goes outside too: a receiver that
    // knows another PC of the account accepts this one without a code.
    const outer = acct ? { pk: P.b64(this.identity.pk), ac: acct.ac, ce: acct.ce } : {};
    const res = await call(peer, 'POST', '/Ask', { json: { id: this.identity.id, ...outer, ...msg }, signal: t.abort.signal });
    // Too long a list for the receiver (older versions take 10,000 files and 2 MB).
    if (res.status === 413 || (res.status === 400 && files.length > 10000)) throw codeError('TOO_MANY_FILES');
    if (res.status === 507) throw codeError('NO_SPACE');

    if (res.status === 401 && res.body.reason === 'unpaired' && !retried) {
      // They no longer know us (reset or removed us): pair again, once.
      this.contacts.remove(peer.id);
      this.emit('contacts');
      await this._pair(peer, t);
      return this._askAndUpload(peer, t, p, true);
    }
    if (res.status === 401) throw codeError('AUTH');
    if (res.status !== 200) {
      t.status = 'declined';
      t.reason = res.body.reason || 'declined';
      return;
    }

    let opened;
    try {
      opened = P.answerOpen({ k1, sk: this.identity.sk, e, msg: res.body });
    } catch {
      throw codeError('AUTH'); // answer not from the paired device
    }
    if (learnAccount(this.contacts, contact, opened.answer.acct)) this.emit('contacts');
    if (!opened.answer.accepted) {
      t.status = 'declined';
      t.reason = 'declined';
      return;
    }
    t.accepted = true;
    t.session = { session: opened.answer.session, token: opened.answer.token };
    t.canSkip = opened.answer.skip === 1; // the receiver takes skip=1 for files we cannot read
    t.lanes = PARALLEL[this.parallel()] || PARALLEL.auto;
    t.window = Math.min(t.lanes.window, Math.max(1, Number(opened.answer.window) || 1)); // what it buffers per file
    // What went before this part, and what the receiver already has of it.
    t.sent = t.files.slice(0, from).reduce((n, f) => n + f.size, 0);
    t.base = from; // this part's first file in the whole selection
    if (!files.length) return;

    t.status = 'sending';
    t.meter = null;
    this._out(t, true);
    this._saveJobs();
    const key = Buffer.from(opened.key);
    await this._sendAll(peer, t, key, files, opened.answer.resume || null);
    t.resuming = false; // the next part starts fresh
  }

  // To an Apple device through the AirDrop bridge: no pairing (AirDrop has
  // its own prompt on the device) and no byte counts, only whole files.
  async _sendAirDrop(peer, t, files, text) {
    if (!this.airdrop) throw codeError('AIRDROP_OFF');
    t.status = 'waiting';
    this._out(t, true);
    const sizes = new Map(files.map((f) => [path.basename(f.name), f.size]));
    const r = await this.airdrop.send(peer, {
      files,
      text,
      signal: t.abort.signal,
      onEvent: (ev) => {
        if (ev.type === 'accepted' && t.status !== 'sending') {
          t.status = 'sending';
          this._out(t, true);
        } else if (ev.type === 'sent' && ev.name) {
          t.sent = Math.min(t.total, t.sent + (sizes.get(ev.name) || 0));
          this._out(t, true);
        }
      },
    });
    if (r.status === 'done') t.status = 'done';
    else if (r.status === 'declined') {
      t.status = 'declined';
      t.reason = 'declined';
    } else if (r.status === 'cancelled') throw codeError(t.abort.signal.aborted ? 'ABORTED' : 'REMOTE_CANCELLED');
    else throw codeError(r.reason || 'AIRDROP_FAILED');
  }

  // Big files go one at a time (a disk reads them fastest in sequence); small
  // ones, a request each, go several at once, so a folder of thousands of
  // little files does not wait on one round trip per file. The receiver keeps
  // each file's chunks in order, and different files are independent.
  async _sendAll(peer, t, key, files, resume = null) {
    const done = new Set(resume && Array.isArray(resume.done) ? resume.done : []);
    const verified = new Set(resume && Array.isArray(resume.verified) ? resume.verified : []);
    const from = new Map(resume && Array.isArray(resume.from) ? resume.from.filter((x) => Array.isArray(x)) : []);
    const small = [];
    const big = [];
    files.forEach((file, f) => {
      if (done.has(f)) {
        t.sent += file.size;
        if (verified.has(f)) markVerified(t, f);
        return;
      }
      const start = Math.max(0, Math.min(Number(from.get(f)) || 0, P.chunkCount(file.size) - 1));
      if (start) t.sent += start * P.CHUNK_SIZE;
      file.from = start;
      (file.size <= SMALL_FILE ? small : big).push(f);
    });
    t.meter = null; // the speed counts from here, not the bytes it already had
    this._out(t, true);
    let next = 0;
    let failure = null;
    const worker = async () => {
      while (!failure && next < small.length) {
        const f = small[next++];
        try {
          await this._sendOrSkip(peer, t, key, f, files[f]);
        } catch (err) {
          failure = failure || err;
        }
      }
    };
    const lanes = t.lanes || PARALLEL.auto;
    await Promise.all(Array.from({ length: Math.min(lanes.small, small.length) }, worker));
    if (failure) throw failure;
    // Big files side by side too (each with its own chunks in flight): more
    // connections fill a fast link better, at the cost of more disk seeking.
    let nextBig = 0;
    const bigWorker = async () => {
      while (!failure && nextBig < big.length) {
        const f = big[nextBig++];
        try {
          await this._sendOrSkip(peer, t, key, f, files[f]);
        } catch (err) {
          failure = failure || err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(lanes.big, big.length) }, bigWorker));
    if (failure) throw failure;
  }

  // A file that turns out unreadable (in use, no permission) or changes while
  // it is read is left out when the receiver allows it, instead of stopping
  // everything; older receivers still stop, with the file's name.
  async _sendOrSkip(peer, t, key, f, file) {
    const before = t.sent;
    try {
      await this._sendFile(peer, t, key, f, file, file.from || 0);
    } catch (err) {
      if (!t.canSkip || !['UNREADABLE', 'CHANGED'].includes(err.code) || t.abort.signal.aborted) throw err;
      const { session } = t.session;
      const hm = encodeURIComponent(P.b64(P.mac(key, P.lv('wd-skip', session, String(f)))));
      const r = await call(peer, 'POST', `/Chunk?s=${encodeURIComponent(session)}&f=${f}&skip=1&hm=${hm}`, { body: Buffer.alloc(0), signal: t.abort.signal });
      if (r.status === 410) throw codeError('REMOTE_CANCELLED');
      if (r.status === 401) throw codeError('CONNECTION'); // restarted over there (see _sendFile)
      if (r.status !== 200) throw err;
      t.skipped = t.skipped || [];
      t.skipped.push({ name: file.name, reason: err.code });
      t.skippedLate = (t.skippedLate || 0) + 1;
      t.sent = before + file.size - (file.from || 0) * P.CHUNK_SIZE; // keep the progress honest
      this._out(t);
    }
  }

  // One file, as sealed chunks. Up to t.window chunks travel at once (the
  // receiver said how many it buffers; 1 for older versions); they are read
  // and hashed in order, sealed on the crypto pool. `from` > 0 resumes a file
  // the receiver already has in part: the first chunks are only hashed.
  async _sendFile(peer, t, key, f, file, from = 0) {
    const fail = (code) => {
      t.detail = file.name;
      return codeError(code);
    };
    let fh;
    try {
      fh = await fsp.open(file.abs, 'r');
    } catch {
      throw fail('UNREADABLE');
    }
    const inFlight = new Set();
    let failure = null;
    try {
      const before = await fh.stat();
      if (before.size !== file.size) throw fail('CHANGED');
      const session = t.session.session;
      const hash = crypto.createHash('sha256');
      const count = P.chunkCount(file.size);
      const window = Math.max(1, t.window || 1);
      const read = async (c, len) => {
        const buf = Buffer.allocUnsafe(len);
        let bytesRead;
        try {
          ({ bytesRead } = await fh.read(buf, 0, len, c * P.CHUNK_SIZE));
        } catch {
          throw fail('UNREADABLE');
        }
        if (bytesRead !== len) throw fail('CHANGED');
        return buf;
      };
      for (let c = 0; c < count && !failure; c++) {
        const last = c === count - 1;
        const len = last ? file.size - c * P.CHUNK_SIZE : P.CHUNK_SIZE;
        const plain = await read(c, len);
        hash.update(plain);
        if (c < from) continue; // already on the other side
        let route = `/Chunk?s=${encodeURIComponent(session)}&f=${f}&c=${c}&last=${last ? 1 : 0}`;
        let digest = null;
        if (last) {
          // Changed while we read it? Then what went out is a mix: stop here.
          const after = await fh.stat();
          if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw fail('CHANGED');
          digest = hash.digest('hex');
          route += `&h=${digest}&hm=${encodeURIComponent(P.b64(P.verifyMac(key, session, f, digest)))}`;
        }
        const job = (async () => {
          const sealed = await sealChunkAsync(key, session, f, c, last, plain);
          const r = await this._postChunk(peer, t, route, sealed);
          // 410: the reception is over; if it broke on their side it can resume.
          if (r.status === 410) throw codeError(r.body.reason === 'interrupted' || r.body.reason === 'failed' ? 'CONNECTION' : 'REMOTE_CANCELLED');
          // 401: they no longer know this session, because WaveDrop restarted
          // over there (an update, a crash) while we were retrying. Resume: the
          // new /Ask finds what they kept on disk.
          if (r.status === 401) throw codeError('CONNECTION');
          if (r.status === 507) throw codeError('NO_SPACE');
          if (r.status === 422) throw fail('VERIFY_MISMATCH');
          if (r.status === 500 && r.body.reason === 'write') throw fail('REMOTE_WRITE');
          if (r.status !== 200) throw codeError(`HTTP_${r.status}`);
          if (last && typeof r.body.sha256 === 'string') {
            if (r.body.sha256 !== digest) throw fail('VERIFY_MISMATCH');
            markVerified(t, f);
          }
          t.sent += len;
          this._out(t);
        })();
        inFlight.add(job);
        job.catch((err) => (failure = failure || err)).finally(() => inFlight.delete(job));
        while (inFlight.size >= window && !failure) await Promise.race(inFlight).catch(() => {});
      }
      await Promise.allSettled([...inFlight]);
      if (failure) throw failure;
    } finally {
      await Promise.allSettled([...inFlight]);
      await fh.close();
    }
  }

  // A send already accepted by a PC is paused, not lost (resume() continues
  // it); `forGood` really stops it.
  // One chunk, tried again a few times when the network hiccups (Wi-Fi that
  // drops a packet, a connection reset): only a link that stays down for good
  // interrupts the transfer. The receiver answers a copy it already has with
  // "ok", so sending one twice is harmless.
  async _postChunk(peer, t, route, sealed) {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await call(peer, 'POST', route, { body: sealed, signal: t.abort.signal, timeout: CHUNK_TIMEOUT_MS });
        if (r.status === 409 && r.body.reason === 'busy' && attempt < CHUNK_RETRIES) {
          await sleep(300 * (attempt + 1));
          continue;
        }
        return r;
      } catch (err) {
        if (t.abort.signal.aborted || attempt >= CHUNK_RETRIES || !RETRY_ERRORS.has(err.code)) throw err;
        t.hiccups = (t.hiccups || 0) + 1;
        await sleep(500 * 2 ** attempt); // 0.5, 1, 2, 4 s
      }
    }
  }

  cancelOutgoing(id, forGood = false) {
    const t = this.outgoing.get(id);
    if (!t || !ACTIVE.has(t.status)) return;
    t.cancelForGood = forGood;
    t.abort.abort();
    t.codeWaiter?.reject(codeError('ABORTED'));
    if (t.transport === 'mobile') this.mobile?.cancel(t);
    else this._notifyCancel(t);
  }

  _notifyCancel(t) {
    if (!t.session || t.transport === 'mobile') return;
    const { session, token } = t.session;
    const discard = t.cancelForGood || t.status === 'failed' ? '&discard=1' : '';
    call(t.peer, 'POST', `/Cancel?s=${encodeURIComponent(session)}&t=${encodeURIComponent(token)}${discard}`, { timeout: 5000 }).catch(() => {});
  }

  _out(t, force = false) {
    const now = Date.now();
    if (t.status === 'sending') (t.meter = t.meter || new Meter()).add(t.sent, now);
    // Moving again for a while: the next break starts the waits from scratch.
    if (t.retries && t.status === 'sending' && t.sent - (t.sentAtResume || 0) > 32 * 1024 * 1024) t.retries = 0;
    if (!force && now - t.lastEmit < PROGRESS_MS) return;
    t.lastEmit = now;
    this.emit('outgoing:update', t);
  }

  viewOutgoing(t) {
    return {
      id: t.id,
      peerId: t.peerId,
      peerName: t.peerName,
      status: t.status,
      reason: t.reason || null,
      pairError: t.pairError || null,
      detail: t.detail || null,
      found: t.found || 0,
      skipped: t.skipped ? t.skipped.length : 0,
      skippedNames: t.skipped ? t.skipped.slice(0, 3).map((x) => x.name) : [],
      verified: outgoingVerified(t),
      ahead: t.status === 'queued' ? this._ahead(t) : 0,
      part: t.parts && t.parts.length > 1 ? (t.partIndex || 0) + 1 : null,
      parts: t.parts && t.parts.length > 1 ? t.parts.length : null,
      peerBack: !!t.peerBack,
      transport: t.transport,
      autoResume: !!t.autoResume,
      retryAt: t.retryAt || null,
      retries: t.retries || 0,
      hiccups: t.hiccups || 0,
      skippedList: (t.skipped || []).slice(0, 10),
      ...t.summary,
      progress: t.total ? t.sent / t.total : t.status === 'done' ? 1 : 0,
      rate: t.status === 'sending' && t.meter ? t.meter.rate() : 0,
      eta: t.status === 'sending' && t.meter ? t.meter.eta(t.total - t.sent) : null,
      endedAt: t.endedAt || null,
    };
  }

  _ahead(t) {
    let n = 0;
    for (const o of this.outgoing.values()) {
      if (o === t) break;
      if (o.peerId === t.peerId && (o.status === 'queued' || ACTIVE.has(o.status))) n++;
    }
    return n;
  }

  listOutgoing() {
    return [...this.outgoing.values()].map((t) => this.viewOutgoing(t));
  }
}

module.exports = { TransferService, ACTIVE, describe, call, reply, readJson, readBody, sealChunk, openChunk, codeError };
