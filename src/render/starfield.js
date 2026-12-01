// Level of detail by scale, all drawn from sim data:
//  haze      - unresolved glow of the cosmic web (superclusters seen from outside), same radius
//  clusters  - galaxy groups and rich clusters; both reach ~70 Mly in voids, ~290 Mly near a supercluster
//  galaxies  - one sprite per galaxy within ~12 million ly (rebuilt per cell)
//  clouds    - glow blobs for up to 3 galaxies you are close to (crossfades with their sprites)
//  bright    - luminous stars (O, B, giants) out to ~1300 ly inside or near a galaxy (per 400 ly chunk)
//  stars     - individual ordinary stars around the ship when slow inside a galaxy (per 20 ly chunk)

import { delta, length, toLy } from '../sim/coords.js';
import { SUPER } from '../sim/universe.js';
import { CHUNK, BRIGHT_CHUNK, LY_PER_SUN_RADIUS, starChunk, brightChunk, galaxyCloud, DISK_TYPES, toGalaxyLocal, fromGalaxyLocal } from '../sim/galaxy.js';
import { PointLayer, focusBrightness } from './pointLayer.js';
import { mulberry32, hash, gaussian, randomUnit } from '../sim/rng.js';
import { cross, normalize3 } from '../sim/vec.js';

const GALAXY_RADIUS_CELLS = 13;
const CLUSTER_RADIUS_SUPER = 3;
const HAZE_SPACING = 1.4e7; // ly between web-haze samples
const HAZE_RADIUS = 2.6e8;
// Superclusters only reveal themselves as you approach. Out in a void the haze and groups are cut off
// at a short range (REVEAL_FAR_MIN), so a distant supercluster's size can't be read off. Once the ship
// is near or inside one, the range opens to REVEAL_FAR_MAX and the whole supercluster unfolds.
const REVEAL_FAR_MIN = 0.55e8;
const REVEAL_FAR_MAX = 2.35e8;
const REVEAL_PROBE = 3.5e7; // how far around the ship to feel for supercluster
const REVEAL_RATE = 1.2; // 1/s easing as the reveal opens
const REVEAL_FADE = 0.2; // 1/s easing as it closes: slow, so thin patches inside a supercluster don't flicker
const HAZE_SB = 0.032;
const STAR_RADIUS_CHUNKS = 3;
const BRIGHT_RADIUS_CHUNKS = 3; // bright stars: 3 x 400 ly around the ship
// The chunk offsets within a radius, nearest first: if a layer ever fills up, it's the farthest stars
// that are left out, not whichever chunks happened to come last.
const nearestFirst = new Map();
function chunksNearestFirst(R) {
  let list = nearestFirst.get(R);
  if (list) return list;
  list = [];
  for (let i = -R; i <= R; i++)
    for (let j = -R; j <= R; j++)
      for (let k = -R; k <= R; k++) if (i * i + j * j + k * k <= (R + 0.5) * (R + 0.5)) list.push([i, j, k]);
  list.sort((p, q) => p[0] ** 2 + p[1] ** 2 + p[2] ** 2 - (q[0] ** 2 + q[1] ** 2 + q[2] ** 2));
  nearestFirst.set(R, list);
  return list;
}
// Star brightness goes as flux^stretch; tuned by eye so the sky inside a galaxy is rich but not white.
// Brightness of everything outside your focus, per level (1 = no dimming). See updateFocus.
const FOCUS_DIM = {
  supercluster: { haze: 1, clusters: 1, galaxies: 1, clouds: 1 }, // out in a void: nothing to focus on
  group: { haze: 1, clusters: 0.35, galaxies: 1, clouds: 1 }, // in a supercluster
  galaxy: { haze: 0.3, clusters: 0.3, galaxies: 0.3, clouds: 0.45 }, // at a galaxy cluster or group
  star: { haze: 0.12, clusters: 0.15, galaxies: 0.18, clouds: 0.25 }, // at or in a galaxy
  planet: { haze: 0.1, clusters: 0.12, galaxies: 0.15, clouds: 0.25 }, // in a planetary system
};
// Changes of focus (crossing into a new level, locking or dropping a target) fade over this long,
// starting gently and speeding up (ease-in), then settling.
const FOCUS_FADE_S = 2.5;
const focusEase = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(2 - 2 * x, 3) / 2);
// Distance-based focus: with a target locked, what will be background once you get there dims
// gradually as you close in, starting this many of the target's radii out (from its arrival point)
// and reaching the next level's dimming on arrival. Kinds not listed don't change the focus.
const FOCUS_APPROACH = { supercluster: 3, 'galaxy cluster': 20, 'galaxy group': 20, galaxy: 60 };
// Within ~1500 of its own radii a star's point fades out and planets.js draws it as a sphere with a
// corona instead (by 300 radii the sphere is several pixels across and the corona much more).
const STAR_HANDOFF = { nearA: 300, nearB: 1500 };
const STAR_LOOK = { gain: 3e6, stretch: 0.5, minPx: 2.6, star: true };
const MAX_CLOUDS = 3;
const SHAPE = { spiral: 0, elliptical: 1, dwarf: 2, barred: 3, lenticular: 4, ring: 5, irregular: 6, peculiar: 7 };

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// The far-away sprite can't draw arm segments one by one; summarise them as an arm count plus
// a "flocculence" that breaks the pattern up.
function spriteArms(g) {
  const A = g.traits.arm;
  if (!A) return g.arms;
  if (A.style === 'flocculent') return 5;
  return Math.max(2, A.segs.filter((s) => s.s > 0.45 && s.r1 - s.r0 > 0.5).length);
}

function spriteTraits(g) {
  const T = g.traits;
  if (DISK_TYPES.has(g.type)) {
    const flocc = !T.arm ? 0 : T.arm.style === 'flocculent' ? 1 : T.arm.style === 'multi' ? 0.45 : 0.1;
    return [T.h, flocc, T.sfr, T.lop];
  }
  if (g.type === 'elliptical' || g.type === 'dwarf') return [T.core, 0, 0, 0];
  return [T.elong, T.elongPhi, Math.min(1, T.starburst / 1.6), 0];
}

export function createStarfield(scene, universe) {
  // Unresolved glow of the cosmic web itself; vanishes once you are inside it (nearA/nearB in sizes).
  const haze = new PointLayer(scene, { capacity: 40000, gain: 1, minPx: 2, maxPx: 600, nearA: 1.5, nearB: 4, farA: REVEAL_FAR_MIN, farB: REVEAL_FAR_MIN * 1.3 });
  const clusters = new PointLayer(scene, { capacity: 200000, focus: true, gain: 2.5, minPx: 1.5, maxPx: 220, nearA: 0.4, nearB: 1.5, farA: REVEAL_FAR_MIN * 1.3, farB: REVEAL_FAR_MIN * 1.7 });
  const galaxies = new PointLayer(scene, { capacity: 20000, galaxy: true, focus: true, gain: 0.9, minPx: 1.5, maxPx: 400, nearA: 8, nearB: 16, farA: 9e6, farB: 11.5e6 });
  const clouds = [];
  // [glow left at the centre, from r, to r (x R)]: see updateClouds
  const INNER_GLOW = [0.24, 0.1, 1.1];
  for (let i = 0; i < MAX_CLOUDS; i++)
    clouds.push({
      layer: new PointLayer(scene, { capacity: 70000, gain: 0.09, minPx: 1.2, maxPx: 400, nearA: 0.7, nearB: 3 }),
      // Dust drawn after the glow (renderOrder 1) and before stars (2), absorbing instead of adding.
      dust: new PointLayer(scene, { capacity: 16000, absorb: true, renderOrder: 1, gain: 0.25, minPx: 1.2, maxPx: 300, nearA: 0.7, nearB: 3 }),
      galaxy: null,
    });
  // Both star tiers share one brightness scale (STAR_LOOK), so a giant 1000 ly away and a sun 20 ly away
  // compare honestly; the square-root stretch lets faint and brilliant stars share the screen.
  const stars = new PointLayer(scene, { capacity: 160000, cpu: true, renderOrder: 2, ...STAR_LOOK, maxPx: 220, ...STAR_HANDOFF, farA: 45, farB: 60 });
  const bright = new PointLayer(scene, { capacity: 120000, cpu: true, renderOrder: 2, ...STAR_LOOK, maxPx: 220, ...STAR_HANDOFF, farA: 1050, farB: 1300 });

  let clusterKey = null;
  let reveal = 0;
  let lastT = 0;
  const PROBES = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
    [0.58, 0.58, 0.58], [-0.58, -0.58, -0.58], [0.58, -0.58, 0.58], [-0.58, 0.58, -0.58]];

  // 0 = deep in a void, 1 = at or inside a supercluster. Eased so the view opens up smoothly.
  function updateReveal(ship, snap) {
    const p = toLy(ship);
    // Hysteresis: once revealed, feel for supercluster twice as far out before letting go.
    const probe = REVEAL_PROBE * (1 + reveal);
    let w = 0;
    for (const d of PROBES) w = Math.max(w, universe.web(p.x + d[0] * probe, p.y + d[1] * probe, p.z + d[2] * probe));
    const target = smoothstep(0.15, 0.7, w);
    const now = performance.now();
    const dt = lastT ? Math.min(0.2, (now - lastT) / 1000) : 0;
    lastT = now;
    const rate = target > reveal ? REVEAL_RATE : REVEAL_FADE;
    reveal = snap ? target : reveal + (target - reveal) * (1 - Math.exp(-rate * dt));
    const far = REVEAL_FAR_MIN + (REVEAL_FAR_MAX - REVEAL_FAR_MIN) * reveal;
    haze.setUniform('uFarA', far);
    haze.setUniform('uFarB', far * 1.3);
    clusters.setUniform('uFarA', far * 1.1);
    clusters.setUniform('uFarB', far * 1.35);
    stats.reveal = reveal;
  }
  let galaxyAnchor = null;
  let galaxyVersion = universe.version; // a galaxy added to the universe (a merger) means rebuilding
  let starKey = null;
  let brightKey = null;
  const stats = { clusters: 0, galaxies: 0, clouds: 0, stars: 0 };

  // Web haze: soft blobs on a jittered lattice wherever the web is dense, so a supercluster reads as a
  // glowing, irregular cloud from outside. Dense superclusters give a compact, high-contrast, warmer
  // glow; spread ones a broad, dim, bluish wash. Lattice is in absolute coordinates, so it never shifts.
  function rebuildHaze(ship) {
    haze.begin(ship);
    const here = toLy(ship);
    const S = HAZE_SPACING;
    const n = Math.ceil(HAZE_RADIUS / S);
    const i0 = Math.floor(here.x / S), j0 = Math.floor(here.y / S), k0 = Math.floor(here.z / S);
    for (let i = i0 - n; i <= i0 + n; i++)
      for (let j = j0 - n; j <= j0 + n; j++)
        for (let k = k0 - n; k <= k0 + n; k++) {
          const rng = mulberry32(hash(0x4a2e, i, j, k));
          const X = (i + rng()) * S, Y = (j + rng()) * S, Z = (k + rng()) * S;
          const dx = X - here.x, dy = Y - here.y, dz = Z - here.z;
          if (dx * dx + dy * dy + dz * dz > HAZE_RADIUS * HAZE_RADIUS) continue;
          const w = universe.web(X, Y, Z);
          if (w < 0.3) continue;
          const c = universe.compactness(X, Y, Z);
          const sb = HAZE_SB * Math.pow(w, 1.5 + 3 * c) * (0.35 + 1.0 * c) * (0.6 + 0.8 * rng());
          const size = S * (0.7 + 0.8 * rng()) * (1.25 - 0.4 * c);
          const t = 0.5 + 0.5 * c; // warmer where dense (more old, red galaxies)
          haze.push(dx, dy, dz, 0.7 + 0.25 * t, 0.78 + 0.08 * t, 1.0 - 0.15 * t, size, sb);
        }
    haze.end();
    stats.haze = haze.count;
  }

  // Each group or cluster is drawn as a lumpy swarm of faint sub-clumps, not one round sprite:
  // real clusters are irregular, often stretched along the filament they sit on, and have uneven,
  // sometimes double cores. Shape, size, lumpiness and colour are all seeded per group so they never change.
  function rebuildClusters(ship) {
    clusters.begin(ship);
    clusterRefs.length = 0;
    groupPieces.clear();
    for (const g of universe.groupsNear(ship, CLUSTER_RADIUS_SUPER)) {
      const d = delta(ship, g.pos);
      const rng = mulberry32(hash(0x5c1, g.pos.cx, g.pos.cy, g.pos.cz, Math.floor(g.pos.x), Math.floor(g.pos.y)));
      // Elongation axis (the filament) and how stretched / flattened the group is.
      const ax = randomUnit(rng);
      const stretch = 1.2 + 2.3 * rng();
      const flatten = 0.4 + 0.6 * rng();
      const side = normalize3(cross(ax, Math.abs(ax[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const up = cross(ax, side);
      // A few sub-centres: cores, infalling subgroups. Rich clusters get more.
      const nSub = g.rich ? 3 + Math.floor(rng() * 5) : 1 + Math.floor(rng() * 3);
      const subs = [];
      for (let k = 0; k < nSub; k++) {
        const t = k === 0 ? 0 : gaussian(rng) * 0.6;
        subs.push({ t, o1: gaussian(rng) * 0.25, o2: gaussian(rng) * 0.25 * flatten, w: k === 0 ? 1 : 0.2 + 0.8 * rng(), s: 0.15 + 0.3 * rng() });
      }
      const wsum = subs.reduce((a, b) => a + b.w, 0);
      // Colour: mostly a cool blue-white glow; rich clusters a little warmer but never orange.
      const warm = (g.rich ? 0.35 : 0.1) + 0.2 * rng();
      const base = [0.72 + 0.25 * warm, 0.8 + 0.08 * warm, 1.0 - 0.2 * warm];
      // Far groups are unresolved anyway: fewer, bigger pieces keep the point count down.
      const far = Math.hypot(d.x, d.y, d.z) > 1.5e8;
      const K = far ? (g.rich ? 6 : 2) : g.rich ? 28 : 8;
      // Total brightness kept roughly as before; individual pieces are much fainter.
      const sbTotal = (0.012 * g.N) / ((g.R / 1e6) * (g.R / 1e6)) * (g.rich ? 1 : 0.4) * (0.5 + rng());
      for (let i = 0; i < K; i++) {
        let w = rng() * wsum, sub = subs[0];
        for (const sc of subs) if ((w -= sc.w) <= 0) { sub = sc; break; }
        const R = g.R;
        const a = (sub.t * stretch + gaussian(rng) * sub.s * stretch) * R;
        const b = (sub.o1 + gaussian(rng) * sub.s) * R;
        const c = (sub.o2 + gaussian(rng) * sub.s * flatten) * R;
        const x = d.x + a * ax[0] + b * side[0] + c * up[0];
        const y = d.y + a * ax[1] + b * side[1] + c * up[1];
        const z = d.z + a * ax[2] + b * side[2] + c * up[2];
        const size = R * (0.12 + 0.3 * rng());
        const jit = 0.9 + 0.2 * rng();
        // Flux ~ sb * size^2; split the group's flux across pieces, brighter ones near the main core.
        const sb = (sbTotal * R * R) / (K * size * size) * (0.3 + 1.4 * rng() * rng());
        if (clusters.push(x, y, z, base[0] * jit, base[1] * jit, Math.min(1, base[2] * jit), size, sb)) {
          clusterRefs.push(g);
          if (!groupPieces.has(g.id)) groupPieces.set(g.id, []);
          groupPieces.get(g.id).push(clusters.count - 1);
        }
      }
    }
    clusters.end();
    stats.clusters = clusters.count;
  }

  function rebuildGalaxies(ship) {
    const anchor = { cx: ship.cx, cy: ship.cy, cz: ship.cz, x: 0, y: 0, z: 0 };
    galaxies.begin(anchor);
    galaxyRefs.length = 0;
    galaxyIndex.clear();
    const R = GALAXY_RADIUS_CELLS;
    for (let dx = -R; dx <= R; dx++)
      for (let dy = -R; dy <= R; dy++)
        for (let dz = -R; dz <= R; dz++) {
          if (dx * dx + dy * dy + dz * dz > (R + 0.5) * (R + 0.5)) continue;
          for (const g of universe.getCell(ship.cx + dx, ship.cy + dy, ship.cz + dz).galaxies) {
            const d = delta(anchor, g.pos);
            if (galaxies.push(d.x, d.y, d.z, g.color[0], g.color[1], g.color[2], g.R, g.sb)) {
              galaxyRefs.push(g);
              galaxyIndex.set(g.id, galaxies.count - 1);
              galaxies.pushShape(g.n, g.u, SHAPE[g.type], spriteArms(g), g.twist, DISK_TYPES.has(g.type) ? g.stage : g.flat, g.traits.bulge ?? g.bulge, g.bar, g.ring, g.dust, spriteTraits(g), g.traits.tint);
            }
          }
        }
    galaxies.end();
    galaxyAnchor = anchor;
    stats.galaxies = galaxies.count;
  }

  function fillCloud(slot, g) {
    const c = galaxyCloud(g);
    const L = slot.layer;
    L.begin(g.pos);
    for (let i = 0; i < c.count; i++) L.push(c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2], c.col[i * 3], c.col[i * 3 + 1], c.col[i * 3 + 2], c.size[i], c.sb[i]);
    L.end();
    const D = slot.dust, dc = c.dust;
    D.begin(g.pos);
    for (let i = 0; i < dc.count; i++) D.push(dc.pos[i * 3], dc.pos[i * 3 + 1], dc.pos[i * 3 + 2], dc.col[i * 3], dc.col[i * 3 + 1], dc.col[i * 3 + 2], dc.size[i], dc.sb[i]);
    D.end();
    slot.galaxy = g;
  }

  function updateClouds(ship, region) {
    const want = region.galaxies
      .filter(({ g, d }) => d < Math.min(20 * g.R, 1.9e6))
      .sort((a, b) => a.d / a.g.R - b.d / b.g.R)
      .slice(0, MAX_CLOUDS);
    const wantIds = new Set(want.map((e) => e.g.id));
    for (const slot of clouds) if (slot.galaxy && !wantIds.has(slot.galaxy.id)) slot.galaxy = null;
    for (const { g } of want) {
      if (clouds.some((s) => s.galaxy && s.galaxy.id === g.id)) continue;
      const free = clouds.find((s) => !s.galaxy);
      if (free) fillCloud(free, g);
    }
    stats.clouds = 0;
    for (const slot of clouds) {
      if (!slot.galaxy) {
        slot.layer.opacity = 0;
        slot.dust.opacity = 0;
        continue;
      }
      const g = slot.galaxy;
      const d = length(delta(ship, g.pos));
      slot.layer.opacity = 1 - smoothstep(10 * g.R, 20 * g.R, d);
      slot.dust.opacity = slot.layer.opacity;
      // Inside a galaxy its glow surrounds you and piles up (additive) into flat white, washing out its
      // colours and anything happening in it (a supernova). Turn the glow down the deeper in you are,
      // so the core stays warm gold and the arms blue rather than a white-out.
      slot.layer.opacity *= INNER_GLOW[0] + (1 - INNER_GLOW[0]) * smoothstep(INNER_GLOW[1] * g.R, INNER_GLOW[2] * g.R, d);
      stats.clouds++;
    }
  }

  // ---- focus: dim everything at or above the scale of what you're in ----
  // In a galaxy, its stars and the galaxy itself stay bright; other galaxies, clusters and the
  // supercluster glow fade back. In a cluster, its galaxies stay bright; other clusters fade. In a
  // supercluster, its own groups stay bright; void groups and other superclusters' groups fade.
  // Two dimmings are worked out and the stronger one wins, point by point:
  //  - by level: FOCUS_DIM for where you are now (scaleAt);
  //  - by distance: with a target locked, a slide from the level dimming to the focus you'll have
  //    once you arrive, following the log of the distance still to go (so it deepens steadily).
  // Far from a target the two agree; closing in, the distance dimming takes over, so by the time you
  // cross into the next level it's already dimmed and there's nothing left to jump. (Where arriving
  // would brighten something, the level dimming wins until you actually get there.)
  // Any sudden change (new level, lock, unlock) fades from what was on screen over FOCUS_FADE_S.
  const clusterRefs = []; // group of each point in `clusters`
  const groupPieces = new Map(); // group id -> its point indices in `clusters`
  const galaxyIndex = new Map(); // galaxy id -> its point index in `galaxies`
  const galaxyRefs = []; // galaxy of each point in `galaxies`
  const NO_DIM = { haze: 1, clusters: 1, galaxies: 1, clouds: 1 };
  let focusKey = null;
  let fadeT0 = -Infinity; // performance.now() when the current fade began
  let focusNow = { level: 'supercluster' };
  let focusTgt = null;
  let focusW = 0;
  let focusMix = 1;
  const haze0 = { from: 1 };

  function inFocusGalaxy(g, f) {
    if (f.level === 'star' || f.level === 'planet') return g.id === f.host.id;
    if (f.level === 'galaxy') return length(delta(g.pos, f.group.pos)) < 1.4 * f.group.R;
    return true;
  }
  function inFocusGroup(grp, f) {
    if (f.level === 'star' || f.level === 'planet') return false;
    if (f.level === 'galaxy') return grp.id === f.group.id;
    if (f.level === 'group') return !grp.loose && universe.webAt(grp.pos) >= 0.45;
    return true;
  }
  // The focus you'll have on arriving at target t (null: arriving there doesn't change it).
  function targetFocus(t) {
    if (!t || !FOCUS_APPROACH[t.kind]) return null;
    if (t.kind === 'supercluster') return { level: 'group' };
    if (t.kind === 'galaxy') return { level: 'star', host: t };
    return { level: 'galaxy', group: t }; // a cluster or group: id, pos and R are all that's needed
  }
  // 0 far from the target -> 1 at its arrival point, eased, linear in log(distance still to go).
  function approachWeight(t) {
    const togo = t.kind === 'supercluster'
      ? t._edge !== undefined ? t._edge - (t._edgeD - t.d) : t.d - t.R // to its edge along your line
      : t.d - t.standoff;
    const start = FOCUS_APPROACH[t.kind] * t.R;
    const end = t.kind === 'supercluster' ? 0.02 * t.R : 0.1 * t.standoff;
    const u = Math.log(start / Math.max(togo, end)) / Math.log(start / end);
    return focusEase(Math.min(1, Math.max(0, u)));
  }

  function setFocusUniforms() {
    const dn = FOCUS_DIM[focusNow.level], dt = focusTgt ? FOCUS_DIM[focusTgt.level] : NO_DIM;
    for (const [layer, name] of [[clusters, 'clusters'], [galaxies, 'galaxies']]) {
      layer.setUniform('uDim', dn[name]);
      layer.setUniform('uDimT', dt[name]);
      layer.setUniform('uW', focusW);
      layer.setUniform('uMix', focusMix);
    }
  }
  function applyFocusFlags() {
    const ft = focusTgt;
    for (let i = 0; i < clusters.count; i++) {
      const grp = clusterRefs[i];
      clusters.setFocus(i, inFocusGroup(grp, focusNow) ? 1 : 0, !ft || inFocusGroup(grp, ft) ? 1 : 0);
    }
    for (let i = 0; i < galaxies.count; i++) {
      const g = galaxyRefs[i];
      galaxies.setFocus(i, inFocusGalaxy(g, focusNow) ? 1 : 0, !ft || inFocusGalaxy(g, ft) ? 1 : 0);
    }
  }
  // Scalar version for the haze (always background) and the close-up glow clouds (one flag each).
  function scalarGoal(name, now, atTarget) {
    const dt = focusTgt ? FOCUS_DIM[focusTgt.level][name] : 1;
    return focusBrightness(FOCUS_DIM[focusNow.level][name], now ? 1 : 0, dt, atTarget ? 1 : 0, focusW);
  }
  const cloudFlags = (slot) => [inFocusGalaxy(slot.galaxy, focusNow), !focusTgt || inFocusGalaxy(slot.galaxy, focusTgt)];
  const shown = (from, goal) => from + (goal - from) * focusMix;

  function updateFocus(state, rebuilt) {
    const f = state.scale || { level: 'supercluster' };
    const t = state.target;
    const tf = targetFocus(t);
    const key = f.level + ':' + (f.host ? f.host.id : f.group ? f.group.id : '') + '|' + (tf ? t.id : '');
    const now = performance.now();
    const changed = key !== focusKey;
    if (changed) {
      // Freeze what's on screen, switch to the new focus, and fade from there.
      const first = focusKey === null;
      if (!rebuilt) {
        clusters.focusSnapshot();
        galaxies.focusSnapshot();
      }
      haze0.from = shown(haze0.from, scalarGoal('haze', false, false));
      for (const slot of clouds) if (slot.galaxy && slot.focusOf === slot.galaxy) slot.focusFrom = shown(slot.focusFrom, scalarGoal('clouds', ...cloudFlags(slot)));
      focusNow = f;
      focusTgt = tf;
      focusW = tf ? approachWeight(t) : 0;
      applyFocusFlags();
      fadeT0 = first ? -Infinity : now; // after a teleport, just be there
      focusKey = key;
    } else if (rebuilt) applyFocusFlags();
    focusW = tf ? approachWeight(t) : 0;
    focusMix = focusEase(Math.min(1, (now - fadeT0) / 1000 / FOCUS_FADE_S));
    setFocusUniforms();
    if (rebuilt) {
      // Newly built points have no history: put them straight at their goal.
      clusters.focusSettle();
      galaxies.focusSettle();
    }
    if (changed || rebuilt) {
      clusters.focusDone();
      galaxies.focusDone();
    }

    haze.opacity = shown(haze0.from, scalarGoal('haze', false, false));
    // Close-up glow clouds: the focus galaxy (or the cluster's galaxies) stay bright.
    for (const slot of clouds) {
      if (!slot.galaxy) continue;
      const goal = scalarGoal('clouds', ...cloudFlags(slot));
      if (slot.focusOf !== slot.galaxy) {
        slot.focusOf = slot.galaxy; // just loaded: no fade
        slot.focusFrom = goal;
      }
      const b = shown(slot.focusFrom, goal);
      slot.layer.opacity *= b;
      slot.dust.opacity *= b;
    }
    stats.focus = f.level + (tf ? ` -> ${tf.level} (${Math.round(focusW * 100)}%)` : '');
  }

  function rebuildStars(host, i0, j0, k0) {
    stars.begin(host.pos);
    const tmp = [0, 0, 0];
    fill: for (const [di, dj, dk] of chunksNearestFirst(STAR_RADIUS_CHUNKS)) {
      const ch = starChunk(host, i0 + di, j0 + dj, k0 + dk);
      for (let s = 0; s < ch.count; s++) {
        fromGalaxyLocal(host, ch.pos[s * 3], ch.pos[s * 3 + 1], ch.pos[s * 3 + 2], tmp, 0);
        const rad = ch.rad[s];
        if (!stars.push(tmp[0], tmp[1], tmp[2], ch.col[s * 3], ch.col[s * 3 + 1], ch.col[s * 3 + 2], rad * LY_PER_SUN_RADIUS, ch.lum[s] / (rad * rad))) break fill;
      }
    }
    stars.end();
    stats.stars = stars.count;
  }

  function rebuildBright(g, i0, j0, k0) {
    bright.begin(g.pos);
    const tmp = [0, 0, 0];
    fill: for (const [di, dj, dk] of chunksNearestFirst(BRIGHT_RADIUS_CHUNKS)) {
      const ch = brightChunk(g, i0 + di, j0 + dj, k0 + dk);
      for (let s = 0; s < ch.count; s++) {
        fromGalaxyLocal(g, ch.pos[s * 3], ch.pos[s * 3 + 1], ch.pos[s * 3 + 2], tmp, 0);
        const rad = ch.rad[s];
        if (!bright.push(tmp[0], tmp[1], tmp[2], ch.col[s * 3], ch.col[s * 3 + 1], ch.col[s * 3 + 2], rad * LY_PER_SUN_RADIUS, ch.lum[s] / (rad * rad))) break fill;
      }
    }
    bright.end();
    stats.bright = bright.count;
  }

  // Bright stars switch on as you enter a galaxy's outer disk and stay on at any speed inside it.
  function updateBright(ship, region) {
    const e = region.nearestGalaxy;
    const g = e && e.d < 1.4 * e.g.R ? e.g : null;
    if (!g) {
      bright.opacity = 0;
      if (brightKey) {
        brightKey = null;
        bright.clear();
        stats.bright = 0;
      }
      return;
    }
    const [a, b, c] = toGalaxyLocal(g, delta(g.pos, ship));
    const i0 = Math.floor(a / BRIGHT_CHUNK), j0 = Math.floor(b / BRIGHT_CHUNK), k0 = Math.floor(c / BRIGHT_CHUNK);
    const key = g.id + ':' + i0 + ',' + j0 + ',' + k0;
    if (key !== brightKey) {
      rebuildBright(g, i0, j0, k0);
      brightKey = key;
    }
    bright.opacity = 1 - smoothstep(1.15 * g.R, 1.4 * g.R, e.d);
  }

  function updateStars(ship, region, speed) {
    // Individual stars only make sense at star-scale speeds; above that the cloud carries the view.
    const fade = 1 - smoothstep(Math.log10(40), Math.log10(900), Math.log10(Math.max(speed, 1e-9)));
    const host = region.host;
    if (!host || fade <= 0) {
      stars.opacity = 0;
      if (!host) {
        starKey = null;
        stars.clear();
        stats.stars = 0;
      }
      return;
    }
    const [a, b, c] = toGalaxyLocal(host, delta(host.pos, ship));
    const i0 = Math.floor(a / CHUNK), j0 = Math.floor(b / CHUNK), k0 = Math.floor(c / CHUNK);
    const key = host.id + ':' + i0 + ',' + j0 + ',' + k0;
    if (key !== starKey) {
      rebuildStars(host, i0, j0, k0);
      starKey = key;
    }
    stars.opacity = fade;
  }

  // ---- what can the player actually see? (lock-on only offers things that are drawn visibly) ----
  // Returns the on-screen brightness (0..1, the shaders' alpha) of a lock-on candidate as it's drawn
  // right now, or null for things this doesn't cover (planets and moons: planets.js always shows them).
  function apparent(c, d) {
    if (c.kind === 'supercluster') {
      // Seen as haze and cluster glow, which are cut off beyond the reveal range: is its near edge drawn?
      const edge = Math.max(0, c.edgeDist ?? d);
      const fadeAt = (L) => 1 - smoothstep(L.material.uniforms.uFarA.value, L.material.uniforms.uFarB.value, edge);
      return Math.max(fadeAt(haze), fadeAt(clusters));
    }
    if (c.group) {
      // Its most noticeable piece (a scatter of specks too faint to see on their own doesn't add up to
      // something you can see).
      let a = 0;
      for (const i of groupPieces.get(c.group.id) || []) a = Math.max(a, clusters.apparent(d, clusters.sizes[i], clusters.sbs[i], i));
      return a;
    }
    if (c.galaxy) {
      // The sprite from afar, the close-up glow cloud when near.
      const g = c.galaxy;
      const gi = galaxyIndex.get(g.id);
      let a = gi === undefined ? 0 : galaxies.apparent(d, g.R, g.sb, gi);
      for (const slot of clouds) if (slot.galaxy && slot.galaxy.id === g.id) a = Math.max(a, slot.layer.opacity);
      return a;
    }
    if (c.star) {
      // Near-tier stars are drawn by `stars` (which fades out at speed), bright ones by `bright`.
      // Unresolved, a star's look depends only on luminosity and distance, so the radius here is moot.
      const L = c.tier === 'n' ? stars : bright;
      return L.apparent(d, LY_PER_SUN_RADIUS, c.ch.lum[c.s]);
    }
    return null;
  }

  return {
    stats,
    apparent,
    clouds, // exposed for console debugging
    layers: { haze, clusters, galaxies, bright, stars }, // exposed for console tuning
    focusDim: FOCUS_DIM, // console: view.starfield.focusDim.star.galaxies = 0.3
    update(state, pxPerRad) {
      const ship = state.ship.pos;
      const sKey = Math.floor(ship.cx / SUPER) + ',' + Math.floor(ship.cy / SUPER) + ',' + Math.floor(ship.cz / SUPER);
      updateReveal(ship, clusterKey === null);
      let rebuilt = false;
      if (sKey !== clusterKey) {
        rebuildClusters(ship);
        rebuildHaze(ship);
        clusterKey = sKey;
        rebuilt = true;
      }
      if (universe.version !== galaxyVersion) {
        galaxyVersion = universe.version;
        galaxyAnchor = null;
      }
      if (!galaxyAnchor || Math.max(Math.abs(ship.cx - galaxyAnchor.cx), Math.abs(ship.cy - galaxyAnchor.cy), Math.abs(ship.cz - galaxyAnchor.cz)) >= 1) {
        rebuildGalaxies(ship);
        rebuilt = true;
      }
      updateClouds(ship, state.region);
      updateFocus(state, rebuilt);
      updateBright(ship, state.region);
      updateStars(ship, state.region, state.ship.speed);

      haze.update(ship, pxPerRad);
      clusters.update(ship, pxPerRad);
      galaxies.update(ship, pxPerRad);
      for (const slot of clouds) {
        slot.layer.update(ship, pxPerRad);
        slot.dust.update(ship, pxPerRad);
      }
      bright.update(ship, pxPerRad);
      stars.update(ship, pxPerRad);
    },
    // Forget everything (after a teleport).
    reset() {
      clusterKey = null;
      galaxyAnchor = null;
      starKey = null;
      brightKey = null;
      focusKey = null; // snap the dimming to the new place instead of fading
      for (const slot of clouds) slot.galaxy = null;
    },
  };
}

