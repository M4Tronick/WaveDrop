'use strict';

// One worker of the chunk-crypto pool (see crypto-pool.js): seals and opens
// ChaCha20-Poly1305 chunks off the main thread. Electron's crypto library has
// no ChaCha20, so the pure-JS one runs here, several chunks at a time.

const { parentPort } = require('worker_threads');
const P = require('../shared/protocol');

parentPort.on('message', ({ id, op, key, session, file, index, last, data }) => {
  try {
    const bytes = new Uint8Array(data);
    const out = op === 'seal' ? P.sealChunk(key, session, file, index, last, bytes) : P.openChunk(key, session, file, index, last, bytes);
    const buf = out.buffer.byteLength === out.length ? out.buffer : out.slice().buffer;
    parentPort.postMessage({ id, data: buf }, [buf]);
  } catch (err) {
    parentPort.postMessage({ id, error: err.message || 'auth' });
  }
});
