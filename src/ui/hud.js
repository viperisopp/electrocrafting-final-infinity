import { TARGET } from '../sim/target.js';

// The two readouts, as text over the view. Never the distance to Earth.
//
//   top      Void › Supercluster › Galaxy cluster › Galaxy › Star system. The level you're at is
//            bright; the levels that contain you are half-bright; the rest are faint.
//   bottom   the month on Earth: starts at this month and rolls on, faster the faster you go (a month
//            every 3 s stopped, up to 6 a second flat out: sim.js monthRate), so time at home runs on
//            without you. Beside it, a plain number: 100 at the start of a life, falling away faster and
//            faster as the end of it nears (sim.js LIFE); at 0 the life is over and a new run starts.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Outermost first. `level` is scaleAt's level when you're AT that step. "Galaxy cluster" also covers
// galaxy groups.
const TILES = [
  { key: 'void', level: 'supercluster', text: 'Void' },
  { key: 'supercluster', level: 'group', text: 'Supercluster' },
  { key: 'group', level: 'galaxy', text: 'Galaxy cluster' },
  { key: 'galaxy', level: 'star', text: 'Galaxy' },
  { key: 'system', level: 'planet', text: 'Star system' },
];

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

// A rolling word: a strip of words in a clipped line, rolled by translating the strip. The first word is
// repeated at the end so it can roll forward past the last one and then jump back unseen.
function createDrum(symbols, cls) {
  const wheel = el('div', `drum ${cls || ''}`);
  const strip = el('div', 'drum-strip');
  for (const s of [...symbols, symbols[0]]) strip.append(el('span', 'drum-cell', s));
  wheel.append(strip);
  let at = -1;
  const show = (i, animate) => {
    strip.style.transition = animate ? '' : 'none';
    strip.style.transform = `translateY(${(-i * 100) / (symbols.length + 1)}%)`;
  };
  strip.addEventListener('transitionend', () => {
    if (at === 0) show(0, false); // finished rolling onto the repeated first word: jump back
  });
  return {
    el: wheel,
    // how many words roll by a second: the roll is quicker so it keeps up
    speed(perSecond) {
      const d = Math.min(0.42, 0.75 / Math.max(perSecond, 0.1));
      strip.style.transitionDuration = `${d.toFixed(3)}s`;
    },
    set(i) {
      if (i === at) return;
      const prev = at;
      at = i;
      if (prev < 0) return show(i, false);
      if (i === 0 && prev === symbols.length - 1) return show(symbols.length, true); // wrap forward
      show(i, true);
    },
  };
}

export function createHud(parent = document.body) {
  const root = el('div', '');
  root.id = 'hud';

  // --- where you are (top) ---
  const ann = el('div', 'annunciator');
  ann.setAttribute('role', 'status');
  const tiles = {};
  TILES.forEach((t, i) => {
    if (i) {
      const chev = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      chev.setAttribute('viewBox', '0 0 8 12');
      chev.setAttribute('class', 'ann-chevron');
      chev.setAttribute('aria-hidden', 'true');
      chev.innerHTML = '<path d="M1.5 1.5 6 6l-4.5 4.5"/>';
      ann.append(chev);
    }
    const tile = el('div', 'ann-tile', t.text);
    tiles[t.key] = tile;
    ann.append(tile);
  });

  // --- the month on Earth (bottom) ---
  const date = el('div', 'date');
  const monthDrum = createDrum(MONTHS, 'drum-month');
  const life = el('span', 'life', '100');
  life.setAttribute('aria-label', 'Health 100');
  date.append(monthDrum.el, el('span', 'date-dot', '·'), life);
  const startMonth = new Date().getMonth();

  // --- the crosshair: what auto-lock aims with, at the centre of the view ---
  const cross = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  cross.setAttribute('class', 'crosshair');
  cross.setAttribute('viewBox', '-12 -12 24 24');
  cross.setAttribute('aria-hidden', 'true');
  // Four bars round a centre dot. Each bar has its own gradient along it (inner end to outer end), so
  // it can fade from the outside in as it slides outward.
  const BARS = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // up, right, down, left
  cross.innerHTML =
    '<defs>' +
    BARS.map(([x, y], i) => `<linearGradient id="xh${i}" gradientUnits="userSpaceOnUse" x1="${4 * x}" y1="${4 * y}" x2="${10 * x}" y2="${10 * y}"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff"/></linearGradient>`).join('') +
    '</defs>' +
    BARS.map(([x, y], i) => `<path class="xh-bar" stroke="url(#xh${i})" d="M${4 * x} ${4 * y}L${10 * x} ${10 * y}"/>`).join('') +
    '<circle r="0.9"/>';
  const bars = [...cross.querySelectorAll('.xh-bar')];
  const stops = BARS.map((_, i) => [...cross.querySelectorAll(`#xh${i} stop`)]);
  let lastProg = -1;

  root.append(ann, date, cross);
  parent.append(root);

  let lastLevel = null;
  let lastPct = -1;
  return {
    update(state) {
      const sc = state.scale;
      if (sc) {
        const w = sc.within || {};
        const at = TILES.find((t) => t.level === sc.level)?.key;
        const inside = { void: false, supercluster: !!w.supercluster, group: !!w.group, galaxy: !!w.galaxy, system: false };
        for (const t of TILES) {
          tiles[t.key].classList.toggle('on', t.key === at);
          tiles[t.key].classList.toggle('dim', t.key !== at && inside[t.key]);
        }
        if (sc.level !== lastLevel) {
          ann.setAttribute('aria-label', `Where you are: ${TILES.find((t) => t.key === at)?.text ?? ''}`);
          lastLevel = sc.level;
        }
      }
      // As the crosshair rests on something (the auto-lock filling) its four bars slide outward, each
      // fading from its outer end in, until only the centre dot is left: once locked, that dot is on the
      // target (the ship turns onto it). A turn of the knobs brings the bars straight back.
      const al = state.autoLock;
      const c = state.candidate;
      const prog = state.target ? 1 : c && al && al.id === c.id ? Math.min(1, al.t / TARGET.autoDwell) : 0;
      if (prog !== lastProg) {
        // (coming back after a turn: snap, not slide)
        lastProg = prog;
        const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
        const outer = 1 - sm(0, 0.65, prog), inner = 1 - sm(0.3, 1, prog);
        const push = 5 * sm(0, 1, prog); // how far each bar has slid outward (crosshair units)
        bars.forEach((b, i) => {
          const [x, y] = BARS[i];
          b.setAttribute('transform', `translate(${(x * push).toFixed(2)} ${(y * push).toFixed(2)})`);
          stops[i][0].setAttribute('stop-opacity', inner.toFixed(3));
          stops[i][1].setAttribute('stop-opacity', outer.toFixed(3));
        });
      }
      // The months gone by on Earth since this run began; the roll quickens with them.
      monthDrum.speed(state.monthRate);
      monthDrum.set((startMonth + Math.floor(state.months)) % 12);
      // Health: rounded up, so it only reads 0 at the very end.
      const p = Math.ceil((state.health ?? 1) * 100);
      if (p !== lastPct) {
        lastPct = p;
        life.textContent = String(p);
        life.setAttribute('aria-label', `Health ${p}`);
      }
    },
  };
}
