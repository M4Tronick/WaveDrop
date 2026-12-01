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
