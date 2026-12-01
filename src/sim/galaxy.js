// One galaxy: its shape, its star density, its stars (generated in chunks on demand)
// and a coarse "cloud" of glow blobs used to draw it from nearby.
//
// Galaxy-local coordinates (a, b, c): a and b lie in the disk plane, c is along the normal n.
// world offset from the galaxy center = a*u + b*v + c*n

import { mulberry32, hash, poisson, gaussian, randomUnit } from './rng.js';
import { cross, normalize3 } from './vec.js';
import { offset } from './coords.js';

export const CHUNK = 20; // light years per star chunk edge
const MAX_STARS_PER_CHUNK = 220;
export const LY_PER_SUN_RADIUS = 7.354e-8;

// Stars come in two tiers so they can be seen at the right distances:
//  - near stars (M, K, G, F, A): the vast majority, faint, generated in 20 ly chunks around the ship;
//  - bright stars (O, B, giants, supergiants): rare, but visible across hundreds to thousands of ly,
//    generated in 400 ly chunks so they keep up with the ship at galaxy-crossing speeds.
// Rough main-sequence mix by number (Kroupa-ish), luminosity and radius in solar units.
const STAR_TYPES = [
  { p: 0.7645, L: [0.0008, 0.08], R: [0.1, 0.6], c: [1.0, 0.62, 0.42] }, // M
  { p: 0.121, L: [0.08, 0.6], R: [0.7, 0.96], c: [1.0, 0.82, 0.62] }, // K
  { p: 0.076, L: [0.6, 1.5], R: [0.96, 1.15], c: [1.0, 0.96, 0.88] }, // G
  { p: 0.03, L: [1.5, 5], R: [1.15, 1.4], c: [0.97, 0.97, 1.0] }, // F
  { p: 1, L: [5, 25], R: [1.4, 1.8], c: [0.8, 0.87, 1.0] }, // A (catch-all)
];

// Luminous stars. rate = number per star of all kinds; young = only where stars are forming now
// (spiral arms, rings, irregular clumps), which is what makes arms sparkle blue.
const BRIGHT_TYPES = [
  { rate: 0.0013, young: true, L: [25, 30000], R: [1.8, 6.6], c: [0.62, 0.72, 1.0] }, // B
  { rate: 0.00004, young: true, L: [30000, 1e6], R: [6.6, 15], c: [0.56, 0.66, 1.0] }, // O
  { rate: 0.002, young: false, L: [50, 2000], R: [10, 60], c: [1.0, 0.68, 0.42] }, // red giants
  { rate: 0.00002, young: true, L: [1e4, 3e5], R: [30, 800], c: [1.0, 0.52, 0.32], alt: [0.72, 0.8, 1.0] }, // supergiants
];
export const BRIGHT_CHUNK = 400; // ly
const BRIGHT_SUB = 4; // density is sampled on a 4x4x4 sub-grid (100 ly cells) per chunk
const MAX_BRIGHT_PER_CELL = 400;

// Morphology follows the Hubble "tuning fork" (de Vaucouleurs extensions included):
//   elliptical  E0-E7: smooth, red-gold, de Vaucouleurs-like light profile; flattening = E number
//   lenticular  S0:    big bulge + smooth featureless disk, no arms, maybe a faint dust ring / lens
//   spiral      Sa-Sc: stage 0 (Sa: big bulge, tight smooth arms) -> 1 (Sc: small bulge, open knotty arms)
//   barred      SBa-SBc: a stellar bar; the arms start at the bar ends, often with an inner ring (r)
//   ring        Hoag / Cartwheel-like: compact core and a detached ring of young blue stars
//   irregular   Irr / Magellanic: no symmetry, blue clumps, lots of pink HII knots
//   dwarf       dE / dSph: faint, diffuse, smooth
//   peculiar    Pec: a merger - two nuclei, starburst knots, tangled dust, long tidal tails
// Shared per-galaxy params: bulge (scale / R), bar (half-length / R), ring (radius / R), stage, dust.
// On top of those, makeTraits() gives every galaxy its own palette, proportions and structure.
const TYPE_LOOK = {
  spiral: { color: [0.82, 0.87, 1.0], sb: 1.0 },
  barred: { color: [0.86, 0.88, 1.0], sb: 1.0 },
  lenticular: { color: [1.0, 0.9, 0.76], sb: 0.95 },
  ring: { color: [0.8, 0.86, 1.0], sb: 0.8 },
  irregular: { color: [0.78, 0.84, 1.0], sb: 0.5 },
  elliptical: { color: [1.0, 0.86, 0.68], sb: 0.9 },
  dwarf: { color: [0.95, 0.92, 0.88], sb: 0.35 },
  peculiar: { color: [0.9, 0.86, 0.95], sb: 0.8 },
};
export const DISK_TYPES = new Set(['spiral', 'barred', 'lenticular', 'ring']);
export const ARMED = new Set(['spiral', 'barred']);

const logLerp = (lo, hi, t) => Math.exp(Math.log(lo) + (Math.log(hi) - Math.log(lo)) * t);
const TAU = 2 * Math.PI;
const wrapPi = (x) => x - TAU * Math.round(x / TAU);

function pickType(rng, env, web) {
  const t = rng();
  // Void galaxies are mostly small, blue and star-forming: dwarfs there are usually irregulars.
  const isVoid = web < 0.15;
  if (t < 0.55) return rng() < (isVoid ? 0.25 : 0.5) ? 'dwarf' : 'irregular';
  // Dense groups and clusters hold more ellipticals and lenticulars (morphology-density relation);
  // voids hold almost none.
  const ell = isVoid ? 0.02 : env > 0.5 ? 0.3 : 0.08;
  const s0 = isVoid ? 0.02 : env > 0.5 ? 0.22 : 0.07;
  const u = (t - 0.55) / 0.45;
  if (u < ell) return 'elliptical';
  if (u < ell + s0) return 'lenticular';
  if (u < ell + s0 + 0.025) return 'ring';
  if (u < ell + s0 + 0.06) return 'irregular';
  if (u < ell + s0 + 0.06 + (env > 0.5 ? 0.06 : 0.03)) return 'peculiar';
  // About 2/3 of disk galaxies have a bar in the near infrared; call half of them strongly barred.
  return rng() < 0.5 ? 'barred' : 'spiral';
}

// env: fraction of the local density that comes from a group or cluster (0..1)
// web: cosmic web density there (0 = deep void, 1 = supercluster core)
// opts: { type, R, name } to make a particular galaxy (one born in a merger: events/collision.js)
// rather than a random one; name replaces the type in its label.
export function makeGalaxy(id, seed, pos, env, web = 0.5, opts = {}) {
  const rng = mulberry32(seed);
  const type = opts.type ?? pickType(rng, env, web);
  let R;
  if (type === 'dwarf') R = 2000 + 6000 * rng();
  else if (type === 'irregular') R = 3000 + 14000 * rng() * rng();
  else if (type === 'elliptical') R = 20000 + 130000 * rng() * rng();
  else R = 25000 + 65000 * rng();
  if (opts.R) R = opts.R;
  const n = randomUnit(rng);
  const ref = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize3(cross(n, ref));
  const v = cross(n, u);
  const stage = rng(); // a (0) .. c (1)
  let arms = 2 + Math.floor(rng() * 3);
  // Sa: tightly wound; Sc: open. twist = radians of winding per e-fold in radius.
  let twist = 4.2 - 2.6 * stage + 0.6 * rng();
  let bulge = 0.13 - 0.09 * stage;
  let bar = 0;
  let ring = 0;
  let dust = 0.4 + 0.5 * rng();
  if (type === 'barred') {
    arms = rng() < 0.8 ? 2 : 4;
    bar = 0.22 + 0.18 * rng() - 0.08 * stage;
    twist *= 0.55; // SB arms are open, about half a turn from bar end to rim
    if (rng() < 0.45) ring = bar * 1.05; // SB(r): inner ring at the bar ends
  } else if (type === 'lenticular') {
    bulge = 0.12 + 0.06 * rng();
    dust = rng() < 0.3 ? 0.5 : 0;
    if (rng() < 0.3) bar = 0.15 + 0.1 * rng(); // SB0
  } else if (type === 'ring') {
    ring = 0.55 + 0.3 * rng();
    bulge = 0.05 + 0.05 * rng();
    dust = 0.2;
  } else if (type === 'peculiar') {
    R *= 0.8;
  } else if (type === 'elliptical' || type === 'dwarf') {
    dust = 0;
  }
  const flat = type === 'elliptical' ? 0.3 + 0.7 * rng() : type === 'dwarf' ? 0.6 + 0.4 * rng() : type === 'irregular' || type === 'peculiar' ? 0.5 + 0.3 * rng() : 1;
  const look = TYPE_LOOK[type];
  const g = {
    id, seed: hash(seed, 7), pos, type, R, n, u, v, name: opts.name ?? null, arms, twist, flat, stage, bulge, bar, ring, dust,
    // E number for ellipticals: E0 round .. E7 flattest (apparent flattening depends on viewing angle).
    hubble: hubbleName(type, stage, flat, bar, ring),
    color: look.color, sb: look.sb, chunks: null, cloud: null,
  };
  // Individual traits come from their own random stream so adding or changing traits never
  // reshuffles the type, size or orientation of galaxies that already exist.
  g.traits = makeTraits(g, mulberry32(hash(seed, 99)));
  // Per-galaxy tint and brightness also reach the far-away sprite.
  const t = g.traits.tint;
  g.color = [look.color[0] * t[0], look.color[1] * t[1], look.color[2] * t[2]];
  g.sb = look.sb * g.traits.bright;
  return g;
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// Everything that makes one galaxy look different from another of the same type.
// Lengths are fractions of R.
function makeTraits(g, rng) {
  const T = {};
  const type = g.type;
  const disk = DISK_TYPES.has(type);
  const sb = () => 0.7 + 0.6 * rng();

  // ---- colour: every galaxy gets its own palette ----
  // Young stars: from deep blue to pale ice-blue, some with a violet cast.
  const yt = rng();
  const young = mix3([0.36, 0.56, 1.0], [0.66, 0.8, 1.0], yt);
  young[0] = Math.min(1, young[0] + 0.14 * rng() * rng());
  // Old stars and bulge: lemon-cream to orange-gold. Ellipticals and S0s skew redder.
  const warm = clamp01(rng() + (type === 'elliptical' || type === 'lenticular' ? 0.25 : 0));
  const old = [1.0, 0.88 - 0.1 * warm, 0.74 - 0.2 * warm];
  const cw = clamp01(warm + 0.2 * (rng() - 0.3));
  const core = [1.0, 0.9 - 0.1 * cw, 0.68 - 0.2 * cw];
  // HII regions: rose-pink to red-magenta.
  const hii = [1.0, 0.14 + 0.16 * rng(), 0.4 + 0.22 * rng()];
  // Dust: absorbs blue more than red; some galaxies' dust is browner, some greyer.
  const dg = rng();
  const dustCol = [0.5 + 0.12 * dg, 0.68 + 0.08 * dg, 0.86 + 0.06 * dg];
  T.pal = { young, youngW: mix3(young, [1, 1, 1], 0.55), old, core, hii, dust: dustCol, gc: [1.0, 0.92, 0.76] };
  T.bright = sb();
  // Overall tint carried to the far sprite: young-heavy galaxies lean blue, old ones lean gold.
  const youthful = disk ? 1 - 0.6 * (1 - g.stage) : type === 'irregular' || type === 'peculiar' ? 1 : 0;
  const lean = mix3(mix3(old, core, 0.5), young, youthful * 0.6);
  const lum = (lean[0] + lean[1] + lean[2]) / 3;
  T.tint = [0.75 + 0.25 * lean[0] / lum, 0.75 + 0.25 * lean[1] / lum, 0.75 + 0.25 * lean[2] / lum];

  // ---- disk structure (spiral, barred, lenticular, ring) ----
  T.h = 0.14 + 0.14 * rng(); // exponential scale length
  T.thick = 0.6 + 1.0 * rng(); // disk thickness multiplier
  T.edge = 1.05 + 0.35 * rng(); // where the disk fades out
  // Star formation: how much of the light is young, how knotty the arms are. Late types form more stars.
  T.sfr = disk ? clamp01(0.25 + 0.6 * g.stage + 0.35 * (rng() - 0.5)) : 0.3 + 0.7 * rng();
  // Lopsidedness (m = 1 mode): the outer disk drifts off-centre, as in M101.
  T.lop = rng() < 0.35 ? 0.03 + 0.1 * rng() : 0.01 * rng();
  T.lopPhi = TAU * rng();
  // Warp: the outer disk bends out of the plane, like an integral sign.
  T.warp = rng() < 0.3 ? 0.03 + 0.07 * rng() : 0;
  T.warpPhi = TAU * rng();
  T.bulgeFlat = 0.55 + 0.4 * rng();
  T.bulge = g.bulge * (0.7 + 0.6 * rng());
  T.boxy = g.bar && rng() < 0.4; // boxy / peanut bulge, common in barred galaxies
  T.barWidth = 0.12 + 0.13 * rng();
  T.ansae = g.bar && rng() < 0.3; // bright blobs at the ends of the bar
  T.ringQ = g.ring ? (type === 'ring' ? 0.75 + 0.25 * rng() : 0.7 + 0.25 * rng()) : 1; // ring ellipticity
  T.outerRing = type === 'barred' && rng() < 0.2 ? 0.95 + 0.2 * rng() : 0;

  if (ARMED.has(type)) T.arm = makeArms(g, rng);

  if (type === 'ring') {
    // Collisional rings (Cartwheel) sit off-centre; Hoag-type rings are centred.
    const off = rng() < 0.5 ? 0.05 + 0.2 * rng() : 0.02 * rng();
    const phi = TAU * rng();
    T.ringOff = [off * Math.cos(phi), off * Math.sin(phi)];
    T.ringWidth = 0.03 + 0.05 * rng();
    T.spokes = rng() < 0.3 ? 6 + Math.floor(rng() * 8) : 0;
    T.innerRing = rng() < 0.3 ? 0.3 + 0.15 * rng() : 0;
    T.ringKnotFreq = 3 + Math.floor(rng() * 9);
  }
  if (type === 'lenticular') {
    T.lens = rng() < 0.5 ? 0.2 + 0.2 * rng() : 0;
    const nRings = g.dust ? 1 + Math.floor(rng() * 4) : 0;
    T.dustRings = [];
    for (let i = 0; i < nRings; i++) T.dustRings.push(0.08 + 0.35 * rng());
    T.faintRing = rng() < 0.15 ? 0.6 + 0.3 * rng() : 0;
  }
  if (type === 'elliptical' || type === 'dwarf') {
    const big = type === 'elliptical';
    T.core = big ? 0.05 + 0.11 * rng() : 0.15 + 0.2 * rng(); // Plummer scale: compact cusp .. puffy core
    T.flatB = 0.7 + 0.3 * rng(); // triaxial: second axis
    T.boxyE = (rng() - 0.5) * 0.3; // >0 boxy isophotes, <0 disky
    T.gcRich = big ? 0.4 + 1.6 * rng() : 0;
    // Shell galaxies (NGC 3923): concentric arcs left by swallowed companions.
    T.shells = big && rng() < 0.3 ? 3 + Math.floor(rng() * 5) : 0;
    T.nucleus = !big && rng() < 0.4;
    T.bluePatches = !big && rng() < 0.25;
    T.dustE = big && rng() < 0.33;
  }
  if (type === 'irregular' || type === 'peculiar') {
    T.elong = 1 + 1.4 * rng();
    T.elongPhi = TAU * rng();
    T.magBar = type === 'irregular' && rng() < 0.4; // off-centre bar, like the LMC
    T.starburst = 0.4 + 1.2 * rng();
    T.clumps = type === 'peculiar' ? 4 + Math.floor(rng() * 5) : 3 + Math.floor(rng() * 10);
    T.lanes = Math.floor(rng() * (type === 'peculiar' ? 12 : 6));
  }
  if (type === 'peculiar') {
    T.nucSep = 0.1 + 0.25 * rng();
    T.nucPhi = TAU * rng();
    const nTails = rng() < 0.25 ? 3 : 2;
    const spin = rng() < 0.5 ? 1 : -1;
    T.tails = [];
    for (let k = 0; k < nTails; k++)
      T.tails.push({ phi: (TAU * k) / nTails + 0.5 * (rng() - 0.5), len: 0.6 + 1.0 * rng(), curl: spin * (1.2 + 2 * rng()), s: k === 0 ? 1 : 0.35 + 0.65 * rng(), w: 0.05 + 0.08 * rng() });
  }
  T.desc = describe(g, T);
  return T;
}

// Spiral arms as a list of segments. Each has its own phase, pitch, start/end radius, strength and
// width, which covers the three classic arm classes:
//   grand design (M51, M81): two long, strong, nearly symmetric arms
//   multi-arm (M101, the Milky Way): 3-5 arms of uneven strength that fork into branches
//   flocculent (NGC 2841, NGC 4414): many short, patchy arm fragments
function makeArms(g, rng) {
  const st = g.stage;
  const barred = !!g.bar;
  let style;
  if (barred) style = rng() < 0.65 ? 'grand' : 'multi';
  else {
    const x = rng();
    const flocP = 0.1 + 0.35 * st;
    const grandP = 0.45 - 0.25 * st;
    style = x < flocP ? 'flocculent' : x < flocP + grandP ? 'grand' : 'multi';
  }
  const rin = 0.05 * (0.6 + 0.8 * rng()); // where unbarred arms start winding
  const baseW = (0.1 + 0.14 * st) * (0.8 + 0.45 * rng()); // angular half-width of an arm (rad)
  const segs = [];
  const r0Main = barred ? g.bar : 0.02;
  if (style === 'grand') {
    const n = barred && g.arms === 4 ? 4 : 2;
    for (let k = 0; k < n; k++)
      segs.push({ ph: (k * TAU) / n + (barred ? 0.08 : 0.35) * gaussian(rng), tw: g.twist * (1 + 0.1 * gaussian(rng)), r0: r0Main, r1: 0.95 + 0.35 * rng(), s: k === 0 ? 1 : 0.65 + 0.35 * rng(), w: baseW * (0.8 + 0.3 * rng()) });
  } else if (style === 'multi') {
    const n = 3 + Math.floor(rng() * 3);
    for (let k = 0; k < n; k++)
      segs.push({ ph: (k * TAU) / n + 0.45 * gaussian(rng), tw: g.twist * (0.85 + 0.3 * rng()), r0: r0Main + 0.1 * rng(), r1: 0.7 + 0.55 * rng(), s: 0.5 + 0.5 * rng(), w: baseW * (0.8 + 0.4 * rng()) });
  } else {
    const n = 8 + Math.floor(rng() * 8);
    for (let k = 0; k < n; k++) {
      const r0 = 0.08 + 0.6 * rng();
      segs.push({ ph: TAU * rng(), tw: g.twist * (0.8 + 0.4 * rng()), r0, r1: r0 + 0.15 + 0.35 * rng(), s: 0.4 + 0.6 * rng(), w: baseW * (1.2 + 0.6 * rng()) });
    }
  }
  const L = (r) => armLog(barred, g.bar, rin, r);
  // Branches: an arm forks partway out and the fork opens up (lower pitch winding).
  const nBranch = style === 'grand' ? Math.floor(rng() * 3) : style === 'multi' ? 2 + Math.floor(rng() * 3) : 0;
  const mains = segs.length;
  for (let i = 0; i < nBranch; i++) {
    const p = segs[Math.floor(rng() * mains)];
    const rb = p.r0 + (p.r1 - p.r0) * (0.3 + 0.4 * rng());
    const tw = p.tw * (0.7 + 0.2 * rng());
    segs.push({ ph: p.ph + p.tw * L(rb) - tw * L(rb) + 0.05, tw, r0: rb, r1: Math.min(1.35, rb + 0.3 + 0.35 * rng()), s: p.s * (0.35 + 0.35 * rng()), w: p.w * 0.8 });
  }
  // HII regions are strung along arms like beads; spacing varies per galaxy.
  for (const s of segs) {
    s.beadF = 10 + 30 * rng();
    s.beadPh = TAU * rng();
  }
  return { style, rin, segs, mains };
}

// Places in a galaxy you can lock onto once you've arrived at it: its core, each spiral arm, its ring,
// and points around its rim. Positions are galaxy-local [a, b, c] (ly; see toGalaxyLocal), R is the
// size of the place (its lock zone and arrival distance follow from it). Cached on the galaxy.
// What a galaxy is called on screen: its type (or its own name), and its Hubble class.
export function galaxyLabel(g) {
  return `${g.name ?? g.type + ' galaxy'} (${g.hubble})`;
}

export function galaxyLandmarks(g) {
  if (g.landmarks) return g.landmarks;
  const T = g.traits || {};
  const R = g.R;
  const out = [{ key: 'core', label: 'the core', at: [0, 0, 0], R: 0.12 * R }];
  const A = T.arm;
  if (A) {
    // the main arms (not their branches); a flocculent spiral's four strongest fragments
    let segs = A.segs.slice(0, A.mains);
    if (A.style === 'flocculent') segs = [...segs].sort((x, y) => y.s - x.s).slice(0, 4);
    segs.forEach((sg, k) => {
      const r = Math.min(0.75, Math.max(0.3, (sg.r0 + Math.min(sg.r1, 1)) / 2));
      const th = sg.ph + sg.tw * armLog(!!g.bar, g.bar, A.rin, r);
      const name = A.style === 'flocculent' ? 'arm fragment' : 'spiral arm';
      out.push({ key: `arm${k}`, label: `${name} ${k + 1}`, at: [r * R * Math.cos(th), r * R * Math.sin(th), 0], R: 0.14 * R });
    });
  }
  if (g.ring) {
    const off = T.ringOff || [0, 0];
    out.push({ key: 'ring', label: 'the ring', at: [(g.ring + off[0]) * R, off[1] * R, 0], R: 0.12 * R });
  }
  // the rim: four points around the edge (in the disk plane; around the middle of a galaxy with no disk)
  const rim = DISK_TYPES.has(g.type) ? 0.95 : 0.85;
  for (let k = 0; k < 4; k++) {
    const th = (k * TAU) / 4 + 0.4;
    out.push({ key: `rim${k}`, label: 'the outer rim', at: [rim * R * Math.cos(th), rim * R * Math.sin(th), 0], R: 0.12 * R });
  }
  g.landmarks = out;
  return out;
}

function armLog(barred, bar, rin, r) {
  return barred ? Math.log(Math.max(r, bar) / bar) : Math.log(1 + r / rin);
}

function describe(g, T) {
  const bits = [];
  const disk = DISK_TYPES.has(g.type);
  if (T.arm) bits.push(`${T.arm.style} arms (${T.arm.segs.length} segments)`);
  if (disk && T.lop > 0.03) bits.push('lopsided');
  if (disk && T.warp) bits.push('warped');
  if (T.boxy) bits.push('boxy bulge');
  if (T.ansae) bits.push('ansae');
  if (T.outerRing) bits.push('outer ring');
  if (T.spokes) bits.push(`${T.spokes} spokes`);
  if (T.ringOff && Math.hypot(...T.ringOff) > 0.04) bits.push('off-centre ring');
  if (T.innerRing) bits.push('inner ring');
  if (T.lens) bits.push('lens');
  if (T.dustRings && T.dustRings.length) bits.push(T.dustRings.length === 1 ? '1 dust ring' : `${T.dustRings.length} dust rings`);
  if (T.shells) bits.push(`${T.shells} shells`);
  if (T.nucleus) bits.push('nucleated');
  if (T.dustE) bits.push('dusty core');
  if (T.magBar) bits.push('Magellanic bar');
  if (T.tails) bits.push(`${T.tails.length} tidal tails`);
  if (T.starburst > 1.2) bits.push('starburst');
  if (T.core) bits.push(T.core < (g.type === 'elliptical' ? 0.09 : 0.22) ? 'compact core' : 'puffy core');
  if (ARMED.has(g.type) || g.type === 'irregular' || g.type === 'peculiar') bits.push(`star formation ${T.sfr.toFixed(2)}`);
  return bits.join(', ') || 'plain';
}

function hubbleName(type, stage, flat, bar, ring) {
  const st = stage < 0.33 ? 'a' : stage < 0.66 ? 'b' : 'c';
  switch (type) {
    case 'elliptical': return 'E' + Math.min(7, Math.round(10 * (1 - flat)));
    case 'lenticular': return bar ? 'SB0' : 'S0';
    case 'spiral': return 'S' + st;
    case 'barred': return 'SB' + (ring ? '(r)' : '') + st;
    case 'ring': return 'Ring';
    case 'irregular': return 'Irr';
    case 'peculiar': return 'Pec';
    default: return 'dE';
  }
}

// Spiral arm strength 0..1 at a disk-plane point, plus the signed angular offset from the strongest arm
// there (positive = concave/inner side, where the dust lanes sit).
export function armAt(g, a, b) {
  const A = g.traits && g.traits.arm;
  if (!A) return { arm: 0, off: 0, seg: null };
  const r = Math.hypot(a, b) / g.R;
  const th = Math.atan2(b, a);
  const L = armLog(!!g.bar, g.bar, A.rin, r);
  let best = 0, off = 0, seg = null;
  for (const s of A.segs) {
    if (r < s.r0 - 0.08 || r > s.r1 + 0.15) continue;
    const win = smooth(s.r0 - 0.06, s.r0 + 0.04, r) * (1 - smooth(s.r1 - 0.1, s.r1 + 0.12, r));
    const o = wrapPi(th - (s.ph + s.tw * L));
    const v = s.s * win * Math.exp(-(o * o) / (2 * s.w * s.w));
    if (v > best) {
      best = v;
      off = o;
      seg = s;
    }
  }
  return { arm: best, off, seg };
}

const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export function toGalaxyLocal(g, d) {
  return [
    d.x * g.u[0] + d.y * g.u[1] + d.z * g.u[2],
    d.x * g.v[0] + d.y * g.v[1] + d.z * g.v[2],
    d.x * g.n[0] + d.y * g.n[1] + d.z * g.n[2],
  ];
}

export function fromGalaxyLocal(g, a, b, c, out, i) {
  out[i] = a * g.u[0] + b * g.v[0] + c * g.n[0];
  out[i + 1] = a * g.u[1] + b * g.v[1] + c * g.n[1];
  out[i + 2] = a * g.u[2] + b * g.v[2] + c * g.n[2];
}

// Stars per cubic light year. Tuned so a Milky-Way-sized spiral gives ~0.003/ly³ at the Sun's radius.
export function galaxyDensity(g, a, b, c) {
  const R = g.R;
  if (DISK_TYPES.has(g.type)) {
    const r = Math.hypot(a, b);
    if (r > 1.4 * R) return 0;
    const T = g.traits;
    const h = R * T.h;
    const hz = R * 0.006 * T.thick;
    const vert = Math.exp(-Math.abs(c) / hz);
    let disk;
    if (ARMED.has(g.type)) disk = Math.exp(-r / h) * (0.3 + 1.6 * armAt(g, a, b).arm);
    else if (g.type === 'ring') disk = 0.15 * Math.exp(-r / h) + 0.25 * Math.exp(-(((r - g.ring * R) / (0.05 * R)) ** 2));
    else disk = Math.exp(-r / h) * 0.9;
    if (g.ring && g.type !== 'ring') disk += 0.6 * Math.exp(-(((r - g.ring * R) / (0.03 * R)) ** 2));
    let rho = disk * vert;
    const bs = T.bulge * R * 0.6;
    const cb = c / T.bulgeFlat;
    rho += 3 * Math.exp(-(r * r + cb * cb) / (2 * bs * bs));
    if (g.bar) {
      const L = g.bar * R;
      rho += 1.5 * Math.exp(-0.5 * ((a / L) ** 4 + (b / (T.barWidth * L)) ** 2 + (c / (0.12 * L)) ** 2));
    }
    return 0.054 * rho;
  }
  const T = g.traits;
  const aP = (T.core ?? (g.type === 'elliptical' ? 0.12 : 0.25)) * R;
  const K = g.type === 'elliptical' ? 0.1 : 0.01;
  const cc = c / g.flat;
  const bb = b / (T.flatB ?? 1);
  const d2 = a * a + bb * bb + cc * cc;
  if (d2 > 2.25 * R * R) return 0;
  return K * Math.pow(1 + d2 / (aP * aP), -2.5);
}

// The density the star tiers are generated from: the real density up to a ceiling, then it levels off
// smoothly. A galaxy's bulge and bar are 50+ times denser than the disk; generated star by star that's
// millions of bright stars around the centre, far more than can be drawn (the glow cloud still shows how
// bright the centre is). Ceiling per tier: near stars at ~SAT_NEAR, bright stars at ~SAT_BRIGHT per ly³.
export const STAR_SAT = { near: 0.01, bright: 0.0022 };
export function starDensity(rho, sat) {
  const x = rho / sat;
  return rho / Math.cbrt(1 + x * x * x);
}

function pickStarType(rng) {
  let x = rng();
  for (const t of STAR_TYPES) {
    if (x < t.p) return t;
    x -= t.p;
  }
  return STAR_TYPES[STAR_TYPES.length - 1];
}

// Stars in chunk (i, j, k) of the galaxy-local grid. Positions are galaxy-local (a, b, c).
export function starChunk(g, i, j, k) {
  if (!g.chunks) g.chunks = new Map();
  const key = i + ',' + j + ',' + k;
  let ch = g.chunks.get(key);
  if (ch) return ch;
  if (g.chunks.size > 30000) g.chunks.clear();

  const rng = mulberry32(hash(g.seed, 31, i, j, k));
  const ca = (i + 0.5) * CHUNK;
  const cb = (j + 0.5) * CHUNK;
  const cc = (k + 0.5) * CHUNK;
  const rho = starDensity(galaxyDensity(g, ca, cb, cc), STAR_SAT.near);
  const n = Math.min(poisson(rng, rho * CHUNK * CHUNK * CHUNK), MAX_STARS_PER_CHUNK);

  let clump = null;
  let extra = 0;
  if (g.type !== 'elliptical' && g.type !== 'lenticular' && rho > 1e-4 && rng() < Math.min(0.05, rho * 3)) {
    clump = { a: ca + (rng() - 0.5) * CHUNK, b: cb + (rng() - 0.5) * CHUNK, c: cc + (rng() - 0.5) * CHUNK, r: 3 + 9 * rng() };
    extra = Math.min(40 + Math.floor(rng() * 220), MAX_STARS_PER_CHUNK);
  }

  const count = n + extra;
  const pos = new Float64Array(count * 3);
  const lum = new Float32Array(count);
  const rad = new Float32Array(count);
  const col = new Float32Array(count * 3);
  for (let s = 0; s < count; s++) {
    if (s < n) {
      pos[s * 3] = ca + (rng() - 0.5) * CHUNK;
      pos[s * 3 + 1] = cb + (rng() - 0.5) * CHUNK;
      pos[s * 3 + 2] = cc + (rng() - 0.5) * CHUNK;
    } else {
      const sig = clump.r / 2;
      pos[s * 3] = clump.a + gaussian(rng) * sig;
      pos[s * 3 + 1] = clump.b + gaussian(rng) * sig;
      pos[s * 3 + 2] = clump.c + gaussian(rng) * sig;
    }
    const t = pickStarType(rng);
    const f = rng();
    lum[s] = logLerp(t.L[0], t.L[1], f);
    rad[s] = t.R[0] + (t.R[1] - t.R[0]) * f;
    col[s * 3] = t.c[0];
    col[s * 3 + 1] = t.c[1];
    col[s * 3 + 2] = t.c[2];
  }
  ch = { count, pos, lum, rad, col, clump };
  g.chunks.set(key, ch);
  return ch;
}

// How much star formation is going on at a galaxy-local point, relative to average (0 = none).
function youngFactor(g, a, b, c) {
  const T = g.traits;
  switch (g.type) {
    case 'spiral':
    case 'barred':
      return (0.12 + 1.7 * armAt(g, a, b).arm) * (0.5 + T.sfr);
    case 'ring': {
      const r = Math.hypot(a - T.ringOff[0] * g.R, (b - T.ringOff[1] * g.R) / T.ringQ) / g.R;
      return 0.1 + 2 * Math.exp(-(((r - g.ring) / T.ringWidth) ** 2));
    }
    case 'irregular':
    case 'peculiar':
      return 0.6 * T.starburst;
    default:
      return 0.03; // ellipticals, lenticulars, dwarf ellipticals: old stars only
  }
}

// Bright stars in chunk (i, j, k) of the galaxy-local BRIGHT_CHUNK grid.
export function brightChunk(g, i, j, k) {
  if (!g.bchunks) g.bchunks = new Map();
  const key = i + ',' + j + ',' + k;
  let ch = g.bchunks.get(key);
  if (ch) return ch;
  if (g.bchunks.size > 6000) g.bchunks.clear();

  const rng = mulberry32(hash(g.seed, 61, i, j, k));
  const S = BRIGHT_CHUNK / BRIGHT_SUB;
  const V = S * S * S;
  const pos = [], lum = [], rad = [], col = [];
  for (let u = 0; u < BRIGHT_SUB; u++)
    for (let v = 0; v < BRIGHT_SUB; v++)
      for (let w = 0; w < BRIGHT_SUB; w++) {
        const a0 = i * BRIGHT_CHUNK + u * S, b0 = j * BRIGHT_CHUNK + v * S, c0 = k * BRIGHT_CHUNK + w * S;
        const rho = starDensity(galaxyDensity(g, a0 + S / 2, b0 + S / 2, c0 + S / 2), STAR_SAT.bright);
        if (rho <= 0) continue;
        const young = youngFactor(g, a0 + S / 2, b0 + S / 2, c0 + S / 2);
        for (const t of BRIGHT_TYPES) {
          const n = Math.min(poisson(rng, rho * V * t.rate * (t.young ? young : 1)), MAX_BRIGHT_PER_CELL);
          for (let q = 0; q < n; q++) {
            pos.push(a0 + rng() * S, b0 + rng() * S, c0 + rng() * S);
            const f = rng();
            lum.push(logLerp(t.L[0], t.L[1], f));
            rad.push(t.R[0] + (t.R[1] - t.R[0]) * f);
            const k3 = t.alt && rng() < 0.4 ? t.alt : t.c;
            col.push(k3[0], k3[1], k3[2]);
          }
        }
      }
  ch = { count: lum.length, pos: Float64Array.from(pos), lum: Float32Array.from(lum), rad: Float32Array.from(rad), col: Float32Array.from(col) };
  g.bchunks.set(key, ch);
  return ch;
}

// Nearest star and star clump to a galaxy-local point (searches the surrounding 3x3x3 chunks).
export function nearestStar(g, a, b, c) {
  const i0 = Math.floor(a / CHUNK);
  const j0 = Math.floor(b / CHUNK);
  const k0 = Math.floor(c / CHUNK);
  let starDist = Infinity;
  let star = null; // which star: { tag, i, j, k, s, ch } (tag 'n' near tier, 'b' bright tier)
  let clumpRatio = Infinity;
  let clump = null;
  for (let i = i0 - 1; i <= i0 + 1; i++)
    for (let j = j0 - 1; j <= j0 + 1; j++)
      for (let k = k0 - 1; k <= k0 + 1; k++) {
        const ch = starChunk(g, i, j, k);
        const p = ch.pos;
        for (let s = 0; s < ch.count; s++) {
          const d = Math.hypot(p[s * 3] - a, p[s * 3 + 1] - b, p[s * 3 + 2] - c);
          if (d < starDist) {
            starDist = d;
            star = { tag: 'n', i, j, k, s, ch };
          }
        }
        if (ch.clump) {
          const cl = ch.clump;
          const ratio = Math.hypot(cl.a - a, cl.b - b, cl.c - c) / cl.r;
          if (ratio < clumpRatio) {
            clumpRatio = ratio;
            clump = cl;
          }
        }
      }
  // Bright stars live on their own coarser grid; include the ones in this and the adjacent chunks.
  const bi = Math.floor(a / BRIGHT_CHUNK), bj = Math.floor(b / BRIGHT_CHUNK), bk = Math.floor(c / BRIGHT_CHUNK);
  for (let i = bi - 1; i <= bi + 1; i++)
    for (let j = bj - 1; j <= bj + 1; j++)
      for (let k = bk - 1; k <= bk + 1; k++) {
        const ch = brightChunk(g, i, j, k);
        const p = ch.pos;
        for (let s = 0; s < ch.count; s++) {
          const dx = p[s * 3] - a, dy = p[s * 3 + 1] - b, dz = p[s * 3 + 2] - c;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < starDist * starDist) {
            starDist = Math.sqrt(d2);
            star = { tag: 'b', i, j, k, s, ch };
          }
        }
      }
  return { starDist, star, clump, clumpDist: clump ? clumpRatio * clump.r : Infinity };
}

// A star's identity and properties, from a nearestStar hit. The id matches target.js star ids.
export function starRecord(g, hit) {
  const { ch, s } = hit;
  const la = ch.pos[s * 3], lb = ch.pos[s * 3 + 1], lc = ch.pos[s * 3 + 2];
  return {
    id: `${g.id}/${hit.tag}${hit.i},${hit.j},${hit.k}/${s}`,
    pos: offset(g.pos, la * g.u[0] + lb * g.v[0] + lc * g.n[0], la * g.u[1] + lb * g.v[1] + lc * g.n[1], la * g.u[2] + lb * g.v[2] + lc * g.n[2]),
    L: ch.lum[s], // solar luminosities
    Rsun: ch.rad[s], // solar radii
    col: [ch.col[s * 3], ch.col[s * 3 + 1], ch.col[s * 3 + 2]],
  };
}

// Glow blobs that stand in for the galaxy's billions of stars when seen from nearby, plus a separate set of
// dust blobs that absorb light (drawn with multiplicative blending on top of the glow).
// Positions are world-oriented offsets from the galaxy center.
//
// Built from what telescope images show: a cream bulge, a bar, a warm old disk, saturated blue arms of
// young stars strung with hot-pink HII regions, brown dust lanes on the arms' inner edges, rings,
// globular clusters around ellipticals, tidal tails on mergers. Diffuse light uses big soft blobs that
// grow with radius so it reads as smooth glow, not grain; only the young/HII parts are fine-grained.
// Every colour, proportion and structural choice comes from the galaxy's own traits (makeTraits).

function makeBuffers(g, N) {
  const B = { pos: new Float64Array(N * 3), size: new Float32Array(N), sb: new Float32Array(N), col: new Float32Array(N * 3), count: 0, N };
  B.put = (a, b, c, s, bright, k) => {
    if (B.count >= N) return;
    const i = B.count++;
    fromGalaxyLocal(g, a, b, c, B.pos, i * 3);
    B.size[i] = s;
    B.sb[i] = bright;
    B.col[i * 3] = k[0];
    B.col[i * 3 + 1] = k[1];
    B.col[i * 3 + 2] = k[2];
  };
  return B;
}

// Pick an index from cumulative weights.
function pickWeighted(rng, cum) {
  const x = rng() * cum[cum.length - 1];
  let i = 0;
  while (i < cum.length - 1 && cum[i] < x) i++;
  return i;
}

export function galaxyCloud(g, N = 70000) {
  if (g.cloud) return g.cloud;
  const rng = mulberry32(hash(g.seed, 41));
  const R = g.R;
  const T = g.traits;
  const P = T.pal;
  const B = makeBuffers(g, N);
  const D = makeBuffers(g, 16000); // dust
  const put = B.put;
  const expR = (h, max) => {
    let r;
    do r = -h * Math.log(rng() * rng() + 1e-12);
    while (r > max);
    return r;
  };
  const thick = (s) => (rng() < 0.5 ? -1 : 1) * -Math.log(rng() + 1e-12) * s;
  // Diffuse light: soft blobs whose size tracks radius, so density falls off smoothly.
  const soft = (r, base, grow) => R * (base + grow * (r / R)) * (0.7 + 0.6 * rng());
  const dustBlob = (a, b, c, s, k) => D.put(a, b, c, s, k, P.dust);
  const youngAt = (r) => mix3(P.youngW, P.young, Math.min(1, r / (0.5 * R)));

  if (g.type === 'elliptical' || g.type === 'dwarf') {
    const big = g.type === 'elliptical';
    const aP = T.core * R;
    const nGC = big ? Math.floor(N * 0.012 * T.gcRich) : 0;
    const nShell = T.shells ? Math.floor(N * 0.1) : 0;
    const nNuc = T.nucleus ? Math.floor(N * 0.02) : 0;
    const nBlue = T.bluePatches ? Math.floor(N * 0.05) : 0;
    const nMain = N - nGC - nShell - nNuc - nBlue;
    while (B.count < nMain) {
      let r;
      do r = aP / Math.sqrt(Math.pow(rng() + 1e-9, -2 / 3) - 1);
      while (r > 1.5 * R);
      const d = randomUnit(rng);
      let a = d[0] * r, b = d[1] * r * T.flatB, c = d[2] * r * g.flat;
      // Boxy or disky isophotes: push points out (or in) along the diagonals.
      const sc = 1 + T.boxyE * Math.cos(4 * Math.atan2(c, a));
      a *= sc;
      c *= sc;
      const k = big ? mix3(P.core, P.old, Math.min(1, r / (0.5 * R))) : mix3(P.old, [0.92, 0.9, 0.88], 0.5);
      put(a, b, c, soft(r, 0.008, 0.05), big ? 0.14 : 0.16, k);
    }
    // Shells: thin arcs at alternating sides of the major axis, getting fainter outward.
    if (nShell) {
      const shells = [];
      for (let s = 0; s < T.shells; s++) shells.push({ r: (0.3 + (1.1 * (s + 1)) / T.shells) * R * (0.9 + 0.2 * rng()), side: s % 2 ? -1 : 1 });
      while (B.count < nMain + nShell) {
        const sh = shells[Math.floor(rng() * shells.length)];
        const psi = gaussian(rng) * 0.6;
        const e = rng() * TAU;
        // Sharp outer edge, softer inside: shells are caustics of stars piling up at turnaround.
        const r = sh.r - Math.abs(gaussian(rng)) * 0.012 * R;
        put(sh.side * Math.cos(psi) * r, Math.sin(psi) * Math.cos(e) * r * T.flatB, Math.sin(psi) * Math.sin(e) * r * g.flat, R * (0.004 + 0.005 * rng()), 1.4 * (1.3 - sh.r / (1.6 * R)), P.old);
      }
    }
    // Nucleated dwarfs: a tiny bright star cluster at the centre.
    while (B.count < nMain + nShell + nNuc) {
      const d = randomUnit(rng);
      const r = Math.abs(gaussian(rng)) * 0.012 * R;
      put(d[0] * r, d[1] * r, d[2] * r, R * 0.004, 1.2, P.core);
    }
    // A few dwarfs still have a little young star formation.
    if (nBlue) {
      const spots = [];
      for (let k = 0; k < 2 + Math.floor(rng() * 3); k++) spots.push([gaussian(rng) * aP, gaussian(rng) * aP]);
      while (B.count < nMain + nShell + nNuc + nBlue) {
        const s = spots[Math.floor(rng() * spots.length)];
        put(s[0] + gaussian(rng) * 0.03 * R, s[1] + gaussian(rng) * 0.03 * R, gaussian(rng) * 0.02 * R, R * (0.004 + 0.006 * rng()), 0.8, rng() < 0.4 ? P.hii : P.youngW);
      }
    }
    while (B.count < N) {
      const r = expR(0.35 * R, 2.5 * R);
      const d = randomUnit(rng);
      put(d[0] * r, d[1] * r, d[2] * r, R * 0.0015, 4, P.gc);
    }
    // Some giant ellipticals carry chaotic dust filaments in the core (NGC 1316, NGC 4696, ...).
    if (T.dustE) {
      const nf = 6 + Math.floor(rng() * 14);
      for (let f = 0; f < nf; f++) {
        let a = gaussian(rng) * 0.08 * R, b = gaussian(rng) * 0.08 * R, c = gaussian(rng) * 0.05 * R;
        let th = rng() * TAU;
        for (let s = 0; s < 120; s++) {
          th += gaussian(rng) * 0.35;
          a += Math.cos(th) * 0.003 * R;
          b += Math.sin(th) * 0.003 * R;
          c += gaussian(rng) * 0.001 * R;
          dustBlob(a, b, c, R * (0.005 + 0.008 * rng()), 0.5);
        }
      }
    }
  } else if (g.type === 'irregular' || g.type === 'peculiar') {
    const pec = g.type === 'peculiar';
    // Everything is laid out in an elongated frame rotated by elongPhi.
    const ce = Math.cos(T.elongPhi), se = Math.sin(T.elongPhi);
    const sq = Math.sqrt(T.elong);
    const rot = (x, y) => [x * ce - y * se, x * se + y * ce];
    const clumps = [];
    for (let k = 0; k < T.clumps; k++) {
      const r = R * (pec ? 0.25 : 0.55) * Math.sqrt(rng());
      const th = TAU * rng();
      const [x, y] = rot(r * Math.cos(th) * sq, (r * Math.sin(th)) / sq);
      clumps.push([x, y, (0.05 + 0.14 * rng()) * R, 0.3 + rng()]);
    }
    const ccum = [];
    clumps.reduce((s, c, i) => (ccum[i] = s + c[3]), 0);
    const nucs = pec
      ? [-0.5, 0.5].map((f) => [f * T.nucSep * R * Math.cos(T.nucPhi), f * T.nucSep * R * Math.sin(T.nucPhi), f < 0 ? 0.55 : 0.45])
      : [];
    const tcum = [];
    if (pec) T.tails.reduce((s, t, i) => (tcum[i] = s + t.s * t.len), 0);
    const knotFrac = Math.min(0.6, 0.25 * T.starburst);
    const fNuc = pec ? 0.12 : 0;
    const fTail = pec ? 0.28 : 0;
    const fBar = T.magBar ? 0.12 : 0;
    const fBody = pec ? 0.15 : 0.3;
    while (B.count < N) {
      const x = rng();
      if (x < fNuc) {
        const nu = rng() < nucs[0][2] ? nucs[0] : nucs[1];
        const r = Math.abs(gaussian(rng)) * 0.05 * R;
        const d = randomUnit(rng);
        put(nu[0] + d[0] * r, nu[1] + d[1] * r, d[2] * r, soft(r, 0.006, 0.2), 0.3, P.core);
      } else if (x < fNuc + fTail) {
        const t0 = T.tails[pickWeighted(rng, tcum)];
        const t = Math.pow(rng(), 0.7);
        const r = 0.15 * R + t * t0.len * R;
        const th = t0.phi + t0.curl * t + gaussian(rng) * t0.w;
        put(r * Math.cos(th), r * Math.sin(th) * 0.7, gaussian(rng) * 0.05 * R, soft(t * R, 0.006, 0.02), 0.22 * (1 - 0.6 * t) * t0.s, rng() < 0.6 ? P.youngW : P.old);
      } else if (x < fNuc + fTail + fBar) {
        // Off-centre Magellanic bar.
        const [bx, by] = rot(0.12 * R + (rng() * 2 - 1) * 0.3 * R, 0.08 * R + gaussian(rng) * 0.06 * R);
        put(bx, by, gaussian(rng) * 0.04 * R, R * (0.01 + 0.01 * rng()), 0.28, rng() < 0.5 ? P.old : P.youngW);
      } else if (x < fNuc + fTail + fBar + fBody) {
        const [a, b] = rot(gaussian(rng) * 0.3 * R * sq + 0.1 * R, (gaussian(rng) * 0.22 * R) / sq);
        put(a, b, gaussian(rng) * 0.12 * R * g.flat, soft(Math.hypot(a, b), 0.03, 0.05), 0.1, pec ? P.old : mix3(P.old, P.young, 0.5));
      } else {
        const c = clumps[pickWeighted(rng, ccum)];
        const knot = rng() < knotFrac;
        const spread = knot ? 0.6 : 1;
        const a = c[0] + gaussian(rng) * c[2] * spread;
        const b = c[1] + gaussian(rng) * c[2] * spread;
        if (knot) put(a, b, gaussian(rng) * 0.03 * R, R * (0.006 + 0.01 * rng()), 1.2, rng() < 0.75 ? P.hii : P.youngW);
        else put(a, b, gaussian(rng) * 0.06 * R, R * (0.008 + 0.014 * rng()), 0.3, P.young);
      }
    }
    // Lanes of dust threading the clumps.
    for (let f = 0; f < T.lanes; f++) {
      let a = gaussian(rng) * 0.15 * R, b = gaussian(rng) * 0.15 * R;
      let th = rng() * TAU;
      for (let s = 0; s < 150; s++) {
        th += gaussian(rng) * 0.25;
        a += Math.cos(th) * 0.004 * R;
        b += Math.sin(th) * 0.004 * R;
        dustBlob(a + gaussian(rng) * 0.01 * R, b + gaussian(rng) * 0.01 * R, gaussian(rng) * 0.01 * R, R * (0.01 + 0.015 * rng()), pec ? 0.35 : 0.2);
      }
    }
  } else {
    // Disk galaxies: spiral, barred, lenticular, ring.
    const armed = ARMED.has(g.type);
    const A = T.arm;
    const bulgeScale = T.bulge / Math.max(g.bulge, 1e-3);
    const fBulge = (g.type === 'lenticular' ? 0.3 : g.type === 'ring' ? 0.12 : 0.08 + 0.14 * (1 - g.stage)) * Math.min(1.6, bulgeScale);
    const fBar = g.bar ? 0.12 : 0;
    const fAnsae = T.ansae ? 0.015 : 0;
    const fRing = g.type === 'ring' ? 0.5 : g.ring ? 0.07 : 0;
    const fOuter = T.outerRing ? 0.05 : 0;
    const fLens = T.lens ? 0.12 : 0;
    const fFaint = T.faintRing ? 0.04 : 0;
    const fArm = armed ? 0.3 + 0.35 * T.sfr : 0;
    const knotP = 0.03 + 0.2 * T.sfr;
    const h = T.h * R;
    // Lopsided and warped outer disk.
    const bend = (a, b, c) => {
      const rr = Math.hypot(a, b) / R;
      a += T.lop * R * rr * Math.cos(T.lopPhi);
      b += T.lop * R * rr * Math.sin(T.lopPhi);
      if (T.warp) c += (T.warp * R * Math.max(0, rr - 0.6) ** 2 / 0.16) * Math.sin(Math.atan2(b, a) - T.warpPhi);
      return [a, b, c];
    };
    const dput = (a, b, c, s, sb, k) => {
      const p = bend(a, b, c);
      put(p[0], p[1], p[2], s, sb, k);
    };
    const segs = A ? A.segs : [];
    const scum = [];
    segs.reduce((s, sg, i) => (scum[i] = s + sg.s * (sg.r1 - sg.r0)), 0);
    const L = (r) => armLog(!!g.bar, g.bar, A ? A.rin : 0.05, r / R);
    // Radius along one arm segment, following the disk's exponential profile.
    const segR = (sg, hh, maxF) => {
      const lo = sg.r0 * R, hi = Math.min(sg.r1, maxF) * R;
      for (let t = 0; t < 20; t++) {
        const r = -hh * Math.log(rng() * rng() + 1e-12);
        if (r >= lo && r <= hi) return r;
      }
      return lo + (hi - lo) * rng();
    };
    const ringXY = (rr, q, th, off) => [rr * Math.cos(th) + off[0] * R, rr * Math.sin(th) * q + off[1] * R];
    const ringOff = T.ringOff || [0, 0];
    let acc;
    while (B.count < N) {
      const x = rng();
      if (x < (acc = fBulge)) {
        const s = T.bulge * R * 0.6;
        const r = Math.abs(gaussian(rng)) * s;
        const d = randomUnit(rng);
        let c = d[2] * r * T.bulgeFlat;
        if (T.boxy) c *= 0.6 + 0.9 * Math.abs(d[0]); // peanut: thicker away from the centre along the bar
        put(d[0] * r, d[1] * r, c, soft(r, 0.006, 0.25), 0.22, P.core);
      } else if (x < (acc += fBar)) {
        const Lb = g.bar * R;
        const a = (rng() * 2 - 1) * Lb * Math.pow(rng(), 0.3);
        put(a, gaussian(rng) * T.barWidth * Lb, gaussian(rng) * 0.08 * Lb, R * (0.01 + 0.012 * rng()), 0.35, P.core);
      } else if (x < (acc += fAnsae)) {
        const Lb = g.bar * R * (rng() < 0.5 ? 1 : -1);
        put(Lb + gaussian(rng) * 0.04 * R, gaussian(rng) * 0.03 * R, gaussian(rng) * 0.01 * R, R * (0.006 + 0.008 * rng()), 0.6, mix3(P.core, P.youngW, 0.4));
      } else if (x < (acc += fRing)) {
        const isRingGal = g.type === 'ring';
        const inner = isRingGal && T.innerRing && rng() < 0.25;
        const spoke = isRingGal && T.spokes && !inner && rng() < 0.12;
        const rr = (inner ? T.innerRing : g.ring) * R;
        const th = TAU * rng();
        if (spoke) {
          const k = Math.floor(rng() * T.spokes);
          const sth = (TAU * k) / T.spokes + gaussian(rng) * 0.03;
          const f = 0.15 + 0.75 * rng();
          const [a, b] = ringXY(rr * f, T.ringQ, sth, [ringOff[0] * f, ringOff[1] * f]);
          dput(a + gaussian(rng) * 0.01 * R, b + gaussian(rng) * 0.01 * R, thick(R * 0.006), R * (0.006 + 0.006 * rng()), 0.25, P.youngW);
        } else {
          const w = (isRingGal ? T.ringWidth : 0.025) * R * (inner ? 0.6 : 1);
          // Knots bunch up along the ring instead of being spread evenly.
          const bunch = isRingGal ? 0.5 + 0.5 * Math.sin(th * T.ringKnotFreq + g.seed) : 0.5;
          const knot = rng() < 0.25 * (0.3 + 1.4 * bunch * bunch);
          const [a, b] = ringXY(rr + gaussian(rng) * w, T.ringQ, th, isRingGal ? ringOff : [0, 0]);
          dput(a, b, thick(R * 0.008), knot ? R * (0.004 + 0.006 * rng()) : R * (0.005 + 0.01 * rng()), knot ? 1.4 : 0.4, knot ? (rng() < 0.6 ? P.hii : P.youngW) : P.young);
        }
      } else if (x < (acc += fOuter)) {
        const th = TAU * rng();
        const [a, b] = ringXY(T.outerRing * R + gaussian(rng) * 0.03 * R, 0.85, th, [0, 0]);
        dput(a, b, thick(R * 0.01), R * (0.008 + 0.012 * rng()), 0.22, rng() < 0.5 ? P.young : P.old);
      } else if (x < (acc += fLens)) {
        const r = T.lens * R * Math.sqrt(rng());
        const th = TAU * rng();
        put(r * Math.cos(th), r * Math.sin(th), thick(R * 0.008), soft(r, 0.015, 0.05), 0.12, mix3(P.core, P.old, 0.5));
      } else if (x < (acc += fFaint)) {
        const th = TAU * rng();
        const [a, b] = ringXY(T.faintRing * R + gaussian(rng) * 0.025 * R, 1, th, [0, 0]);
        dput(a, b, thick(R * 0.01), R * (0.01 + 0.01 * rng()), 0.12, P.old);
      } else if (x < (acc += fArm)) {
        const sg = segs[pickWeighted(rng, scum)];
        const r = segR(sg, h, 1.35);
        const rf = r / R;
        const taper = smooth(sg.r0 - 0.06, sg.r0 + 0.04, rf) * (1 - smooth(sg.r1 - 0.1, sg.r1 + 0.12, rf));
        if (rng() > 0.25 + 0.75 * taper) continue;
        const th = sg.ph + sg.tw * L(r) + gaussian(rng) * sg.w * (rng() < 0.3 ? 1.8 : 0.85); // core + feathery wings
        const a = r * Math.cos(th), b = r * Math.sin(th);
        const bead = 0.5 + 0.5 * Math.sin(rf * sg.beadF + sg.beadPh);
        const knot = rng() < knotP * (0.2 + 1.6 * bead * bead);
        if (knot) dput(a, b, thick(R * 0.004 * T.thick), R * (0.004 + 0.006 * rng()), 1.6, rng() < 0.6 ? P.hii : P.youngW);
        else dput(a, b, thick(R * 0.01 * T.thick), R * (0.005 + 0.012 * rng()), 0.9 * (0.6 + 0.4 * sg.s), youngAt(r));
      } else {
        const r = expR(g.type === 'lenticular' ? h * 0.8 : h, T.edge * R);
        const th = TAU * rng();
        dput(r * Math.cos(th), r * Math.sin(th), thick(R * 0.015 * T.thick), soft(r, 0.02, 0.06), g.type === 'lenticular' ? 0.14 : 0.07, P.old);
      }
    }
    // Dust: lanes on the inner edge of each arm (spirals), concentric rings (S0s), the ring's inner edge.
    if (g.dust > 0) {
      const nd = D.N;
      const dcum = [];
      segs.reduce((s, sg, i) => (dcum[i] = s + sg.s * sg.s * (Math.min(sg.r1, 1.1) - sg.r0)), 0);
      for (let k = 0; k < nd; k++) {
        if (armed) {
          const sg = segs[pickWeighted(rng, dcum)];
          const r = Math.max(0.04 * R, segR(sg, h * 1.2, 1.1));
          const lane = 0.8 * sg.w * (1 + 0.4 * gaussian(rng));
          const th = sg.ph + sg.tw * L(r) + lane + gaussian(rng) * 0.3 * sg.w;
          // Spurs: feathery dust crossing the arms at a steep angle.
          const spur = rng() < 0.2 ? gaussian(rng) * 0.04 * R : 0;
          const p = bend(r * Math.cos(th) + spur, r * Math.sin(th) - spur, gaussian(rng) * 0.003 * R);
          dustBlob(p[0], p[1], p[2], R * (0.006 + 0.012 * rng()), 0.5 * g.dust * sg.s);
        } else if (g.type === 'lenticular') {
          if (!T.dustRings.length) break;
          // All 16k dust blobs are shared between the rings, so fewer rings means denser ones: scale down.
          const ringR = R * T.dustRings[Math.floor(rng() * T.dustRings.length)] * (1 + 0.03 * gaussian(rng));
          const th = TAU * rng();
          dustBlob(ringR * Math.cos(th), ringR * Math.sin(th), gaussian(rng) * 0.002 * R, R * (0.006 + 0.008 * rng()), 0.09 * T.dustRings.length * g.dust);
        } else if (g.type === 'ring') {
          const th = TAU * rng();
          const [a, b] = ringXY(g.ring * R * 0.94 + gaussian(rng) * 0.01 * R, T.ringQ, th, ringOff);
          dustBlob(a, b, 0, R * (0.008 + 0.006 * rng()), 0.3);
        }
      }
    }
  }
  g.cloud = { count: B.count, pos: B.pos, size: B.size, sb: B.sb, col: B.col, dust: { count: D.count, pos: D.pos, size: D.size, sb: D.sb, col: D.col } };
  return g.cloud;
}
