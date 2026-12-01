'use strict';

// End-to-end transfers between two TransferServices on this machine.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = require('../src/shared/protocol');
const { collectFiles } = require('../src/core/files');
const { call } = require('../src/core/transfer');
const { pairedNodes, sendAndWait } = require('./helpers/pair');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function tree(base, spec) {
  fs.mkdirSync(base, { recursive: true });
  for (const [name, v] of Object.entries(spec)) {
    const p = path.join(base, name);
    if (typeof v === 'object' && !Buffer.isBuffer(v)) tree(p, v);
    else fs.writeFileSync(p, v);
  }
}

let env;
test.before(async () => {
  env = await pairedNodes();
});
test.after(() => {
  env.stop();
  fs.rmSync(env.root, { recursive: true, force: true });
});

test('a folder arrives whole, and both sides confirm it with SHA-256', async () => {
  const { a, b, peerOf, root } = env;
  const big = crypto.randomBytes(3 * P.CHUNK_SIZE + 4321);
  const src = path.join(root, 'src1', 'Progetto');
  tree(src, { 'vuoto.txt': '', 'grande.bin': big, sotto: { 'nota.txt': 'ciao' }, vuota: {} });
  const { out, received } = await sendAndWait(a, b, peerOf(b), { paths: [src] });
  assert.equal(out.status, 'done', out.reason);
  assert.equal(out.verified, true);
  assert.equal(received.status, 'done');
  assert.equal(received.verified, true);
  const got = path.join(b.saveDir, 'Progetto');
  assert.equal(sha(fs.readFileSync(path.join(got, 'grande.bin'))), sha(big));
  assert.equal(fs.readFileSync(path.join(got, 'sotto', 'nota.txt'), 'utf8'), 'ciao');
  assert.equal(fs.statSync(path.join(got, 'vuoto.txt')).size, 0);
});

test('links inside a folder are skipped, not followed, and the rest goes', async () => {
  const { root } = env;
  const dir = path.join(root, 'src2', 'Con collegamento');
  tree(dir, { 'a.txt': 'a', sub: { 'b.txt': 'b' } });
  fs.symlinkSync(dir, path.join(dir, 'sub', 'giro'), 'junction'); // points back to itself
  const { files, skipped } = await collectFiles([dir]);
  assert.deepEqual(files.map((f) => f.name), ['Con collegamento/a.txt', 'Con collegamento/sub/b.txt']);
  assert.deepEqual(skipped, [{ name: 'Con collegamento/sub/giro', reason: 'LINK' }]);
});

test('a folder that cannot be listed is reported, and the others still go', async () => {
  const { a, b, peerOf, root } = env;
  const dir = path.join(root, 'src3', 'Misto');
  tree(dir, { 'ok.txt': 'ok' });
  fs.symlinkSync(path.join(root, 'non-esiste'), path.join(dir, 'rotto'), 'junction');
  const { out, received } = await sendAndWait(a, b, peerOf(b), { paths: [dir] });
  assert.equal(out.status, 'done', out.reason);
  assert.equal(out.skipped, 1);
  assert.equal(received.status, 'done');
});

test('more than 10,000 files go through (the old limit)', { timeout: 180_000 }, async () => {
  const { a, b, peerOf, root } = env;
  const dir = path.join(root, 'src4', 'Tante cartelle');
  for (let d = 0; d < 101; d++) {
    fs.mkdirSync(path.join(dir, `c${d}`), { recursive: true });
    for (let f = 0; f < 100; f++) fs.writeFileSync(path.join(dir, `c${d}`, `${f}.txt`), `${d}/${f}`);
  }
  const { out, received } = await sendAndWait(a, b, peerOf(b), { paths: [dir] });
  assert.equal(out.status, 'done', out.reason);
  assert.equal(out.verified, true);
  assert.equal(received.status, 'done');
  assert.equal(fs.readFileSync(path.join(b.saveDir, 'Tante cartelle', 'c100', '99.txt'), 'utf8'), '100/99');
});

test('the receiver says when its disk is too full, before any byte moves', async () => {
  const { a, b, peerOf, root } = env;
  const file = path.join(root, 'src5', 'pesante.bin');
  tree(path.dirname(file), { 'pesante.bin': Buffer.alloc(1024) });
  const statfs = fs.promises.statfs;
  fs.promises.statfs = async () => ({ bavail: 10, bsize: 4096 });
  try {
    b.finished.length = 0;
    const { out, received } = await sendAndWait(a, b, peerOf(b), { paths: [file] });
    assert.equal(out.status, 'failed');
    assert.equal(out.reason, 'NO_SPACE');
    assert.equal(received.status, 'failed');
  } finally {
    fs.promises.statfs = statfs;
  }
});

test('a file whose SHA-256 does not match is thrown away by the receiver', async () => {
  const { a, b } = env;
  // Ask as A, by hand, then send one chunk with a correctly signed but wrong hash.
  const msg = P.askSeal({ sk: a.identity.sk, pk: a.identity.pk, peerPk: b.identity.pk, request: { name: 'A', platform: 'win32', files: [{ name: 'x.txt', size: 5 }] } });
  const peer = { address: '127.0.0.1', port: b.service.port };
  const res = await call(peer, 'POST', '/Ask', { json: { id: a.identity.id, ...msg.msg } });
  assert.equal(res.status, 200);
  const opened = P.answerOpen({ k1: msg.k1, sk: a.identity.sk, e: msg.e, msg: res.body });
  const key = Buffer.from(opened.key);
  const session = opened.answer.session;
  const wrong = sha(Buffer.from('other'));
  const hm = encodeURIComponent(P.b64(P.mac(key, P.lv('wd-verify', session, '0', wrong))));
  const sealed = Buffer.from(P.sealChunk(key, session, 0, 0, true, Buffer.from('hello')));
  const r = await call(peer, 'POST', `/Chunk?s=${session}&f=0&c=0&last=1&h=${wrong}&hm=${hm}`, { body: sealed });
  assert.equal(r.status, 422);
  assert.equal(r.body.sha256, sha(Buffer.from('hello')));
  const entry = b.service.incoming.get(session);
  assert.equal(entry.status, 'failed');
  await new Promise((r2) => setTimeout(r2, 50));
  assert.ok(!fs.readdirSync(b.saveDir).some((n) => n.startsWith('x')), 'nothing left on disk');
});

test('senders that do not send a hash (older versions, phones) still work', async () => {
  const { a, b } = env;
  const msg = P.askSeal({ sk: a.identity.sk, pk: a.identity.pk, peerPk: b.identity.pk, request: { name: 'A', platform: 'win32', files: [{ name: 'vecchio.txt', size: 3 }] } });
  const peer = { address: '127.0.0.1', port: b.service.port };
  const res = await call(peer, 'POST', '/Ask', { json: { id: a.identity.id, ...msg.msg } });
  const opened = P.answerOpen({ k1: msg.k1, sk: a.identity.sk, e: msg.e, msg: res.body });
  const sealed = Buffer.from(P.sealChunk(Buffer.from(opened.key), opened.answer.session, 0, 0, true, Buffer.from('abc')));
  const r = await call(peer, 'POST', `/Chunk?s=${opened.answer.session}&f=0&c=0&last=1`, { body: sealed });
  assert.equal(r.status, 200);
  assert.equal(r.body.sha256, sha(Buffer.from('abc')));
  const entry = b.service.incoming.get(opened.answer.session);
  assert.equal(entry.status, 'done');
  assert.equal(b.service.viewIncoming(entry).verified, false);
});

test('a device that never accepts the connection is reported quickly, not waited on', async () => {
  // 10.255.255.1 is not on this network: the connection attempt goes unanswered,
  // like a PC whose firewall drops WaveDrop.
  const t0 = Date.now();
  await assert.rejects(call({ address: '10.255.255.1', port: 47480 }, 'GET', '/Hello', { connectTimeout: 800 }), (err) =>
    ['UNREACHABLE', 'EHOSTUNREACH', 'ENETUNREACH'].includes(err.code),
  );
  assert.ok(Date.now() - t0 < 5000);
});

test('a file that cannot be read during the send is skipped, the rest arrives verified', async () => {
  const { a, b, peerOf, root } = env;
  const dir = path.join(root, 'src6', 'Con file bloccato');
  tree(dir, { 'ok.txt': 'si legge', 'bloccato.pst': Buffer.alloc(3000, 1), 'altro.txt': 'anche questo' });
  const locked = path.join(dir, 'bloccato.pst');
  const open = fs.promises.open;
  fs.promises.open = async (p, ...rest) => {
    if (path.resolve(String(p)) === path.resolve(locked)) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    return open(p, ...rest);
  };
  try {
    b.finished.length = 0;
    const { out, received } = await sendAndWait(a, b, peerOf(b), { paths: [dir] });
    assert.equal(out.status, 'done', out.reason);
    assert.equal(out.skipped, 1);
    assert.deepEqual(out.skippedNames, ['Con file bloccato/bloccato.pst']);
    assert.equal(out.verified, true);
    assert.equal(received.status, 'done');
    assert.equal(received.skipped, 1);
    assert.equal(received.verified, true);
    const got = path.join(b.saveDir, 'Con file bloccato');
    assert.deepEqual(fs.readdirSync(got).sort(), ['altro.txt', 'ok.txt']);
  } finally {
    fs.promises.open = open;
  }
});
