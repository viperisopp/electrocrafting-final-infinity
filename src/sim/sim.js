// Simulation core. Owns all state; never imports Three.js, input or UI code.

import { OBSERVABLE_RADIUS_LY, fromLy, offset, toLy, delta, clone, translate } from './coords.js';
import { mulberry32 } from './rng.js';
import { Universe, SPEED } from './universe.js';
import { DISK_TYPES, ARMED, makeGalaxy } from './galaxy.js';
import { createShip, updateShip, forward } from './ship.js';
import { createSession, updateSession } from './session.js';
import { createDirector, updateDirector, eventOffset, devSpawn, systemEntered } from './director.js';
import { hasQuasar } from './events/quasar.js';
import { ROGUE } from './events/rogue.js';
import { createMemories } from './memories.js';
import { createTutorial, updateTutorial, dismissHint, hintTurned, hintHeld } from './tutorial.js';
import { openMenu, updateMenu, doubleTap, MENU } from './memoryMenu.js';
import { startDialogue, updateDialogue } from './dialogue.js';
import { pullSpeed, SWALLOW, BLACK_HOLE } from './events/blackhole.js';
import { qLookDir, qMul, qAxisAngle, qNormalize, cross, normalize3 } from './vec.js';
import { findTarget, track, arrivalCap, scaleAt, lockFits, TARGET } from './target.js';
import { getSystem, bodyOffsets, secondsToDays, makeGoldilocks } from './system.js';
import { CHUNK, BRIGHT_CHUNK, starChunk, brightChunk, starRecord, toGalaxyLocal } from './galaxy.js';

// Uniform in volume: the cube root keeps starts from clustering near Earth.
export function randomStartPos(rng) {
  const R = OBSERVABLE_RADIUS_LY;
  const r = R * Math.cbrt(rng());
  const theta = 2 * Math.PI * rng();
  const phi = Math.acos(2 * rng() - 1);
  return fromLy(r * Math.sin(phi) * Math.cos(theta), r * Math.sin(phi) * Math.sin(theta), r * Math.cos(phi));
}

// Earth is at the universe origin. For console logging only; never shown on screen.
export function distanceFromEarthLy(pos) {
  const p = toLy(pos);
  return Math.hypot(p.x, p.y, p.z);
}

// With the first screen on (an installation), this long with no input at all (no button, no knob) and
// the visitor has walked away: back to the static for the next one (sim.toIntro).
export const IDLE = { reset: 120 }; // s

const SYSTEM_RAMP = 2; // how much faster the throttle builds inside a planetary system

// Time on Earth (the month readout): it runs on faster the faster you go. Months per second: EARTH_TIME.still
// when you're stopped, rising with the throttle (how hard you're pushing, the same at every scale) to
// EARTH_TIME.top at full speed, evenly on a log scale.
export const EARTH_TIME = { still: 1 / 3, top: 6 };
export function monthRate(throttle) {
  const t = Math.min(1, Math.max(0, throttle || 0));
  return EARTH_TIME.still * Math.pow(EARTH_TIME.top / EARTH_TIME.still, t);
}

// A life: each run you get LIFE.years (a random span in there, fixed per run, not shown) of Earth's
// calendar. Health stays near 100% for most of it, then falls away faster and faster toward the end
// (an inverse exponential: 1 - e^((age - lifespan) / LIFE.fade), scaled to read 100% at birth and 0 at
// the end). At 0 the run is over: the view fades out slowly and a new life starts (sim.js die()).
export const LIFE = {
  years: [80, 100],
  fade: 8, // years: how sharp the decline is. Health is ~92% 20 years before the end, ~71% at 10, ~46% at 5
  end: { fade: 4, dark: 8, wake: 3 }, // s: fading out, held dark (the last words), fading into the new life
};
export function lifespanMonths(seed) {
  const [lo, hi] = LIFE.years;
  return 12 * (lo + (hi - lo) * mulberry32((seed ^ 0x11fe) >>> 0)());
}
export function healthAt(months, lifespan) {
  const tau = 12 * LIFE.fade;
  const h = (1 - Math.exp((months - lifespan) / tau)) / (1 - Math.exp(-lifespan / tau));
  return Math.min(1, Math.max(0, h));
}

export function createSim({ worldSeed, startSeed, memories = [], intro = false, hints = false, dialogue = null }) {
  const universe = new Universe(worldSeed);
  const startRng = mulberry32(startSeed);
  const state = {
    worldSeed,
    elapsed: 0,
    months: 0, // months gone by on Earth this run (monthRate)
    monthRate: EARTH_TIME.still,
    lifespan: lifespanMonths(startSeed + 1), // months this life lasts (LIFE)
    health: 1, // 1 at birth, 0 at the end of this life (healthAt)
    ship: createShip(randomStartPos(startRng)),
    region: null,
    session: createSession(),
    candidate: null, // what's nearest the crosshair: lockable (see target.js)
    target: null, // what we're locked on
    system: null, // the planetary system we're in (system.js), if any
    bodies: [], // its planets and moons this frame: { b, pos, d }
    drag: null, // { id, off }: the body whose motion the ship is carried along with
    local: null, // ship offset from the system's star (ly), precise; only while in a system
    time: 0, // simulated seconds (orbits and spins; see system.js TIME_SCALE)
    scale: { level: 'supercluster' }, // which level of the hierarchy we're at (what can be targeted)
    autoLock: { id: null, t: 0, skip: null }, // what the crosshair has been resting on, and for how long
    arrived: null, // the last thing we dropped out at, ignored as a target until we leave it
    arrivedAt: -1e9,
    director: createDirector(startSeed),
    memories: createMemories(memories), // the list, and which have been found
    memory: null, // the memory being shown (the ship waits until a button press closes it)
    tutorial: hints ? createTutorial() : null, // which hints this visitor has had (kept across lives)
    hint: null, // { id, text, at }: the hint showing (tutorial.js); the button dismisses it
    menu: null, // the memories menu, when open (memoryMenu.js): opened by a double tap once a memory is back
    idle: 0, // s with no input (for the idle reset, IDLE)
    taps: { held: false, downAt: -1e9, lastTap: -1e9 }, // the button's taps, to see double taps
    clock: 0, // real seconds since the page opened (for timing taps; never stops)
    buttonHeld: false, // last frame's button, to see presses
    buttonLatch: false, // ignore the button until it's released (so closing a memory can't also thrust)
    run: 1, // which run this is (a black hole ends one, swallowed(), and so does old age, die())
    passing: false, // flying past a star too fast to be braked by it (see update)
    wasNearStar: false,
    intro: intro ? 'waiting' : null, // 'waiting': the first screen; time stands still until the button's
    // first press (ui/intro.js draws it), then null and the life begins
    swallow: null, // { phase: 'in' | 'out', t, cause: 'blackhole' | 'age', fade, dark, wake }: the run ending
    // (pulled into a black hole, or old age), then waking in the new run
  };
  state.region = universe.regionAt(state.ship.pos);

  let jumpOrigin = null;

  // ---- planetary systems ----
  // Universe positions resolve only ~1000 km (a 1 Mly cell plus a float64 offset), far too coarse near a
  // planet. So inside a system the ship also keeps `local`: its offset from the star in light years, at full
  // precision, and everything at planet scale (distances, riding along, collisions, aiming, rendering)
  // works in those star-centred coordinates. ship.pos is kept in sync for everything farther away.
  function updateSystem() {
    const star = state.region.star;
    const sys = star ? getSystem(star) : null;
    if (sys && (!state.system || state.system.id !== sys.id)) {
      const dv = delta(star.pos, state.ship.pos);
      state.local = [dv.x, dv.y, dv.z];
      state.drag = null;
    }
    const dStar = sys ? Math.hypot(...state.local) : Infinity;
    if (!sys || dStar > 1.5 * sys.range) {
      state.system = null;
      state.bodies = [];
      state.drag = null;
      state.local = null;
      return;
    }
    state.system = sys;
    systemEntered(state.director, sys); // (the goldilocks planet: this system might have one)
    const offs = bodyOffsets(sys, secondsToDays(state.time));
    // Ride along with the body we were parked by last frame.
    if (state.drag) {
      const i = sys.bodies.findIndex((b) => b.id === state.drag.id);
      if (i >= 0) for (let k = 0; k < 3; k++) state.local[k] += offs[i][k] - state.drag.off[k];
    }
    syncShipPos();
    state.bodies = sys.bodies.map((b, i) => bodyEntry(b, offs[i]));
    // Next frame's ride: while flying to a locked planet or moon, fly in its frame (match its orbit
    // first, then close in), so a fast inner planet can't run away from you. Otherwise (including while
    // parked, when something else in view may have auto-locked) ride with the body we're deepest inside
    // the neighbourhood of (within 100 radii).
    const flying = state.ship.throttle > 0;
    let best = flying && state.target && state.target.body ? state.bodies.find((e) => e.b.id === state.target.id) : null;
    if (!best) for (const e of state.bodies) if (e.d < 100 * e.b.R && (!best || e.d / e.b.R < best.d / best.b.R)) best = e;
    state.drag = best ? { id: best.b.id, off: best.off } : null;
    state.region.system = sys;
    state.region.bodies = state.bodies;
    state.region.starDistAbs = Math.hypot(...state.local);
    state.region.inSystem = state.region.starDistAbs < sys.range;
    state.region.starRel = state.local.map((x) => -x); // star relative to the ship, precise
    const beside = state.bodies.find((e) => e.d < 20 * e.b.R);
    state.region.nearBody = beside ? beside.b.label : null;
  }

  function bodyEntry(b, off) {
    const rel = [off[0] - state.local[0], off[1] - state.local[1], off[2] - state.local[2]];
    const s = state.system.star.pos;
    return { b, off, rel, d: Math.hypot(...rel), pos: offset(s, off[0], off[1], off[2]) };
  }

  function syncShipPos() {
    const s = state.system.star.pos;
    state.ship.pos = offset(s, state.local[0], state.local[1], state.local[2]);
  }

  function bodyPos(id) {
    const e = state.bodies.find((x) => x.b.id === id);
    return e ? e.pos : null;
  }

  // Only what's ahead counts: the planet you're leaving doesn't hold you back (keepOutOfBodies still
  // stops you flying into anything).
  function nearestSurface() {
    const f = forward(state.ship);
    const L = state.local;
    let m = -(L[0] * f[0] + L[1] * f[1] + L[2] * f[2]) > 0 ? Math.hypot(...L) - state.system.starR : Infinity;
    for (const e of state.bodies) if (e.rel[0] * f[0] + e.rel[1] * f[1] + e.rel[2] * f[2] > 0) m = Math.min(m, e.d - e.b.R);
    return Math.max(m, 0);
  }

  // Precise distance / angle for a planet or moon target (null once it drifts out of the lock cone).
  function trackBody(t) {
    const e = state.bodies.find((x) => x.b.id === t.id);
    if (!e) return null;
    const f = forward(state.ship);
    const cos = (e.rel[0] * f[0] + e.rel[1] * f[1] + e.rel[2] * f[2]) / e.d;
    const theta = Math.acos(Math.min(1, Math.max(-1, cos)));
    if (theta > Math.atan(e.b.R / e.d) + TARGET.keep) return null; // from its disc's edge, like the lock zone
    return { ...t, pos: e.pos, rel: e.rel, d: e.d, theta };
  }

  // Move within the system by this frame's flight (after updateShip): the exact step, in local coordinates.
  function stepLocal() {
    if (!state.system) return;
    const f = forward(state.ship);
    const step = state.ship.speed * state.lastDt;
    for (let k = 0; k < 3; k++) state.local[k] += f[k] * step;
    refreshLocal();
  }

  function refreshLocal() {
    syncShipPos();
    for (const e of state.bodies) {
      e.rel = [e.off[0] - state.local[0], e.off[1] - state.local[1], e.off[2] - state.local[2]];
      e.d = Math.hypot(...e.rel);
    }
  }

  // Never end up inside a planet, moon or the star: push back out to just above the surface.
  function keepOutOfBodies() {
    if (!state.system) return;
    const solids = [{ off: [0, 0, 0], R: state.system.starR }, ...state.bodies.map((e) => ({ off: e.off, R: e.b.R }))];
    let moved = false;
    for (const o of solids) {
      const v = [state.local[0] - o.off[0], state.local[1] - o.off[1], state.local[2] - o.off[2]];
      const d = Math.hypot(...v);
      const min = 1.05 * o.R;
      if (d < min && d > 0) {
        for (let k = 0; k < 3; k++) state.local[k] = o.off[k] + (v[k] / d) * min;
        moved = true;
      }
    }
    if (moved) refreshLocal();
  }


  // Lock the candidate under the crosshair, or release the current lock.
  // (Development: L.) Releasing a lock by hand also stops auto-lock taking it straight back.
  function toggleLock() {
    if (state.target) {
      state.autoLock.skip = state.target.id;
      state.target = null;
    } else if (state.candidate) state.target = { ...state.candidate };
  }

  // Auto-lock: the candidate locks once the crosshair has rested within TARGET.autoRadius of its disc
  // for TARGET.autoDwell seconds without the player steering at all (any turn of the knob restarts the
  // count). Not while cruising (throttle above autoMaxThrottle with nothing locked): aim, it locks, then
  // thrust takes you there; hold thrust without a lock and you fly free.
  // Once locked, the ship turns to face the lock by itself; any turn of the knob cancels the lock
  // (see update), so changing target is just: turn to it and rest.
  const offOf = (t) => (t ? Math.max(0, t.theta - Math.atan((t.R || 0) / t.d)) : Infinity);
  function autoLock(dt, steering) {
    const a = state.autoLock;
    const c = state.candidate;
    if (a.skip && (!c || c.id !== a.skip)) a.skip = null;
    const off = offOf(c);
    const free = !steering && !state.target && state.ship.throttle <= TARGET.autoMaxThrottle;
    const ok = TARGET.auto && free && c && c.id !== a.skip && off <= TARGET.autoRadius;
    if (!ok) {
      a.id = null;
      a.t = 0;
      return;
    }
    if (a.id !== c.id) {
      a.id = c.id;
      a.t = 0;
    }
    a.t += dt;
    if (a.t >= TARGET.autoDwell) {
      state.target = { ...c };
      a.id = null;
      a.t = 0;
    }
  }

  function place(pos, lookAt) {
    state.ship = createShip(pos, lookAt ? qLookDir(lookAt) : state.ship.q);
    state.region = universe.regionAt(state.ship.pos);
    state.target = null;
    state.candidate = null;
    state.arrived = null;
    state.system = null;
    state.local = null;
    state.drag = null;
    state.director.active = null;
    state.director.side = null;
    state.passing = false;
    state.wasNearStar = false;
  }

  // A black hole's pull, and its horizon. The pull is a drift toward it (events/blackhole.js); crossing
  // the horizon, at any point along this frame's step (so flying straight through counts), ends the run.
  function blackHole(prev, controls) {
    const e = state.director.active;
    if (!e || !e.pulls) return; // (the black hole, or a quasar)
    const a = delta(e.pos, prev), b = delta(e.pos, state.ship.pos);
    const sx = b.x - a.x, sy = b.y - a.y, sz = b.z - a.z;
    const s2 = sx * sx + sy * sy + sz * sz;
    const k = s2 > 0 ? Math.max(0, Math.min(1, -(a.x * sx + a.y * sy + a.z * sz) / s2)) : 0;
    if (Math.hypot(a.x + k * sx, a.y + k * sy, a.z + k * sz) < e.shadow) return swallowed();
    const d = Math.hypot(b.x, b.y, b.z);
    let step = Math.min(pullSpeed(e, d) * state.lastDt, d);
    // Thrusting away from it holds you against the pull (fully when pointed straight away), so you can
    // always get out under your own power; drifting, or turning around, it has you.
    if (controls.button) {
      const f = forward(state.ship);
      step *= 1 - Math.max(0, (f[0] * b.x + f[1] * b.y + f[2] * b.z) / d);
    }
    if (!(step > 0)) return;
    const m = -step / d;
    if (state.system) {
      state.local[0] += b.x * m;
      state.local[1] += b.y * m;
      state.local[2] += b.z * m;
      refreshLocal();
    } else translate(state.ship.pos, b.x * m, b.y * m, b.z * m);
  }

  function underPull() {
    const e = state.director.active;
    return !!e && !!e.pulls && eventOffset(state.ship, e).d < BLACK_HOLE.reach * e.shadow;
  }

  function swallowed() {
    endRun('blackhole', SWALLOW);
  }

  // Old age: health has reached 0.
  function die() {
    endRun('age', LIFE.end);
  }

  function endRun(cause, timing) {
    state.swallow = { phase: 'in', t: 0, cause, ...timing };
    state.memory = null;
    state.hint = null; // (not counted as seen: it comes back in the next life)
    state.menu = null;
    state.ship.throttle = 0;
    state.ship.speed = 0;
    state.target = null;
    state.candidate = null;
  }

  // Earth's calendar runs on (faster the faster you go), and you age with it. True if that was the end.
  function age(throttle, dt) {
    state.monthRate = monthRate(throttle);
    state.months += state.monthRate * dt;
    state.health = healthAt(state.months, state.lifespan);
    if (state.health > 0 || state.swallow) return false;
    die();
    return true;
  }

  // A new run: somewhere new, Earth's calendar back to the start, memories and events forgotten.
  function newRun() {
    state.run++;
    state.elapsed = 0;
    state.months = 0;
    state.lifespan = lifespanMonths(startSeed + state.run);
    state.health = 1;
    state.time = 0;
    state.memories.unlocked.clear();
    state.memory = null;
    state.menu = null;
    state.director = createDirector(startSeed + state.run);
    state.session = createSession();
    state.autoLock = { id: null, t: 0, skip: null };
    state.buttonLatch = true; // a thrust held from the old run doesn't carry into the new one
    place(randomStartPos(startRng));
  }

  // Back to the first screen, as for a new visitor: a new life somewhere new, the tutorial from the top.
  function toIntro() {
    newRun();
    state.swallow = null;
    state.idle = 0;
    state.intro = 'waiting';
    state.dialogue = null;
    if (state.tutorial) state.tutorial = createTutorial();
    state.hint = null;
  }

  return {
    state,
    SPEED, // live-tunable speed caps (console: sim.SPEED)
    TARGET, // live-tunable target lock / arrival settings (console: sim.TARGET)
    universe,

    update(dt, controls) {
      // A memory is showing: everything waits; a press of the button (after a moment, so a press already
      // under way doesn't count) closes it, and the button then does nothing until it's let go.
      const pressed = controls.button && !state.buttonHeld;
      state.buttonHeld = !!controls.button;
      state.clock += dt;
      const dbl = doubleTap(state.taps, !!controls.button, state.clock);
      // Nobody at the controls for a long while: back to the first screen for whoever comes next.
      if (intro) {
        if (controls.button || controls.pitch || controls.yaw) state.idle = 0;
        else if (state.intro !== 'waiting' && (state.idle += dt) >= IDLE.reset) {
          toIntro();
          return;
        }
      }
      // The first screen: nothing moves and no time passes until the button is pressed. That press only
      // wakes you (the button does nothing more until it's let go, so it can't also thrust).
      if (state.intro === 'waiting') {
        if (pressed) {
          state.buttonLatch = true; // (the latch below holds the button off until it's let go)
          if (dialogue) {
            state.intro = 'talking';
            state.dialogue = startDialogue(dialogue);
            state.dialogue.startedAt = state.clock;
            return;
          }
          state.intro = null;
        } else {
          dt = 0;
          controls = { ...controls, pitch: 0, yaw: 0, button: false };
        }
      }
      // The intro conversation (sim/dialogue.js): the knobs pick what to say back, a press says it.
      // Nothing moves and no time passes until he's done; then the life begins. A double tap skips the
      // rest of it (not counting the press that woke the screen, and a quick tap after it).
      if (state.intro === 'talking') {
        if (dbl && state.clock - state.dialogue.startedAt > MENU.tap + MENU.gap) {
          state.intro = null;
          state.dialogue = null;
          return;
        }
        if (updateDialogue(state.dialogue, controls, pressed, state.clock)) {
          state.intro = null;
          state.dialogue = null;
          if (state.tutorial) state.tutorial.seen.add('press'); // (answering him taught the diamond)
        }
        return;
      }
      // Pulled into a black hole: everything stops while the view goes dark, then the new run starts.
      if (state.swallow) {
        state.swallow.t += dt;
        if (state.swallow.phase === 'in') {
          if (state.swallow.t >= state.swallow.dark) {
            newRun();
            state.swallow = { ...state.swallow, phase: 'out', t: 0 };
          }
          return;
        }
        if (state.swallow.t >= state.swallow.wake) state.swallow = null;
      }
      if (state.memory) {
        state.elapsed += dt; // time on Earth runs on (you're stopped while you remember)
        if (age(0, dt)) return;
        if (pressed && state.elapsed - state.memory.openedAt > 1) {
          state.memory = null; // (opened from the menu: back to the menu, still open underneath)
          state.buttonLatch = true;
        }
        return;
      }
      // The memories menu: the ship waits; the knobs move through it, a press opens or closes.
      if (state.menu) {
        state.elapsed += dt;
        if (age(0, dt)) return;
        const m = updateMenu(state, controls, pressed);
        if (m) state.memory = { ...m, openedAt: state.elapsed, fromMenu: true };
        return;
      }
      // A tap never flies: the button only counts as held for flying once it's been down longer than a
      // tap (MENU.tap), so the taps of a double tap (or a press to dismiss) don't nudge the ship.
      if (controls.button && state.clock - state.taps.downAt < MENU.tap) controls = { ...controls, button: false };
      // A hint is up: the button dismisses it (and then does nothing until it's let go); the knobs still turn.
      // A "hold the button" hint: the button flies as usual, and holding it is the answer.
      if (state.hint && hintHeld(state)) {
        if (controls.button) dismissHint(state.tutorial, state);
      } else if (state.hint) {
        if (pressed && dismissHint(state.tutorial, state)) state.buttonLatch = true;
        else if (controls.pitch || controls.yaw) hintTurned(state.tutorial, state);
        controls = { ...controls, button: false };
      }
      // A double tap opens the memories menu, once there's a memory to look back on.
      if (dbl && state.memories.unlocked.size && !state.hint) {
        openMenu(state);
        state.buttonLatch = true;
        return;
      }
      if (state.buttonLatch) {
        if (controls.button) controls = { ...controls, button: false };
        else if (!state.buttonHeld) state.buttonLatch = false;
      }
      state.elapsed += dt;
      state.time += dt;
      if (age(state.ship.throttle, dt)) return;
      state.region = universe.regionAt(state.ship.pos);
      updateSystem();
      let cap = state.region.cap;
      let floor = state.region.floor;
      // Coming up on a star fast? Then you're passing through: no braking for it or its planets (only
      // not flying into one, keepOutOfBodies). That's decided as you reach it; slow below SPEED.passStar
      // while there and its braking takes hold again, so you can still stop.
      const nearStar = state.region.starDist < SPEED.starReach;
      if (!nearStar) state.passing = false;
      else if (!state.wasNearStar) state.passing = state.ship.speed > SPEED.passStar;
      else if (state.passing && state.ship.speed < SPEED.passStar) state.passing = false;
      state.wasNearStar = nearStar;
      if (state.passing) {
        cap = state.region.capWide;
        floor = state.region.floorWide;
      }
      // Near planets: speed scales with the distance to the nearest surface, so you can't plough into one.
      if (state.system && !state.passing) {
        const near = nearestSurface();
        cap = Math.min(cap, 2.0 * near + 1e-14);
        floor = Math.min(floor, cap / 8);
      }

      // Forget the last arrival once we've left it behind.
      if (state.arrived && dist(state.ship.pos, state.arrived.pos) > 3 * state.arrived.standoff) state.arrived = null;
      state.scale = scaleAt(universe, state.ship, state.region);
      // The region readout is the same answer as the targeting level, so they can't disagree.
      state.region.level = state.scale.level;
      state.region.name = state.scale.name;
      state.region.detail = state.scale.detail;
      // The lock-on debug overlay asks for everything that was considered (state.lockDebug, set by main.js).
      state.lockReport = state.lockDebug ? [] : null;
      state.candidate = findTarget(universe, state.ship, state.region, state.candidate, state.arrived, state.scale, state.lockReport);
      // An event going on near the crosshair is what you'd want to look at: it takes the ring.
      // (A pulsar you're tracking down isn't watched from afar, but aim close to its star and the lock
      // goes to it rather than to some nearer star in the same line of sight. The same for the rogue
      // planet, which can be about alongside another event: whichever is nearer the crosshair.)
      const events = [state.director.active, state.director.side].filter(Boolean);
      let evBest = null;
      for (const ev of events) {
        const cone = ev.witnessable() ? TARGET.cone : ev.lockCone?.() || 0;
        if (!cone) continue;
        const { theta, d } = eventOffset(state.ship, ev);
        if (theta <= cone && (!evBest || theta < evBest.theta)) evBest = { id: ev.id, kind: 'event', label: ev.label, pos: ev.pos, R: 0, d, theta, standoff: ev.standoff };
      }
      if (evBest) state.candidate = evBest;
      // A lock on an event that's over is dropped.
      if (state.target && state.target.kind === 'event' && !events.some((ev) => ev.id === state.target.id)) state.target = null;
      // In a black hole's pull nothing else can be locked (auto or by hand), so a lock can't grab a star
      // and park you while you're trying to get out. Only the black hole itself still can.
      if (underPull()) {
        if (state.candidate && state.candidate.kind !== 'event') state.candidate = null;
        if (state.target && state.target.kind !== 'event') state.target = null;
      }

      // Any knob movement cancels the lock (and restarts the auto-lock count): the lock only lasts while
      // you leave the steering alone.
      const steering = !!(controls.yaw || controls.pitch);
      if (steering && state.target) state.target = null;
      autoLock(dt, steering);
      // Planets and moons move: refresh their positions before tracking them.
      for (const k of ['target', 'candidate']) if (state[k] && state[k].body) state[k].pos = bodyPos(state[k].id) || state[k].pos;
      // drops the lock if you turn away (planets and moons are tracked in precise star-centred coordinates)
      if (state.target) state.target = state.target.body ? trackBody(state.target) : track(state.ship, state.target);
      // Moving up or down a level re-decides the lock: a lock that isn't what this level targets is
      // dropped (the ring falls back to this level's candidate), unless it's the place you've just
      // come into on the way to its arrival point.
      if (state.target && !lockFits(state.target, state.scale)) state.target = null;
      const t = state.target;
      if (t) {
        // Locked on a star: its own arrival cap replaces the general near-a-star braking.
        if (t.kind === 'star') {
          cap = state.region.capWide;
          floor = state.region.floorWide;
        }
        // Supercruise: never faster than arriveK x the distance still to go.
        const tc = arrivalCap(t, universe, state.ship);
        if (tc < cap) {
          cap = Math.max(tc, 1e-12);
          floor = Math.min(floor, cap);
        }
        // Face the lock: turn onto it by itself, no thrust needed (steering would have cancelled it).
        aimAssist(state.ship, t, dt);
      }
      // Leaving the rogue planet once you've found it: speed grows with the distance from it, so it falls
      // away behind you over several seconds (ROGUE.linger) instead of vanishing in a blink.
      const rogue = state.director.side;
      if (rogue && rogue.reached) {
        const rd = eventOffset(state.ship, rogue).d;
        if (rd < ROGUE.lingerRange * rogue.R) {
          cap = Math.min(cap, Math.max(ROGUE.linger * rd, 1e-14));
          floor = Math.min(floor, cap / 8);
        }
      }
      state.lastDt = dt;
      // Among the planets the throttle builds faster, so a hop takes ~10-25 s rather than half a minute.
      const prev = clone(state.ship.pos);
      updateShip(state.ship, dt, controls, cap, floor, state.system ? SYSTEM_RAMP : 1);
      stepLocal();
      keepOutOfBodies();
      blackHole(prev, controls);
      if (state.swallow) return;

      // Drop out on arrival: stop, and remember it so the lock moves on.
      // (A supercluster has no sharp surface: you've arrived as soon as you're inside it.)
      const entered = t && t.kind === 'supercluster' && scaleAt(universe, state.ship, universe.regionAt(state.ship.pos)).level !== 'supercluster';
      if (t && (entered || (t.kind !== 'supercluster' && t.d - t.standoff < 0.1 * t.standoff))) {
        state.ship.throttle = 0;
        state.ship.speed = 0;
        state.arrived = { id: t.id, pos: t.pos, standoff: t.standoff, label: t.label, kind: t.kind };
        state.arrivedAt = state.elapsed;
        state.target = null;
      }
      updateDirector(state.director, dt, state);
      // Galaxies born in mergers (colliding galaxies) join the universe, for good.
      for (const b of state.director.births.splice(0)) {
        universe.addGalaxy(makeGalaxy(b.id, b.seed, b.pos, 1, 0.5, { type: 'peculiar', R: b.R, name: 'baby galaxy' }));
      }
      updateSession(state.session, dt, controls, state);
      if (state.tutorial) updateTutorial(state.tutorial, state, dt);
    },

    toggleLock,

    newRun,

    // Back to the first screen (for the idle reset): a new life, waiting for a press.
    toIntro,

    newRandomStart() {
      state.elapsed = 0;
      state.months = 0;
      state.health = 1;
      place(randomStartPos(startRng));
    },

    // ---- dev helpers (keyboard only) ----

    // Skip ahead to this many years before the end of this life (the debug menu's "old age").
    devAge(yearsLeft = 6) {
      state.months = Math.max(state.months, state.lifespan - 12 * yearsLeft);
    },

    // Fly to a viewpoint 3 radii from the biggest galaxy of the nearest group.
    // pick = N skips to the best galaxy of the Nth-nearest group instead (for comparing galaxies of one
    // type); picks are counted from where the first jump happened, so stepping through them is stable.
    devJumpToGalaxy(inside = false, radii = 3, type = null, pick = 0) {
      if (!jumpOrigin || pick === 0) jumpOrigin = clone(state.ship.pos);
      const g = biggestGalaxyNear(universe, jumpOrigin, type, pick);
      if (!g) return null;
      if (inside) {
        // In the disk at ~55% of the radius (or `inside` x R when it's a number), looking toward the core.
        const r = (typeof inside === 'number' ? inside : DISK_TYPES.has(g.type) ? 0.55 : 0.3) * g.R;
        const p = offset(g.pos, g.u[0] * r, g.u[1] * r, g.u[2] * r);
        place(p, [-g.u[0], -g.u[1], -g.u[2]]);
      } else {
        // Inclined view so spirals show their face.
        const dir = [0.6 * g.n[0] + 0.8 * g.u[0], 0.6 * g.n[1] + 0.8 * g.u[1], 0.6 * g.n[2] + 0.8 * g.u[2]];
        const r = radii * g.R;
        const p = offset(g.pos, dir[0] * r, dir[1] * r, dir[2] * r);
        place(p, [-dir[0], -dir[1], -dir[2]]);
      }
      return g;
    },

    // Park outside the nearest dense (kind = 'dense') or spread-out ('spread') supercluster, looking at it.
    devJumpToSupercluster(kind = 'dense', back = 1.0e8) {
      const here = toLy(state.ship.pos);
      const step = 3e7;
      let best = null;
      for (let i = -30; i <= 30; i++)
        for (let j = -30; j <= 30; j++)
          for (let k = -30; k <= 30; k++) {
            const X = here.x + i * step, Y = here.y + j * step, Z = here.z + k * step;
            if (universe.web(X, Y, Z) < 0.9) continue;
            const c = universe.compactness(X, Y, Z);
            if (kind === 'dense' ? c < 0.8 : c > 0.2) continue;
            const d2 = i * i + j * j + k * k;
            if (!best || d2 < best.d2) best = { X, Y, Z, d2, c };
          }
      if (!best) return null;
      // Approach from a fixed oblique direction.
      const dir = [0.48, 0.6, 0.64];
      place(fromLy(best.X + dir[0] * back, best.Y + dir[1] * back, best.Z + dir[2] * back), [-dir[0], -dir[1], -dir[2]]);
      return { compact: best.c, at: [best.X, best.Y, best.Z] };
    },

    // Park 4 radii from a planet (of type ptype, if given) of a star near the biggest nearby spiral,
    // on its day side, looking at it.
    // A star near you (in a galaxy) whose system has a body matching want(body), or any star if no want.
    devFindSystem(g, want = null) {
      const [a, b, c] = toGalaxyLocal(g, delta(g.pos, state.ship.pos));
      let found = null;
      for (const [size, get, tag] of [[CHUNK, starChunk, 'n'], [BRIGHT_CHUNK, brightChunk, 'b']]) {
        const i0 = Math.floor(a / size), j0 = Math.floor(b / size), k0 = Math.floor(c / size);
        for (let i = i0 - 2; i <= i0 + 2 && !found; i++)
          for (let j = j0 - 2; j <= j0 + 2 && !found; j++)
            for (let k = k0 - 1; k <= k0 + 1 && !found; k++) {
              const ch = get(g, i, j, k);
              for (let s = 0; s < ch.count && !found; s++) {
                const rec = starRecord(g, { tag, i, j, k, s, ch });
                const sys = getSystem(rec);
                const bi = want ? sys.bodies.findIndex(want) : -1;
                if (!want || bi >= 0) found = { rec, sys, bi };
              }
            }
      }
      return found;
    },
    // Park in a star's system, a little way out from the star, looking at it.
    devJumpToStar() {
      const g = this.devJumpToGalaxy(true, 3, 'spiral');
      if (!g) return null;
      const found = this.devFindSystem(g);
      if (!found) return null;
      const { rec, sys } = found;
      const dir = normalize3([0.5, 0.35, 0.8]);
      const r = Math.max(40 * sys.starR, 0.25 * sys.range);
      const local = dir.map((x) => x * r);
      place(offset(rec.pos, ...local), [-dir[0], -dir[1], -dir[2]]);
      state.system = null;
      this.update(0, { pitch: 0, yaw: 0, button: false, dev: [] });
      state.local = local;
      return rec;
    },
    devJumpToPlanet(ptype = null, radii = 4) {
      const g = this.devJumpToGalaxy(true, 3, 'spiral');
      if (!g) return null;
      const [a, b, c] = toGalaxyLocal(g, delta(g.pos, state.ship.pos));
      let found = null;
      for (const [size, get, tag] of [[CHUNK, starChunk, 'n'], [BRIGHT_CHUNK, brightChunk, 'b']]) {
        const i0 = Math.floor(a / size), j0 = Math.floor(b / size), k0 = Math.floor(c / size);
        for (let i = i0 - 2; i <= i0 + 2 && !found; i++)
          for (let j = j0 - 2; j <= j0 + 2 && !found; j++)
            for (let k = k0 - 1; k <= k0 + 1 && !found; k++) {
              const ch = get(g, i, j, k);
              for (let s = 0; s < ch.count && !found; s++) {
                const rec = starRecord(g, { tag, i, j, k, s, ch });
                const sys = getSystem(rec);
                const bi = sys.bodies.findIndex((x) => x.kind === 'planet' && (!ptype || x.type === ptype || (ptype === 'ringed' && x.rings)));
                if (bi >= 0) found = { rec, sys, bi };
              }
            }
      }
      if (!found) return null;
      const { rec, sys, bi } = found;
      const body = sys.bodies[bi];
      const off = bodyOffsets(sys, secondsToDays(state.time))[bi];
      // Stand on the lit side, ~35 degrees off the star direction, so we see a crescent of night too.
      const toStar = normalize3([-off[0], -off[1], -off[2]]);
      const side = normalize3(cross(toStar, [0, 1, 0]));
      const dir = normalize3([toStar[0] * 0.82 + side[0] * 0.57, toStar[1] * 0.82 + side[1] * 0.57, toStar[2] * 0.82 + side[2] * 0.57]);
      const local = [off[0] + dir[0] * radii * body.R, off[1] + dir[1] * radii * body.R, off[2] + dir[2] * radii * body.R];
      place(offset(rec.pos, ...local), [-dir[0], -dir[1], -dir[2]]);
      state.system = null;
      this.update(0, { pitch: 0, yaw: 0, button: false, dev: [] });
      state.local = local; // exact, not via the coarse universe position
      state.drag = { id: body.id, off };
      return body;
    },

    devJumpToCluster(radii = 2) {
      const groups = universe.groupsNear(state.ship.pos, 2).filter((g) => g.rich);
      if (!groups.length) return null;
      groups.sort((a, b) => dist(state.ship.pos, a.pos) - dist(state.ship.pos, b.pos));
      const g = groups[0];
      const p = offset(g.pos, 0, 0, radii * g.R);
      place(p, [0, 0, -1]);
      return g;
    },
    // Development: go somewhere an event of this kind belongs, start it straight away, and face it (the
    // debug panel's event buttons). Returns the event, or null if there's nowhere suitable nearby.
    devEvent(kind) {
      const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
      state.memory = null;
      let ok = null;
      if (kind === 'goldilocks') {
        // a star system, its goldilocks planet made, and you facing it
        if (!this.devJumpToStar()) return null;
        this.update(0, idle);
        if (!state.system) return null;
        const b = makeGoldilocks(state.system);
        if (!b) return null;
        state.director.systems.set(state.system.id, true);
        this.update(0, idle);
        const e = state.bodies.find((x) => x.b === b);
        if (e) state.ship.q = qLookDir(e.rel);
        state.target = null;
        state.candidate = null;
        return { label: b.label };
      }
      if (kind === 'collision') ok = this.devJumpToCluster(0.8);
      else if (kind === 'quasar') {
        // a galaxy that has one
        for (let p = 0; p < 16 && !ok; p++) {
          const g = this.devJumpToGalaxy(0.12, 3, null, p);
          if (g && hasQuasar(g)) ok = g;
        }
      } else {
        const where = { supernova: 0.85, pulsar: 0.5, rogue: 0.5, blackhole: 0.75 }[kind] ?? 0.5;
        ok = this.devJumpToGalaxy(where, 3, 'spiral');
      }
      if (!ok) return null;
      this.update(0, idle); // (works out where we are: the galaxy or cluster)
      const e = devSpawn(state.director, state, kind);
      if (!e) return null;
      const v = delta(state.ship.pos, e.pos);
      state.ship.q = qLookDir([v.x, v.y, v.z]);
      state.target = null;
      state.candidate = null;
      return e;
    },

    // Inside a supercluster, between its galaxy groups (the 'Supercluster' level).
    devJumpIntoSupercluster() {
      const r = this.devJumpToSupercluster('dense', 0);
      if (!r) return null;
      const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
      // the densest point is usually inside a group: step out along a few directions until between groups
      const dirs = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
      for (let step = 1; step <= 8; step++)
        for (const d of dirs) {
          const X = r.at[0] + d[0] * step * 2e6, Y = r.at[1] + d[1] * step * 2e6, Z = r.at[2] + d[2] * step * 2e6;
          place(fromLy(X, Y, Z), [-d[0], -d[1], -d[2]]);
          this.update(0, idle);
          if (state.scale.level === 'group') return r;
        }
      return r;
    },
  };
}

// Turn the heading part of the way onto the target (a fraction per second, so it eases in).
function aimAssist(ship, t, dt) {
  const f = forward(ship);
  const dv = t.rel ? { x: t.rel[0], y: t.rel[1], z: t.rel[2] } : delta(ship.pos, t.pos);
  const to = normalize3([dv.x, dv.y, dv.z]);
  const axis = cross(f, to);
  const s = Math.hypot(axis[0], axis[1], axis[2]);
  if (s < 1e-9) return;
  const angle = Math.atan2(s, f[0] * to[0] + f[1] * to[1] + f[2] * to[2]) * (1 - Math.exp(-TARGET.assist * dt));
  ship.q = qNormalize(qMul(qAxisAngle(axis[0] / s, axis[1] / s, axis[2] / s, angle), ship.q));
}

function dist(a, b) {
  const d = delta(a, b);
  return Math.hypot(d.x, d.y, d.z);
}

function biggestGalaxyNear(universe, pos, type = null, pick = 0) {
  const groups = universe.groupsNear(pos, type || pick ? 2 : 1);
  groups.sort((a, b) => dist(pos, a.pos) - dist(pos, b.pos));
  let skip = pick;
  for (const grp of groups.slice(0, type || pick ? 400 : 10)) {
    let best = null;
    // Prefer spirals: they show the most structure.
    const score = (g) => g.R * (ARMED.has(g.type) ? 10 : DISK_TYPES.has(g.type) ? 4 : 1);
    for (const { g } of universe.galaxiesNear(grp.pos, 1)) if (type && g.type !== type) continue; else if (!best || score(g) > score(best)) best = g;
    if (best && skip-- === 0) return best;
  }
  return null;
}
