'use strict';

// Transfers that hit network trouble: a lost answer is retried on the spot,
// and a send cut off for longer resumes by itself, without anyone clicking.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pairedNodes, makeNode, memoryStore } = require('./helpers/pair');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function bigFile(dir, name, mb) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, crypto.randomBytes(mb * 1024 * 1024));
  return file;
}

test('a chunk whose answer is lost is sent again, and the copy is not written twice', async () => {
  const env = await pairedNodes();
  const file = bigFile(path.join(env.root, 'src'), 'film.mkv', 12);
  // The receiver writes chunk 5, then the connection drops before the answer.
  const chunk = env.b.service._chunk.bind(env.b.service);
  let dropped = 0;
  env.b.service._chunk = (req, res, q) => {
    if (q.get('c') === '5' && !dropped++) res.end = () => res.socket.destroy();
    return chunk(req, res, q);
  };
  const id = await env.a.service.send(env.peerOf(env.b), { paths: [file] });
  const t = env.a.service.outgoing.get(id);
  assert.equal(t.status, 'done', t.reason);
  assert.ok(t.hiccups >= 1, 'the chunk was tried again');
  assert.equal(env.a.service.viewOutgoing(t).verified, true);
  await sleep(100);
  assert.equal(sha(fs.readFileSync(path.join(env.b.saveDir, 'film.mkv'))), sha(fs.readFileSync(file)));
  env.stop();
});

test('a send cut off because the other PC went away resumes by itself when it is back', { timeout: 60_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-auto-'));
  const stores = { a: { jobs: memoryStore(), resume: memoryStore() }, b: { jobs: memoryStore(), resume: memoryStore() } };
  const env = await pairedNodes(root, { a: { stores: stores.a }, b: { stores: stores.b } });
  const file = bigFile(path.join(root, 'src'), 'backup.zip', 96);
  let b = env.b; // the receiving PC as it is now (null while it is away)
  env.a.service.findPeer = () => (b ? env.peerOf(b) : null);

  const away = new Promise((resolve) => {
    const on = (t) => {
      if (t.status === 'sending' && t.sent >= 16 * 1024 * 1024) {
        env.a.service.off('outgoing:update', on);
        resolve();
      }
    };
    env.a.service.on('outgoing:update', on);
  });
  const sending = env.a.service.send(env.peerOf(env.b), { paths: [file] });
  await away;
  b.service.stop(); // the other PC goes off mid-way
  b = null;
  const id = await sending;
  const t = env.a.service.outgoing.get(id);
  assert.equal(t.status, 'interrupted');
  assert.ok(t.retryAt, 'a retry is scheduled by itself');

  // It comes back (same identity, what it had kept): no click needed.
  const done = new Promise((resolve) => {
    const on = (x) => x.id === id && x.status === 'done' && resolve();
    env.a.service.on('outgoing:update', on);
  });
  b = await makeNode('B', root, { dir: env.b.dir, stores: stores.b });
  await done;
  assert.equal(env.a.service.viewOutgoing(t).verified, true);
  for (let i = 0; i < 100 && !fs.existsSync(path.join(b.saveDir, 'backup.zip')); i++) await sleep(20);
  assert.equal(sha(fs.readFileSync(path.join(b.saveDir, 'backup.zip'))), sha(fs.readFileSync(file)));
  env.a.service.stop();
  b.service.stop();
});

test('a retry that comes before the receiver noticed the drop carries on with the same file', { timeout: 60_000 }, async () => {
  const env = await pairedNodes();
  const file = bigFile(path.join(env.root, 'src'), 'archivio.zip', 24);
  // From chunk 8 on, the link is down: every chunk is cut off until the
  // sender gives up and waits to try again by itself (a few seconds later).
  let cut = true;
  const chunk = env.b.service._chunk.bind(env.b.service);
  env.b.service._chunk = (req, res, q) => {
    if (cut && Number(q.get('c')) >= 8) return res.socket.destroy();
    return chunk(req, res, q);
  };
  env.a.service.findPeer = () => env.peerOf(env.b);
  env.a.service.on('outgoing:update', (t) => t.status === 'interrupted' && (cut = false));
  const id = await env.a.service.send(env.peerOf(env.b), { paths: [file] });
  const t = env.a.service.outgoing.get(id);
  assert.equal(t.status, 'interrupted');
  const [first] = [...env.b.service.incoming.values()];
  assert.equal(first.status, 'receiving', 'the receiver has not noticed yet (its timeout is a minute)');

  for (let i = 0; i < 1000 && t.status !== 'done'; i++) await sleep(20);
  assert.equal(t.status, 'done', t.reason);
  assert.equal(env.a.service.viewOutgoing(t).verified, true);
  assert.ok(first.handedOver && first.status === 'interrupted', 'the old reception stepped aside');
  await sleep(100);
  assert.deepEqual(fs.readdirSync(env.b.saveDir), ['archivio.zip'], 'no "archivio (1).zip"');
  assert.equal(sha(fs.readFileSync(path.join(env.b.saveDir, 'archivio.zip'))), sha(fs.readFileSync(file)));
  assert.equal(env.b.service.resumeIn.size, 0, 'nothing left waiting to resume');
  env.stop();
});

test('a pause asked by the user does not resume by itself', async () => {
  const env = await pairedNodes();
  const file = bigFile(path.join(env.root, 'src'), 'pausa.bin', 96);
  const paused = new Promise((resolve) => {
    const on = (t) => {
      if (t.status === 'sending' && t.sent >= 8 * 1024 * 1024) {
        env.a.service.off('outgoing:update', on);
        env.a.service.cancelOutgoing(t.id);
        resolve();
      }
    };
    env.a.service.on('outgoing:update', on);
  });
  const id = await (async () => {
    const p = env.a.service.send(env.peerOf(env.b), { paths: [file] });
    await paused;
    return p;
  })();
  const t = env.a.service.outgoing.get(id);
  assert.equal(t.status, 'interrupted');
  assert.equal(t.reason, 'paused');
  assert.equal(t.retryAt || null, null);
  assert.ok(!t.autoResume);
  env.stop();
});
