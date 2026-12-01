'use strict';

// WaveDrop phone web app (iPhone / Android). Served by the PC it is paired
// with; all file contents are sealed end to end with the shared protocol.

const P = require('../shared/protocol.js');
const jsQR = require('jsqr');

const STORE_KEY = 'wavedrop.phone.v2';
const app = document.getElementById('app');

const PLATFORM = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  ? 'ios'
  : /Android/i.test(navigator.userAgent)
    ? 'android'
    : 'phone';
const DEFAULT_NAME = PLATFORM === 'ios' ? 'iPhone' : PLATFORM === 'android' ? 'Telefono Android' : 'Telefono';
// Opened from the Home Screen icon. On iOS that app has its own storage, apart
// from Safari's: it recovers the pairing from the Home Screen box (the key is
// in the saved address), or is linked from inside by photographing the QR.
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const PLATFORM_LABEL = { win32: 'PC Windows', darwin: 'Mac', linux: 'Linux' };

const ICONS = {
  photo: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg>',
  text: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  doc: '<svg viewBox="0 0 24 24"><path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/></svg>',
};

// ───────────── helpers ─────────────

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'icon') el.innerHTML = ICONS[v];
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

const nf = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 });
function formatBytes(n) {
  if (n < 1000) return `${n} byte`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do {
    n /= 1000;
    i++;
  } while (n >= 1000 && i < units.length - 1);
  return `${nf.format(n)} ${units[i]}`;
}

function initials(name) {
  const w = String(name || '').split(/\s+/).map((x) => Array.from(x).find((c) => /\p{L}/u.test(c))).filter(Boolean);
  return (w.length > 1 ? [w[0], w[w.length - 1]] : w).join('').toUpperCase() || '?';
}

const basename = (p) => String(p).split('/').pop();

function describe(files, text) {
  if (!files.length && text) return 'un testo';
  const tops = [...new Set(files.map((f) => f.name.split('/')[0]))];
  if (tops.length === 1) return files.some((f) => f.name.includes('/')) ? `la cartella «${tops[0]}»` : `«${tops[0]}»`;
  return `${tops.length} elementi`;
}

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
  pdf: 'application/pdf', txt: 'text/plain', zip: 'application/zip',
};
const mimeOf = (name) => MIME[name.split('.').pop().toLowerCase()] || 'application/octet-stream';

const toB64url = (bytes) => P.b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function fromB64url(s) {
  return P.unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
}

// A pairing link (also wrapped as wavedrop://pair?u=…) → its #k/#p parameters.
function pairingLink(text) {
  try {
    let url = new URL(String(text).trim());
    if (url.protocol === 'wavedrop:') url = new URL(url.searchParams.get('u'));
    const params = new URLSearchParams(url.hash.slice(1));
    return params.get('k') && params.get('p') ? { url, params } : null;
  } catch {
    return null;
  }
}

// The text of the QR code in a photo or screenshot, or null. Photos of a
// screen are big and moiré-prone, so it tries a few sizes.
async function readQr(file) {
  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Non riesco ad aprire questa immagine.'));
      i.src = src;
    });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    for (const side of [1000, 700, 1600]) {
      const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' });
      if (found) return found.data;
    }
    return null;
  } finally {
    URL.revokeObjectURL(src);
  }
}

const isUrl = (s) => /^https?:\/\/\S+$/i.test(s.trim());

// ───────────── state ─────────────

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.sk && s.desktop) return { ...s, sk: P.unb64(s.sk), pk: P.unb64(s.pk) };
  } catch {}
  return null;
}

function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify({ ...state, sk: P.b64(state.sk), pk: P.b64(state.pk) }));
}

let state = load();
let online = false;
let events = null;
let reconnectTimer = null;
let offlineSince = Date.now();
const offers = new Set();

// ───────────── pairing ─────────────

async function pair(params, name) {
  const secret = fromB64url(params.get('k'));
  const pkD = fromB64url(params.get('p'));
  const kp = P.newKeyPair();
  const res = await fetch('/m/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      pk: P.b64(kp.pk),
      name,
      platform: PLATFORM,
      proof: P.qrProof(secret, 'wd-mobile-pair', kp.pk, pkD),
    }),
  });
  if (res.status === 410) throw new Error('Il codice QR è scaduto o è già stato usato. Generane uno nuovo sul PC.');
  if (!res.ok) throw new Error('Collegamento non riuscito. Riprova inquadrando un nuovo codice QR.');
  const body = await res.json();
  const ok =
    body.pk === P.b64(pkD) && P.sameBytes(P.unb64(body.proof), P.unb64(P.qrProof(secret, 'wd-mobile-ok', pkD, kp.pk)));
  if (!ok) throw new Error('Il PC non ha superato la verifica. Collegamento annullato.');
  state = {
    sk: kp.sk,
    pk: kp.pk,
    id: P.deviceId(kp.pk),
    name,
    desktop: { id: body.id, pk: body.pk, name: body.name, platform: body.platform },
  };
  save();
}

// ───────────── Home Screen box ─────────────
// Saving the page to the Home Screen saves its address. After pairing, the
// address carries a key (#h=…, never sent over the network) and the PC keeps
// this phone's identity sealed under it, so the Home Screen app — which on iOS
// does not share Safari's storage — becomes the same device without pairing
// again. Only the PC that paired can hand the box back, and removing the phone
// there revokes it.

function homeKey() {
  if (!state.home) {
    state.home = P.b64(P.randomBytes(32));
    save();
  }
  return P.unb64(state.home);
}

function markHomeUrl() {
  if (!state) return;
  const want = `#h=${toB64url(homeKey())}`;
  if (location.hash !== want) history.replaceState(null, '', location.pathname + want);
}

async function syncHome() {
  const key = homeKey();
  const box = P.homeBoxId(key);
  const blob = P.homeSeal(key, { sk: P.b64(state.sk), pk: P.b64(state.pk), id: state.id, name: state.name, desktop: state.desktop });
  const t = Date.now();
  const link = P.pairKey(state.sk, state.pk, P.unb64(state.desktop.pk), 'link');
  const sig = P.b64(P.mac(link, P.lv('wd-home', String(t), box, blob)));
  try {
    const res = await fetch('/m/home', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: state.id, t, box, blob, sig }),
    });
    if (res.ok) {
      state.homeName = state.name;
      save();
    }
  } catch {
    // Offline: retried at the next connection.
  }
}

// 'gone' when the PC no longer knows this box (phone removed), null when the
// PC cannot be reached.
async function restoreHome(key) {
  let res;
  try {
    res = await fetch('/m/home/get', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ box: P.homeBoxId(key) }),
    });
  } catch {
    return null;
  }
  if (res.status === 404) return 'gone';
  if (!res.ok) return null;
  try {
    const s = P.homeOpen(key, (await res.json()).blob);
    return { ...s, sk: P.unb64(s.sk), pk: P.unb64(s.pk), home: P.b64(key), homeName: s.name };
  } catch {
    return 'gone';
  }
}

// ───────────── live connection ─────────────

function connect() {
  clearTimeout(reconnectTimer);
  events?.close();
  const t = Date.now();
  const link = P.pairKey(state.sk, state.pk, P.unb64(state.desktop.pk), 'link');
  const sig = P.b64(P.mac(link, P.lv('wd-events', String(t))));
  events = new EventSource(`/m/events?id=${state.id}&t=${t}&sig=${encodeURIComponent(sig)}`);
  events.addEventListener('hello', (e) => {
    const d = JSON.parse(e.data);
    if (d.name && d.name !== state.desktop.name) {
      state.desktop.name = d.name;
      save();
    }
    setOnline(true);
    if (state.homeName !== state.name) syncHome();
  });
  events.addEventListener('offer', (e) => onOffer(JSON.parse(e.data)));
  events.addEventListener('cancel', (e) => offerCards.get(JSON.parse(e.data).offer)?.remoteCancel());
  events.onerror = () => {
    events.close();
    setOnline(false);
    reconnectTimer = setTimeout(connect, 3000);
  };
}

function setOnline(value) {
  if (value) offlineSince = 0;
  else if (!offlineSince) offlineSince = Date.now();
  online = value;
  renderStatus();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state && !online) connect();
});

// ───────────── UI: screens ─────────────

function screenNoLink(notice) {
  const error = h('div', { class: 'error', hidden: !notice }, notice || '');
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const button = h('button', { class: 'btn primary wide' }, 'Fotografa il codice QR');
  button.addEventListener('click', () => picker.click());
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file) return;
    button.disabled = true;
    button.textContent = 'Lettura del codice…';
    error.hidden = true;
    try {
      const text = await readQr(file);
      const link = text && pairingLink(text);
      if (!link) throw new Error('Non trovo un codice QR di WaveDrop in questa foto. Avvicinati allo schermo e riprova.');
      if (link.url.origin !== location.origin) {
        throw new Error(`Questo codice è di un PC con un altro indirizzo (${link.url.host}). Apri ${link.url.origin}/m/ nel browser e aggiungi quella pagina alla schermata Home.`);
      }
      screenPair(link.params, link.url.href);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
      button.textContent = 'Fotografa il codice QR';
    }
  });
  app.replaceChildren(
    h(
      'div',
      { class: 'hero' },
      h('img', { src: 'icon.png', alt: '' }),
      h('h1', {}, 'Collega questo telefono'),
      h(
        'p',
        {},
        STANDALONE
          ? 'Sul PC apri WaveDrop e scegli «Collega un telefono». Poi tocca qui sotto e fai una foto al codice QR, oppure scegli uno screenshot che lo contiene.'
          : 'Sul PC apri WaveDrop, scegli «Collega un telefono» e inquadra il codice QR con la fotocamera. Oppure fai una foto al codice:',
      ),
      button,
      picker,
      error,
    ),
  );
}

function screenPair(params, link = location.href) {
  const input = h('input', { class: 'field', value: DEFAULT_NAME, maxlength: '40', autocomplete: 'off' });
  const error = h('div', { class: 'error', hidden: true });
  const button = h('button', { class: 'btn primary wide' }, 'Collega');
  button.addEventListener('click', async () => {
    button.disabled = true;
    error.hidden = true;
    try {
      await pair(params, input.value.trim() || DEFAULT_NAME);
      markHomeUrl(); // replaces the one-time secret with the Home Screen key
      syncHome();
      screenMain();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
    }
  });
  // With the native app installed, hand the same one-time link to it instead.
  const appHref =
    PLATFORM === 'android'
      ? `intent://pair?u=${encodeURIComponent(link)}#Intent;scheme=wavedrop;package=app.wavedrop.android;end`
      : `wavedrop://pair?u=${encodeURIComponent(link)}`;
  const openApp =
    PLATFORM === 'phone'
      ? null
      : h(
          'p',
          { class: 'footnote' },
          'Hai installato l\'app WaveDrop? ',
          h('a', { class: 'link', href: appHref }, 'Apri il collegamento nell\'app'),
        );
  app.replaceChildren(
    h(
      'div',
      { class: 'hero' },
      h('img', { src: 'icon.png', alt: '' }),
      h('h1', {}, 'Collega questo telefono'),
      h('p', {}, 'Il telefono e il PC si scambiano le chiavi di cifratura. Come vuoi chiamare questo telefono?'),
      input,
      button,
      error,
      openApp,
    ),
  );
}

let statusEl;
let actionsEl;
let listEl;

function screenMain() {
  markHomeUrl();
  const pcName = h('div', { class: 'name' });
  statusEl = h('div', { class: 'status' }, h('span', { class: 'dot' }), h('span', { class: 'label' }));
  const picker = h('input', { type: 'file', multiple: true, hidden: true });
  picker.addEventListener('change', () => {
    if (picker.files.length) sendToPc([...picker.files], null);
    picker.value = '';
  });
  actionsEl = h(
    'div',
    { class: 'actions' },
    h('button', { class: 'action', onclick: () => picker.click() }, h('span', { class: 'icon', icon: 'photo' }), 'Invia foto e file'),
    h('button', { class: 'action', onclick: openTextSheet }, h('span', { class: 'icon', icon: 'text' }), 'Invia testo o link'),
  );
  listEl = h('div', {});

  const nameInput = h('input', { value: state.name, maxlength: '40' });
  nameInput.addEventListener('change', () => {
    state.name = nameInput.value.trim() || DEFAULT_NAME;
    nameInput.value = state.name;
    save();
    syncHome();
  });

  const saveTip = 'Le immagini ricevute si salvano in Foto tenendole premute.';
  const tip = STANDALONE
    ? PLATFORM === 'ios' ? saveTip : null
    : PLATFORM === 'ios'
      ? `Per averlo come app: Condividi → «Aggiungi alla schermata Home». L'icona resta collegata a questo PC. ${saveTip}`
      : 'Per averlo come app: menu ⋮ del browser, poi «Aggiungi a schermata Home». Resta collegato a questo PC.';

  app.replaceChildren(
    h('div', { class: 'large-title' }, h('img', { src: 'icon.png', alt: '' }), 'WaveDrop'),
    h('div', { class: 'card pc' }, h('div', { class: 'ava' }, initials(state.desktop.name)), h('div', {}, pcName, statusEl)),
    actionsEl,
    picker,
    listEl,
    h('div', { class: 'section-title' }, 'Questo telefono'),
    h(
      'div',
      { class: 'card' },
      h('label', { class: 'row' }, h('span', { class: 'grow' }, 'Nome'), nameInput),
      h('div', { class: 'row' }, h('span', { class: 'grow' }, 'Codice di sicurezza'), h('span', { class: 'value' }, P.safetyCode(state.pk))),
      h('div', { class: 'row' }, h('span', { class: 'grow' }, 'Codice del PC'), h('span', { class: 'value' }, P.safetyCode(P.unb64(state.desktop.pk)))),
    ),
    h('p', { class: 'footnote' }, 'I file viaggiano cifrati end-to-end (X25519 + ChaCha20-Poly1305): solo questo telefono e il PC possono leggerli. I codici di sicurezza devono coincidere con quelli mostrati nelle impostazioni di WaveDrop sul PC.'),
    tip ? h('p', { class: 'footnote' }, tip) : null,
    h('div', { class: 'btns' }, h('button', { class: 'btn danger wide', onclick: unlink }, 'Scollega dal PC')),
  );
  pcName.textContent = state.desktop.name;
  renderStatus();
  connect();
}

function renderStatus() {
  if (!statusEl) return;
  statusEl.classList.toggle('online', online);
  const stale = !online && offlineSince && Date.now() - offlineSince > 20000;
  statusEl.querySelector('.label').textContent = online
    ? `Connesso · ${PLATFORM_LABEL[state.desktop.platform] || 'PC'}`
    : stale
      ? 'PC non raggiungibile: WaveDrop è aperto e sulla stessa rete?'
      : 'Connessione in corso…';
  for (const b of actionsEl.querySelectorAll('button')) b.disabled = !online;
}
setInterval(renderStatus, 5000);

function unlink() {
  if (!confirm('Scollegare questo telefono dal PC? Per ricollegarlo servirà un nuovo codice QR.')) return;
  events?.close();
  localStorage.removeItem(STORE_KEY);
  state = null;
  history.replaceState(null, '', location.pathname);
  screenNoLink();
}

function openTextSheet() {
  const area = h('textarea', { placeholder: 'Scrivi un testo o incolla un link' });
  const bg = h('div', { class: 'sheet-bg' });
  const close = () => bg.remove();
  bg.addEventListener('click', (e) => e.target === bg && close());
  bg.append(
    h(
      'div',
      { class: 'sheet' },
      h('h2', {}, `Invia a ${state.desktop.name}`),
      area,
      h(
        'div',
        { class: 'btns' },
        h('button', { class: 'btn', onclick: close }, 'Annulla'),
        h(
          'button',
          {
            class: 'btn primary',
            onclick: () => {
              if (!area.value.trim()) return;
              sendToPc([], area.value);
              close();
            },
          },
          'Invia',
        ),
      ),
    ),
  );
  document.body.append(bg);
  area.focus();
}

// ───────────── transfer cards ─────────────

function transferCard() {
  const thumb = h('div', { class: 'thumb', icon: 'doc' });
  const headline = h('div', { class: 'headline' });
  const meta = h('div', { class: 'meta' });
  const bar = h('div', { class: 'bar', hidden: true }, h('i'));
  const extra = h('div', {});
  const buttons = h('div', { class: 'btns', hidden: true });
  const el = h('div', { class: 'card transfer' }, h('div', { class: 'top' }, thumb, h('div', { class: 'grow' }, headline, meta)), bar, extra, buttons);
  listEl.prepend(el);
  return {
    el,
    thumb(src) {
      const img = h('img', { class: 'thumb', src, alt: '' });
      thumb.replaceWith(img);
    },
    headline(...nodes) {
      headline.replaceChildren(...nodes);
    },
    meta(text, tone = '') {
      meta.textContent = text;
      meta.className = `meta ${tone}`;
    },
    progress(p) {
      bar.hidden = p == null;
      if (p != null) bar.firstChild.style.width = `${Math.round(p * 100)}%`;
    },
    buttons(list) {
      buttons.hidden = !list.length;
      buttons.replaceChildren(...list.map(([label, fn, kind]) => h('button', { class: `btn ${kind || ''}`, onclick: fn }, label)));
    },
    extra(...nodes) {
      extra.replaceChildren(...nodes);
    },
  };
}

async function thumbnailFor(file) {
  if (!file || !file.type.startsWith('image/') || !window.createImageBitmap) return null;
  const bmp = await createImageBitmap(file);
  const scale = 160 / Math.max(bmp.width, bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.75);
}

// Phone → PC: the regular /Ask + /Chunk protocol.
async function sendToPc(files, text) {
  const card = transferCard();
  const abort = new AbortController();
  const list = files.map((file) => ({ file, name: file.name, size: file.size }));
  const what = describe(list, text);
  const total = list.reduce((n, f) => n + f.size, 0);
  card.headline('Invio di ', what, ' a ', h('b', {}, state.desktop.name));
  card.meta('Preparazione…');
  card.buttons([['Annulla', () => abort.abort()]]);
  try {
    const thumbnail = await thumbnailFor(files[0]).catch(() => null);
    if (thumbnail) card.thumb(thumbnail);
    const sealed = P.askSeal({
      sk: state.sk,
      pk: state.pk,
      peerPk: P.unb64(state.desktop.pk),
      request: { name: state.name, platform: PLATFORM, files: list.map(({ name, size }) => ({ name, size })), text, thumbnail },
    });
    card.meta('In attesa di conferma sul PC…');
    card.progress(0);
    const res = await fetch('/Ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: state.id, ...sealed.msg }),
      signal: abort.signal,
    });
    if (res.status === 401) throw new Error('Il PC non riconosce più questo telefono: ricollegalo con un nuovo QR.');
    if (res.status !== 200) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.reason === 'off' ? 'Il PC non sta ricevendo file.' : body.reason === 'timeout' ? 'Nessuna risposta dal PC.' : 'Il PC ha rifiutato.');
    }
    const { key, answer } = P.answerOpen({ k1: sealed.k1, sk: state.sk, e: sealed.e, msg: await res.json() });
    let sent = 0;
    let verified = 0;
    for (let f = 0; f < list.length; f++) {
      const count = P.chunkCount(list[f].size);
      const hash = P.sha256Stream();
      for (let c = 0; c < count; c++) {
        const last = c === count - 1;
        const slice = list[f].file.slice(c * P.CHUNK_SIZE, Math.min(list[f].size, (c + 1) * P.CHUNK_SIZE));
        const data = new Uint8Array(await slice.arrayBuffer());
        hash.update(data);
        const body = P.sealChunk(key, answer.session, f, c, last, data);
        let route = `/Chunk?s=${encodeURIComponent(answer.session)}&f=${f}&c=${c}&last=${last ? 1 : 0}`;
        let digest = null;
        if (last) {
          // The whole file's SHA-256, signed: the PC compares it with what it wrote.
          digest = P.hex(hash.digest());
          route += `&h=${digest}&hm=${encodeURIComponent(P.b64(P.verifyMac(key, answer.session, f, digest)))}`;
        }
        const r = await fetch(route, {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body,
          signal: abort.signal,
        });
        if (r.status === 410) throw new Error('Annullato sul PC.');
        if (r.status === 422) throw new Error(`I dati arrivati al PC non coincidono con «${basename(list[f].name)}»: il PC li ha scartati. Riprova.`);
        if (r.status === 507) throw new Error("Sul PC non c'è abbastanza spazio libero.");
        if (!r.ok) throw new Error(`Invio interrotto (errore ${r.status}).`);
        if (last) {
          const reply = await r.json().catch(() => ({}));
          if (typeof reply.sha256 === 'string') {
            if (reply.sha256 !== digest) throw new Error(`I dati arrivati al PC non coincidono con «${basename(list[f].name)}».`);
            verified++;
          }
        }
        sent += data.length;
        card.progress(total ? sent / total : 1);
        card.meta(`${Math.floor((total ? sent / total : 1) * 100)}% · ${formatBytes(sent)} di ${formatBytes(total)}`);
      }
    }
    card.progress(null);
    card.meta(text && !list.length ? 'Testo inviato' : `Inviato · ${formatBytes(total)}${verified === list.length ? ' · verificato ✓' : ''}`, 'ok');
  } catch (err) {
    card.progress(null);
    card.meta(abort.signal.aborted ? 'Invio annullato' : err.message, abort.signal.aborted ? '' : 'bad');
  }
  card.buttons([]);
}

// PC → phone: offers pushed over the event stream; chunks pulled over HTTP.
const offerCards = new Map();

function onOffer(ev) {
  if (offers.has(ev.offer)) return;
  let opened;
  try {
    opened = P.askOpen({ sk: state.sk, pk: state.pk, peerPk: P.unb64(state.desktop.pk), msg: ev });
  } catch {
    return; // not sealed for us by our PC
  }
  offers.add(ev.offer);
  const req = opened.request;
  const files = Array.isArray(req.files) ? req.files : [];
  const text = typeof req.text === 'string' ? req.text : null;
  const total = files.reduce((n, f) => n + f.size, 0);
  const card = transferCard();
  const pdName = h('b', {}, req.name || state.desktop.name);
  if (req.thumbnail) card.thumb(req.thumbnail);
  card.headline(pdName, ` vuole inviarti ${describe(files, text)}.`);
  card.meta(files.length ? formatBytes(total) : 'Testo');
  if (navigator.vibrate) navigator.vibrate(60);

  let abort = null;
  let key = null;
  const answer = async (accepted) => {
    // verify: 1 tells the PC we will report each file's SHA-256 when done.
    const sealed = P.answerSeal({ k1: opened.k1, eA: opened.eA, peerPk: P.unb64(state.desktop.pk), answer: accepted ? { accepted, verify: 1 } : { accepted } });
    const r = await fetch('/m/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ offer: ev.offer, ...sealed.msg }),
    });
    if (!r.ok) throw new Error('L\'offerta non è più valida.');
    return sealed.key;
  };

  const controls = {
    remoteCancel() {
      abort?.abort();
      card.progress(null);
      card.buttons([]);
      card.meta('Annullato dal PC');
    },
  };
  offerCards.set(ev.offer, controls);

  card.buttons([
    [
      'Rifiuta',
      async () => {
        card.buttons([]);
        card.meta('Rifiutato');
        await answer(false).catch(() => {});
      },
    ],
    [
      'Accetta',
      async () => {
        card.buttons([]);
        try {
          key = await answer(true);
          if (!files.length) {
            showText(card, text);
            card.meta('Ricevuto', 'ok');
            return;
          }
          abort = new AbortController();
          card.buttons([['Annulla', () => cancelDownload(ev.offer, key, abort)]]);
          await download(ev.offer, key, files, total, card, abort);
        } catch (err) {
          card.progress(null);
          card.buttons([]);
          card.meta(abort?.signal.aborted ? 'Annullato' : err.message, abort?.signal.aborted ? '' : 'bad');
        }
      },
      'primary',
    ],
  ]);
}

function showText(card, text) {
  const box = h('div', { class: 'textbox' }, text);
  const copy = () => {
    const area = h('textarea', {}, text);
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    document.execCommand('copy'); // navigator.clipboard needs HTTPS
    area.remove();
    card.meta('Copiato negli appunti', 'ok');
  };
  const buttons = [['Copia', copy]];
  if (isUrl(text)) buttons.push(['Apri link', () => window.open(text.trim(), '_blank', 'noopener'), 'primary']);
  card.extra(box);
  card.buttons(buttons);
}

// Tells the PC the SHA-256 of what we saved (all files; a short list means
// one did not match), so it can show the send as verified or failed.
async function reportHashes(offer, key, files, hashes) {
  const all = files.map((_, i) => hashes[i] || '');
  await fetch('/m/verified', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ offer, sha256: all, mac: P.b64(P.verifiedMac(key, offer, all)) }),
  }).catch(() => {});
}

async function cancelDownload(offer, key, abort) {
  abort.abort();
  await fetch('/m/cancel', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ offer, mac: P.b64(P.mac(key, P.lv('wd-cancel', offer))) }),
  }).catch(() => {});
}

// The PC's SHA-256 of a file, from its last chunk's headers, if signed by it.
function pcHash(r, key, offer, f) {
  const h = r.headers.get('x-wd-sha256');
  const mac = r.headers.get('x-wd-sha256-mac');
  if (!h || !mac) return null;
  try {
    return P.sameBytes(P.unb64(mac), P.verifyMac(key, offer, f, h)) ? h : null;
  } catch {
    return null;
  }
}

async function download(offer, key, files, total, card, abort) {
  let got = 0;
  let verified = 0;
  const results = [];
  const hashes = [];
  card.progress(0);
  for (let f = 0; f < files.length; f++) {
    const count = P.chunkCount(files[f].size);
    const parts = [];
    const hash = P.sha256Stream();
    for (let c = 0; c < count; c++) {
      const last = c === count - 1;
      const r = await fetch(`/m/chunk?o=${encodeURIComponent(offer)}&f=${f}&c=${c}`, { signal: abort.signal, cache: 'no-store' });
      if (r.status === 410) throw new Error('Annullato dal PC.');
      if (!r.ok) throw new Error(`Download interrotto (errore ${r.status}).`);
      const plain = P.openChunk(key, offer, f, c, last, new Uint8Array(await r.arrayBuffer()));
      parts.push(plain);
      hash.update(plain);
      got += plain.length;
      card.progress(total ? got / total : 1);
      card.meta(`${Math.floor((total ? got / total : 1) * 100)}% · ${formatBytes(got)} di ${formatBytes(total)}`);
      if (last) {
        const mine = P.hex(hash.digest());
        hashes.push(mine);
        const theirs = pcHash(r, key, offer, f);
        if (theirs && theirs !== mine) {
          await reportHashes(offer, key, files, hashes);
          throw new Error(`I dati di «${basename(files[f].name)}» non coincidono con quelli inviati dal PC: file scartato.`);
        }
        if (theirs) verified++;
      }
    }
    const name = files[f].name;
    const blob = new Blob(parts, { type: mimeOf(name) });
    results.push({ name, blob, url: URL.createObjectURL(blob) });
  }
  await reportHashes(offer, key, files, hashes);
  card.progress(null);
  card.buttons([]);
  card.meta(`Ricevuto · ${formatBytes(total)}${verified === files.length ? ' · verificato ✓' : ''}`, 'ok');
  card.extra(
    h(
      'div',
      { class: 'files' },
      results.map((r) =>
        h(
          'div',
          { class: 'file' },
          r.blob.type.startsWith('image/') ? h('img', { class: 'preview', src: r.url, alt: '' }) : h('div', { class: 'thumb', icon: 'doc' }),
          h('div', { class: 'grow' }, basename(r.name), h('div', { class: 'meta' }, formatBytes(r.blob.size))),
          h('a', { class: 'btn', href: r.url, download: basename(r.name) }, 'Salva'),
        ),
      ),
    ),
  );
}

// ───────────── start ─────────────

async function screenRestore(key) {
  app.replaceChildren(
    h('div', { class: 'hero' }, h('img', { src: 'icon.png', alt: '' }), h('h1', {}, 'WaveDrop'), h('p', {}, 'Ripristino del collegamento con il PC…')),
  );
  const restored = await restoreHome(key);
  if (restored && restored !== 'gone') {
    state = restored;
    save();
    return screenMain();
  }
  if (restored === 'gone') {
    history.replaceState(null, '', location.pathname);
    return screenNoLink('Questo telefono è stato scollegato dal PC. Collegalo di nuovo con un nuovo codice QR.');
  }
  const retry = h('button', { class: 'btn primary wide' }, 'Riprova');
  retry.addEventListener('click', () => screenRestore(key));
  app.replaceChildren(
    h(
      'div',
      { class: 'hero' },
      h('img', { src: 'icon.png', alt: '' }),
      h('h1', {}, 'PC non raggiungibile'),
      h('p', {}, 'Accendi il PC con WaveDrop e collega il telefono alla stessa rete Wi-Fi, poi riprova.'),
      retry,
    ),
  );
}

// Android installs from the manifest. iOS must not see it: with a manifest it
// could save start_url instead of this address, losing the Home Screen key.
if (PLATFORM !== 'ios') document.head.append(h('link', { rel: 'manifest', href: 'manifest.webmanifest' }));

const params = new URLSearchParams(location.hash.slice(1));
if (params.get('k') && params.get('p')) screenPair(params);
else if (state) screenMain();
else if (params.get('h')) {
  let key = null;
  try {
    key = fromB64url(params.get('h'));
  } catch {}
  if (key && key.length === 32) screenRestore(key);
  else screenNoLink();
} else screenNoLink();
