'use strict';

// Two TransferServices on 127.0.0.1, already paired and trusting each other,
// each saving into its own temporary folder. For end-to-end transfer tests.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadIdentity, Contacts } = require('../../src/core/store');
const { TransferService } = require('../../src/core/transfer');

// A store kept in memory, standing in for the JSON files main.js uses.
function memoryStore(initial = []) {
  let data = initial;
  return { load: () => data, save: (list) => (data = JSON.parse(JSON.stringify(list))) };
}

async function makeNode(name, root, { dir: existing, stores = {}, parallel, port = 0, accountCert } = {}) {
  const dir = existing || fs.mkdtempSync(path.join(root, `${name}-`));
  const saveDir = path.join(dir, 'Ricevuti');
  const identity = loadIdentity(dir);
  const contacts = new Contacts(dir, identity);
  const finished = [];
  const service = new TransferService({
    identity,
    contacts,
    profile: () => ({ name, platform: 'win32', color: 0 }),
    visibility: () => 'everyone',
    hello: () => null,
    avatarFile: () => null,
    thumbnail: async () => null,
    autoAccept: () => true,
    defaultSaveDir: () => saveDir,
    onFinished: (h) => finished.push(h),
    parallel: parallel ? () => parallel : undefined,
    jobsStore: stores.jobs,
    resumeStore: stores.resume,
    groupsStore: stores.groups,
    accountCert: accountCert ? () => accountCert : undefined,
  });
  await service.start(port);
  return { name, dir, saveDir, identity, contacts, service, finished };
}

async function pairedNodes(root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-e2e-')), opts = {}) {
  const a = await makeNode('A', root, opts.a);
  const b = await makeNode('B', root, opts.b);
  for (const [me, other] of [[a, b], [b, a]]) {
    me.contacts.upsert({ id: other.identity.id, pk: Buffer.from(other.identity.pk).toString('base64'), name: other.name, platform: 'win32', kind: 'desktop', trusted: true });
  }
  const peerOf = (n) => ({ id: n.identity.id, name: n.name, address: '127.0.0.1', port: n.service.port });
  const stop = () => {
    a.service.stop();
    b.service.stop();
  };
  return { root, a, b, peerOf, stop };
}

// Sends and resolves with the final outgoing view and the receiver's last entry.
async function sendAndWait(from, to, peer, opts) {
  const id = await from.service.send(peer, opts);
  const out = from.service.viewOutgoing(from.service.outgoing.get(id));
  // The receiver finishes its last write just before replying to the last chunk.
  for (let i = 0; i < 200 && !to.finished.length; i++) await new Promise((r) => setTimeout(r, 20));
  return { out, received: to.finished[to.finished.length - 1] || null };
}

module.exports = { pairedNodes, sendAndWait, makeNode, memoryStore };
