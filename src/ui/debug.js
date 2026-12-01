// Development readout (toggle with D, along with all other text). Not the visitor HUD, which comes in M3.
// Like the HUD, it never shows the distance to Earth; that goes to the console only.

import { LY_PER_AU } from '../sim/coords.js';
import { TARGET } from '../sim/target.js';
import { directorStatus } from '../sim/director.js';
const sim_TARGET = () => TARGET;

export function formatSpeed(lyps) {
  if (lyps === 0) return '0';
  if (lyps < 0.01) return (lyps / LY_PER_AU).toPrecision(3) + ' AU/s';
  if (lyps < 1e3) return lyps.toPrecision(3) + ' ly/s';
  if (lyps < 1e6) return (lyps / 1e3).toPrecision(3) + ' thousand ly/s';
  return (lyps / 1e6).toPrecision(3) + ' million ly/s';
}

// Teleports, one per level: [key, action, label]. The keys are in input/keyboard.js.
export const TELEPORTS = [
  ['1', 'tpSupercluster', 'supercluster'],
  ['2', 'tpCluster', 'galaxy cluster'],
  ['3', 'tpGalaxy', 'galaxy'],
  ['4', 'tpDisk', 'galaxy disk'],
  ['5', 'tpCenter', 'galaxy centre'],
  ['6', 'tpStar', 'star'],
  ['7', 'tpPlanet', 'planet'],
];

// Events, to see each one straight away: [action, label]. main.js runs them (sim.devEvent).
export const EVENT_BUTTONS = [
  ['ev:supernova', 'supernova'],
  ['ev:pulsar', 'pulsar'],
  ['ev:quasar', 'quasar'],
  ['ev:rogue', 'rogue planet'],
  ['ev:collision', 'colliding galaxies'],
  ['ev:goldilocks', 'goldilocks planet'],
  ['ev:blackhole', 'black hole'],
  ['age', 'old age (6 yrs left)'],
];

// onAction(action): runs a dev action (main.js handleDev), for the teleport buttons.
export function createDebug(parent = document.body, onAction = () => {}) {
  const el = document.createElement('pre');
  el.id = 'debug';
  const tp = document.createElement('div');
  tp.id = 'teleports';
  tp.setAttribute('aria-label', 'Teleport');
  for (const [key, action, label] of TELEPORTS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<kbd>${key}</kbd> ${label}`;
    b.addEventListener('click', () => {
      onAction(action);
      b.blur(); // so space and the arrows go back to flying
    });
    tp.appendChild(b);
  }
  const evb = document.createElement('div'); // buttons to start each event, under the teleports
  evb.id = 'event-buttons';
  evb.setAttribute('aria-label', 'Show an event');
  for (const [action, label] of EVENT_BUTTONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', () => {
      onAction(action);
      b.blur();
    });
    evb.appendChild(b);
  }
  const ev = document.createElement('pre'); // event trigger info, above the teleports
  ev.id = 'debug-events';
  const bottom = document.createElement('div');
  bottom.id = 'debug-bottom';
  bottom.append(ev, tp, evb);
  parent.append(el, bottom);
  let visible = true;
  let fps = 60;
  return {
    setVisible(v) {
      visible = v;
      bottom.style.display = v ? '' : 'none';
    },
    update(state, stats, dt) {
      fps = fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
      if (!visible) return;
      const s = state.ship;
      const r = state.region;
      const lock = state.target
        ? `locked ${state.target.label}`
        : state.candidate
          ? `${state.candidate.label}${state.autoLock?.id === state.candidate.id ? ` ${Math.round((100 * state.autoLock.t) / sim_TARGET().autoDwell)}%` : ''}`
          : '-';
      el.textContent = [
        `${r.name ?? '-'} (${r.detail ?? ''})`,
        `speed ${formatSpeed(s.speed)}  thr ${(s.throttle * 100).toFixed(0)}%  fps ${fps.toFixed(0)}`,
        `lock  ${lock}`,
        `drawn ${stats.galaxies} gal ${stats.clouds} close ${stats.stars} stars`,
        `L lock  N new start  F full  D text`,
      ].join('\n');

      // events (bottom left)
      const st = directorStatus(state.director, state);
      const a = st.active;
      ev.textContent = [
        'events',
        a
          ? `${a.kind} ${a.t.toFixed(0)}${isFinite(a.duration) ? '/' + a.duration.toFixed(0) : ''} s  ${a.hint ? a.hint : a.owed ? (a.caught ? 'witnessed: escape its pull' : 'witnessed: get caught, then escape') : a.witnessed ? 'witnessed' : a.witnessable ? 'watchable' : 'not watchable'}`
          : `next ${st.next}: ${st.waiting}`,
        a && a.find
          ? `${a.find.turn}  ${a.find.locked ? '[locked on it: hold thrust]' : '(then L to lock on)'}`
          : a ? `off ${a.off.toFixed(1)}° (need ≤${st.witnessRadius.toFixed(0)}°)  watched ${a.witness.toFixed(1)}/${st.witnessTime} s` : `had here: ${st.galaxyEvents}`,
        a && a.horizons != null
          ? `${a.horizons.toFixed(1)} horizons away  pull ${a.pull.toFixed(1)} ly/s${state.swallow ? '  [swallowed]' : ''}`
          : `stars ahead ${st.starsAhead} (supernova/pulsar need ${st.minStars}+, rogue ${st.rogueStars}+)`,
        st.side
          ? `rogue planet: ${st.side.hint}${st.side.find ? `  ${st.side.find.turn}${st.side.find.locked ? '  [locked on it]' : ''}` : ''}`
          : `rogue planet: ${st.rogueFound ? 'found here' : 'none in view'}`,
        `black hole: ${st.blackHole}`,
        `goldilocks planet: ${st.goldilocks}`,
        `age: ${(state.months / 12).toFixed(1)} of ${(state.lifespan / 12).toFixed(1)} yrs  health ${Math.round(state.health * 100)}%`,
        `memories ${st.memories}  remnants ${st.remnants}  clusters explored ${st.explored} (collision needs ${st.clustersFirst}, then a new one)${state.memory ? '  [showing memory]' : ''}`,
      ].join('\n');
    },
  };
}
