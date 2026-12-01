// Events and memories on screen:
//   witness ring  around the event going on now, its arc filling as you keep the crosshair on it
//   flash         a brief white-out when an event ignites in front of you
//   memory        full screen when one returns (the ship waits); the button closes it (a diamond, bottom
//                 centre, once it can). A clue (one with photos, data/memories.json) is a page of a
//                 black-paper photo album with no words on it: the photos of its landmarks held by corner
//                 mounts, and its voice-over (the clue itself, spoken), shown as a row of bars that move
//                 while it plays and fill as it goes; along the bottom, the album so far.
//   swallow       the run ending (pulled into a black hole, or old age): the view fades to black, a line
//                 saying why, then into the new run.
// A memory's media is an image or video path (served from public/); without one it's a placeholder card.

import { WITNESS } from '../sim/director.js';

const el = (tag, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

export function createMemoryOverlay(parent = document.body) {
  // witness ring
  const ring = el('div');
  ring.id = 'witness';
  ring.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><circle class="w-track" cx="32" cy="32" r="29" pathLength="100"/><circle class="w-arc" cx="32" cy="32" r="29" pathLength="100"/></svg>';
  const arc = ring.querySelector('.w-arc');

  const flash = el('div');
  flash.id = 'flash';

  // memory
  const overlay = el('div');
  overlay.id = 'memory';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  const media = el('div', 'memory-media');
  const title = el('h2', 'memory-title');
  const note = el('p', 'memory-note');
  const page = el('article', 'album-page'); // a clue's page (filled by showClue)
  const strip = el('ol', 'album-strip'); // the album so far
  strip.setAttribute('aria-label', 'Clues found');
  const next = el('p', 'memory-next'); // a diamond: press (as on the hints)
  next.setAttribute('aria-label', 'press to continue');
  const audio = el('audio');
  audio.preload = 'auto';
  const voice = el('div', 'album-voice');
  voice.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 40; i++) {
    const b = el('span');
    // a fixed, uneven profile (like a waveform), and each bar's own beat
    b.style.setProperty('--h', (0.3 + 0.7 * Math.abs(Math.sin(i * 1.7) * Math.sin(i * 0.43 + 1))).toFixed(2));
    b.style.setProperty('--d', `${(0.5 + ((i * 37) % 23) / 23 * 0.6).toFixed(2)}s`);
    voice.append(b);
  }
  const bars = [...voice.children];
  audio.addEventListener('playing', () => voice.classList.add('playing'));
  audio.addEventListener('pause', () => voice.classList.remove('playing'));
  audio.addEventListener('ended', () => voice.classList.add('done'));
  audio.addEventListener('error', () => voice.classList.add('silent'));
  let lastLit = -1;
  overlay.append(media, title, note, page, strip, next, audio);
  const dark = el('div');
  dark.id = 'swallow';
  const darkNote = el('p');
  darkNote.textContent = 'pulled in · starting over';
  dark.append(darkNote);
  parent.append(flash, ring, overlay, dark);

  let shownId = null;

  // A clue: its page, laid out like a photo album.
  function showClue(m, memories) {
    page.replaceChildren();
    page.setAttribute('aria-label', m.title);
    const photos = el('div', 'album-photos');
    photos.dataset.count = String(m.photos.length);
    m.photos.forEach((p, i) => {
      const fig = el('figure', 'album-photo');
      fig.style.setProperty('--i', String(i));
      fig.style.setProperty('--tilt', `${[-2.4, 1.8, -1.2, 2.6][i % 4]}deg`);
      const frame = el('div', 'album-frame');
      const img = el('img');
      img.alt = p.label;
      img.decoding = 'async';
      img.onerror = () => frame.classList.add('missing');
      img.src = p.src;
      frame.append(img);
      // a pen circle drawn round something on the photo (mark: { x, y, r } as fractions of the photo)
      if (p.mark) {
        const { x, y, r } = p.mark;
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('class', 'album-mark');
        svg.setAttribute('viewBox', '0 0 100 100');
        svg.setAttribute('preserveAspectRatio', 'none');
        const path = document.createElementNS(ns, 'path');
        const cx = x * 100, cy = y * 100, R = r * 100;
        // a loop that doesn't quite close, starting a little past where it ends, like a quick pen circle
        const pts = [];
        for (let k = 0; k <= 26; k++) {
          const a = -0.6 + (k / 24) * 2 * Math.PI;
          const w = 1 + 0.08 * Math.sin(a * 3 + 1);
          pts.push(`${(cx + Math.cos(a) * R * 1.12 * w).toFixed(2)} ${(cy + Math.sin(a) * R * w).toFixed(2)}`);
        }
        path.setAttribute('d', 'M' + pts.join(' L'));
        path.setAttribute('pathLength', '100');
        svg.append(path);
        frame.append(svg);
      }
      for (const c of ['tl', 'tr', 'bl', 'br']) frame.append(el('span', `album-corner ${c}`));
      fig.append(frame);
      photos.append(fig);
    });
    // the voice-over, as a row of bars: moving while it speaks, filling as it goes
    voice.classList.remove('playing', 'silent', 'done');
    bars.forEach((b) => b.classList.remove('lit'));
    lastLit = -1;
    page.append(photos, voice);
    // the album so far
    strip.replaceChildren();
    if (memories) {
      for (const c of memories.list.filter((x) => x.n).sort((a, b) => a.n - b.n)) {
        const li = el('li');
        const have = memories.unlocked.has(c.id);
        li.className = (have ? 'have' : 'empty') + (c.id === m.id ? ' now' : '');
        li.setAttribute('aria-label', have ? `clue ${c.n}: ${c.title}` : `clue ${c.n}: not found yet`);
        strip.append(li);
      }
    }
    // the voice-over (if it's been recorded yet; if not, the bars lie flat)
    if (m.audio) {
      audio.src = m.audio;
      audio.currentTime = 0;
      audio.play().catch(() => {}); // (autoplay blocked: just the page)
    } else {
      audio.removeAttribute('src');
      voice.classList.add('silent');
    }
  }

  function show(m, memories) {
    shownId = m.id;
    const clue = !!(m.photos && m.photos.length);
    overlay.classList.toggle('clue', clue);
    page.replaceChildren();
    strip.replaceChildren();
    if (clue) {
      media.replaceChildren();
      title.textContent = '';
      note.textContent = '';
      showClue(m, memories);
      overlay.classList.remove('placeholder');
      overlay.classList.add('open');
      overlay.classList.remove('can-close');
      return;
    }
    media.replaceChildren();
    if (m.media && /\.(mp4|webm|mov)$/i.test(m.media)) {
      const v = el('video');
      Object.assign(v, { src: m.media, autoplay: true, muted: false, playsInline: true, loop: false });
      media.append(v);
    } else if (m.media) {
      const img = el('img');
      img.src = m.media;
      img.alt = m.title;
      media.append(img);
    }
    overlay.classList.toggle('placeholder', !m.media);
    title.textContent = m.title;
    note.textContent = m.media ? '' : `from the ${m.event} · placeholder: give it an image or video in data/memories.json`;
    overlay.classList.add('open');
    overlay.classList.remove('can-close');
  }
  function hide() {
    shownId = null;
    overlay.classList.remove('open', 'can-close');
    media.querySelector('video')?.pause();
    audio.pause();
  }

  return {
    show,
    hide,
    update(state, view) {
      // memory
      const m = state.memory;
      if (m && m.id !== shownId) show(m, state.memories);
      else if (!m && shownId) hide();
      document.body.classList.toggle('memory-open', !!m);
      if (m) overlay.classList.toggle('can-close', state.elapsed - m.openedAt > 1);
      // the voice-over's progress: the bars it has passed are lit
      if (m && audio.duration > 0) {
        const lit = Math.round((audio.currentTime / audio.duration) * bars.length);
        if (lit !== lastLit) {
          lastLit = lit;
          bars.forEach((b, i) => b.classList.toggle('lit', i < lit));
        }
      }

      // the run ending
      const sw = state.swallow;
      dark.style.opacity = !sw ? '0' : String(sw.phase === 'in' ? Math.min(1, sw.t / sw.fade) : Math.max(0, 1 - sw.t / sw.wake));
      if (sw) darkNote.textContent = sw.cause === 'age' ? 'a whole life · starting again' : 'pulled in · starting over';
      darkNote.style.opacity = sw && sw.phase === 'in' ? String(Math.min(1, Math.max(0, (sw.t - sw.fade) / 0.6))) : '0';

      // flash
      flash.style.opacity = String(Math.min(0.55, (view.flash || 0) * 0.55));

      // witness ring
      const e = state.director?.active;
      const p = e && !m && e.witnessable() && !e.witnessed ? view.project(state.ship.pos, e.pos) : null;
      if (!p) {
        ring.style.display = 'none';
        return;
      }
      ring.style.display = '';
      ring.style.transform = `translate(${p[0]}px, ${p[1]}px)`;
      const k = Math.min(1, (state.director.witness || 0) / WITNESS.time);
      arc.setAttribute('stroke-dasharray', `${(k * 100).toFixed(1)} 100`);
      ring.classList.toggle('active', k > 0);
    },
  };
}
