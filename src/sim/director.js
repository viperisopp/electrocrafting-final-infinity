// Director: decides when and where the next space event happens, and whether you witnessed it.
//
// Events happen inside the galaxy you're exploring, one at a time, each where it belongs (WHERE: the
// supernova at the outer rim, the pulsar in the middle of the disk, the black hole at the centre), once
// per galaxy each; and out between the galaxies of a group or cluster, its own (colliding galaxies),
// once per group. The supernova and the pulsar wait until there are enough stars in view ahead of you
// (DIRECTOR.minStars) and then one of those stars is it: the supernova explodes; the pulsar shows only
// its beams until you fly to it. The rogue planet turns up anywhere in the galaxy (outside a star system)
// once a few stars are in view ahead for it to hide among, and is found by flying to it too. Some leave
// something behind that stays (the supernova's remnant: `remnants`). A galaxy can have every kind. Witness one by keeping the crosshair on it for
// WITNESS.time seconds while it's going on; that returns the next memory (see memories.js), straight away
// or, for the black hole, once you've also been caught in its pull and escaped it. The pulsar's comes
// back when you reach it, and so does the rogue planet's. Every event waits until you're nearly stopped
// (nearlyStill), so you don't fly past it. Once every memory is found, events keep happening but return
// nothing.

import { offset, delta } from './coords.js';
import { toGalaxyLocal, DISK_TYPES, CHUNK, BRIGHT_CHUNK, starChunk, brightChunk, starRecord } from './galaxy.js';
import { TARGET } from './target.js';
import { forward } from './ship.js';
import { normalize3, cross, qAxisAngle, qRotate } from './vec.js';
import { mulberry32 } from './rng.js';
import { memoryFor, unlock } from './memories.js';
import { createSupernova } from './events/supernova.js';
import { createBlackHole, pullSpeed, BLACK_HOLE } from './events/blackhole.js';
import { createPulsar } from './events/pulsar.js';
import { createRogue, ROGUE } from './events/rogue.js';
import { createCollision, COLLISION } from './events/collision.js';
import { createQuasar, hasQuasar } from './events/quasar.js';
import { makeGoldilocks } from './system.js';

// Kinds, in the order they're tried when more than one could happen. Inside a galaxy, its events; out
// between the galaxies of a group or cluster, the group's.
const KINDS = { supernova: createSupernova, pulsar: createPulsar, blackhole: createBlackHole, quasar: createQuasar, rogue: createRogue, collision: createCollision };
// The black hole isn't one of these either: it comes once a run, on its own clock (updateBlackHole).
export const ORDER = ['supernova', 'pulsar', 'quasar'];
// The rogue planet isn't one of these: it runs alongside them (d.side), see updateSide.
export const GROUP_ORDER = ['collision'];
const isGroup = (h) => !h.type; // a place is a galaxy (it has a type) or a group/cluster

// Where you have to be for each kind to happen.
export const PLACES = {
  rim: { disk: [0.7, 1.15], height: 0.1, ball: [0.6, 1.1] }, // the outer rim (x R from the centre; disk galaxies: in the disk plane)
  mid: { disk: [0.38, 0.6], height: 0.03, ball: [0.3, 0.5] }, // deep in the middle of the disk (between the two)
  centre: 0.25, // within this of the centre (x R)
};
function galaxyCoords(g, pos) {
  const [a, b, c] = toGalaxyLocal(g, delta(g.pos, pos));
  return { cyl: Math.hypot(a, b) / g.R, z: Math.abs(c) / g.R, r: Math.hypot(a, b, c) / g.R };
}
export function atOuterRim(g, pos) {
  const { cyl, z, r } = galaxyCoords(g, pos);
  const P = PLACES.rim;
  if (!DISK_TYPES.has(g.type)) return r >= P.ball[0] && r <= P.ball[1];
  return cyl >= P.disk[0] && cyl <= P.disk[1] && z < P.height;
}
export function atMidDisk(g, pos) {
  const { cyl, z, r } = galaxyCoords(g, pos);
  const P = PLACES.mid;
  if (!DISK_TYPES.has(g.type)) return r >= P.ball[0] && r <= P.ball[1];
  return cyl >= P.disk[0] && cyl <= P.disk[1] && z < P.height;
}
export function atCentre(g, pos) {
  return galaxyCoords(g, pos).r < PLACES.centre;
}
// The stars you can see ahead of you (within `ahead` of the heading, bright enough to see; the same stars
// the lock-on can offer), from the same chunks the renderer draws.
function starsAhead(state, g) {
  const ship = state.ship;
  const [a, b, c] = toGalaxyLocal(g, delta(g.pos, ship.pos));
  const f = forward(ship);
  const fl = toGalaxyLocal(g, { x: f[0], y: f[1], z: f[2] });
  const cosAhead = Math.cos(DIRECTOR.ahead);
  const out = [];
  for (const [size, get, tag] of [[CHUNK, starChunk, 'n'], [BRIGHT_CHUNK, brightChunk, 'b']]) {
    const i0 = Math.floor(a / size), j0 = Math.floor(b / size), k0 = Math.floor(c / size);
    for (let i = i0 - 1; i <= i0 + 1; i++)
      for (let j = j0 - 1; j <= j0 + 1; j++)
        for (let k = k0 - 1; k <= k0 + 1; k++) {
          const ch = get(g, i, j, k);
          for (let s = 0; s < ch.count; s++) {
            const x = ch.pos[s * 3] - a, y = ch.pos[s * 3 + 1] - b, z = ch.pos[s * 3 + 2] - c;
            const d = Math.hypot(x, y, z);
            if (d < 0.05) continue; // the star whose system you're in
            if ((x * fl[0] + y * fl[1] + z * fl[2]) / d < cosAhead) continue;
            const flux = ch.lum[s] / (d * d);
            if (flux < TARGET.minFlux) continue;
            out.push({ tag, i, j, k, s, ch, d, flux });
          }
        }
  }
  return out;
}

const WHERE = {
  supernova: (state, g, d) => atOuterRim(g, state.ship.pos) && d.ahead.length >= DIRECTOR.minStars,
  pulsar: (state, g, d) => atMidDisk(g, state.ship.pos) && d.ahead.length >= DIRECTOR.minStars,
  // At the centre of a galaxy whose black hole is a quasar (big galaxies, about half of them).
  quasar: (state, g) => atCentre(g, state.ship.pos) && hasQuasar(g),
  // Anywhere in the galaxy (outside a star system), with enough stars in view for it to hide among.
  rogue: (state, g, d) => !state.system && d.ahead.length > ROGUE.minStars,
  // Between the galaxies of a new group or cluster, once you've explored galaxies in others (DIRECTOR.
  // clustersFirst): the pay-off for crossing the space between clusters.
  collision: (state, g, d) => !d.explored.has(g.id) && d.explored.size >= DIRECTOR.clustersFirst,
};
// Events that may start while you're moving fast (none yet; every other one waits until you're nearly
// stopped, see nearlyStill).
const MOVING_OK = new Set();
const WHERE_TEXT = { supernova: 'the outer rim', pulsar: 'the middle of the disk', blackhole: 'the centre', quasar: 'the centre, if this galaxy has one', rogue: 'anywhere, among the stars in view', collision: 'between the galaxies of a new cluster, after exploring galaxies in others' };

export const DIRECTOR = {
  firstDelay: 0, // s after you're somewhere an event can happen before it does (the supernova waits for stars instead)
  pulsarMin: 100, // ly: a pulsar is one of the stars at least this far away, if any are
  minStars: 15, // a supernova (or a pulsar) needs at least this many stars in view ahead of you (one of them explodes).
  // Stars ahead at the outer rim, measured at 12 spots in each of 21 galaxies: spirals and lenticulars median
  // 2-125 (up to ~1500 looking along a dense disk); ellipticals, dwarfs and irregulars rarely above 20.
  // Above ~30 most non-spiral galaxies would never get one.
  scanEvery: 0.25, // s between counts of the stars ahead
  // Events wait until you're nearly stopped: throttle at or under this (0.05 is ~1.2x the slowest cruising
  // speed; after letting go of the button from full speed it takes ~7 s to get there).
  stillThrottle: 0.05,
  gap: 25, // s between one event ending and the next
  clustersFirst: 2, // colliding galaxies: you must first have been inside a galaxy in this many other groups or clusters
  ahead: 25 * (Math.PI / 180), // events appear within this angle of where you're heading
  distFrac: [0.02, 0.06], // how far away, as a fraction of the galaxy's radius...
  distMin: 150, // ...but at least this many ly
};
export const WITNESS = {
  radius: 5 * (Math.PI / 180), // the crosshair must be this close to the event...
  time: 3, // ...for this long, in total, while it's going on
  decay: 0.5, // looking away loses progress at this rate (per s)
};

export function createDirector(seed = 1) {
  return {
    active: null, // the event going on now
    cooldown: DIRECTOR.firstDelay,
    witness: 0, // s the crosshair has spent on the active event
    galaxy: null, // id of the galaxy we're counting time in
    seen: new Map(), // galaxy id -> Set of the kinds it has had
    count: 0,
    remnants: [], // what events leave behind and stays: { kind, pos, R, seed, start }
    explored: new Set(), // ids of the groups and clusters you've been inside a galaxy of
    // the black hole: once a run, at a random moment in BLACK_HOLE.window (s of the run), by the deadline
    blackHoleAt: BLACK_HOLE.window[0] + (BLACK_HOLE.window[1] - BLACK_HOLE.window[0]) * mulberry32(seed ^ 0xb1ac)(),
    blackHoleDone: false,
    // the goldilocks planet: star systems entered this run (id -> has one), how many in a row without
    // one, and how many have been found
    systems: new Map(),
    dry: 0,
    goldilocksFound: 0,
    goldilocksIds: new Set(), // the ones you've reached
    side: null, // the rogue planet, when there is one: it runs alongside the event going on (d.active)
    sideCooldown: 0, // s until another can appear, after one you flew away from
    births: [], // galaxies born in mergers, waiting for sim.js to add them to the universe
    ahead: [], // the stars in view ahead (counted while a supernova could happen; see starsAhead)
    scan: 0, // s until the next count
    rng: mulberry32(seed),
  };
}

// Where events can happen: the galaxy you're in, or else the group or cluster you're out among the
// galaxies of. null anywhere else.
function galaxyHere(state) {
  const sc = state.scale;
  if (!sc) return null;
  if (sc.level === 'star') return sc.host;
  if (sc.level === 'planet') return sc.within?.galaxy || null;
  if (sc.level === 'galaxy') return sc.group || null;
  return null;
}

// The kinds this place hasn't had yet.
function unseen(d, g) {
  const had = d.seen.get(g.id);
  return (isGroup(g) ? GROUP_ORDER : ORDER).filter((k) => !had || !had.has(k));
}

// Somewhere an event that needs stars in view (supernova, pulsar, rogue planet) could happen, and it hasn't here yet.
function starsWanted(d, g, state) {
  if (isGroup(g)) return false;
  const left = unseen(d, g);
  return (
    (left.includes('supernova') && atOuterRim(g, state.ship.pos)) ||
    (left.includes('pulsar') && atMidDisk(g, state.ship.pos)) ||
    rogueWanted(d, g, state)
  );
}

// Nearly stopped: at or below the slowest cruising speed (throttle measured, so it means the same in every
// region). Events wait for this so you don't blow past one at full speed and miss it.
export function nearlyStill(ship) {
  return ship.throttle <= DIRECTOR.stillThrottle;
}

// The goldilocks planet. The first time you come into a star system, it might have one: a chance that
// starts at GOLDILOCKS.chance[0] and grows by `step` with every system without one, up to chance[1];
// once you've found one, it's rare (GOLDILOCKS.after). Arrive at it (lock on, or fly within `reach` of
// it) and its memory comes back.
export const GOLDILOCKS = { chance: [0.1, 0.5], step: 0.1, after: 0.02, reach: 8 }; // reach: planet radii
export function systemEntered(d, sys) {
  if (d.systems.has(sys.id)) {
    if (d.systems.get(sys.id)) makeGoldilocks(sys); // (the system was made again: same planet again)
    return;
  }
  const G = GOLDILOCKS;
  const p = d.goldilocksFound ? G.after : Math.min(G.chance[1], G.chance[0] + G.step * d.dry);
  const yes = d.rng() < p && !!makeGoldilocks(sys);
  d.systems.set(sys.id, yes);
  if (!yes) d.dry++;
}
export function goldilocksChance(d) {
  const G = GOLDILOCKS;
  return d.goldilocksFound ? G.after : Math.min(G.chance[1], G.chance[0] + G.step * d.dry);
}
function updateGoldilocks(d, state) {
  if (!state.system || state.memory) return;
  // there: arrived at it with the lock, or flown right up to it by hand
  const e = state.bodies?.find((x) => x.b.type === 'goldilocks');
  if (!e || d.goldilocksIds.has(e.b.id)) return;
  const b = e.b;
  if (!(state.arrived?.id === b.id || e.d < GOLDILOCKS.reach * b.R)) return;
  d.goldilocksIds.add(b.id);
  d.goldilocksFound++;
  remember(state, { kind: 'goldilocks', label: 'goldilocks planet' });
}

// The black hole's moment: once its time has come, the first time you're nearly stopped with nothing
// else going on (no event, no memory showing, not in a star system); at the deadline, whatever you're
// doing (another event going on is cut short, unless it's itself pulling you in).
function updateBlackHole(d, state, g) {
  if (d.blackHoleDone || state.memory || state.swallow) return;
  const t = state.elapsed;
  if (t < d.blackHoleAt) return;
  const late = t >= BLACK_HOLE.deadline;
  if (!late && (d.active || state.system || !nearlyStill(state.ship))) return;
  if (late && d.active?.pulls) return;
  spawnBlackHole(d, state, g);
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Put it just ahead, in the darkest part of the sky in view, with you already inside its pull.
function spawnBlackHole(d, state, g) {
  const B = BLACK_HOLE;
  const rng = d.rng;
  const ship = state.ship;
  const f = forward(ship);
  // the stars in view ahead (in a galaxy), as directions from you
  const dirs = [];
  if (g && !isGroup(g)) {
    for (const h of starsAhead(state, g)) {
      const v = delta(ship.pos, starRecord(g, h).pos);
      const L = Math.hypot(v.x, v.y, v.z) || 1;
      dirs.push([v.x / L, v.y / L, v.z / L]);
    }
  }
  // The galaxy's own glow: its disk, seen from inside as a band across the sky, and its bright core.
  // Light behind a black hole gets bent into arcs that give it away, so keep off both.
  const DEG = Math.PI / 180;
  let toCore = null, disk = null;
  if (g && !isGroup(g)) {
    const c = delta(ship.pos, g.pos);
    const cl = Math.hypot(c.x, c.y, c.z) || 1;
    toCore = [c.x / cl, c.y / cl, c.z / cl];
    if (DISK_TYPES.has(g.type)) disk = g.n;
  }
  const glow = (dir) => {
    let w = 0;
    if (disk) w += 40 * Math.exp(-((Math.asin(Math.abs(dot3(dir, disk))) / (9 * DEG)) ** 2));
    if (toCore) w += 40 * Math.exp(-((Math.acos(Math.min(1, dot3(dir, toCore))) / (20 * DEG)) ** 2));
    return w;
  };
  // try directions near the heading (in view); keep the darkest: fewest stars near it, off the glow
  const side = normalize3(cross(f, Math.abs(f[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const near = Math.cos(4 * DEG);
  let best = f, bestN = Infinity, bestStars = 0;
  for (let i = 0; i < 64; i++) {
    const axis = qRotate(qAxisAngle(f[0], f[1], f[2], rng() * 2 * Math.PI), side);
    const dir = qRotate(qAxisAngle(axis[0], axis[1], axis[2], (0.15 + 0.85 * Math.sqrt(rng())) * B.search), f);
    let n = 0;
    for (const s of dirs) if (dot3(s, dir) > near) n++;
    const score = n + glow(dir);
    if (score < bestN) (best = dir), (bestN = score), (bestStars = n);
  }
  const shadow = Math.max(B.size[0] * (ship.floor || ship.speed || 1), B.size[1] * ship.speed);
  const dist = B.start * shadow;
  const pos = offset(ship.pos, best[0] * dist, best[1] * dist, best[2] * dist);
  if (d.active) d.active = null; // (at the deadline: whatever else was going on is cut short)
  d.active = createBlackHole({ id: `event:${++d.count}`, pos, shadow });
  d.active.darkness = bestStars; // stars near it, for the readout
  d.witness = 0;
  d.blackHoleDone = true;
  return d.active;
}

// The rogue planet could appear here: in a galaxy (not in a star system), and it hasn't been found here yet.
function rogueWanted(d, g, state) {
  return !isGroup(g) && !state.system && !d.side && !d.seen.get(g.id)?.has('rogue');
}

// A point `ahead` of you: within `cone` of your heading (but not dead centre), dist away.
function placeAhead(state, rng, dist, cone) {
  const f = forward(state.ship);
  const side = normalize3(cross(f, Math.abs(f[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const axis = qRotate(qAxisAngle(f[0], f[1], f[2], rng() * 2 * Math.PI), side);
  const dir = qRotate(qAxisAngle(axis[0], axis[1], axis[2], (0.3 + 0.7 * Math.sqrt(rng())) * cone), f);
  return offset(state.ship.pos, dir[0] * dist, dir[1] * dist, dir[2] * dist);
}

// The rogue planet, alongside whatever else is going on: it appears whenever there are enough stars in
// view (and you're nearly stopped, so it isn't instantly behind you), and its memory comes back when you
// reach it. Fly away from it without reaching it and it's gone, but another can turn up later; once found,
// that galaxy has had its rogue planet.
function updateSide(d, dt, state, g) {
  const r = d.side;
  if (r) {
    r.update(dt, state, eventOffset(state.ship, r).d);
    if (r.reached && !r.remembered && !state.memory) {
      r.remembered = true;
      if (!d.seen.has(r.galaxyId)) d.seen.set(r.galaxyId, new Set());
      d.seen.get(r.galaxyId).add('rogue');
      remember(state, r);
    }
    if (r.done) {
      d.side = null;
      d.sideCooldown = DIRECTOR.gap;
    }
    return;
  }
  d.sideCooldown -= dt;
  if (!g || d.sideCooldown > 0 || !rogueWanted(d, g, state) || !WHERE.rogue(state, g, d) || !nearlyStill(state.ship)) return;
  spawnRogue(d, state, g);
}
function spawnRogue(d, state, g) {
  const rng = d.rng;
  const dist = ROGUE.dist[0] + (ROGUE.dist[1] - ROGUE.dist[0]) * rng();
  const pos = placeAhead(state, rng, dist, DIRECTOR.ahead * 0.6);
  d.side = createRogue({ id: `event:${++d.count}`, pos, dist, rng, g, ship: state.ship.pos });
  d.side.galaxyId = g.id;
  return d.side;
}

function spawn(d, state, g) {
  const kind = unseen(d, g).find((k) => (!WHERE[k] || WHERE[k](state, g, d)) && (MOVING_OK.has(k) || nearlyStill(state.ship)));
  if (!kind) {
    d.cooldown = DIRECTOR.firstDelay; // nothing can happen here yet: it happens a moment after it can
    return false;
  }
  return spawnKind(d, state, g, kind);
}

// Development: start an event of this kind here and now, whatever the conditions (the debug panel's
// event buttons; sim.js devEvent puts you somewhere it fits first). Returns it, or null if it can't
// (not in a galaxy or group; no stars in view for one that needs a star).
export function devSpawn(d, state, kind) {
  const g = galaxyHere(state);
  if (!g) return null;
  d.active = null;
  d.side = null;
  d.witness = 0;
  // nothing else turns up for a while, so you see just this one
  d.cooldown = d.sideCooldown = DIRECTOR.gap;
  if (kind === 'rogue') return spawnRogue(d, state, g);
  if (kind === 'blackhole') return spawnBlackHole(d, state, g);
  if (kind === 'supernova' || kind === 'pulsar') {
    d.ahead = starsAhead(state, g);
    if (!d.ahead.length) return null;
  }
  spawnKind(d, state, g, kind);
  return d.active;
}

function spawnKind(d, state, g, kind) {
  if (!d.seen.has(g.id)) d.seen.set(g.id, new Set());
  d.seen.get(g.id).add(kind);
  const rng = d.rng;
  let pos = g.pos, dist = 0;
  if (kind === 'supernova' || kind === 'pulsar') {
    // One of the stars in view. A supernova: the brighter ones are likelier (they're the ones you'd
    // notice). A pulsar: one well away if there is one, so finding it is a journey.
    let from = d.ahead, w;
    if (kind === 'supernova') w = from.map((h) => Math.sqrt(h.flux));
    else {
      const far = from.filter((h) => h.d >= DIRECTOR.pulsarMin);
      if (far.length) from = far;
      w = from.map(() => 1);
    }
    let x = rng() * w.reduce((p, q) => p + q, 0), pick = from[0];
    for (let i = 0; i < w.length; i++) if ((x -= w[i]) <= 0) { pick = from[i]; break; }
    const rec = starRecord(g, pick);
    pos = rec.pos;
    dist = pick.d;
  } else if (kind === 'collision') {
    // Out among the group's galaxies, ahead: far enough to take in the whole encounter.
    const f = forward(state.ship);
    const side = normalize3(cross(f, Math.abs(f[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const axis = qRotate(qAxisAngle(f[0], f[1], f[2], rng() * 2 * Math.PI), side);
    const dir = qRotate(qAxisAngle(axis[0], axis[1], axis[2], Math.sqrt(rng()) * DIRECTOR.ahead * 0.5), f);
    const [a, b] = COLLISION.dist;
    dist = Math.min(COLLISION.distClamp[1], Math.max(COLLISION.distClamp[0], g.R * (a + (b - a) * rng())));
    pos = offset(state.ship.pos, dir[0] * dist, dir[1] * dist, dir[2] * dist);
  } else if (kind !== 'quasar') {
    // A direction within `ahead` of the heading, and a distance well inside the galaxy.
    const f = forward(state.ship);
    const side = normalize3(cross(f, Math.abs(f[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const around = qAxisAngle(f[0], f[1], f[2], rng() * 2 * Math.PI);
    const axis = qRotate(around, side);
    const dir = qRotate(qAxisAngle(axis[0], axis[1], axis[2], Math.sqrt(rng()) * DIRECTOR.ahead), f);
    const [a, b] = DIRECTOR.distFrac;
    dist = Math.max(DIRECTOR.distMin, g.R * (a + (b - a) * rng()));
    pos = offset(state.ship.pos, dir[0] * dist, dir[1] * dist, dir[2] * dist);
  }
  const e = KINDS[kind]({ id: `event:${++d.count}`, pos, dist, rng, g, ship: state.ship.pos });
  d.active = e;
  d.witness = 0;
  if (e.remnant) {
    d.remnants.push({ kind, pos, ...e.remnant, start: state.elapsed + e.remnant.after });
    if (d.remnants.length > 24) d.remnants.shift();
  }
  return true;
}

// Angle between the crosshair and an event.
export function eventOffset(ship, e) {
  const v = delta(ship.pos, e.pos);
  const L = Math.hypot(v.x, v.y, v.z) || 1;
  const f = forward(ship);
  const c = (f[0] * v.x + f[1] * v.y + f[2] * v.z) / L;
  return { theta: Math.acos(Math.max(-1, Math.min(1, c))), d: L };
}

// The next memory comes back (full screen; the ship stops while you remember).
function remember(state, e) {
  const m = state.memories && memoryFor(state.memories, e.kind);
  if (!m) return;
  unlock(state.memories, m.id);
  state.memory = { ...m, event: e.label || e.kind, openedAt: state.elapsed }; // event: its name ("black hole")
  state.ship.throttle = 0;
  state.ship.speed = 0;
}

export function updateDirector(d, dt, state) {
  // Inside a galaxy that belongs to a group or cluster: you've explored that group.
  const lvl = state.scale?.level;
  const grp = state.scale?.within?.group;
  if (grp && (lvl === 'star' || lvl === 'planet')) d.explored.add(grp.id);
  const g = galaxyHere(state);
  // Count the stars ahead while an event that needs them could happen here (even during another event:
  // the rogue planet can turn up alongside it).
  if (g && starsWanted(d, g, state)) {
    d.scan -= dt;
    if (d.scan <= 0) {
      d.ahead = starsAhead(state, g);
      d.scan = DIRECTOR.scanEvery;
    }
  } else d.ahead = [];
  updateSide(d, dt, state, g);
  updateBlackHole(d, state, g);
  updateGoldilocks(d, state);
  const e = d.active;
  if (e) {
    e.update(dt, state, eventOffset(state.ship, e).d);
    if (e.baby && !e.babyQueued) {
      e.babyQueued = true;
      d.births.push(e.baby);
    }
    if (e.done) {
      d.active = null;
      d.cooldown = DIRECTOR.gap;
      return;
    }
    if (!e.witnessed && e.witnessable()) {
      const { theta } = eventOffset(state.ship, e);
      d.witness = theta <= WITNESS.radius ? d.witness + dt : Math.max(0, d.witness - WITNESS.decay * dt);
      if (d.witness >= (e.witnessTime ?? WITNESS.time)) {
        e.witnessed = true;
        // Some events make you earn it first (the black hole: get caught in its pull and escape).
        if (e.earned && !e.earned()) e.owed = true;
        else remember(state, e);
      }
    }
    if (e.owed && e.earned()) {
      e.owed = false;
      remember(state, e);
    }
    return;
  }
  if (!g) return;
  if (g.id !== d.galaxy) {
    d.galaxy = g.id;
    d.cooldown = Math.max(d.cooldown, DIRECTOR.firstDelay);
  }
  d.cooldown -= dt;
  if (d.cooldown <= 0) spawn(d, state, g);
}

// For the debug readout: what's going on, and what the next event is waiting for.
// Which way to turn to face an event, for the debug readout: e.g. 'turn 40° left, 12° up', or 'dead ahead';
// and whether the lock is already on it.
function findIt(state, e) {
  const DEG = 180 / Math.PI;
  const v = delta(state.ship.pos, e.pos);
  const q = state.ship.q;
  const r = qRotate([-q[0], -q[1], -q[2], q[3]], [v.x, v.y, v.z]); // into the ship's frame (ahead is -z)
  const yaw = Math.atan2(r[0], -r[2]) * DEG; // + right
  const pitch = Math.atan2(r[1], Math.hypot(r[0], r[2])) * DEG; // + up
  const parts = [];
  if (Math.abs(yaw) >= 2) parts.push(`${Math.abs(yaw).toFixed(0)}° ${yaw > 0 ? 'right' : 'left'}`);
  if (Math.abs(pitch) >= 2) parts.push(`${Math.abs(pitch).toFixed(0)}° ${pitch > 0 ? 'up' : 'down'}`);
  const t = state.target;
  let locked = false;
  if (t && t.pos) {
    const w = delta(t.pos, e.pos);
    locked = Math.hypot(w.x, w.y, w.z) < 0.01;
  }
  return { turn: parts.length ? 'turn ' + parts.join(', ') : 'dead ahead', locked };
}

const fmtMin = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function directorStatus(d, state) {
  const DEG = 180 / Math.PI;
  const e = d.active;
  const g = galaxyHere(state);
  const left = g ? unseen(d, g) : [];
  const next = left.map((k) => `${k} (${WHERE_TEXT[k] || 'anywhere'})`).join(', ') || 'none left here';
  let waiting;
  if (e) waiting = 'an event is going on';
  else if (!g) waiting = 'not in a galaxy, or among the galaxies of a group';
  else if (!left.length) waiting = `this ${isGroup(g) ? 'group' : 'galaxy'} has had them all`;
  else if (left.includes('quasar') && !isGroup(g) && atCentre(g, state.ship.pos) && !hasQuasar(g) && !left.some((k) => !WHERE[k] || WHERE[k](state, g, d))) waiting = 'this galaxy\'s core is quiet: no quasar here';
  else if (!left.some((k) => !WHERE[k] || WHERE[k](state, g, d))) waiting = starsWanted(d, g, state) ? 'not the right number of stars in view ahead' : 'not at any of those places';
  else if (!nearlyStill(state.ship) && !left.some((k) => MOVING_OK.has(k) && (!WHERE[k] || WHERE[k](state, g, d)))) waiting = 'slow down: events wait until you\'re nearly stopped';
  else waiting = `${Math.max(0, d.cooldown).toFixed(1)} s`;
  const n = g ? d.seen.get(g.id)?.size || 0 : 0;
  const m = state.memories;
  return {
    active: e && {
      kind: e.kind,
      t: e.t,
      duration: e.duration,
      witnessable: e.witnessable(),
      witnessed: !!e.witnessed,
      owed: !!e.owed, // memory waiting to be earned
      hint: e.hint ? e.hint() : null,
      find: e.lockCone && e.lockCone() > 0 ? findIt(state, e) : null, // events you find by flying to them
      caught: !!e.caught,
      off: eventOffset(state.ship, e).theta * DEG,
      witness: d.witness,
      // black hole: how far, in horizons (shadow radii), and how hard it's pulling (ly/s)
      horizons: e.shadow ? eventOffset(state.ship, e).d / e.shadow : null,
      pull: e.shadow ? pullSpeed(e, eventOffset(state.ship, e).d) : null,
    },
    side: d.side && {
      kind: d.side.kind,
      hint: d.side.hint(),
      find: d.side.lockCone() > 0 ? findIt(state, d.side) : null,
    },
    goldilocks: state.system && d.systems.get(state.system.id)
      ? 'this system has one: lock on to it and arrive'
      : `${(100 * goldilocksChance(d)).toFixed(0)}% chance in the next new star system (found ${d.goldilocksFound})`,
    blackHole: d.blackHoleDone ? 'had this run' : `due ${fmtMin(d.blackHoleAt)} (by ${fmtMin(BLACK_HOLE.deadline)}), now ${fmtMin(state.elapsed)}`,
    rogueFound: g && !isGroup(g) ? !!d.seen.get(g.id)?.has('rogue') : false,
    next,
    waiting,
    galaxyEvents: n,
    explored: d.explored.size,
    clustersFirst: DIRECTOR.clustersFirst,
    memories: m ? `${m.unlocked.size}/${m.list.length}` : '-',
    remnants: d.remnants.length,
    starsAhead: d.ahead.length,
    minStars: DIRECTOR.minStars,
    rogueStars: ROGUE.minStars + 1,
    witnessRadius: WITNESS.radius * DEG,
    witnessTime: e?.witnessTime ?? WITNESS.time,
  };
}
