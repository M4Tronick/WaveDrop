'use strict';

// Devices signed in to the same WaveDrop account (see account.js) each carry a
// certificate: the account key's Ed25519 signature on the device's public key.
//
// Whoever trusts one device of an account, and learned that device's account
// key over an authenticated channel (inside a sealed request or answer, which
// only that device could have written), trusts the account's other devices
// the same way, without a pairing code: a certificate cannot be made without
// the account's private key, and a device that shows someone else's
// certificate cannot use it, because everything sent to it is sealed to the
// key in the certificate.

const { ed25519 } = require('@noble/curves/ed25519.js');
const P = require('../shared/protocol');

const LABEL = new TextEncoder().encode('wavedrop-device-v1');

const certMessage = (devicePk) => {
  const out = new Uint8Array(LABEL.length + devicePk.length);
  out.set(LABEL);
  out.set(devicePk, LABEL.length);
  return out;
};

function newAccountKey() {
  const { secretKey, publicKey } = ed25519.keygen();
  return { sk: P.b64(secretKey), pk: P.b64(publicKey) };
}

function accountPkOf(skB64) {
  return P.b64(ed25519.getPublicKey(P.unb64(skB64)));
}

function certify(accountSk, devicePk) {
  return P.b64(ed25519.sign(certMessage(devicePk), P.unb64(accountSk)));
}

function verifyCert(ac, devicePk, ce) {
  try {
    const sig = P.unb64(ce);
    const pk = P.unb64(ac);
    return sig.length === 64 && pk.length === 32 && devicePk.length === 32 && ed25519.verify(sig, certMessage(devicePk), pk);
  } catch {
    return false;
  }
}

// { ac, ce } from a message, or null when it carries none (or junk).
function acctOf(x) {
  if (!x || typeof x.ac !== 'string' || typeof x.ce !== 'string') return null;
  if (x.ac.length > 64 || x.ce.length > 128) return null;
  return { ac: x.ac, ce: x.ce };
}

// The contact that vouches for an unknown device: one of ours from the same
// account. `peer` is { id, pk (base64), ac, ce } as the device presented it.
function vouch(contacts, peer) {
  const acct = acctOf(peer);
  if (!acct || typeof peer.pk !== 'string' || typeof peer.id !== 'string') return null;
  let pk;
  try {
    pk = P.unb64(peer.pk);
  } catch {
    return null;
  }
  if (pk.length !== 32 || P.deviceId(pk) !== peer.id) return null;
  const sibling = contacts.list().find((c) => c.account === acct.ac && c.id !== peer.id && c.kind !== 'phone');
  if (!sibling || !verifyCert(acct.ac, pk, acct.ce)) return null;
  return sibling;
}

// Adds a vouched-for device as a contact, as trusted as the one vouching.
function adopt(contacts, peer, sibling, info = {}) {
  return contacts.upsert({
    id: peer.id,
    pk: peer.pk,
    name: info.name || sibling.name,
    platform: info.platform || sibling.platform,
    color: Number.isInteger(info.color) ? info.color : sibling.color || 0,
    kind: 'pc',
    trusted: !!sibling.trusted,
    ...(sibling.mine ? { mine: true } : {}),
    account: peer.ac,
    via: sibling.id,
  });
}

// A contact told us, over an authenticated channel, which account it is in.
// Returns true when that is news.
function learnAccount(contacts, contact, acct) {
  const a = acctOf(acct);
  if (!contact || !a || contact.account === a.ac) return false;
  if (!verifyCert(a.ac, P.unb64(contact.pk), a.ce)) return false;
  contacts.update(contact.id, { account: a.ac });
  return true;
}

module.exports = { newAccountKey, accountPkOf, certify, verifyCert, acctOf, vouch, adopt, learnAccount };
