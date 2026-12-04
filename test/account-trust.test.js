'use strict';

// PCs of one account vouch for each other: whoever trusts one of them, and
// knows its account, trusts the others without a code. Nobody else can join.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const P = require('../src/shared/protocol');
const { loadIdentity, Contacts } = require('../src/core/store');
const { Discovery } = require('../src/core/discovery');
const trust = require('../src/core/account-trust');
const { pairedNodes, makeNode } = require('./helpers/pair');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function device() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-acct-'));
  const identity = loadIdentity(dir);
  return { dir, identity, contacts: new Contacts(dir, identity) };
}

const pkOf = (d) => P.b64(d.identity.pk);

test('a certificate holds only for the device and the account it was made for', () => {
  const key = trust.newAccountKey();
  const other = trust.newAccountKey();
  const a = device();
  const b = device();
  const ce = trust.certify(key.sk, a.identity.pk);
  assert.equal(trust.accountPkOf(key.sk), key.pk);
  assert.ok(trust.verifyCert(key.pk, a.identity.pk, ce));
  assert.ok(!trust.verifyCert(key.pk, b.identity.pk, ce), 'not for another device');
  assert.ok(!trust.verifyCert(other.pk, a.identity.pk, ce), 'not for another account');
  assert.ok(!trust.verifyCert(key.pk, a.identity.pk, 'junk'));
});

test('a device is vouched for only by a contact of the same account, with a valid certificate', () => {
  const key = trust.newAccountKey();
  const me = device();
  const a = device();
  const b = device();
  me.contacts.upsert({ id: a.identity.id, pk: pkOf(a), name: 'Casa', platform: 'win32', kind: 'pc', trusted: true });
  const peerB = { id: b.identity.id, pk: pkOf(b), ac: key.pk, ce: trust.certify(key.sk, b.identity.pk) };

  assert.equal(trust.vouch(me.contacts, peerB), null, 'the account of A is not known yet');
  assert.equal(trust.learnAccount(me.contacts, me.contacts.get(a.identity.id), { ac: key.pk, ce: 'bad' }), false);
  assert.ok(trust.learnAccount(me.contacts, me.contacts.get(a.identity.id), { ac: key.pk, ce: trust.certify(key.sk, a.identity.pk) }));
  assert.equal(me.contacts.get(a.identity.id).account, key.pk);

  assert.equal(trust.vouch(me.contacts, peerB).id, a.identity.id);
  // A certificate made by another account key, a wrong id, or someone else's
  // certificate: no.
  const rogue = trust.newAccountKey();
  assert.equal(trust.vouch(me.contacts, { ...peerB, ce: trust.certify(rogue.sk, b.identity.pk) }), null);
  assert.equal(trust.vouch(me.contacts, { ...peerB, id: a.identity.id }), null);
  const c = device();
  assert.equal(trust.vouch(me.contacts, { ...peerB, id: c.identity.id, pk: pkOf(c) }), null);

  const added = trust.adopt(me.contacts, peerB, trust.vouch(me.contacts, peerB), { name: 'Ufficio' });
  assert.equal(added.trusted, true, 'as trusted as A');
  assert.equal(added.account, key.pk);
  assert.equal(added.name, 'Ufficio');
});

test('another PC of the account seen on the network becomes a contact by itself', () => {
  const key = trust.newAccountKey();
  const me = device();
  const a = device();
  const b = device();
  me.contacts.upsert({ id: a.identity.id, pk: pkOf(a), name: 'Casa', platform: 'win32', kind: 'pc', trusted: false, account: key.pk });
  const discovery = new Discovery(() => ({ id: me.identity.id, visibility: 'everyone', port: 1 }), me.contacts);
  let told = 0;
  discovery.on('contacts', () => told++);
  const hello = { kind: 'hello', vis: 'everyone', id: b.identity.id, pk: pkOf(b), name: 'Matteo', platform: 'win32', port: 47481, c: 3 };
  discovery.ingest({ ...hello, ac: key.pk, ce: trust.certify(trust.newAccountKey().sk, b.identity.pk) }, '10.0.0.9');
  assert.equal(me.contacts.get(b.identity.id), null, 'not with a certificate of another account');
  discovery.ingest({ ...hello, ac: key.pk, ce: trust.certify(key.sk, b.identity.pk) }, '10.0.0.9');
  const c = me.contacts.get(b.identity.id);
  assert.ok(c, 'added');
  assert.equal(c.trusted, false, 'as trusted as A, no more');
  assert.equal(c.name, 'Matteo');
  assert.equal(told, 1);
  assert.equal(discovery.get(b.identity.id).id, b.identity.id);
});

test('a PC of the account sends to someone who paired only another of its PCs: no code', { timeout: 60_000 }, async () => {
  const key = trust.newAccountKey();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-acct-e2e-'));
  // A and C are paired; B is another PC of A's account, which knows C from
  // the account's contacts but has never met it.
  const env = await pairedNodes(root, { a: {} });
  const a = env.a;
  const c = env.b;
  const dirA = a.dir;
  a.service.accountCert = () => ({ ac: key.pk, ce: trust.certify(key.sk, a.identity.pk) });
  const b = await makeNode('B', root, {});
  b.service.accountCert = () => ({ ac: key.pk, ce: trust.certify(key.sk, b.identity.pk) });
  b.contacts.upsert({ id: c.identity.id, pk: P.b64(c.identity.pk), name: 'C', platform: 'win32', kind: 'pc', trusted: true });

  const src = path.join(root, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'uno.txt'), 'da A');
  fs.writeFileSync(path.join(src, 'due.bin'), crypto.randomBytes(3 * 1024 * 1024 + 7));

  // A sends something: C learns, inside the sealed request, A's account.
  const first = a.service.outgoing.get(await a.service.send(env.peerOf(c), { paths: [path.join(src, 'uno.txt')] }));
  assert.equal(first.status, 'done', first.reason);
  assert.equal(c.contacts.get(a.identity.id).account, key.pk);
  assert.equal(a.contacts.get(c.identity.id).account, undefined, 'C has no account');

  // B sends to C: C has never seen B, yet no pairing is asked.
  let pairings = 0;
  c.service.on('pairing', () => pairings++);
  const id = await b.service.send(env.peerOf(c), { paths: [path.join(src, 'due.bin')] });
  const t = b.service.outgoing.get(id);
  assert.equal(t.status, 'done', t.reason);
  assert.equal(pairings, 0, 'no code');
  const added = c.contacts.get(b.identity.id);
  assert.ok(added, 'B is a contact of C now');
  assert.equal(added.account, key.pk);
  assert.equal(added.via, a.identity.id);
  assert.equal(added.name, 'B', 'its own name, from the sealed request');
  for (let i = 0; i < 100 && !fs.existsSync(path.join(c.saveDir, 'due.bin')); i++) await sleep(20);
  assert.equal(sha(fs.readFileSync(path.join(c.saveDir, 'due.bin'))), sha(fs.readFileSync(path.join(src, 'due.bin'))));
  assert.ok(dirA);
  env.stop();
  b.service.stop();
});

test('someone with a certificate of another account still has to pair', { timeout: 30_000 }, async () => {
  const key = trust.newAccountKey();
  const rogueKey = trust.newAccountKey();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-acct-rogue-'));
  const env = await pairedNodes(root);
  const c = env.b;
  c.contacts.update(env.a.identity.id, { account: key.pk });
  // The rogue claims the account of A, with a certificate it made itself.
  const rogue = await makeNode('R', root, {});
  rogue.service.accountCert = () => ({ ac: key.pk, ce: trust.certify(rogueKey.sk, rogue.identity.pk) });
  rogue.contacts.upsert({ id: c.identity.id, pk: P.b64(c.identity.pk), name: 'C', platform: 'win32', kind: 'pc' });
  const src = path.join(root, 'x.txt');
  fs.writeFileSync(src, 'x');
  const asked = new Promise((resolve) => c.service.on('pairing', resolve));
  const sending = rogue.service.send(env.peerOf(c), { paths: [src] });
  await asked; // C answered "unpaired" and a code is now required
  assert.equal(c.contacts.get(rogue.identity.id), null);
  for (const t of rogue.service.outgoing.values()) rogue.service.cancelOutgoing(t.id, true);
  await sending.catch(() => {});
  env.stop();
  rogue.service.stop();
});
