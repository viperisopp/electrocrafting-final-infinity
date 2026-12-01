// Planetary systems, generated on demand (deterministically) for the star you're at.
//
// Layout follows the star: planets are spaced roughly geometrically outward from an inner edge that
// scales with the star's luminosity. Their type depends on where they sit relative to the habitable zone
// (~1 AU x sqrt(L)) and the snow line (~2.7 AU x sqrt(L)):
//   close in      lava worlds and barren rocks (plus the odd hot Jupiter)
//   habitable     Earth-like, ocean and desert worlds
//   past the snow line  gas giants, ice giants, icy worlds
// Gas giants get moons and often rings; rocky worlds sometimes a moon. Orbits are Keplerian ellipses,
// with time running at TIME_SCALE so spins are visible and the innermost planets visibly move.
//
// Units: lengths in light years (like the rest of the sim), times in days.

import { mulberry32, hash, gaussian, randomUnit } from './rng.js';
import { cross, normalize3 } from './vec.js';
import { LY_PER_AU } from './coords.js';

export const LY_PER_EARTH_RADIUS = 6.735e-10;
export const LY_PER_SUN_RADIUS_SYS = 7.354e-8;
export const TIME_SCALE = 3600; // simulated seconds per real second (1 hour per second)
export const secondsToDays = (s) => (s * TIME_SCALE) / 86400;

// Planet types. code: shader index (render/planets.js).
export const PLANET_TYPES = {
  lava: { code: 0, label: 'lava world', R: [0.4, 1.5] },
  rocky: { code: 1, label: 'barren rocky world', R: [0.3, 1.4] },
  desert: { code: 2, label: 'desert world', R: [0.4, 1.3] },
  terrestrial: { code: 3, label: 'Earth-like world', R: [0.8, 1.6] },
  ocean: { code: 4, label: 'ocean world', R: [1.0, 2.2] },
  ice: { code: 5, label: 'icy world', R: [0.25, 1.1] },
  gas: { code: 6, label: 'gas giant', R: [7, 12] },
  icegiant: { code: 7, label: 'ice giant', R: [3.3, 4.6] },
  // The goldilocks planet (director.js): one world turned out just right, in the middle of its star's
  // habitable zone. Drawn with the Earth-like shader, in Earth's own colours.
  goldilocks: { code: 3, label: 'goldilocks planet', R: [0.95, 1.1] },
};

function strHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

const jitter = (rng, c, k = 0.08) => c.map((x) => Math.min(1, Math.max(0, x + (rng() - 0.5) * 2 * k)));

// Three surface colours per type (meaning depends on type; see the planet shader).
function palette(type, rng) {
  switch (type) {
    case 'lava': return [jitter(rng, [0.12, 0.09, 0.08]), jitter(rng, [0.25, 0.2, 0.18]), [1.0, 0.38, 0.08]];
    case 'rocky': return [jitter(rng, [0.42, 0.4, 0.38], 0.12), jitter(rng, [0.62, 0.58, 0.52], 0.1), jitter(rng, [0.3, 0.28, 0.26])];
    case 'desert': return [jitter(rng, [0.72, 0.42, 0.24], 0.1), jitter(rng, [0.85, 0.66, 0.44], 0.08), jitter(rng, [0.45, 0.25, 0.16])];
    case 'goldilocks': return [[0.03, 0.12, 0.36], [0.16, 0.36, 0.12], [0.62, 0.52, 0.36]];
    case 'terrestrial': return [jitter(rng, [0.05, 0.16, 0.38], 0.04), jitter(rng, [0.2, 0.42, 0.16], 0.08), jitter(rng, [0.55, 0.45, 0.3], 0.08)];
    case 'ocean': return [jitter(rng, [0.04, 0.2, 0.42], 0.05), jitter(rng, [0.3, 0.5, 0.3], 0.08), jitter(rng, [0.6, 0.55, 0.42], 0.06)];
    case 'ice': return [jitter(rng, [0.78, 0.82, 0.86], 0.06), jitter(rng, [0.62, 0.7, 0.78], 0.06), jitter(rng, [0.5, 0.42, 0.36], 0.08)];
    case 'gas': {
      // Jupiter-like cream/orange/brown, or Saturn-like pale gold
      const warm = rng();
      return [jitter(rng, [0.85, 0.78 - 0.08 * warm, 0.62 - 0.12 * warm]), jitter(rng, [0.7, 0.5 - 0.08 * warm, 0.32]), jitter(rng, [0.55, 0.32, 0.2])];
    }
    case 'icegiant': {
      const teal = rng();
      return [jitter(rng, [0.48 - 0.2 * teal, 0.72, 0.86 + 0.1 * teal], 0.05), jitter(rng, [0.38, 0.62, 0.82], 0.05), jitter(rng, [0.7, 0.85, 0.92], 0.04)];
    }
  }
}

const ATMOSPHERE = {
  lava: { col: [1.0, 0.45, 0.2], k: 0.25 },
  rocky: { col: [0, 0, 0], k: 0 },
  desert: { col: [0.9, 0.6, 0.45], k: 0.35 },
  terrestrial: { col: [0.35, 0.6, 1.0], k: 0.9 },
  goldilocks: { col: [0.3, 0.58, 1.0], k: 1.25 },
  ocean: { col: [0.4, 0.65, 1.0], k: 1.0 },
  ice: { col: [0.6, 0.75, 1.0], k: 0.15 },
  gas: { col: [0.9, 0.8, 0.65], k: 0.5 },
  icegiant: { col: [0.5, 0.8, 1.0], k: 0.7 },
};

function pickType(rng, aAU, hz, snow, R) {
  const x = rng();
  if (aAU < 0.45 * hz) return x < 0.5 ? 'lava' : 'rocky';
  if (aAU < 0.85 * hz) return x < 0.55 ? 'rocky' : 'desert';
  if (aAU < 1.6 * hz) return x < 0.4 ? 'terrestrial' : x < 0.6 ? 'ocean' : x < 0.85 ? 'desert' : 'rocky';
  if (aAU < snow) return x < 0.5 ? 'desert' : x < 0.8 ? 'rocky' : 'ice';
  if (aAU < 6 * snow) return x < 0.5 ? 'gas' : x < 0.85 ? 'icegiant' : 'ice';
  return x < 0.55 ? 'icegiant' : 'ice';
}

// Orientation of an orbit: unit vectors p (toward periapsis) and q (90 deg ahead) in the orbit plane.
function orbitBasis(normal, argPeri) {
  const ref = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = normalize3(cross(ref, normal));
  const e2 = cross(normal, e1);
  const c = Math.cos(argPeri), s = Math.sin(argPeri);
  return { p: [e1[0] * c + e2[0] * s, e1[1] * c + e2[1] * s, e1[2] * c + e2[2] * s], q: [e2[0] * c - e1[0] * s, e2[1] * c - e1[1] * s, e2[2] * c - e1[2] * s] };
}

function tilt(normal, rng, maxRad) {
  const r = randomUnit(rng);
  const t = maxRad * rng();
  return normalize3([normal[0] + r[0] * t, normal[1] + r[1] * t, normal[2] + r[2] * t]);
}

const cache = new Map();

// star: { id, pos, L, Rsun, col } from galaxy.js starRecord.
export function getSystem(star) {
  let sys = cache.get(star.id);
  if (sys) return sys;
  if (cache.size > 64) cache.clear();
  sys = makeSystem(star);
  cache.set(star.id, sys);
  return sys;
}

export function makeSystem(star) {
  const rng = mulberry32(strHash(star.id));
  const L = star.L;
  const sqrtL = Math.sqrt(L);
  const giant = star.Rsun > 8; // giants have swallowed their inner planets
  const mass = giant ? 1 + 2 * rng() : Math.max(0.08, Math.pow(L, 1 / 3.5));
  const hz = sqrtL; // AU
  const snow = 2.7 * sqrtL;
  let n;
  // Every star has at least one planet, so arriving anywhere gives you something to see.
  if (giant) n = 1 + Math.floor(rng() * 4); // giants: the inner planets are swallowed, outer ones survive (1-4)
  else if (L > 25) n = 1 + Math.floor(rng() * 3); // O, B: short-lived, fewer planets (1-3)
  else if (L < 0.08) n = 1 + Math.floor(rng() * 6); // M dwarfs: compact systems
  else n = 2 + Math.floor(rng() * 7);
  const normal = randomUnit(rng); // the system's orbital plane
  const bodies = [];
  let a = (0.06 + 0.3 * rng()) * Math.max(0.15, sqrtL) * (giant ? 6 : 1);
  const hotJupiter = !giant && n > 0 && rng() < 0.06;
  for (let i = 0; i < n; i++) {
    const type = i === 0 && hotJupiter ? 'gas' : pickType(rng, a, hz, snow);
    const T = PLANET_TYPES[type];
    const Re = T.R[0] + (T.R[1] - T.R[0]) * rng();
    const planet = makeBody(rng, {
      id: `${star.id}#${i}`, kind: 'planet', type, name: `planet ${'bcdefghijk'[i]}`, parent: -1,
      R: Re * LY_PER_EARTH_RADIUS, a: a * LY_PER_AU, e: 0.12 * rng() * rng(),
      normal: tilt(normal, rng, 0.05), period: 365.25 * Math.pow(a, 1.5) / Math.sqrt(mass),
      massEarth: type === 'gas' ? 95 + 220 * rng() : type === 'icegiant' ? 14 + 4 * rng() : Math.pow(Re, 3.3),
    });
    bodies.push(planet);
    // Moons: in the planet's equatorial plane, out to ~80 planet radii.
    const nMoons = type === 'gas' ? 1 + Math.floor(rng() * 4) : type === 'icegiant' ? 1 + Math.floor(rng() * 3) : rng() < 0.35 ? 1 : 0;
    let ma = (6 + 6 * rng()) * Re;
    for (let m = 0; m < nMoons; m++) {
      const mtype = type === 'gas' && m === 0 && rng() < 0.4 ? 'lava' : rng() < (a > snow ? 0.6 : 0.15) ? 'ice' : 'rocky';
      const mRe = Math.min(Re / 3, 0.15 + 0.35 * rng());
      bodies.push(makeBody(rng, {
        id: `${planet.id}.${m}`, kind: 'moon', type: mtype, name: `${planet.name} ${['I', 'II', 'III', 'IV', 'V'][m]}`, parent: bodies.indexOf(planet),
        R: mRe * LY_PER_EARTH_RADIUS, a: ma * LY_PER_EARTH_RADIUS, e: 0.03 * rng(),
        normal: tilt(planet.spinAxis, rng, 0.05),
        // Kepler: P = 27.3 d * sqrt((a / 60 Re)^3 / M_planet[Earth masses])
        period: 27.3 * Math.sqrt(Math.pow(ma / 60, 3) / planet.massEarth),
        massEarth: Math.pow(mRe, 3.3),
      }));
      ma *= 1.5 + rng();
    }
    a *= 1.4 + 0.9 * rng();
  }
  const outer = bodies.reduce((m, b) => (b.kind === 'planet' ? Math.max(m, b.a * (1 + b.e)) : m), 0);
  return {
    id: star.id, star, bodies, normal, mass,
    starR: star.Rsun * LY_PER_SUN_RADIUS_SYS,
    // How far out the system counts as "here" (you can target its planets).
    range: Math.max(1.6 * outer, 4 * sqrtL * LY_PER_AU, 0.6 * LY_PER_AU),
    hz: hz * LY_PER_AU,
    snow: snow * LY_PER_AU,
  };
}

function makeBody(rng, b) {
  const T = PLANET_TYPES[b.type];
  b.label = `${b.name} · ${T.label}`;
  b.code = T.code;
  b.colors = palette(b.type, rng);
  b.atmo = ATMOSPHERE[b.type];
  b.seed = rng() * 100;
  b.phase = rng() * 2 * Math.PI;
  b.basis = orbitBasis(b.normal, rng() * 2 * Math.PI);
  b.spinAxis = tilt(b.normal, rng, b.type === 'icegiant' ? 1.6 * rng() : 0.5);
  b.spinPeriod = b.type === 'gas' || b.type === 'icegiant' ? 0.4 + 0.4 * rng() : 0.5 + 40 * rng() * rng();
  b.spinPhase = rng() * 2 * Math.PI;
  const ringy = (b.type === 'gas' && rng() < 0.35) || (b.type === 'icegiant' && rng() < 0.25);
  b.rings = ringy ? { inner: 1.25 + 0.2 * rng(), outer: 2.0 + 0.7 * rng(), seed: rng() * 100, col: jitter(rng, b.type === 'gas' ? [0.82, 0.74, 0.6] : [0.7, 0.75, 0.8], 0.06) } : null;
  b.bands = 10 + 14 * rng(); // gas giant band count
  b.albedo = { lava: 0.1, rocky: 0.12, desert: 0.25, terrestrial: 0.3, goldilocks: 0.3, ocean: 0.3, ice: 0.6, gas: 0.5, icegiant: 0.4 }[b.type];
  return b;
}

// Position relative to the orbit's centre (the star, or the parent planet) at time tDays.
function orbitOffset(b, tDays) {
  const M = b.phase + (2 * Math.PI * tDays) / b.period;
  let E = M;
  for (let i = 0; i < 5; i++) E = M + b.e * Math.sin(E); // Kepler's equation
  const x = b.a * (Math.cos(E) - b.e), y = b.a * Math.sqrt(1 - b.e * b.e) * Math.sin(E);
  return [b.basis.p[0] * x + b.basis.q[0] * y, b.basis.p[1] * x + b.basis.q[1] * y, b.basis.p[2] * x + b.basis.q[2] * y];
}

// Every body's offset from the star (ly) at time tDays.
export function bodyOffsets(sys, tDays) {
  const out = [];
  for (const b of sys.bodies) {
    const o = orbitOffset(b, tDays);
    if (b.parent >= 0) {
      const p = out[b.parent];
      o[0] += p[0];
      o[1] += p[1];
      o[2] += p[2];
    }
    out.push(o);
  }
  return out;
}

// Spin angle (radians) about the body's spin axis.
export const spinAngle = (b, tDays) => b.spinPhase + (2 * Math.PI * tDays) / b.spinPeriod;

// Points around an orbit (relative to its centre), for drawing orbit lines.
export function orbitPath(b, n = 256) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const E = (2 * Math.PI * i) / n;
    const x = b.a * (Math.cos(E) - b.e), y = b.a * Math.sqrt(1 - b.e * b.e) * Math.sin(E);
    pts.push([b.basis.p[0] * x + b.basis.q[0] * y, b.basis.p[1] * x + b.basis.q[1] * y, b.basis.p[2] * x + b.basis.q[2] * y]);
  }
  return pts;
}

// Turn this system's planet nearest the middle of its habitable zone into the goldilocks planet (a
// rocky one: not a giant). Returns it, or null if the system has no rocky planet. The same planet every
// time for a given system; sys.rev goes up so the renderer redraws it.
export function makeGoldilocks(sys) {
  const done = sys.bodies.find((b) => b.type === 'goldilocks');
  if (done) return done;
  let best = null;
  for (const b of sys.bodies) {
    if (b.kind !== 'planet' || b.type === 'gas' || b.type === 'icegiant') continue;
    const off = Math.abs(Math.log(b.a / sys.hz));
    if (!best || off < best.off) best = { b, off };
  }
  if (!best) return null;
  const b = best.b;
  const rng = mulberry32(strHash(b.id + '/goldilocks'));
  const T = PLANET_TYPES.goldilocks;
  b.type = 'goldilocks';
  b.R = (T.R[0] + (T.R[1] - T.R[0]) * rng()) * LY_PER_EARTH_RADIUS;
  b.label = `${b.name} · ${T.label}`;
  b.code = T.code;
  b.colors = palette('goldilocks', rng);
  b.atmo = ATMOSPHERE.goldilocks;
  b.albedo = 0.3;
  b.rings = null;
  b.spinPeriod = 1; // a day like ours
  sys.rev = (sys.rev || 0) + 1;
  return b;
}
