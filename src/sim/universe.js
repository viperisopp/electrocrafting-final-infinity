// The procedural universe, generated on demand from a world seed.
//
// Two grids:
//  - cells (1 million ly): each cell's galaxies come from hash(cell, seed).
//  - supercells (SUPER cells = 100 million ly): decide the large-scale structure.
//    A smooth "cosmic web" noise field says where superclusters and voids are;
//    each supercell places galaxy groups and rich clusters where the web is dense,
//    and those raise the galaxy density of the cells around them.
//    A second, larger-scale "compactness" field gives each supercluster its own character:
//    dense ones (Shapley-like) have steep cores packed with rich clusters; spread ones
//    (Laniakea-like) are broad, gentle and made of many loose groups and field galaxies.
//    Voids are not empty: lone galaxies, faint strands of galaxies and the odd loose group live there.
// regionAt(pos) classifies where the ship is and returns the speed cap for it.

import { CELL, LY_PER_AU, delta, length, cellKey, normalize } from './coords.js';
import { mulberry32, hash, poisson } from './rng.js';
import { makeGalaxy, toGalaxyLocal, nearestStar, starRecord } from './galaxy.js';

export const SUPER = 100; // cells per supercell edge
const FIELD_DENSITY = 0.002; // mean galaxies per cell outside groups
const GROUP_CANDIDATES = 70; // per supercell at average compactness; most are rejected in voids
// Supercluster spacing: a mask noise this coarse decides which regions may host superclusters at all.
export const MASK_SCALE = 2.2e8;
const MASK_LO = 0.54, MASK_HI = 0.64;
const VOID_FLOOR = 0.5; // field galaxies in the emptiest void, as a fraction of FIELD_DENSITY
const VOID_GROUP_CANDIDATES = 14; // per supercell: small loose groups that live in voids
const BOOST_REACH = 7; // max cells a group's boost can spill past its supercell

// Every scale has a speed range: the minimum is for exploring what is right around you at that scale,
// the maximum for crossing the whole thing. The throttle sweeps between them on a log scale (ship.js).
export const CAPS = {
  solarSystem: 2 * LY_PER_AU, // near a star: up to ~2 AU/s ...
  solarSystemMin: 0.06 * LY_PER_AU, // ... from a slow cruise among the planets
  starClump: 300, // brief dip when passing through a star cluster, not a stall
  starClumpMin: 0.5,
  galaxyMin: 1, // inside a galaxy: drift from star to star (a few ly apart) in a few seconds
  super: 5e6, // inside a supercluster, between groups: cross ~100 Mly in ~20 s ...
  superMin: 2e5, // ... or drift between neighbouring groups
  deepVoid: 4e7, // the great empty stretches between superclusters: ~660 Mly in ~20 s at full throttle
  deepVoidMin: 1.6e6,
};

// Galaxy and cluster speeds scale with their size, so crossing one takes about the same number of
// seconds whatever its size (max = k * R ly/s, i.e. ~2/k seconds to cross at full throttle).
// `reach` is how many radii out the braking starts. Mutable so it can be tuned live from the console.
export const SPEED = {
  galaxyK: 0.05, // ~40 s from one side of a galaxy to the other at full throttle
  galaxyReach: 6,
  clusterK: 0.05, // ~40 s across a cluster ...
  clusterMinK: 0.002, // ... or drift from one member galaxy to the next
  clusterReach: 2.5,
  // Flying past a star faster than this (ly/s) you go straight through: its braking, and its planets',
  // don't apply (sim.js). Slower, and they slow you down so you can stop and look.
  passStar: 10,
  starReach: 0.03, // ly from a star where its braking starts
};

const logLerp = (a, b, t) => Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * t);

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Speed cap that blends in log space from capIn (at d <= rIn) to capOut (at d >= rOut).
export function capBlend(d, rIn, rOut, capIn, capOut) {
  if (d <= rIn) return capIn;
  if (d >= rOut) return capOut;
  const t = Math.log(d / rIn) / Math.log(rOut / rIn);
  return Math.exp(Math.log(capIn) + (Math.log(capOut) - Math.log(capIn)) * t);
}

export class Universe {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.cells = new Map();
    this.added = new Map(); // cell key -> galaxies added after the universe was made (born in mergers)
    this.version = 0; // goes up whenever one is added, so cached lists of galaxies get rebuilt
    this.supercells = new Map();
  }

  // ---- large-scale structure ----

  _noise(X, Y, Z, scale, salt) {
    const fx = X / scale, fy = Y / scale, fz = Z / scale;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    let tx = fx - ix, ty = fy - iy, tz = fz - iz;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    tz = tz * tz * (3 - 2 * tz);
    const v = (dx, dy, dz) => hash(this.seed, salt, ix + dx, iy + dy, iz + dz) / 4294967296;
    const x00 = v(0, 0, 0) + (v(1, 0, 0) - v(0, 0, 0)) * tx;
    const x10 = v(0, 1, 0) + (v(1, 1, 0) - v(0, 1, 0)) * tx;
    const x01 = v(0, 0, 1) + (v(1, 0, 1) - v(0, 0, 1)) * tx;
    const x11 = v(0, 1, 1) + (v(1, 1, 1) - v(0, 1, 1)) * tx;
    const y0 = x00 + (x10 - x00) * ty;
    const y1 = x01 + (x11 - x01) * ty;
    return y0 + (y1 - y0) * tz;
  }

  // Supercluster character 0..1: 0 = spread out and loose, 1 = dense and compact.
  // Varies on a larger scale than the web so each supercluster has one character.
  compactness(X, Y, Z) {
    return smoothstep(0.25, 0.75, this._noise(X, Y, Z, 2.6e8, 13));
  }

  // Cosmic web density 0..1 at absolute light-year coordinates. High = supercluster, low = void.
  // Dense superclusters have a narrow, steep core; spread ones a wide, gentle slope.
  web(X, Y, Z) {
    let v = 0.68 * this._noise(X, Y, Z, 1.2e8, 11) + 0.32 * this._noise(X, Y, Z, 4e7, 12);
    // Very-large-scale mask: switches superclusters off across wide regions so they sit far apart
    // in huge voids, without changing the size or shape of the ones that remain.
    v -= 0.6 * (1 - this.superclusterMask(X, Y, Z));
    const c = this.compactness(X, Y, Z);
    return smoothstep(0.24 + 0.2 * c, 0.78 - 0.12 * c, v);
  }

  // 1 where superclusters may form, 0 in the great voids between them.
  superclusterMask(X, Y, Z) {
    return smoothstep(MASK_LO, MASK_HI, this._noise(X, Y, Z, MASK_SCALE, 16));
  }

  compactnessAt(p) {
    return this.compactness(p.cx * CELL + p.x, p.cy * CELL + p.y, p.cz * CELL + p.z);
  }

  // Thin strands of galaxies that thread through voids (0..1), strongest where the web is empty.
  tendril(X, Y, Z) {
    const n = this._noise(X, Y, Z, 2.5e7, 14);
    const m = this._noise(X, Y, Z, 2.5e7, 15);
    // Where two noise fields both cross 0.5 is a line, not a sheet.
    return Math.pow(Math.max(0, 1 - 6 * Math.hypot(n - 0.5, m - 0.5)), 2);
  }

  webAt(p) {
    return this.web(p.cx * CELL + p.x, p.cy * CELL + p.y, p.cz * CELL + p.z);
  }

  // Groups and rich clusters in one supercell, plus how much they raise each nearby cell's density.
  supercell(sx, sy, sz) {
    const key = cellKey(sx, sy, sz);
    let sc = this.supercells.get(key);
    if (sc) return sc;
    if (this.supercells.size > 3000) this.supercells.clear();

    const rng = mulberry32(hash(this.seed, 21, sx, sy, sz));
    const groups = [];
    const boost = new Map();
    const C = (s) => (s + 0.5) * SUPER * CELL;
    const comp = this.compactness(C(sx), C(sy), C(sz));
    // Dense superclusters: more candidates, kept only near the web's peaks (higher exponent),
    // more of them rich, and their groups are tighter and more populous.
    const candidates = Math.round(GROUP_CANDIDATES * (0.55 + 0.9 * comp));
    const peak = 1.6 + 2.6 * comp;
    for (let i = 0; i < candidates; i++) {
      // Always draw the same number of values per candidate so results stay stable.
      const lx = rng() * SUPER, ly = rng() * SUPER, lz = rng() * SUPER;
      const rA = rng(), rB = rng(), rC = rng(), rD = rng();
      const w = this.web((sx * SUPER + lx) * CELL, (sy * SUPER + ly) * CELL, (sz * SUPER + lz) * CELL);
      if (rA >= Math.pow(w, peak)) continue;
      const rich = rB < (0.02 + 0.13 * comp) * w * w;
      const tight = 1.3 - 0.6 * comp;
      const R = (rich ? 2e6 + 3e6 * rC : 0.4e6 + 1.0e6 * rC) * tight;
      const N = Math.round((rich ? 100 + 900 * rD * rD : 3 + 40 * rD * rD * rD) * (0.6 + 0.9 * comp));
      const pos = normalize({ cx: sx * SUPER, cy: sy * SUPER, cz: sz * SUPER, x: lx * CELL, y: ly * CELL, z: lz * CELL });
      groups.push({ id: 'grp' + key + ':' + i, pos, R, N, rich });
      addBoost(boost, pos, R, N);
    }
    // Small loose groups out in the voids (own random stream so the main groups above stay put).
    const vrng = mulberry32(hash(this.seed, 22, sx, sy, sz));
    for (let i = 0; i < VOID_GROUP_CANDIDATES; i++) {
      const lx = vrng() * SUPER, ly = vrng() * SUPER, lz = vrng() * SUPER;
      const rA = vrng(), rC = vrng(), rD = vrng();
      const w = this.web((sx * SUPER + lx) * CELL, (sy * SUPER + ly) * CELL, (sz * SUPER + lz) * CELL);
      if (rA >= 0.35 * (1 - w) * (1 - w)) continue;
      const R = 0.25e6 + 0.45e6 * rC;
      const N = 2 + Math.floor(5 * rD);
      const pos = normalize({ cx: sx * SUPER, cy: sy * SUPER, cz: sz * SUPER, x: lx * CELL, y: ly * CELL, z: lz * CELL });
      groups.push({ id: 'vgrp' + key + ':' + i, pos, R, N, rich: false, loose: true });
      addBoost(boost, pos, R, N);
    }
    sc = { groups, boost };
    this.supercells.set(key, sc);
    return sc;
  }

  cellDensity(cx, cy, cz) {
    const web = this.web((cx + 0.5) * CELL, (cy + 0.5) * CELL, (cz + 0.5) * CELL);
    const sx = Math.floor(cx / SUPER), sy = Math.floor(cy / SUPER), sz = Math.floor(cz / SUPER);
    const lx = cx - sx * SUPER, ly = cy - sy * SUPER, lz = cz - sz * SUPER;
    const key = cellKey(cx, cy, cz);
    let boost = 0;
    for (let dx = -1; dx <= 1; dx++) {
      if ((dx < 0 && lx >= BOOST_REACH) || (dx > 0 && lx < SUPER - BOOST_REACH)) continue;
      for (let dy = -1; dy <= 1; dy++) {
        if ((dy < 0 && ly >= BOOST_REACH) || (dy > 0 && ly < SUPER - BOOST_REACH)) continue;
        for (let dz = -1; dz <= 1; dz++) {
          if ((dz < 0 && lz >= BOOST_REACH) || (dz > 0 && lz < SUPER - BOOST_REACH)) continue;
          const b = this.supercell(sx + dx, sy + dy, sz + dz).boost.get(key);
          if (b) boost += b;
        }
      }
    }
    const X = (cx + 0.5) * CELL, Y = (cy + 0.5) * CELL, Z = (cz + 0.5) * CELL;
    const comp = this.compactness(X, Y, Z);
    // Spread superclusters keep more of their galaxies in the field instead of in groups.
    const field = 1.6 * web * (1.35 - 0.7 * comp);
    // Void galaxies: a sparse floor everywhere plus strands threading the voids.
    const voidField = VOID_FLOOR + 3 * this.tendril(X, Y, Z) * (1 - web);
    const density = FIELD_DENSITY * (voidField + field) + boost;
    return { density, boost, web };
  }

  // ---- cells and galaxies ----

  getCell(cx, cy, cz) {
    const key = cellKey(cx, cy, cz);
    let cell = this.cells.get(key);
    if (cell) return cell;
    if (this.cells.size > 250000) this.cells.clear();

    const { density, boost, web } = this.cellDensity(cx, cy, cz);
    const rng = mulberry32(hash(this.seed, 51, cx, cy, cz));
    const n = Math.min(poisson(rng, density), 80);
    const galaxies = [];
    for (let i = 0; i < n; i++) {
      const pos = { cx, cy, cz, x: rng() * CELL, y: rng() * CELL, z: rng() * CELL };
      galaxies.push(makeGalaxy(key + ':' + i, hash(this.seed, 52, cx, cy, cz, i), pos, boost / density, web));
    }
    for (const g of this.added.get(key) || []) galaxies.push(g);
    cell = { density, galaxies };
    this.cells.set(key, cell);
    return cell;
  }

  // A galaxy that wasn't there when the universe was made (two galaxies merged into it): it's in its cell
  // from now on, like any other.
  addGalaxy(g) {
    const key = cellKey(g.pos.cx, g.pos.cy, g.pos.cz);
    if (!this.added.has(key)) this.added.set(key, []);
    this.added.get(key).push(g);
    this.cells.get(key)?.galaxies.push(g);
    this.version++;
  }

  // Galaxies in the cube of cells within `r` cells of pos, with distances.
  galaxiesNear(pos, r) {
    const out = [];
    for (let cx = pos.cx - r; cx <= pos.cx + r; cx++)
      for (let cy = pos.cy - r; cy <= pos.cy + r; cy++)
        for (let cz = pos.cz - r; cz <= pos.cz + r; cz++) {
          for (const g of this.getCell(cx, cy, cz).galaxies) out.push({ g, d: length(delta(pos, g.pos)) });
        }
    return out;
  }

  // Groups/clusters in the cube of supercells within `r` supercells of pos.
  groupsNear(pos, r) {
    const sx = Math.floor(pos.cx / SUPER), sy = Math.floor(pos.cy / SUPER), sz = Math.floor(pos.cz / SUPER);
    const out = [];
    for (let x = sx - r; x <= sx + r; x++)
      for (let y = sy - r; y <= sy + r; y++)
        for (let z = sz - r; z <= sz + r; z++) for (const g of this.supercell(x, y, z).groups) out.push(g);
    return out;
  }

  // ---- where am I? ----

  // Region name (solar system / star clump / galaxy / galaxy cluster / supercluster / void)
  // and the speed cap there. The cap falls off smoothly as you approach anything, so arriving feels like braking.
  regionAt(pos) {
    const web = this.webAt(pos);
    const compact = this.compactnessAt(pos);
    // Large-scale range: superclusters are slower, deep voids faster so the long gaps don't drag.
    const voidness = 1 - smoothstep(0.05, 0.6, web);
    const voidCap = logLerp(CAPS.super, CAPS.deepVoid, voidness);
    const voidFloor = logLerp(CAPS.superMin, CAPS.deepVoidMin, voidness);
    let cap = voidCap; // top speed here
    let floor = voidFloor; // slowest cruising speed here

    let group = null;
    for (const g of this.groupsNear(pos, 1)) {
      const d = length(delta(pos, g.pos));
      if (d > SPEED.clusterReach * g.R) continue;
      cap = Math.min(cap, capBlend(d, g.R, SPEED.clusterReach * g.R, SPEED.clusterK * g.R, voidCap));
      floor = Math.min(floor, capBlend(d, g.R, SPEED.clusterReach * g.R, SPEED.clusterMinK * g.R, voidFloor));
      if (d < g.R && (!group || g.R < group.R)) group = g;
    }

    const galaxies = this.galaxiesNear(pos, 2);
    let host = null;
    let hostRatio = Infinity;
    let nearestGalaxy = null;
    for (const e of galaxies) {
      const { g, d } = e;
      cap = Math.min(cap, capBlend(d, g.R, SPEED.galaxyReach * g.R, SPEED.galaxyK * g.R, voidCap));
      floor = Math.min(floor, capBlend(d, g.R, SPEED.galaxyReach * g.R, CAPS.galaxyMin, voidFloor));
      if (!nearestGalaxy || d / g.R < nearestGalaxy.d / nearestGalaxy.g.R) nearestGalaxy = e;
      if (d < g.R && d / g.R < hostRatio) {
        host = g;
        hostRatio = d / g.R;
      }
    }

    // The range before any star or star-clump braking: what a lock on a star flies with, since the
    // lock's own arrival cap does the braking for that star.
    const capWide = cap, floorWide = Math.min(floor, cap);
    let starDist = Infinity;
    let star = null;
    let inClump = false;
    if (host) {
      const [a, b, c] = toGalaxyLocal(host, delta(host.pos, pos));
      const s = nearestStar(host, a, b, c);
      starDist = s.starDist;
      // Close enough to a star to be in its planetary system (sim.js decides the exact range).
      if (s.star && starDist < 0.02) star = starRecord(host, s.star);
      const gCap = SPEED.galaxyK * host.R;
      cap = Math.min(cap, capBlend(s.starDist, 50 * LY_PER_AU, SPEED.starReach, CAPS.solarSystem, gCap));
      floor = Math.min(floor, capBlend(s.starDist, 50 * LY_PER_AU, SPEED.starReach, CAPS.solarSystemMin, CAPS.galaxyMin));
      if (s.clump) {
        cap = Math.min(cap, capBlend(s.clumpDist, 0.6 * s.clump.r, 1.2 * s.clump.r, CAPS.starClump, gCap));
        floor = Math.min(floor, capBlend(s.clumpDist, 0.6 * s.clump.r, 1.2 * s.clump.r, CAPS.starClumpMin, CAPS.galaxyMin));
      }
      inClump = !!(s.clump && s.clumpDist < s.clump.r);
    }

    // Where this is in the hierarchy (name, level, detail) is set by sim.js from target.js scaleAt,
    // which also knows about planetary systems; this is only the speed range and what's around.
    return { cap, floor: Math.min(floor, cap), capWide, floorWide, web, compact, group, host, galaxies, nearestGalaxy, starDist, star, inClump };
  }
}

function addBoost(boost, pos, R, N) {
  const sigma = R / 2;
  const reach = Math.ceil(R / CELL) + 1;
  const entries = [];
  let sum = 0;
  for (let dx = -reach; dx <= reach; dx++)
    for (let dy = -reach; dy <= reach; dy++)
      for (let dz = -reach; dz <= reach; dz++) {
        const ex = (dx + 0.5) * CELL - pos.x;
        const ey = (dy + 0.5) * CELL - pos.y;
        const ez = (dz + 0.5) * CELL - pos.z;
        const d2 = ex * ex + ey * ey + ez * ez;
        if (d2 > 4 * sigma * sigma && !(dx === 0 && dy === 0 && dz === 0)) continue;
        const w = Math.max(Math.exp(-d2 / (2 * sigma * sigma)), dx === 0 && dy === 0 && dz === 0 ? 1e-3 : 0);
        entries.push([cellKey(pos.cx + dx, pos.cy + dy, pos.cz + dz), w]);
        sum += w;
      }
  for (const [k, w] of entries) boost.set(k, (boost.get(k) || 0) + (N * w) / sum);
}
