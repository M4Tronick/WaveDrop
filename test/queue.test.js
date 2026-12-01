'use strict';

// Queue, parts and resume, end to end between two TransferServices.

process.env.WAVEDROP_PART_FILES = '3'; // small parts, so a handful of files is "big"

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const P = require('../src/shared/protocol');
const { pairedNodes, makeNode, memoryStore } = require('./helpers/pair');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function bigFile(dir, name, mb) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, crypto.randomBytes(mb * 1024 * 1024));
  return file;
}

// Pauses the send once `bytes` have gone, as the user pressing "Pausa" would.
function pauseAfter(service, bytes) {
  return new Promise((resolve) => {
    const on = (t) => {
      if (t.status === 'sending' && t.sent >= bytes) {
        service.off('outgoing:update', on);
        service.cancelOutgoing(t.id);
        resolve(t.id);
      }
    };
    service.on('outgoing:update', on);
  });
}

async function until(check, ms = 5000) {
  for (let i = 0; i < ms / 20 && !check(); i++) await sleep(20);
  return check();
}

test('sends to the same device queue up, in order, instead of being refused', async () => {
  const env = await pairedNodes();
  const dir = path.join(env.root, 'src');
  const first = bigFile(dir, 'primo.bin', 6);
  const second = bigFile(dir, 'secondo.bin', 1);
  const order = [];
  env.b.service.on('incoming:new', (e) => order.push(e.files[0].name));
  const one = env.a.service.send(env.peerOf(env.b), { paths: [first] });
  const two = env.a.service.send(env.peerOf(env.b), { paths: [second] });
  const queued = env.a.service.viewOutgoing([...env.a.service.outgoing.values()][1]);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.ahead, 1);
  const ids = await Promise.all([one, two]);
  assert.deepEqual(ids.map((id) => env.a.service.outgoing.get(id).status), ['done', 'done']);
  assert.deepEqual(order, ['primo.bin', 'secondo.bin']);
  env.stop();
});

test('a big selection goes in parts: accepted once, into the same folder', async () => {
  const env = await pairedNodes();
  const dir = path.join(env.root, 'src', 'Foto');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 7; i++) fs.writeFileSync(path.join(dir, `foto ${i}.jpg`), `foto ${i}`);
  const asks = [];
  env.b.service.on('incoming:new', (e) => asks.push({ part: e.part, parts: e.parts, auto: e.auto }));
  const id = await env.a.service.send(env.peerOf(env.b), { paths: [dir] });
  const out = env.a.service.viewOutgoing(env.a.service.outgoing.get(id));
  assert.equal(out.status, 'done');
  assert.equal(out.verified, true);
  assert.deepEqual(asks.map((a) => [a.part, a.parts]), [[0, 3], [1, 3], [2, 3]]);
  await until(() => env.b.finished.length === 3);
  assert.deepEqual(fs.readdirSync(env.b.saveDir), ['Foto'], 'one folder, not "Foto (1)", "Foto (2)"');
  assert.equal(fs.readdirSync(path.join(env.b.saveDir, 'Foto')).length, 7);
  env.stop();
});

// Every file under dir, as "relative/path sha256": a copy must match exactly.
function tree(dir, base = dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((d) => {
      const p = path.join(dir, d.name);
      return d.isDirectory() ? tree(p, base) : [`${path.relative(base, p).split(path.sep).join('/')} ${sha(fs.readFileSync(p))}`];
    })
    .sort();
}

test('the receiving PC restarts between parts: the rest still goes in the same folders', { timeout: 60_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-parts-'));
  const stores = {
    a: { jobs: memoryStore(), resume: memoryStore(), groups: memoryStore() },
    b: { jobs: memoryStore(), resume: memoryStore(), groups: memoryStore() },
  };
  const env = await pairedNodes(root, { a: { stores: stores.a }, b: { stores: stores.b } });
  const src = path.join(root, 'src', 'Progetto');
  for (const [sub, n] of [['', 2], ['foto', 3], ['foto/2025', 2], ['doc', 2]]) {
    fs.mkdirSync(path.join(src, sub), { recursive: true });
    for (let i = 0; i < n; i++) fs.writeFileSync(path.join(src, sub, `file ${i}.bin`), crypto.randomBytes(1000 + i));
  }
  let b = env.b; // the receiving PC as it is now (null while it is off)
  env.a.service.findPeer = () => (b ? env.peerOf(b) : null);
  // As the second part is about to go, the receiving PC closes (an update
  // restarting it, say).
  const closing = (t) => {
    if (t.partIndex === 1 && t.status === 'waiting') {
      env.a.service.off('outgoing:update', closing);
      env.b.service.stop();
      b = null;
    }
  };
  env.a.service.on('outgoing:update', closing);
  const id = await env.a.service.send(env.peerOf(env.b), { paths: [src] });
  const t = env.a.service.outgoing.get(id);
  assert.equal(t.status, 'interrupted');
  assert.equal(stores.b.groups.load().length, 1, 'where the selection goes is remembered');

  b = await makeNode('B', root, { dir: env.b.dir, stores: stores.b });
  assert.ok(await until(() => t.status === 'done', 30_000), `status ${t.status}`);
  assert.equal(env.a.service.viewOutgoing(t).verified, true);
  assert.ok(await until(() => b.finished.length === 2), 'the other two parts arrived');
  assert.deepEqual(fs.readdirSync(b.saveDir), ['Progetto'], 'one folder, not "Progetto (1)"');
  assert.deepEqual(tree(path.join(b.saveDir, 'Progetto')), tree(src), 'the same folders and files as sent');
  assert.deepEqual(stores.b.groups.load(), [], 'forgotten once the whole selection is in');
  env.a.service.stop();
  b.service.stop();
});

test('the receiving PC is back within seconds, mid-part: the send resumes instead of failing', { timeout: 60_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-quick-'));
  const stores = {
    a: { jobs: memoryStore(), resume: memoryStore(), groups: memoryStore() },
    b: { jobs: memoryStore(), resume: memoryStore(), groups: memoryStore() },
  };
  const env = await pairedNodes(root, { a: { stores: stores.a }, b: { stores: stores.b } });
  const src = path.join(root, 'src', 'Montaggio');
  for (let i = 0; i < 6; i++) bigFile(path.join(src, i < 3 ? 'girato' : 'audio'), `clip ${i}.bin`, 6);
  let b = env.b;
  const port = env.b.service.port;
  env.a.service.findPeer = () => (b ? env.peerOf(b) : null);
  // Once the first file of the second part is in, WaveDrop restarts over
  // there (on the same port, as the app does) while the sender's chunks are
  // still in flight. That file is not sent again, and it is counted once as
  // checked: the send ends verified.
  const restarted = new Promise((resolve) => {
    const write = env.b.service._writeChunk.bind(env.b.service);
    let fired = false;
    env.b.service._writeChunk = async (entry, ...rest) => {
      const r = await write(entry, ...rest);
      if (entry.part === 1 && !fired && entry.files.some((x) => x.done)) {
        fired = true;
        setImmediate(async () => {
          env.b.service.stop();
          b = await makeNode('B', root, { dir: env.b.dir, stores: stores.b, port });
          resolve();
        });
      }
      return r;
    };
  });
  const id = await env.a.service.send(env.peerOf(env.b), { paths: [src] });
  await restarted;
  const t = env.a.service.outgoing.get(id);
  assert.notEqual(t.status, 'failed', `${t.reason}`);
  assert.ok(await until(() => t.status === 'done', 30_000), `status ${t.status} ${t.reason}`);
  assert.equal(env.a.service.viewOutgoing(t).verified, true);
  assert.ok(await until(() => b.finished.some((h) => h.status === 'done')));
  assert.deepEqual(fs.readdirSync(b.saveDir), ['Montaggio']);
  assert.deepEqual(tree(path.join(b.saveDir, 'Montaggio')), tree(src), 'the same folders and files as sent');
  env.a.service.stop();
  b.service.stop();
});

test('a paused send resumes where it stopped: only the missing part travels', async () => {
  const env = await pairedNodes();
  // Big enough that the pause lands mid-way even at full speed (progress is reported every 120 ms).
  const file = bigFile(path.join(env.root, 'src'), 'video.mp4', 96);
  const pausing = pauseAfter(env.a.service, 8 * 1024 * 1024);
  const first = env.a.service.send(env.peerOf(env.b), { paths: [file] });
  const id = await pausing;
  await first;
  const t = env.a.service.outgoing.get(id);
  assert.equal(t.status, 'interrupted');
  assert.ok(await until(() => env.b.service.resumeIn.size === 1), 'the receiver keeps what arrived');
  const kept = [...env.b.service.resumeIn.values()][0].files[0];
  assert.ok(kept.next >= 4, `kept ${kept.next} chunks`);
  assert.ok(fs.existsSync(kept.part));

  let chunks = 0;
  const write = env.b.service._writeChunk.bind(env.b.service);
  env.b.service._writeChunk = (...args) => {
    chunks++;
    return write(...args);
  };
  await env.a.service.resume(id, env.peerOf(env.b));
  assert.equal(t.status, 'done', t.reason);
  assert.equal(env.a.service.viewOutgoing(t).verified, true);
  assert.equal(chunks, 96 - kept.next, 'the chunks it already had were not sent again');
  assert.ok(await until(() => env.b.finished.some((h) => h.status === 'done')));
  assert.equal(sha(fs.readFileSync(path.join(env.b.saveDir, 'video.mp4'))), sha(fs.readFileSync(file)));
  assert.equal(env.b.service.resumeIn.size, 0);
  env.stop();
});

test('closing both apps mid-way: after a restart the send continues from there', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-restart-'));
  const stores = { a: { jobs: memoryStore(), resume: memoryStore() }, b: { jobs: memoryStore(), resume: memoryStore() } };
  const env = await pairedNodes(root, { a: { stores: stores.a }, b: { stores: stores.b } });
  const dir = path.join(root, 'src', 'Viaggio');
  bigFile(dir, 'a.mov', 80);
  bigFile(dir, 'b.mov', 24);
  const pausing = new Promise((resolve) => {
    env.a.service.on('outgoing:update', (t) => t.status === 'sending' && t.sent >= 5 * 1024 * 1024 && resolve());
  });
  const first = env.a.service.send(env.peerOf(env.b), { paths: [dir] });
  await pausing;
  env.stop(); // both apps close
  await first;
  assert.equal(stores.a.jobs.load().length, 1, 'the send is remembered');
  assert.equal(stores.b.resume.load().length, 1, 'the half reception is remembered');

  // Both start again, with the same identity and the same stores.
  const a = await makeNode('A', root, { dir: env.a.dir, stores: stores.a });
  const b = await makeNode('B', root, { dir: env.b.dir, stores: stores.b });
  const [job] = a.service.listOutgoing();
  assert.equal(job.status, 'interrupted');
  const back = a.service.deviceBack(b.identity.id);
  assert.equal(back.length, 1, 'the device being back is noticed');
  await a.service.resume(job.id, { id: b.identity.id, name: 'B', address: '127.0.0.1', port: b.service.port });
  const t = a.service.outgoing.get(job.id);
  assert.equal(t.status, 'done', t.reason);
  assert.ok(await until(() => b.finished.some((h) => h.status === 'done')));
  for (const name of ['a.mov', 'b.mov']) {
    assert.equal(sha(fs.readFileSync(path.join(b.saveDir, 'Viaggio', name))), sha(fs.readFileSync(path.join(dir, name))));
  }
  assert.deepEqual(fs.readdirSync(b.saveDir), ['Viaggio']);
  a.service.stop();
  b.service.stop();
});

test('a file finished just before WaveDrop went off is not received twice', async () => {
  const env = await pairedNodes();
  // What a checkpoint noted a moment before the PC went off: the file was
  // still half there. Then its last chunk arrived and it was put in place.
  const dir = path.join(env.b.saveDir, 'Album');
  const done = bigFile(dir, 'traccia 1.flac', 3);
  const state = {
    saveDir: env.b.saveDir,
    topDirs: [['Album', dir]],
    files: [{ name: 'Album/traccia 1.flac', size: 3 * 1024 * 1024, done: false, part: `${done}.wavedrop-part`, dest: done, next: 2 }],
  };
  const entry = { files: [{ name: 'Album/traccia 1.flac', size: 3 * 1024 * 1024, next: 0, done: false, pending: new Map() }], paths: [], received: 0 };
  assert.equal(await env.b.service._restore(entry, state), true);
  assert.equal(entry.files[0].done, true, 'it is there already: not sent again');
  assert.equal(entry.files[0].verified, true, 'it was checked before it got its name');
  assert.equal(entry.files[0].dest, done, 'and it keeps its name, no "traccia 1 (1).flac"');
  env.stop();
});

test('a file of exactly so many MiB, all written but not yet closed, still gets its last chunk', async () => {
  const env = await pairedNodes();
  // WaveDrop went off after writing the last chunk, before checking and
  // renaming the file: on disk the part is whole, the note says "all 3".
  const dest = path.join(env.b.saveDir, 'disco.img');
  const part = bigFile(env.b.saveDir, 'disco.img.wavedrop-part', 3);
  const state = { saveDir: env.b.saveDir, topDirs: [], files: [{ name: 'disco.img', size: 3 * 1024 * 1024, done: false, part, dest, next: 3 }] };
  const entry = { files: [{ name: 'disco.img', size: 3 * 1024 * 1024, next: 0, done: false, pending: new Map() }], paths: [], received: 0 };
  assert.equal(await env.b.service._restore(entry, state), true);
  assert.equal(entry.files[0].next, 2, 'the last chunk is asked for again');
  assert.equal(fs.statSync(part).size, 2 * 1024 * 1024);
  env.stop();
});

test('stopping for good (not a pause) throws away what the receiver had', async () => {
  const env = await pairedNodes();
  const file = bigFile(path.join(env.root, 'src'), 'grande.iso', 96);
  const stopping = new Promise((resolve) => {
    const on = (t) => {
      if (t.status === 'sending' && t.sent >= 4 * 1024 * 1024) {
        env.a.service.off('outgoing:update', on);
        env.a.service.cancelOutgoing(t.id, true);
        resolve(t.id);
      }
    };
    env.a.service.on('outgoing:update', on);
  });
  const sending = env.a.service.send(env.peerOf(env.b), { paths: [file] });
  const id = await stopping;
  await sending;
  assert.equal(env.a.service.outgoing.get(id).status, 'cancelled');
  await sleep(300);
  assert.equal(env.b.service.resumeIn.size, 0);
  assert.ok(!fs.readdirSync(env.b.saveDir).some((n) => n.endsWith('.wavedrop-part')));
  env.stop();
});

test('a send to a device that is not there waits to be resumed', async () => {
  const env = await pairedNodes();
  const file = bigFile(path.join(env.root, 'src'), 'doc.pdf', 1);
  env.b.service.stop(); // the other PC is off
  const id = await env.a.service.send({ ...env.peerOf(env.b) }, { paths: [file] });
  const t = env.a.service.outgoing.get(id);
  assert.equal(t.status, 'interrupted');
  assert.match(t.reason, /ECONNREFUSED|UNREACHABLE/);
  env.a.service.stop();
});
