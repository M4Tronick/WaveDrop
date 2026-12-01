'use strict';

// Chunk encryption for the transfers. Node's OpenSSL has ChaCha20-Poly1305 and
// is fast; Electron's BoringSSL does not, and the pure-JS cipher (~120 MB/s on
// one core) would both cap the speed and freeze the app's main thread. So in
// that case a few worker threads seal and open chunks in parallel. Every path
// produces exactly the bytes of P.sealChunk / P.openChunk.

const os = require('os');
const path = require('path');
const crypto = require('crypto');
const P = require('../shared/protocol');

const NATIVE = (() => {
  if (process.env.WAVEDROP_JS_CHACHA) return false; // tests: behave like Electron
  try {
    crypto.createCipheriv('chacha20-poly1305', Buffer.alloc(32), Buffer.alloc(12), { authTagLength: 16 });
    return true;
  } catch {
    return false;
  }
})();

function authError() {
  const err = new Error('AUTH');
  err.code = 'AUTH';
  return err;
}

function nativeSeal(key, session, file, index, last, data) {
  const c = crypto.createCipheriv('chacha20-poly1305', key, P.chunkNonce(file, index), { authTagLength: 16 });
  c.setAAD(P.chunkAad(session, file, index, last), { plaintextLength: data.length });
  return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
}

function nativeOpen(key, session, file, index, last, data) {
  if (data.length < P.TAG_SIZE) throw authError();
  const body = data.subarray(0, data.length - P.TAG_SIZE);
  const d = crypto.createDecipheriv('chacha20-poly1305', key, P.chunkNonce(file, index), { authTagLength: 16 });
  d.setAAD(P.chunkAad(session, file, index, last), { plaintextLength: body.length });
  d.setAuthTag(data.subarray(data.length - P.TAG_SIZE));
  try {
    return Buffer.concat([d.update(body), d.final()]);
  } catch {
    throw authError();
  }
}

// Synchronous versions (kept for small things and as the fallback).
function sealChunk(key, session, file, index, last, data) {
  if (NATIVE) return nativeSeal(key, session, file, index, last, data);
  return Buffer.from(P.sealChunk(key, session, file, index, last, data));
}

function openChunk(key, session, file, index, last, data) {
  if (data.length < P.TAG_SIZE) throw authError();
  if (NATIVE) return nativeOpen(key, session, file, index, last, data);
  try {
    return Buffer.from(P.openChunk(key, session, file, index, last, data));
  } catch {
    throw authError();
  }
}

// ───────────── worker pool ─────────────

let workers = null; // [{ worker, busy }] once started; false if they cannot start
let nextId = 0;
const pending = new Map(); // id -> { resolve, reject }
const queue = [];

function startWorkers() {
  if (workers !== null) return workers;
  try {
    const { Worker } = require('worker_threads');
    const size = Math.max(2, Math.min(4, os.cpus().length - 1));
    workers = Array.from({ length: size }, () => {
      const w = { worker: new Worker(path.join(__dirname, 'crypto-worker.js')), busy: 0 };
      w.worker.unref();
      w.worker.on('message', ({ id, data, error }) => {
        w.busy--;
        const p = pending.get(id);
        pending.delete(id);
        if (p) error ? p.reject(authError()) : p.resolve(Buffer.from(data));
        drain();
      });
      const fallBack = () => {
        // A worker that dies takes its jobs with it; finish them on this thread.
        if (workers && workers.includes(w)) workers = false;
        queue.length = 0;
        for (const [id, p] of pending) {
          pending.delete(id);
          p.retry();
        }
      };
      w.worker.on('error', fallBack);
      w.worker.on('exit', () => workers && workers.includes(w) && fallBack());
      return w;
    });
  } catch {
    workers = false;
  }
  return workers;
}

function drain() {
  if (!workers) return;
  while (queue.length) {
    const w = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
    if (w.busy >= 2) return;
    const job = queue.shift();
    w.busy++;
    const data = job.data.buffer.slice(job.data.byteOffset, job.data.byteOffset + job.data.length);
    w.worker.postMessage({ ...job.msg, data }, [data]);
  }
}

function inPool(op, key, session, file, index, last, data) {
  const sync = () => (op === 'seal' ? sealChunk : openChunk)(key, session, file, index, last, data);
  if (NATIVE || !startWorkers()) return Promise.resolve().then(sync);
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, {
      resolve,
      reject,
      retry: () => {
        try {
          resolve(sync());
        } catch (err) {
          reject(err);
        }
      },
    });
    queue.push({ msg: { id, op, key: Buffer.from(key), session, file, index, last }, data: Buffer.from(data) });
    drain();
  });
}

/** Seals a chunk; resolves with the sealed bytes. */
const sealChunkAsync = (key, session, file, index, last, data) => inPool('seal', key, session, file, index, last, data);
/** Opens a chunk; rejects with code AUTH if it was tampered with. */
const openChunkAsync = (key, session, file, index, last, data) => inPool('open', key, session, file, index, last, data);

// Stops the workers. Jobs still in their hands are finished here instead,
// so nobody waits forever for a chunk (the next call starts a fresh pool).
function stopPool() {
  const old = workers;
  workers = null;
  queue.length = 0;
  for (const [id, p] of pending) {
    pending.delete(id);
    p.retry();
  }
  if (old) for (const w of old) w.worker.terminate();
}

module.exports = { NATIVE, sealChunk, openChunk, sealChunkAsync, openChunkAsync, stopPool };
