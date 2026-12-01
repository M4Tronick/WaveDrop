'use strict';

// PC → phone downloads, with a simulated phone: it listens on /m/events,
// accepts, pulls the chunks and checks each file's SHA-256 like the apps do.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const P = require('../src/shared/protocol');
const { loadIdentity, Contacts } = require('../src/core/store');
const { TransferService } = require('../src/core/transfer');
const { MobileHub } = require('../src/core/mobile');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function pcWithPhone() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-mobile-'));
  const identity = loadIdentity(dir);
  const contacts = new Contacts(dir, identity);
  const service = new TransferService({
    identity,
    contacts,
    profile: () => ({ name: 'PC', platform: 'win32', color: 0 }),
    visibility: () => 'everyone',
    hello: () => null,
    avatarFile: () => null,
    thumbnail: async () => null,
    autoAccept: () => false,
    defaultSaveDir: () => dir,
  });
  const hub = new MobileHub({ service, identity, contacts, profile: () => ({ name: 'PC', platform: 'win32' }), webDir: dir, iconFile: '' });
  await service.start(0);
  const phone = P.newKeyPair();
  const phoneId = P.deviceId(phone.pk);
  contacts.upsert({ id: phoneId, pk: P.b64(phone.pk), name: 'Telefono', platform: 'android', kind: 'phone', trusted: true });
  return { dir, identity, service, hub, phone, phoneId };
}

const base = (env) => `http://127.0.0.1:${env.service.port}`;

// Opens the phone's event stream; resolves once the PC counts the phone as
// connected, with `offer` resolving to the first 'offer' event.
async function connectPhone(env) {
  const offer = nextOffer(env);
  for (let i = 0; i < 100 && !env.hub.sessions.has(env.phoneId); i++) await new Promise((r) => setTimeout(r, 20));
  return { offer };
}

function nextOffer(env) {
  const t = Date.now();
  const link = P.pairKey(env.phone.sk, env.phone.pk, env.identity.pk, 'link');
  const sig = P.b64(P.mac(link, P.lv('wd-events', String(t))));
  return new Promise((resolve, reject) => {
    const req = http.get(`${base(env)}/m/events?id=${env.phoneId}&t=${t}&sig=${encodeURIComponent(sig)}`, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        const m = /event: offer\ndata: (.*)\n/.exec(buf);
        if (m) resolve({ event: JSON.parse(m[1]), close: () => req.destroy() });
      });
    });
    req.on('error', reject);
  });
}

async function post(env, route, json) {
  const r = await fetch(base(env) + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// The phone side of one download; `tamper` changes what it reports.
async function phoneDownload(env, ev, { verify = true, tamper = false } = {}) {
  const opened = P.askOpen({ sk: env.phone.sk, pk: env.phone.pk, peerPk: env.identity.pk, msg: ev });
  const sealed = P.answerSeal({ k1: opened.k1, eA: opened.eA, peerPk: env.identity.pk, answer: verify ? { accepted: true, verify: 1 } : { accepted: true } });
  assert.equal((await post(env, '/m/answer', { offer: ev.offer, ...sealed.msg })).status, 200);
  const files = opened.request.files;
  const mine = [];
  const theirs = [];
  for (let f = 0; f < files.length; f++) {
    const hash = P.sha256Stream();
    const count = P.chunkCount(files[f].size);
    for (let c = 0; c < count; c++) {
      const r = await fetch(`${base(env)}/m/chunk?o=${ev.offer}&f=${f}&c=${c}`);
      const plain = P.openChunk(sealed.key, ev.offer, f, c, c === count - 1, new Uint8Array(await r.arrayBuffer()));
      hash.update(plain);
      if (c === count - 1) {
        const h = r.headers.get('x-wd-sha256');
        const mac = r.headers.get('x-wd-sha256-mac');
        assert.ok(P.sameBytes(P.unb64(mac), P.verifyMac(sealed.key, ev.offer, f, h)), 'the PC signs its hash');
        theirs.push(h);
      }
    }
    mine.push(P.hex(hash.digest()));
  }
  if (tamper) mine[0] = sha(Buffer.from('altro'));
  let report = null;
  if (verify) report = await post(env, '/m/verified', { offer: ev.offer, sha256: mine, mac: P.b64(P.verifiedMac(sealed.key, ev.offer, mine)) });
  return { mine, theirs, report };
}

test('PC → phone: each file carries the PC hash, and the phone confirms it', async () => {
  const env = await pcWithPhone();
  const data = crypto.randomBytes(2 * P.CHUNK_SIZE + 77);
  const file = path.join(env.dir, 'video.bin');
  fs.writeFileSync(file, data);
  fs.writeFileSync(path.join(env.dir, 'nota.txt'), 'ciao');
  const { offer: pending } = await connectPhone(env);
  const sending = env.service.send({ id: env.phoneId, name: 'Telefono', transport: 'mobile' }, { paths: [file, path.join(env.dir, 'nota.txt')] });
  const { event, close } = await pending;
  const { mine, theirs, report } = await phoneDownload(env, event);
  assert.deepEqual(theirs, [sha(data), sha(Buffer.from('ciao'))]);
  assert.deepEqual(mine, theirs);
  assert.deepEqual(report.body, { ok: true });
  const id = await sending;
  const out = env.service.viewOutgoing(env.service.outgoing.get(id));
  assert.equal(out.status, 'done');
  assert.equal(out.verified, true);
  close();
  env.service.stop();
});

test('PC → phone: a phone that saved different data makes the send fail', async () => {
  const env = await pcWithPhone();
  const file = path.join(env.dir, 'foto.jpg');
  fs.writeFileSync(file, crypto.randomBytes(5000));
  const { offer: pending } = await connectPhone(env);
  const sending = env.service.send({ id: env.phoneId, name: 'Telefono', transport: 'mobile' }, { paths: [file] });
  const { event, close } = await pending;
  const { report } = await phoneDownload(env, event, { tamper: true });
  assert.deepEqual(report.body, { ok: false });
  const out = env.service.viewOutgoing(env.service.outgoing.get(await sending));
  assert.equal(out.status, 'failed');
  assert.equal(out.reason, 'VERIFY_MISMATCH');
  assert.equal(out.detail, 'foto.jpg');
  close();
  env.service.stop();
});

test('PC → phone: older phones (no verify in the answer) finish at once, unverified', async () => {
  const env = await pcWithPhone();
  const file = path.join(env.dir, 'doc.pdf');
  fs.writeFileSync(file, crypto.randomBytes(1000));
  const { offer: pending } = await connectPhone(env);
  const sending = env.service.send({ id: env.phoneId, name: 'Telefono', transport: 'mobile' }, { paths: [file] });
  const { event, close } = await pending;
  await phoneDownload(env, event, { verify: false });
  const out = env.service.viewOutgoing(env.service.outgoing.get(await sending));
  assert.equal(out.status, 'done');
  assert.equal(out.verified, false);
  close();
  env.service.stop();
});
