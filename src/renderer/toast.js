'use strict';

const stack = document.getElementById('stack');
const cards = new Map(); // id -> element

const timeFormat = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });

function chime() {
  try {
    const ctx = new AudioContext();
    [880, 1318.5].forEach((freq, i) => {
      const t = ctx.currentTime + i * 0.13;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.16, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.65);
    });
    setTimeout(() => ctx.close(), 1200);
  } catch {
    // Audio is a nicety; ignore failures.
  }
}

const b = (text) => h('b', {}, text);
const pct = (p) => `${Math.floor(p * 100)}%`;

function thumbFor(v) {
  const box = h('div', { class: 'thumb' });
  if (v.kind === 'pairing' || v.kind === 'phone') {
    box.append(h('div', { class: 'glyph', svg: v.kind === 'phone' ? 'phone' : 'shield' }));
    if (v.status === 'done' || v.kind === 'phone') box.append(h('div', { class: 'mini ok', svg: 'check' }));
    return box;
  }
  if (v.kind === 'incoming' && v.thumbnail) {
    box.append(h('img', { class: 'preview', src: v.thumbnail, alt: '' }));
  } else if (v.kind === 'incoming') {
    const ava = h('div', { class: 'ava' });
    paintAvatar(ava, v.sender);
    box.append(ava);
  } else {
    box.append(h('img', { class: 'app', src: '../../assets/icon.svg', alt: '' }));
  }
  if (v.status === 'done') box.append(h('div', { class: 'mini ok', svg: 'check' }));
  if (['declined', 'failed'].includes(v.status)) box.append(h('div', { class: 'mini bad', svg: 'close' }));
  return box;
}

// Returns [headline nodes, meta text, progress?, actions[]] for a card view.
const PAIR_END = {
  done: 'Abbinamento riuscito: ora vi riconoscete.',
  failed: 'Abbinamento non riuscito: codice sbagliato 3 volte.',
  expired: 'Il codice è scaduto.',
  cancelled: 'Abbinamento annullato.',
  replaced: 'Richiesta sostituita da una nuova.',
};

function textBlock(card, text) {
  const copy = () =>
    wave.copy(text).then(() => {
      if (card._meta) card._meta.textContent = 'Copiato negli appunti';
    });
  const actions = [['Copia', copy]];
  if (/^https?:\/\/\S+$/i.test(text.trim())) actions.push(['Apri link', () => wave.openUrl(text.trim()), 'primary']);
  return { box: h('div', { class: 'textbox' }, text.length > 600 ? `${text.slice(0, 600)}…` : text), actions };
}

function contentFor(v, card) {
  if (v.kind === 'phone') {
    return { headline: [b(v.name), ' è collegato.'], meta: 'Ora puoi scambiare file e testi con il telefono.', dismiss: true };
  }
  if (v.kind === 'pairing') {
    const who = b(v.peer.name);
    const device = PLATFORM_LABEL[v.peer.platform] || 'dispositivo';
    if (v.status === 'waiting') {
      return {
        headline: [who, ` (${device}) vuole abbinarsi. Scrivi questo codice sul suo dispositivo:`],
        code: v.code,
        meta: v.attempts < 3 ? `Codice errato inserito. Tentativi rimasti: ${v.attempts}` : 'Se non sai chi è, annulla.',
        actions: [['Annulla', () => wave.cancelPairing(v.id)]],
      };
    }
    return { headline: [v.status === 'done' ? 'Abbinato con ' : 'Abbinamento con ', who], meta: PAIR_END[v.status] || '', dismiss: true };
  }
  const what = describePayload(v);
  if (v.kind === 'incoming') {
    const who = b(v.sender.name);
    const device = PLATFORM_LABEL[v.sender.platform];
    const size = formatBytes(v.totalSize);
    switch (v.status) {
      case 'pending': {
        const trust = v.sender.trusted
          ? null
          : h('label', { class: 'trust' }, h('input', { type: 'checkbox' }), ` Accetta sempre da ${v.sender.name}`);
        return {
          headline: [who, ` vuole condividere ${what}.`],
          meta: v.isText ? `Testo · ${device || 'contatto verificato'}` : device ? `${size} · ${device}` : size,
          extra: [v.text ? textBlock(card, v.text).box : null, trust],
          actions: [
            ['Rifiuta', () => wave.respond(v.id, false)],
            ['Accetta', () => wave.respond(v.id, true, { trust: !!(trust && trust.firstChild.checked) }), 'primary'],
          ],
        };
      }
      case 'receiving':
        return {
          headline: [v.resumed ? 'Ripresa della ricezione da ' : 'Ricezione da ', who, '…'],
          meta: [v.parts ? `Parte ${v.part} di ${v.parts}` : null, pct(v.progress), `${formatBytes(v.received)} di ${size}`, speedText(v.rate), etaText(v.eta)].filter(Boolean).join(' · '),
          progress: v.progress,
          actions: [['Annulla', () => wave.respond(v.id, false)]],
        };
      case 'done': {
        const airdrop = v.via === 'airdrop';
        if (v.isText) {
          const t = textBlock(card, v.text);
          return {
            headline: airdrop ? [who, ' ti ha inviato un link via AirDrop'] : [who, ' ti ha inviato un testo'],
            meta: airdrop ? 'AirDrop' : device || '',
            extra: [t.box],
            actions: t.actions,
            dismiss: true,
          };
        }
        const actions = [['Mostra nella cartella', () => wave.showInFolder(v.reveal)]];
        if (v.items === 1 && !v.isFolder) actions.push(['Apri', () => wave.openPath(v.paths[0]), 'primary']);
        if (airdrop) return { headline: ['Hai ricevuto ', what, ' da ', who], meta: `${size} · AirDrop`, actions, dismiss: true };
        return { headline: [v.auto ? 'Ricevuto automaticamente ' : 'Hai ricevuto ', what, ' da ', who], meta: [size, ...finishNotes(v)].join(' · '), actions, dismiss: true };
      }
      case 'declined':
        return { headline: ['Hai rifiutato ', what, ' da ', who], meta: size, dismiss: true };
      case 'cancelled':
        return { headline: [who, " ha annullato l'invio."], meta: what, dismiss: true };
      case 'cancelled-local':
        return { headline: ['Ricezione annullata.'], meta: what, dismiss: true };
      case 'interrupted':
        return {
          wrap: true,
          headline: ['Ricezione da ', who, ' interrotta'],
          meta: `${v.error || 'La connessione si è interrotta'} · ${pct(v.progress)} ricevuto. Quando riprende l'invio, continua da qui senza ricominciare.`,
          progress: v.progress,
          actions: [['Scarta', () => wave.discardIncoming(v.id, v.resumeKey)]],
        };
      default:
        return { wrap: true, headline: ['Ricezione da ', who, ' non riuscita.'], meta: v.error || what, dismiss: true };
    }
  }

  const who = b(v.peerName);
  switch (v.status) {
    case 'queued':
      return {
        headline: ['In coda per ', who],
        meta: [what, v.ahead ? `${v.ahead} ${v.ahead === 1 ? 'invio' : 'invii'} prima` : null].filter(Boolean).join(' · '),
        progress: null,
        actions: [['Annulla', () => wave.cancel(v.id, true)]],
      };
    case 'interrupted': {
      const progress = `${pct(v.progress)} inviato`;
      if (v.retryAt) {
        const secs = Math.max(1, Math.round((v.retryAt - Date.now()) / 1000));
        return {
          wrap: true,
          headline: ['Connessione con ', who, ' persa'],
          meta: `${pauseReason(v.reason)} · ${progress} · riprova da solo tra ${secs} s (tentativo ${v.retries})`,
          progress: v.progress,
          actions: [
            ['Pausa', () => wave.holdTransfer(v.id)],
            ['Riprendi ora', () => wave.resumeTransfer(v.id), 'primary'],
          ],
        };
      }
      if (v.autoResume) {
        return { wrap: true, headline: ['Invio a ', who, ' in attesa'], meta: `${progress} · riparte da solo appena ${v.peerName} è di nuovo in rete`, actions: [['Scarta', () => wave.discardTransfer(v.id)]] };
      }
      return {
        wrap: true,
        headline: v.peerBack ? [who, ' è di nuovo raggiungibile'] : ['Invio a ', who, ' in pausa'],
        meta: v.peerBack
          ? `L'invio di ${what} si era fermato al ${pct(v.progress)}: riprende da lì, senza ricominciare.`
          : `${pauseReason(v.reason)} · ${progress} · riprende da dove si era fermato`,
        progress: v.progress,
        actions: [
          ['Scarta', () => wave.discardTransfer(v.id)],
          ['Riprendi', () => wave.resumeTransfer(v.id), 'primary'],
        ],
      };
    }
    case 'preparing':
      return {
        headline: ['Preparazione dell\'invio a ', who, '…'],
        meta: v.found ? `Raccolta dei file… ${v.found.toLocaleString('it-IT')} trovati` : 'Raccolta dei file da inviare',
        progress: null,
        actions: [['Annulla', () => wave.cancel(v.id)]],
      };
    case 'waiting':
      return {
        headline: ['In attesa che ', who, ' accetti…'],
        meta: v.items ? what : 'Preparazione…',
        progress: null,
        actions: [['Annulla', () => wave.cancel(v.id)]],
      };
    case 'sending':
      return {
        headline: ['Invio a ', who, '…'],
        meta: [v.parts ? `Parte ${v.part} di ${v.parts}` : null, pct(v.progress), speedText(v.rate), etaText(v.eta)].filter(Boolean).join(' · ') || what,
        progress: v.progress,
        // To a PC a pause keeps what went (Riprendi continues); Annulla drops it.
        actions:
          v.transport === 'lan'
            ? [['Annulla', () => wave.cancel(v.id, true)], ['Pausa', () => wave.cancel(v.id)]]
            : [['Annulla', () => wave.cancel(v.id, true)]],
      };
    case 'done':
      return v.pairOnly
        ? { headline: ['Abbinato con ', who, '.'], meta: 'Ora vi riconoscete in modo sicuro.', dismiss: true }
        : { headline: ['Inviato a ', who, '.'], meta: [what, ...finishNotes(v)].join(' · '), extra: [skippedBlock(v.skippedList)], dismiss: true };
    case 'declined':
      return {
        headline:
          v.reason === 'off'
            ? [who, ' non sta ricevendo file.']
            : v.reason === 'timeout'
              ? [who, ' non ha risposto.']
              : [who, ' ha rifiutato.'],
        meta: what,
        dismiss: true,
      };
    case 'cancelled':
      return { headline: v.reason === 'remote' ? [who, ' ha annullato la ricezione.'] : ['Invio annullato.'], meta: what, dismiss: true };
    default:
      return { wrap: true, headline: ['Invio a ', who, ' non riuscito.'], meta: failureHint(v.reason, v.detail) || FAILURE_LABEL[v.reason] || what, dismiss: true };
  }
}

function build(card, v) {
  const c = contentFor(v, card);
  const head = h(
    'div',
    { class: 'head' },
    h('img', { src: '../../assets/icon.svg', alt: '' }),
    'WaveDrop',
    h('span', { class: 'when' }, card.dataset.when),
    c.dismiss || !['pending', 'waiting'].includes(v.status)
      ? h('button', { class: 'icon-btn x', svg: 'close', 'aria-label': 'Chiudi', onclick: () => wave.dismissToast(v.cardId || v.id) })
      : null,
  );
  // Progress lines stay on one line (a card that changes height flickers);
  // explanations may take up to three.
  const meta = h('div', { class: c.wrap ? 'meta wrap' : 'meta' }, c.meta);
  let bar = null;
  if (c.progress !== undefined) {
    bar = h('div', { class: c.progress === null ? 'progress indeterminate' : 'progress' }, h('i'));
  }
  const code = c.code ? h('div', { class: 'code' }, `${c.code.slice(0, 3)} ${c.code.slice(3)}`) : null;
  const text = h('div', { class: 'text' }, h('div', { class: 'headline' }, ...c.headline), code, meta, bar);
  const list = c.actions ? [...c.actions] : [];
  if (v.status === 'sending' || v.status === 'receiving') list.unshift(['Nascondi', () => wave.hideToast(v.cardId || v.id)]);
  const actions = list.length
    ? h(
        'div',
        { class: 'actions' },
        list.map(([label, onclick, kind]) => h('button', { class: kind ? `btn ${kind}` : 'btn', onclick }, label)),
      )
    : null;
  const extra = (c.extra || []).filter(Boolean);
  card.replaceChildren(...[head, h('div', { class: 'main' }, thumbFor(v), text), ...extra, actions].filter(Boolean));
  card._meta = meta;
  card._bar = bar && bar.firstChild;
  refresh(card, v, c);
}

function refresh(card, v, c = contentFor(v, card)) {
  card._meta.textContent = v.queued && !c.wrap ? `${c.meta} · +${v.queued} in coda` : c.meta;
  if (card._bar && typeof c.progress === 'number') card._bar.style.width = `${c.progress * 100}%`;
}

let soundOn = true;

let corner = '';

wave.on('toasts', ({ items: views, sound, corner: where = 'top-right' }) => {
  soundOn = sound;
  if (where !== corner) {
    corner = where;
    document.body.className = `corner-${where}`;
  }
  const ids = new Set(views.map((v) => v.cardId || v.id));
  for (const [id, card] of cards) {
    if (ids.has(id)) continue;
    cards.delete(id);
    card.classList.add('leaving');
    setTimeout(() => {
      card.remove();
      syncSize();
    }, 220);
  }
  for (const v of views) {
    const cardId = v.cardId || v.id;
    let card = cards.get(cardId);
    if (!card) {
      card = h('div', { class: 'card' });
      card.dataset.when = timeFormat.format(new Date());
      cards.set(cardId, card);
      stack.prepend(card);
      if (soundOn && ((v.kind === 'incoming' && (v.status === 'pending' || v.auto)) || v.kind === 'pairing')) chime();
    }
    // Rebuilt only when what it shows changes (another transfer, another state);
    // otherwise just the line and the bar move.
    const key = `${v.kind}:${v.id}:${v.status}:${v.kind === 'pairing' ? v.attempts : ''}:${v.peerBack ? 1 : 0}:${v.autoResume ? 1 : 0}:${v.retryAt || 0}:${v.reason || ''}`;
    if (card.dataset.key !== key) {
      card.dataset.key = key;
      build(card, v);
    } else {
      refresh(card, v);
    }
  }
  syncSize();
});

let sentHeight = -1;
function syncSize() {
  const live = [...cards.values()].length + stack.querySelectorAll('.leaving').length;
  const height = live ? Math.ceil(document.body.getBoundingClientRect().height) : 0;
  if (height === sentHeight) return; // the window only moves when it must
  sentHeight = height;
  wave.resizeToast(height);
}
new ResizeObserver(syncSize).observe(stack);
