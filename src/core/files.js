'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_FILES = 100_000;
const MAX_DEPTH = 32;
const SCAN_PARALLEL = 16;

function sanitizeSegment(segment) {
  let s = segment.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!s || s === '.' || s === '..') return null;
  if (RESERVED.test(s)) s = `_${s}`;
  return s.slice(0, 180);
}

// Turns a sender-supplied relative name ("Foto/IMG 1.jpg") into a safe,
// traversal-free relative path using "/" separators.
function sanitizeRelPath(name) {
  const segments = String(name)
    .split(/[\\/]+/)
    .map(sanitizeSegment)
    .filter(Boolean)
    .slice(-16);
  return segments.length ? segments.join('/') : 'file';
}

// At most n of the wrapped calls run at once. Only leaf filesystem calls go
// through it (never the recursion), so it cannot deadlock.
function limiter(n) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn()
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

// Expands dropped files and folders into a flat list. Folder contents keep
// their path relative to the dropped folder's parent, in name order.
//
// One bad entry no longer stops the whole send: what cannot be read (no
// permission, in use, a broken link) is left out and reported in `skipped`,
// and links or junctions inside a folder are not followed (Windows keeps some
// in Documents, like "Immagini" → Pictures, that cannot even be listed, and a
// link to a parent folder would repeat it 32 times). A link dropped directly
// is followed: that is what the user picked.
async function collectFiles(inputs, { checkReadable = false, onProgress = null } = {}) {
  const run = limiter(SCAN_PARALLEL);
  const skipped = [];
  let count = 0;
  let progressTick = 0;
  const skip = (rel, err) => skipped.push({ name: rel, reason: (err && err.code) || 'UNREADABLE' });

  async function walk(abs, rel, depth, picked) {
    let st;
    try {
      st = await run(() => fsp.lstat(abs));
      if (st.isSymbolicLink()) {
        if (!picked) return skipped.push({ name: rel, reason: 'LINK' }), [];
        st = await run(() => fsp.stat(abs));
      }
    } catch (err) {
      return skip(rel, err), [];
    }
    if (st.isDirectory()) {
      if (depth >= MAX_DEPTH) return skipped.push({ name: rel, reason: 'DEEP' }), [];
      let names;
      try {
        names = (await run(() => fsp.readdir(abs))).sort((a, b) => a.localeCompare(b));
      } catch (err) {
        return skip(rel, err), [];
      }
      const parts = await Promise.all(names.map((name) => walk(path.join(abs, name), `${rel}/${name}`, depth + 1, false)));
      return parts.flat();
    }
    if (!st.isFile()) return [];
    if (checkReadable) {
      // Opening every file up front catches locked ones early, but an
      // antivirus scans each file as it is opened, which can take minutes on
      // big folders; the transfer skips unreadable files as it goes instead.
      try {
        await run(async () => (await fsp.open(abs, 'r')).close());
      } catch (err) {
        return skip(rel, err), [];
      }
    }
    if (onProgress && ++progressTick % 500 === 0) onProgress(count + 1);
    if (++count > MAX_FILES) {
      const err = new Error(`Troppi file (massimo ${MAX_FILES.toLocaleString('it-IT')})`);
      err.code = 'TOO_MANY_FILES';
      throw err;
    }
    return [{ abs, name: rel, size: st.size, mtimeMs: st.mtimeMs }];
  }

  const files = [];
  for (const input of inputs) {
    const abs = path.resolve(input);
    files.push(...(await walk(abs, path.basename(abs), 0, true)));
  }
  return { files, skipped };
}

const exists = (p) => fs.existsSync(p) || fs.existsSync(`${p}.wavedrop-part`);

// Picks "name.ext", "name (1).ext", … that is neither on disk nor reserved by
// a transfer still in flight, and reserves it.
function uniquePath(target, reserved) {
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  for (let n = 0; ; n++) {
    const candidate = n ? path.join(dir, `${base} (${n})${ext}`) : target;
    if (!reserved.has(candidate) && !exists(candidate)) {
      reserved.add(candidate);
      return candidate;
    }
  }
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

module.exports = { sanitizeRelPath, collectFiles, uniquePath, isInside, MAX_FILES };
