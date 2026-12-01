// Colliding galaxies: out between the galaxies of a group or cluster, two of them are falling through
// each other. You watch the encounter play out: they swing in, pass close, and gravity tears long
// curving tails of stars out of both, with a bridge of stars between them and knots of new blue-pink
// stars lit up by the collision. Keep the crosshair on them (witness it) and a memory comes back.
//
// A real encounter takes hundreds of millions of years; here it plays out over about a minute. The
// motion comes from a small gravity simulation (render/collision.js): the two galaxies' cores as point
// masses, their stars as test particles, the way the first simulations of this did it (Toomre & Toomre
// 1972). This file holds what the sim needs: where, how big, the encounter's setup and its clock.

export const COLLISION = {
  dist: [0.1, 0.2], // how far away it appears, as a fraction of the group's radius...
  distClamp: [1.6e5, 2.6e5], // ...kept within these (ly): the pair spans ~20-30 deg of the view
  galaxyR: [30000, 50000], // the larger galaxy's disk radius (ly): the simulation's unit of length
  massRatio: [0.45, 1], // the smaller one's mass, as a fraction of the larger's
  peri: [0.9, 1.4], // closest approach (of the orbit they start on), in units of the larger disk's radius
  start: 5, // their separation when it appears (same units)
  bind: 0.9, // they start at this fraction of the speed that would just let them escape each other...
  friction: 0.15, // ...and, close together, lose orbital speed to each other's stars and dark matter
  // (dynamical friction, per simulation time unit), so after the first pass they fall back and merge
  frictionRange: 1.5, // how close (same units) that drag acts
  // The simulation's clock (its own time units, G = M = R = 1; ~ 1 unit = 100 million years for these
  // galaxies): fast through the approach and the first pass, then slower so the tails and the merger can
// be watched.
  rate: 0.35, // simulation units per second at first (first close pass ~16 s in)...
  slowAfter: 8, // ...until this far into the simulation (the tails coming out)...
  slowRate: 0.15, // ...then this, while they swing back out, fall together again and merge (~2 min in)
  maxT: 22, // and it stops here (one galaxy, its tails hanging): the baby galaxy is born...
  handover: 4, // ...and the simulation fades out over this many s as the real galaxy takes its place
  babyR: 1.3, // the baby galaxy's radius, in units of the larger parent's disk
  witnessAfter: 2.5, // simulation units after their closest pass: it can be witnessed once the tails are out
  leave: 2.5, // it's over once you're this many times farther than it appeared
};

export function createCollision({ id, pos, dist, rng }) {
  const C = COLLISION;
  const pick = ([a, b]) => a + (b - a) * rng();
  const unit = pick(C.galaxyR);
  const setup = {
    seed: Math.floor(rng() * 2 ** 31),
    unit, // ly per simulation unit
    q: pick(C.massRatio),
    peri: pick(C.peri),
    start: C.start,
  };
  // When they first pass closest (simulation time), from the same core orbit the renderer runs.
  const periT = firstPass(setup);
  const simTime = (t) => {
    const fast = C.slowAfter / C.rate; // s
    const s = t < fast ? t * C.rate : C.slowAfter + (t - fast) * C.slowRate;
    return Math.min(C.maxT, s);
  };
  return {
    kind: 'collision',
    label: 'colliding galaxies',
    id,
    pos, // their centre of mass (fixed)
    t: 0,
    duration: Infinity,
    dist,
    setup,
    standoff: 6 * unit, // arrival distance if you lock on and fly to it
    left: false,
    born: null, // the time (s) the baby galaxy was born
    update(dt, state, d) {
      this.t += dt;
      if (d === undefined) return;
      // The merger finishes: a new galaxy, there for good (director.js adds it to the universe). Leave
      // after the first pass and it still happens (nothing can stop them now); you just don't see it.
      const lvl = state.scale?.level;
      const going = d > C.leave * dist || lvl === 'star' || lvl === 'planet';
      if (!this.born && (simTime(this.t) >= C.maxT || (going && simTime(this.t) > periT))) {
        this.born = this.t;
        this.baby = { id: `baby:${id}`, seed: setup.seed, pos, R: C.babyR * unit };
      }
      if (going || (this.born && this.t > this.born + C.handover)) this.left = true;
    },
    get done() {
      return this.left;
    },
    periT,
    witnessable() {
      return simTime(this.t) > periT + C.witnessAfter && !this.left;
    },
    // What the renderer draws: b = fade in; simT = how far into the encounter (simulation units).
    visual() {
      const fade = this.born ? Math.max(0, 1 - (this.t - this.born) / C.handover) : 1;
      return { collision: true, id, b: Math.min(1, this.t / 3) * fade, simT: simTime(this.t), setup };
    },
  };
}

// The two galaxies' cores (simulation units: G = 1, the larger's mass 1): softened point masses that
// start `start` apart, coming in on an orbit with closest approach `peri`, slowed to `bind` of the escape
// speed. Returns their masses and starting positions and velocities (about their centre of mass, which
// stays put). render/collision.js runs these, plus the stars.
export const SOFT2 = 0.12 * 0.12; // softening, squared (keeps a close pass from flinging stars to infinity)
export function initialCores(setup) {
  const { q, peri, start } = setup;
  const M = 1 + q;
  // a parabolic orbit at true anomaly f (negative: still coming in), then slowed
  const f = -Math.acos(Math.min(1, (2 * peri) / start - 1));
  const r = (2 * peri) / (1 + Math.cos(f));
  const h = Math.sqrt(2 * M * peri);
  const vr = (M / h) * Math.sin(f), vt = h / r;
  const c = Math.cos(f), s = Math.sin(f);
  const rel = { p: [r * c, r * s, 0], v: [(vr * c - vt * s) * COLLISION.bind, (vr * s + vt * c) * COLLISION.bind, 0] };
  return {
    M: [1, q],
    core: [
      { p: rel.p.map((x) => (-q / M) * x), v: rel.v.map((x) => (-q / M) * x) },
      { p: rel.p.map((x) => x / M), v: rel.v.map((x) => x / M) },
    ],
  };
}

// One leapfrog step of the cores: each pulled by the other, plus the drag when they're close.
export function stepCores(cores, h) {
  const { M, core } = cores;
  const acc = () => {
    const dx = core[1].p[0] - core[0].p[0], dy = core[1].p[1] - core[0].p[1], dz = core[1].p[2] - core[0].p[2];
    const r2 = dx * dx + dy * dy + dz * dz + SOFT2;
    const f = 1 / (r2 * Math.sqrt(r2));
    return [[M[1] * f * dx, M[1] * f * dy, M[1] * f * dz], [-M[0] * f * dx, -M[0] * f * dy, -M[0] * f * dz]];
  };
  let a = acc();
  for (let c = 0; c < 2; c++) for (let j = 0; j < 3; j++) core[c].v[j] += 0.5 * h * a[c][j];
  for (let c = 0; c < 2; c++) for (let j = 0; j < 3; j++) core[c].p[j] += h * core[c].v[j];
  a = acc();
  for (let c = 0; c < 2; c++) for (let j = 0; j < 3; j++) core[c].v[j] += 0.5 * h * a[c][j];
  const sep = coreSeparation(cores);
  const drag = Math.exp(-COLLISION.friction * h * Math.exp(-((sep / COLLISION.frictionRange) ** 2)));
  for (let c = 0; c < 2; c++) for (let j = 0; j < 3; j++) core[c].v[j] *= drag;
  return sep;
}
export function coreSeparation({ core }) {
  return Math.hypot(core[1].p[0] - core[0].p[0], core[1].p[1] - core[0].p[1], core[1].p[2] - core[0].p[2]);
}
export const CORE_STEP = 0.01; // simulation time per step

function firstPass(setup) {
  const cores = initialCores(setup);
  let t = 0, last = Infinity;
  for (let i = 0; i < 5000; i++) {
    const sep = stepCores(cores, CORE_STEP);
    t += CORE_STEP;
    if (sep > last) return t;
    last = sep;
  }
  return t;
}
