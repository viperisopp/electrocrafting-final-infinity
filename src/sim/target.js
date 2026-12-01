// Target lock, aim assist and arrival ("supercruise").
//
// Targets follow the cosmic hierarchy, one level below where you are (see scaleAt):
//   in a void            -> superclusters
//   in a supercluster    -> galaxy clusters and groups
//   in / at a group      -> galaxies
//   in / at a galaxy     -> stars
// Each arrival point sits just inside the next level, so the chain continues from wherever you stop.
// The *candidate* (shown with a faint ring) is picked by what you can actually see near the crosshair
// (see findTarget): every visible object has a lock radius around its disc that grows with how big or
// bright it looks, and the crosshair has to be inside it. Rest the crosshair on the candidate (no
// steering) and it locks by itself (auto-lock, in sim.js; L locks by hand for development). Then:
//  - the ship turns to face it by itself, so roughly pointing is enough; any knob movement cancels it;
//  - top speed is capped at arriveK x (distance left to its arrival point), so every halving of the
//    distance takes the same time: a star 200 ly away is reached in ~25 s, with no overshoot and no crawl;
//  - on reaching the arrival point the ship drops out to a stop and the lock is released.
// Without a lock, flight is untouched.

import { delta, offset, LY_PER_AU, toLy, fromLy } from './coords.js';
import { cross, normalize3 } from './vec.js';
import { forward } from './ship.js';
import { CHUNK, BRIGHT_CHUNK, DISK_TYPES, starChunk, brightChunk, toGalaxyLocal, galaxyLandmarks, galaxyLabel } from './galaxy.js';

const DEG = Math.PI / 180;
export const TARGET = {
  cone: 10 * DEG, // lock radius of the most prominent things (beyond the object's own disc)
  reachMin: 1.5 * DEG, // lock radius of the faintest / smallest thing you can still lock
  soft: 0.6 * DEG, // crosshair slack: within this, being nearer the centre matters less than prominence
  sticky: 1.25, // the current candidate keeps its place unless another scores this much better
  sizeMin: 0.08 * DEG, // an object's disc (angular radius) has to look at least this big to be seen...
  sizeFull: 4 * DEG, // ...and gets the full lock radius from this size
  fluxFull: 3000, // stars: this many times minFlux gets the full lock radius
  minSeen: 0.2, // anything drawn fainter than this on screen (the renderer's 0..1 alpha) can't be locked
  distPow: 0.3, // nearer is better: score x (distance / nearest lockable thing's distance)^distPow
  sizePenalty: 0.1, // big discs score worse: aim at a cluster inside a supercluster and you get the cluster
  keep: (15 * Math.PI) / 180, // keep a lock until it drifts this far off the crosshair (beyond its disc)
  arriveK: 1.0, // 1/s: speed cap = arriveK * distance still to go
  bodyArriveBoost: 1.8, // planets and moons approach this much faster
  assist: 1.6, // 1/s: how quickly the ship turns to face a lock (closes this fraction of the angle per s)
  // Auto-lock (there's no lock button): whatever the crosshair rests on locks by itself, and any steering
  // at all restarts the count. Tuned with scripts/autolock-study.mjs (a simulated knob player turning to
  // things 12-35 deg away, ~1.2 deg aim error, correcting when the ring sits on the wrong thing; 8 places
  // from planets to voids; 60 trials each):
  //   radius: 3-6 deg all do about as well (82-84% of locks on what the player meant); below 2 deg
  //           players miss (aim error).
  //   dwell:  0.4-1.2 s are all ~82%: restarting on any steering means nothing swept past can lock, so
  //           the dwell only has to leave time to see the ring on the wrong thing and nudge (~0.35 s);
  //           0.25 s is too short for that (72%). 0.5 s locks ~0.6 s after the crosshair stops.
  //           (Before the restart rule, 1.0 s was needed to stop sweeps grabbing things: 79%, 1.1 s.)
  //   The remaining misses are aim ambiguity in crowded fields (the closest thing to where the crosshair
  //   stopped is the intended one only 65% of the time); a nudge (which drops the lock) and a rest fixes those.
  auto: true,
  autoRadius: 3 * DEG, // the crosshair must be this close to the object's disc...
  autoDwell: 0.5, // ...for this long without any steering (the reticle's arc fills; a knob turn resets it)
  // Not while cruising with nothing locked (throttle passes 0.2 ~6 s into a thrust), so you can still fly
  // through a galaxy: holding thrust for 30 s in a random direction got pulled into a lock 97% of the
  // time in an elliptical without this gate, 70% with it (and those all within the first second).
  autoMaxThrottle: 0.2,
  minFlux: 3e-5, // dimmest star you can lock (solar luminosities per ly^2: the Sun at ~180 ly)
};

const fmtDist = (ly) =>
  ly < 0.01 * LY_PER_AU ? `${Math.round((ly / LY_PER_AU) * 1.496e8).toLocaleString()} km`
  : ly < 0.05 ? `${(ly / LY_PER_AU).toPrecision(3)} AU`
  : ly < 1e3 ? `${ly.toPrecision(3)} ly`
  : ly < 1e6 ? `${(ly / 1e3).toPrecision(3)} thousand ly`
  : ly < 1e9 ? `${(ly / 1e6).toPrecision(3)} million ly`
  : `${(ly / 1e9).toPrecision(3)} billion ly`;

// Superclusters are regions of the cosmic web field, not stored objects: found by looking along the
// crosshair for dense web, then climbing to the local density peak.
const SC = {
  hit: 0.6, // web density that counts as "the ray hit a supercluster"
  inside: 0.45, // web density at the ship above which you count as inside a supercluster
  edge: 0.5, // its edge, for size and arrival point
  maxDist: 1.6e9, // how far ahead to look
  step: 3e7, // ray-march step (smaller than any supercluster)
  groupRange: 1.5e8, // inside a supercluster, groups farther than this belong to somewhere else
};

// Which level you are at, and therefore what you can target. host / group: the object you're at.
// Where the ship is in the hierarchy: the one answer used both for the region readout and for what
// can be targeted, so the two always agree. Each place counts as "here" out to just past its arrival
// point, so wherever you drop out, you're already in the next level down:
//   planetary system   inside the system's range (system.js) of a star
//   galaxy             within 1.5 R of a galaxy (galaxy arrivals stop at ~1.3-1.43 R)
//   galaxy cluster     within 1.4 R of a group or cluster (arrivals stop at ~1.15-1.27 R)
//   supercluster       web density >= SC.inside (arrival = crossing that line)
//   void               anywhere else
// level names what you can target next (see KINDS); name and detail are for the readout.
export const HERE = { galaxy: 1.5, group: 1.4 };
export function scaleAt(universe, ship, region) {
  const compact = region.compact > 0.66 ? 'dense' : region.compact < 0.33 ? 'spread-out' : 'medium-density';
  // The smallest group or cluster you're inside (if any), and whether you're in a supercluster at all:
  // the HUD lights these as the levels that contain you.
  let group = null, gd = 0;
  for (const g of universe.groupsNear(ship.pos, 1)) {
    const dv = delta(ship.pos, g.pos);
    const d = Math.hypot(dv.x, dv.y, dv.z);
    if (d < HERE.group * g.R && (!group || g.R < group.R)) (group = g), (gd = d);
  }
  const e = region.nearestGalaxy;
  const galaxy = e && e.d < HERE.galaxy * e.g.R ? e.g : null;
  const within = { supercluster: region.web >= SC.inside, group, galaxy: region.inSystem ? region.host || galaxy : galaxy };
  if (region.inSystem) {
    const sys = region.system;
    const planets = sys.bodies.filter((b) => b.kind === 'planet').length;
    const moons = sys.bodies.length - planets;
    const near = region.nearBody;
    return {
      level: 'planet', host: region.host, system: sys, within,
      name: 'planetary system',
      detail: `${starKind(sys.star.L, sys.star.col)} · ${planets} planet${planets === 1 ? '' : 's'}, ${moons} moon${moons === 1 ? '' : 's'}${near ? ` · beside ${near}` : ''}`,
    };
  }
  if (galaxy) {
    const g = galaxy;
    const where = e.d > g.R ? 'on the outskirts' : region.inClump ? 'in a star cluster' : g.type === 'elliptical' || g.type === 'dwarf' ? 'among its stars' : 'in the disk';
    return { level: 'star', host: g, within, name: galaxyLabel(g), detail: where };
  }
  if (group) {
    const kind = group.rich ? 'galaxy cluster' : 'galaxy group';
    return { level: 'galaxy', group, within, name: `${kind} (${group.N} galaxies)`, detail: `${gd > group.R ? 'on the outskirts' : 'inside'} · in a ${compact} supercluster` };
  }
  if (region.web >= SC.inside) return { level: 'group', within, name: 'supercluster', detail: `${compact} · between galaxy groups` };
  return { level: 'supercluster', within, name: 'void', detail: region.web < 0.1 ? 'empty, between superclusters' : region.web < 0.3 ? 'thinly scattered galaxies' : 'at the edge of a supercluster' };
}

// Does lock t still make sense where we are (scale)? It has to be the kind of thing this level
// targets, or the very place we've just come into on the way to its arrival point (you cross into
// a galaxy a moment before reaching its arrival distance, for instance).
export function lockFits(t, scale) {
  if (t.kind === 'event') return true; // events (director.js) can be locked at any level
  if (KINDS[scale.level].includes(t.kind)) return true;
  if (scale.level === 'star' && t.kind === 'galaxy') return t.id === scale.host.id;
  if (scale.level === 'galaxy' && (t.kind === 'galaxy cluster' || t.kind === 'galaxy group')) return t.id === scale.group.id;
  if (scale.level === 'planet' && t.kind === 'star') return true; // the system's own star (it's also in KINDS)
  return t.kind === 'supercluster' && scale.level === 'group'; // just crossed in: sim.js counts that as arrival
}
// What each level can lock: the next level down, plus anything deeper you can see from there.
const KINDS = {
  planet: ['planet', 'moon', 'star'],
  star: ['star', 'galaxy interior'],
  galaxy: ['galaxy'],
  group: ['galaxy cluster', 'galaxy group', 'galaxy'],
  supercluster: ['supercluster', 'galaxy cluster', 'galaxy group', 'galaxy'],
};
export const levelKinds = (level) => KINDS[level];
export { fmtDist };

function starKind(L, col) {
  if (L > 1e4) return col[2] > 0.9 ? 'blue supergiant' : 'red supergiant';
  if (L > 25 && col[2] > 0.9) return L > 3e4 ? 'O star' : 'B star';
  if (L > 40) return 'red giant';
  if (L > 5) return 'A star';
  if (L > 1.5) return 'F star';
  if (L > 0.6) return 'G star (sun-like)';
  if (L > 0.08) return 'K star';
  return 'M dwarf';
}

// The supercluster nearest the crosshair, if the view ahead (within the cone) runs into one.
let scCache = { n: 0, res: null };
function superclusterAhead(universe, ship) {
  // The search is a few thousand field samples; refresh it a few times a second, not every frame.
  if (scCache.n++ % 8 !== 0) return scCache.res;
  const f = forward(ship);
  const p = toLy(ship.pos);
  const web = (x, y, z) => universe.web(x, y, z);
  const ref = Math.abs(f[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const s1 = normalize3(cross(f, ref)), s2 = cross(f, s1);
  let best = null;
  const cone = TARGET.cone;
  for (const ring of [0, cone / 3, (2 * cone) / 3, cone]) {
    const n = ring === 0 ? 1 : Math.round(8 * (ring / (cone / 3)));
    for (let k = 0; k < n; k++) {
      if (best && ring > best.ring) break;
      const phi = (2 * Math.PI * k) / n;
      const cr = Math.cos(ring), sr = Math.sin(ring);
      const dir = [0, 1, 2].map((i) => f[i] * cr + (s1[i] * Math.cos(phi) + s2[i] * Math.sin(phi)) * sr);
      for (let d = SC.step; d < SC.maxDist; d += SC.step) {
        if (best && d >= best.d) break;
        if (web(p.x + dir[0] * d, p.y + dir[1] * d, p.z + dir[2] * d) >= SC.hit) {
          best = { dir, d, ring };
          break;
        }
      }
    }
  }
  if (!best) return (scCache.res = null);
  // Climb to the local density peak: that is "the" supercluster's centre (stable however you look at it).
  let c = [p.x + best.dir[0] * best.d, p.y + best.dir[1] * best.d, p.z + best.dir[2] * best.d];
  let w = web(...c);
  let step = 1.5e7;
  const h = 4e6;
  for (let it = 0; it < 40 && step > 2e6; it++) {
    const g = [0, 1, 2].map((i) => {
      const a = [...c], b = [...c];
      a[i] += h;
      b[i] -= h;
      return web(...a) - web(...b);
    });
    const gl = Math.hypot(...g);
    if (gl < 1e-9) break;
    const nc = c.map((x, i) => x + (g[i] / gl) * step);
    const nw = web(...nc);
    if (nw > w) {
      c = nc;
      w = nw;
    } else step *= 0.5;
  }
  // Size: how far the dense region reaches along the six axes.
  let rsum = 0;
  for (const ax of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    let r = 5e6;
    while (r < 2.5e8 && web(c[0] + ax[0] * r, c[1] + ax[1] * r, c[2] + ax[2] * r) >= SC.edge) r += 5e6;
    rsum += r;
  }
  const R = rsum / 6;
  // Arrival point: where the straight line in from the ship first reaches the supercluster's edge.
  const D = Math.hypot(c[0] - p.x, c[1] - p.y, c[2] - p.z);
  const u = [(c[0] - p.x) / D, (c[1] - p.y) / D, (c[2] - p.z) / D];
  let entry = D;
  for (let t = 0; t < D; t += 4e6) {
    if (web(p.x + u[0] * t, p.y + u[1] * t, p.z + u[2] * t) >= SC.edge) {
      entry = t;
      break;
    }
  }
  const comp = universe.compactness(...c);
  const character = comp > 0.66 ? 'dense' : comp < 0.33 ? 'spread-out' : '';
  const Q = 4e7; // centres within ~40 Mly count as the same supercluster
  return (scCache.res = {
    id: `sc:${Math.round(c[0] / Q)},${Math.round(c[1] / Q)},${Math.round(c[2] / Q)}`,
    kind: 'supercluster', label: `${character} supercluster`.trim(),
    // Superclusters are lumpy, with no sharp surface: brake toward a point deep inside, and arrive as
    // soon as you're actually in it (sim.js). entry is only used to report how far away its edge is.
    pos: fromLy(c[0], c[1], c[2]), R, standoff: 0.3 * R, edgeDist: entry,
  });
}

// Galaxies out to where they're still drawn (starfield.js draws them to ~11.5 Mly), gathered once per
// 1 Mly cell crossed rather than every frame.
const GALAXY_VIEW_CELLS = 11;
let galaxyView = { key: null, list: [] };
function galaxiesInView(universe, pos) {
  const key = `${pos.cx},${pos.cy},${pos.cz},${universe.version}`; // (version: a galaxy was added)
  if (galaxyView.key !== key) {
    const list = [];
    const R = GALAXY_VIEW_CELLS;
    for (let dx = -R; dx <= R; dx++)
      for (let dy = -R; dy <= R; dy++)
        for (let dz = -R; dz <= R; dz++) {
          if (dx * dx + dy * dy + dz * dz > (R + 0.5) * (R + 0.5)) continue;
          for (const g of universe.getCell(pos.cx + dx, pos.cy + dy, pos.cz + dz).galaxies) list.push(g);
        }
    galaxyView = { key, list };
  }
  return galaxyView.list;
}

// Candidates the crosshair could be on, at the current level. Each: { id, kind, label, pos, R, standoff }.
function* candidates(universe, ship, region, scale) {
  if (scale.level === 'planet') {
    // In a planetary system: its planets, their moons, and the star itself. Arrive at 4 radii, where a
    // planet fills about a third of the view.
    for (const e of region.bodies) yield { id: e.b.id, kind: e.b.kind, label: e.b.label, pos: e.pos, rel: e.rel, R: e.b.R, standoff: 4 * e.b.R, body: true };
    const st = region.system.star;
    yield { id: st.id, kind: 'star', label: `${starKind(st.L, st.col)} (this system's star)`, pos: st.pos, rel: region.starRel, R: region.system.starR, standoff: Math.max(10 * region.system.starR, 0.3 * Math.sqrt(st.L) * LY_PER_AU) };
    return;
  }
  // Each level offers the next level down, and anything deeper you can already see, so you can lock a
  // cluster straight from a void or a galaxy straight from a supercluster (what's actually visible is
  // decided per object in findTarget). Stars only show from inside a galaxy, so they stay at that level.
  if (scale.level === 'supercluster') {
    const sc = superclusterAhead(universe, ship);
    if (sc) yield sc;
  }
  if (scale.level === 'supercluster' || scale.level === 'group') {
    for (const grp of universe.groupsNear(ship.pos, 1)) {
      const kind = grp.rich ? 'galaxy cluster' : 'galaxy group';
      yield { id: grp.id, kind, label: `${kind} (${grp.N} galaxies)`, pos: grp.pos, R: grp.R, standoff: 1.15 * grp.R, group: grp };
    }
  }
  if (scale.level === 'supercluster' || scale.level === 'group' || scale.level === 'galaxy') {
    for (const g of galaxiesInView(universe, ship.pos)) yield { id: g.id, kind: 'galaxy', label: galaxyLabel(g), pos: g.pos, R: g.R, standoff: 1.3 * g.R, galaxy: g };
    return;
  }
  const host = scale.host;
  {
    const [a, b, c] = toGalaxyLocal(host, delta(host.pos, ship.pos));
    // Once you're at a galaxy, its places are targets too: its core, each spiral arm, its ring and points
    // around its rim (galaxyLandmarks), so you can choose where in it to go. The one you're already in
    // isn't offered.
    for (const m of galaxyLandmarks(host)) {
      const [x, y, z] = m.at;
      if (Math.hypot(a - x, b - y, c - z) < m.R) continue;
      const wx = x * host.u[0] + y * host.v[0] + z * host.n[0];
      const wy = x * host.u[1] + y * host.v[1] + z * host.n[1];
      const wz = x * host.u[2] + y * host.v[2] + z * host.n[2];
      yield {
        id: `${host.id}#${m.key}`, kind: 'galaxy interior', label: m.label,
        pos: offset(host.pos, wx, wy, wz), R: m.R, standoff: 0.5 * m.R, galaxy: host,
      };
    }
    const tiers = [
      [CHUNK, starChunk, 'n'],
      [BRIGHT_CHUNK, brightChunk, 'b'],
    ];
    for (const [size, get, tag] of tiers) {
      const i0 = Math.floor(a / size), j0 = Math.floor(b / size), k0 = Math.floor(c / size);
      for (let i = i0 - 1; i <= i0 + 1; i++)
        for (let j = j0 - 1; j <= j0 + 1; j++)
          for (let k = k0 - 1; k <= k0 + 1; k++) {
            const ch = get(host, i, j, k);
            for (let s = 0; s < ch.count; s++) {
              yield {
                star: true, tier: tag, host, ch, s, local: [ch.pos[s * 3] - a, ch.pos[s * 3 + 1] - b, ch.pos[s * 3 + 2] - c],
                id: `${host.id}/${tag}${i},${j},${k}/${s}`,
              };
            }
          }
    }
  }
}

// Fill in a star candidate's world position, size and arrival distance.
function resolveStar(c) {
  const { host: g, ch, s } = c;
  const L = ch.lum[s];
  const col = [ch.col[s * 3], ch.col[s * 3 + 1], ch.col[s * 3 + 2]];
  const [la, lb, lc] = [ch.pos[s * 3], ch.pos[s * 3 + 1], ch.pos[s * 3 + 2]];
  const wx = la * g.u[0] + lb * g.v[0] + lc * g.n[0];
  const wy = la * g.u[1] + lb * g.v[1] + lc * g.n[1];
  const wz = la * g.u[2] + lb * g.v[2] + lc * g.n[2];
  // Arrive where a planet would get Earth-like light: 1 AU scaled by sqrt(luminosity).
  const standoff = Math.max(0.3, Math.sqrt(L)) * LY_PER_AU;
  return { id: c.id, kind: 'star', label: starKind(L, col), pos: offset(g.pos, wx, wy, wz), R: 0, standoff, L };
}

// Angle off the crosshair and distance for a candidate.
function aimOf(f, dx, dy, dz) {
  const d = Math.hypot(dx, dy, dz);
  const cos = (dx * f[0] + dy * f[1] + dz * f[2]) / d;
  return { d, theta: Math.acos(Math.min(1, Math.max(-1, cos))) };
}

// Current distance and angle off the crosshair for a target, or null once it has drifted out of view.
export function track(ship, t, keep = TARGET.keep) {
  const dv = delta(ship.pos, t.pos);
  const { d, theta } = aimOf(forward(ship), dv.x, dv.y, dv.z);
  if (theta > Math.atan(t.R / d) + keep) return null; // measured from its disc's edge, like the lock zone
  return { ...t, d, theta };
}

// What the renderer is actually drawing: set by main.js to the starfield's apparent(candidate, d), which
// gives each object's on-screen brightness 0..1 (or null if it doesn't know). Without it (tests), the
// estimate below stands in.
let probe = null;
export function setVisibilityProbe(fn) {
  probe = fn;
}

// How prominent a candidate looks, 0..1 (sets its lock radius), or -1 if you can't see it at all.
// "Can you see it" comes from the renderer when it's attached: anything drawn fainter than minSeen is
// out. Prominence is by apparent size (galaxies, groups) or brightness (stars); planets and moons always
// show at least as a lit dot. Without the renderer, the same estimates also decide what's seen.
const GALAXY_FADE = [9e6, 11.5e6]; // starfield.js: the galaxies layer's farA / farB
const clamp01 = (x) => Math.min(1, Math.max(0, x));
function visibility(c, d, alpha) {
  const seen = probe ? probe(c, d) : null;
  c.seen = seen ?? null;
  const known = c.seen !== null;
  if (known && c.seen < TARGET.minSeen) return -1; // not visibly drawn
  if (c.kind === 'supercluster') return 1;
  if (c.star) {
    const flux = c.ch.lum[c.s] / (d * d);
    if (flux < TARGET.minFlux) return known ? 0 : -1;
    return clamp01(Math.log(flux / TARGET.minFlux) / Math.log(TARGET.fluxFull));
  }
  if (c.kind === 'star') return 1; // this system's own star
  let v = clamp01(Math.log(alpha / TARGET.sizeMin) / Math.log(TARGET.sizeFull / TARGET.sizeMin));
  if (!known && alpha < TARGET.sizeMin) return c.body ? 0.4 : -1;
  if (c.body) return Math.max(v, 0.4);
  if (c.kind === 'galaxy' && !known) {
    const fade = 1 - clamp01((d - GALAXY_FADE[0]) / (GALAXY_FADE[1] - GALAXY_FADE[0]));
    if (fade < 0.3) return -1;
    v *= fade;
  }
  return v;
}

// The candidate under the crosshair.
//  - Anything you can't see (too small, too faint, or beyond where it's drawn) is skipped.
//  - Each object gets a lock radius around its disc, from reachMin (barely visible) to cone (big or
//    bright); the crosshair must be inside it.
//  - Among those, score = (angle from the crosshair to the object's disc + soft + sizePenalty x its
//    angular radius) / lock radius x (distance / distance of the nearest lockable object)^distPow,
//    lowest wins. The size term means the smaller, more specific thing you're aiming right at (a
//    cluster inside a supercluster, a galaxy inside a cluster) wins over the big thing around it; and
//    the rest means the big galaxy
//    filling the view beats a faint far-off dot a little nearer the crosshair, but a dot you're aiming
//    right at beats a galaxy you're only roughly facing.
//  - The last candidate is kept unless something scores `sticky` times better (no flicker).
// prev: last frame's candidate; arrived: the last arrival, skipped until we leave it.
// report: optional array, filled with every object considered (for the lock-on debug overlay).
export function findTarget(universe, ship, region, prev, arrived, scale = scaleAt(universe, ship, region), report = null) {
  const f = forward(ship);
  let best = null, prevHit = null;
  const host = scale.host;
  const fl = host ? toGalaxyLocal(host, { x: f[0], y: f[1], z: f[2] }) : null;
  const show = 2 * TARGET.keep; // report things within this of the crosshair
  const pool = [];
  let dNear = Infinity;
  for (const c of candidates(universe, ship, region, scale)) {
    if (arrived && c.id === arrived.id) continue;
    let d, theta, alpha;
    if (c.star) {
      const [x, y, z] = c.local;
      ({ d, theta } = aimOf(fl, x, y, z));
      if (d < 1e-6) continue;
      alpha = 0;
    } else {
      const dv = c.rel ? { x: c.rel[0], y: c.rel[1], z: c.rel[2] } : delta(ship.pos, c.pos); // rel: precise, in-system
      ({ d, theta } = aimOf(f, dv.x, dv.y, dv.z));
      if (d < 1.1 * c.standoff) continue; // already there
      alpha = Math.atan(c.R / d);
    }
    const off = Math.max(0, theta - alpha);
    if (off > TARGET.cone && !(report && off < show)) continue; // cheap early out
    const vis = visibility(c, d, alpha);
    const reach = TARGET.reachMin + (TARGET.cone - TARGET.reachMin) * Math.max(vis, 0);
    const ok = vis >= 0 && off <= reach;
    const e = { c, d, theta, alpha, vis, seen: c.seen, reach, off, score: ok ? (off + TARGET.soft + TARGET.sizePenalty * alpha) / reach : Infinity };
    if (report && off < show) report.push(e);
    if (!ok) continue;
    pool.push(e);
    dNear = Math.min(dNear, d);
  }
  for (const e of pool) {
    e.score *= Math.pow(e.d / dNear, TARGET.distPow);
    if (!best || e.score < best.score) best = e;
    if (prev && e.c.id === prev.id) prevHit = e;
  }
  // Stickiness: keep last frame's pick unless the best is clearly better.
  const sameScale = prev && KINDS[scale.level].includes(prev.kind);
  if (prevHit && sameScale && best && prevHit.score <= best.score * TARGET.sticky) best = prevHit;
  if (report) {
    report.sort((a, b) => a.score - b.score || a.off - b.off);
    report.length = Math.min(report.length, 120);
    for (const e of report) {
      const t = e.c.star ? resolveStar(e.c) : e.c;
      e.id = t.id;
      e.label = t.label;
      e.pos = t.pos;
      e.rel = t.rel;
      e.status = e === best ? 'picked' : e.vis < 0 ? 'unseen' : e.off > e.reach ? 'outside' : 'eligible';
    }
  }
  if (!best) return null;
  if (best === prevHit && prev) return { ...prev, d: best.d, theta: best.theta, pos: best.c.pos ?? prev.pos, rel: best.c.rel ?? prev.rel };
  const t = best.c.star ? resolveStar(best.c) : best.c;
  return { id: t.id, kind: t.kind, label: t.label, pos: t.pos, rel: t.rel, R: t.R, standoff: t.standoff, body: !!t.body, d: best.d, theta: best.theta };
}

// Distance along the line from the ship to a supercluster's centre until you're inside it. Superclusters
// are lumpy, and the large-scale mask cuts sharp edges into them, so this depends on the direction you
// come from and is re-measured as you fly (every few frames; stored on the target).
function edgeAlong(universe, ship, t) {
  if (t._edgeN === undefined || t._edgeN++ % 6 === 0) {
    const p = toLy(ship.pos), c = toLy(t.pos);
    const D = Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z);
    const u = [(c.x - p.x) / D, (c.y - p.y) / D, (c.z - p.z) / D];
    const step = Math.max(1e6, D / 250);
    let edge = D;
    for (let s = 0; s < D; s += step)
      if (universe.web(p.x + u[0] * s, p.y + u[1] * s, p.z + u[2] * s) >= SC.inside) {
        edge = s;
        break;
      }
    t._edge = edge;
    t._edgeD = D;
  }
  // Between re-measurements, assume we've been closing straight in.
  return Math.max(0, t._edge - (t._edgeD - t.d));
}

// Speed cap toward the target: falls in proportion to the distance still to go. For a supercluster that's
// the distance to its edge along your line, plus a little so you keep moving until you're actually in.
export function arrivalCap(target, universe, ship) {
  if (target.kind === 'supercluster') return TARGET.arriveK * (edgeAlong(universe, ship, target) + 3e6);
  // planets and moons: a quicker approach, so hopping around a system doesn't drag
  const k = target.body ? TARGET.arriveK * TARGET.bodyArriveBoost : TARGET.arriveK;
  return k * Math.max(target.d - target.standoff, 0);
}
