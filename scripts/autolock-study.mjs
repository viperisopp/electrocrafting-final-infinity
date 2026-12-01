// Usage: node scripts/autolock-study.mjs [trials per place]
//   AUTOLOCK_CORRECT=1  the player corrects when the ring sits on the wrong thing (recommended)
//   AUTOLOCK_SWITCH=1   also replay re-targeting; AUTOLOCK_D / AUTOLOCK_R pick the per-place breakdown
//   AUTOLOCK_LOOSE=1    old rule: steering doesn't restart the count (the game restarts it on any turn)
//   AUTOLOCK_SUMMARY=1  one line; AUTOLOCK_PICKER='{"sticky":1}' tries picker settings
// Auto-lock radius study.
// A simulated player notices something 12-35 deg off the crosshair and turns toward it with a knob
// (fast, slowing as they get close), aiming at its middle with human error, then holds roughly still.
// Every frame we record what's under the crosshair (the candidate) and how far the crosshair is from
// its disc. The auto-lock rule (radius R, dwell D) is then replayed offline on the same recordings, so
// every (R, D) pair is judged on identical flights.
// Outcomes: hit = first lock is the thing they were turning to; wrong = something else locked first;
// miss = nothing locked within 3 s of settling.
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, ''); // the project folder
const TRIALS = Number(process.argv[2] || 50);
const { createSim } = await import(root + '/src/sim/sim.js');
const { qLookDir, normalize3, cross } = await import(root + '/src/sim/vec.js');
const { offset, delta } = await import(root + '/src/sim/coords.js');
const { TARGET } = await import(root + '/src/sim/target.js');
const { forward } = await import(root + '/src/sim/ship.js');
const { mulberry32, gaussian } = await import(root + '/src/sim/rng.js');

const DEG = Math.PI / 180;
const DT = 1 / 60;
const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
TARGET.auto = false; // record candidates only; the rule is replayed offline
// Picker variants: AUTOLOCK_PICKER='{"sticky":1}' etc.
if (process.env.AUTOLOCK_PICKER) Object.assign(TARGET, JSON.parse(process.env.AUTOLOCK_PICKER));
const SUMMARY = !!process.env.AUTOLOCK_SUMMARY;
const CORRECT = !!process.env.AUTOLOCK_CORRECT;
// The game restarts the lock count on any knob movement; holding still (the drift below) isn't input.
const STRICT = !process.env.AUTOLOCK_LOOSE;

const rot = (v, axis, ang) => { // Rodrigues
  const c = Math.cos(ang), s = Math.sin(ang), d = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
  const x = cross(axis, v);
  return [v[0] * c + x[0] * s + axis[0] * d * (1 - c), v[1] * c + x[1] * s + axis[1] * d * (1 - c), v[2] * c + x[2] * s + axis[2] * d * (1 - c)];
};
const angle = (a, b) => Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
const perp = (v) => normalize3(cross(v, Math.abs(v[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));

// Places to test, one per level (and a few galaxy types).
const PLACES = {
  'star (spiral)': (sim) => sim.devJumpToGalaxy(true, 3, 'spiral'),
  'star (elliptical)': (sim) => sim.devJumpToGalaxy(true, 3, 'elliptical'),
  'star (irregular)': (sim) => sim.devJumpToGalaxy(true, 3, 'irregular'),
  'galaxy (in a cluster)': (sim) => {
    const g = sim.devJumpToCluster();
    if (!g) return null;
    const dv = delta(g.pos, sim.state.ship.pos), L = Math.hypot(dv.x, dv.y, dv.z);
    sim.state.ship.pos = offset(g.pos, (dv.x / L) * 0.5 * g.R, (dv.y / L) * 0.5 * g.R, (dv.z / L) * 0.5 * g.R);
    return g;
  },
  'group (in a supercluster)': (sim) => {
    const r = sim.devJumpToSupercluster('dense', 1.0e8);
    if (!r) return null;
    const f = forward(sim.state.ship);
    sim.state.ship.pos = offset(sim.state.ship.pos, f[0] * 0.9e8, f[1] * 0.9e8, f[2] * 0.9e8);
    return r;
  },
  'void (supercluster in view)': (sim) => sim.devJumpToSupercluster('dense', 1.6e8),
  'planet (gas giant)': (sim) => sim.devJumpToPlanet('gas', 40),
  'planet (terrestrial)': (sim) => sim.devJumpToPlanet('terrestrial', 30),
};

function trial(sim, rng, place) {
  const s = sim.state;
  // look somewhere random and see what's around
  const look = normalize3([gaussian(rng), gaussian(rng), gaussian(rng)]);
  s.ship.q = qLookDir(look);
  s.candidate = null;
  s.lockDebug = true;
  const keep = TARGET.keep;
  TARGET.keep = 25 * DEG; // widen the report to 50 deg for choosing what the player turns to
  sim.update(DT, idle);
  TARGET.keep = keep;
  const f0 = forward(s.ship);
  const pool = (s.lockReport || []).filter((e) => e.vis >= 0 && e.theta > 12 * DEG && e.theta < 35 * DEG);
  if (!pool.length) return null;
  // players turn to what catches the eye: weight by prominence
  let w = pool.reduce((a, e) => a + e.vis + 0.15, 0) * rng();
  let X = pool[0];
  for (const e of pool) if ((w -= e.vis + 0.15) <= 0) { X = e; break; }
  const xDir = (() => {
    const p = X.rel ? X.rel : (() => { const d = delta(s.ship.pos, X.pos); return [d.x, d.y, d.z]; })();
    return normalize3(p);
  })();
  // aim point: its middle, off by human error (1.2 deg) plus "somewhere on it" for big discs
  const errA = 1.2 * DEG * Math.hypot(gaussian(rng), gaussian(rng)) / Math.SQRT2 * 1.0 + 0.5 * X.alpha * Math.sqrt(rng());
  const errDir = rng() * 2 * Math.PI;
  const u = perp(xDir), v = cross(xDir, u);
  const ax = [u[0] * Math.cos(errDir) + v[0] * Math.sin(errDir), u[1] * Math.cos(errDir) + v[1] * Math.sin(errDir), u[2] * Math.cos(errDir) + v[2] * Math.sin(errDir)];
  let aim = rot(xDir, normalize3(cross(xDir, ax)), Math.min(errA, 20 * DEG));
  // turn: knob at up to 46 deg/s, slowing as it closes (time constant 0.25 s), settle at < 0.1 deg
  let dir = f0;
  const rec = []; // per frame: [candidateId, offDeg, settled]
  let settledAt = -1;
  let nearestId = null;
  let wrongFor = 0, corrections = 0, nudging = false;
  const target = X.id;
  for (let f = 0; f < 60 * 5; f++) {
    const rem = angle(dir, aim);
    let steer = false;
    if (settledAt < 0) {
      if (rem < 0.1 * DEG) settledAt = f;
      else {
        const step = Math.min(46 * DEG * DT, rem * (DT / 0.25) + 0.5 * DEG * DT);
        const axis = normalize3(cross(dir, aim));
        dir = rot(dir, axis, Math.min(step, rem));
        steer = true;
      }
    } else {
      // holding roughly still: slow random drift (~0.3 deg/sqrt(s))
      const jit = 0.3 * DEG * Math.sqrt(DT) * gaussian(rng);
      dir = normalize3(rot(dir, perp(dir), jit));
      // A real player watches the ring: if it sits on the wrong thing for a reaction time, they nudge
      // toward what they wanted, more carefully (0.5 deg error), up to twice.
      if (CORRECT && corrections < 2) {
        const c = s.candidate;
        wrongFor = c && c.id !== target ? wrongFor + DT : 0;
        if (!c) wrongFor += DT;
        if (wrongFor > 0.35) {
          corrections++;
          wrongFor = 0;
          const e2 = 0.5 * DEG * Math.hypot(gaussian(rng), gaussian(rng)) / Math.SQRT2;
          const a2 = rng() * 2 * Math.PI;
          const ax2 = [u[0] * Math.cos(a2) + v[0] * Math.sin(a2), u[1] * Math.cos(a2) + v[1] * Math.sin(a2), u[2] * Math.cos(a2) + v[2] * Math.sin(a2)];
          aim = rot(xDir, normalize3(cross(xDir, ax2)), e2);
          nudging = true;
        }
        if (nudging) {
          const rem = angle(dir, aim);
          if (rem < 0.05 * DEG) nudging = false;
          else {
            dir = rot(dir, normalize3(cross(dir, aim)), Math.min(rem, 15 * DEG * DT));
            steer = true;
          }
        }
      }
    }
    s.ship.q = qLookDir(dir);
    sim.update(DT, idle);
    const c = s.candidate;
    const off = c ? Math.max(0, c.theta - Math.atan((c.R || 0) / c.d)) / DEG : Infinity;
    const near = new Map();
    for (const e of s.lockReport || []) if (e.vis >= 0 && e.off < 15 * DEG) near.set(e.id, e.off / DEG);
    rec.push([c ? c.id : null, off, settledAt >= 0, near, steer]);
    if (settledAt >= 0 && f === settledAt + 20) {
      // the closest visible thing to where the crosshair came to rest (ignoring the picker's rules)
      let best = null;
      for (const e of s.lockReport || []) if (e.vis >= 0 && (!best || e.off < best.off)) best = e;
      nearestId = best ? best.id : null;
    }
    if (settledAt >= 0 && f - settledAt > 60 * 4) break;
  }
  return { target, rec, settledAt, nearestId, kind: X.c.kind, alphaDeg: X.alpha / DEG, crowd: pool.length };
}

// Replay the auto-lock rule on a recording: returns [lockedId, frameIndex] or [null, -1].
// With re-targeting: once locked, resting the crosshair (within R) on something else for D while the
// lock itself is outside R moves the lock there. Returns [finalLockId, frameOfThatLock, firstLockId].
function replaySwitch(rec, R, D) {
  let lock = null, at = -1, first = null, id = null, t = 0;
  for (let i = 0; i < rec.length; i++) {
    const [c, off, , near, steer] = rec[i];
    const lockOff = lock ? near.get(lock) ?? Infinity : Infinity;
    const can = !(STRICT && steer) && c && off <= R && c !== lock && (!lock || lockOff > R);
    if (!can) { id = null; t = 0; continue; }
    if (c !== id) { id = c; t = 0; }
    t += DT;
    if (t >= D - 1e-9) { lock = c; at = i; first ??= c; id = null; t = 0; }
  }
  return [lock, at, first];
}
function replay(rec, R, D) {
  let id = null, t = 0;
  for (let i = 0; i < rec.length; i++) {
    const [c, off, , , steer] = rec[i];
    if ((STRICT && steer) || !c || off > R) { id = null; t = 0; continue; }
    if (c !== id) { id = c; t = 0; }
    t += DT;
    if (t >= D - 1e-9) return [c, i];
  }
  return [null, -1];
}

const RADII = [1, 1.5, 2, 3, 4, 5, 6, 8, 10];
const DWELLS = [0.25, 0.5, 0.8];
const all = [];
for (const [name, go] of Object.entries(PLACES)) {
  const rng = mulberry32(1234 + name.length * 97);
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  if (!go(sim)) { console.log(`(skipped ${name})`); continue; }
  const home = { ...sim.state.ship.pos };
  const trials = [];
  for (let k = 0; k < TRIALS * 3 && trials.length < TRIALS; k++) {
    sim.state.ship.pos = { ...home };
    sim.state.arrived = null;
    sim.state.target = null;
    const t = trial(sim, rng, name);
    if (t) trials.push(t);
  }
  all.push({ name, trials });
  process.stderr.write(`${name}: ${trials.length} trials\n`);
}

function score(trials, R, D) {
  let hit = 0, wrong = 0, enroute = 0, miss = 0, tsum = 0;
  for (const t of trials) {
    const [id, i] = replay(t.rec, R, D);
    if (!id) miss++;
    else if (id === t.target) { hit++; tsum += (i - Math.max(0, t.settledAt)) * DT; }
    else if (t.settledAt < 0 || i < t.settledAt) enroute++;
    else wrong++;
  }
  const n = trials.length || 1;
  return { hit: hit / n, wrong: wrong / n, enroute: enroute / n, miss: miss / n, t: hit ? tsum / hit : NaN };
}
// How often the crosshair's pick, once settled, is what the player turned to (independent of R, D).
function agree(trials) {
  let a = 0;
  for (const t of trials) {
    const i = Math.min(t.rec.length - 1, Math.max(0, t.settledAt) + 20);
    if (t.rec[i][0] === t.target) a++;
  }
  return a / (trials.length || 1);
}

console.log('picker agrees with what the player turned to (once settled):');
for (const { name, trials } of all) console.log(`  ${name.padEnd(28)} ${Math.round(agree(trials) * 100)}%  (${trials.length} trials)`);
if (process.env.AUTOLOCK_SWITCH) {
  const DW = [0.25, 0.4, 0.5, 0.6, 0.8, 1.0, 1.2];
  const RS = [1.5, 2, 3, 4, 5, 6, 8];
  console.log('\nwith re-targeting: final lock is the intended one / first lock was / ever locked anything (%), avg s settle->final lock');
  for (const D of DW) {
    const row = {};
    for (const R of RS) {
      let fin = 0, firstOk = 0, any = 0, ts = 0;
      const flat = all.flatMap((x) => x.trials);
      for (const t of flat) {
        const [lock, at, first] = replaySwitch(t.rec, R, D);
        if (lock) any++;
        if (first === t.target) firstOk++;
        if (lock === t.target) { fin++; ts += (at - Math.max(0, t.settledAt)) * DT; }
      }
      const n = flat.length;
      row[`${R}°`] = `${Math.round((fin / n) * 100)}/${Math.round((firstOk / n) * 100)}/${Math.round((any / n) * 100)} ${(ts / fin).toFixed(2)}s`;
    }
    console.log(`D=${D}s`.padEnd(8), Object.entries(row).map(([k, v]) => `${k} ${v}`).join('   '));
  }
  const D = Number(process.env.AUTOLOCK_D || 1.0), R = Number(process.env.AUTOLOCK_R || 3);
  console.log(`\nper place at D=${D}s R=${R}°: final intended / first intended`);
  for (const { name, trials } of all) {
    let fin = 0, firstOk = 0;
    for (const t of trials) { const [lock, , first] = replaySwitch(t.rec, R, D); if (lock === t.target) fin++; if (first === t.target) firstOk++; }
    console.log(`  ${name.padEnd(28)} ${Math.round((fin / trials.length) * 100)}% / ${Math.round((firstOk / trials.length) * 100)}%`);
  }
  process.exit(0);
}
if (SUMMARY) {
  const flat = all.flatMap((x) => x.trials);
  const fmt = (r) => `${Math.round(r.hit * 100)}/${Math.round(r.enroute * 100)}/${Math.round(r.wrong * 100)}/${Math.round(r.miss * 100)}`;
  const oracle = flat.filter((t) => t.nearestId === t.target).length / flat.length;
  console.log(`closest-to-crosshair is the intended one: ${Math.round(oracle * 100)}%`);
  console.log(`agree ${Math.round(agree(flat) * 100)}%  | D=0.8: ` + [2, 3, 4, 6].map((R) => `${R}°:${fmt(score(flat, R, 0.8))}`).join('  ') + `  | D=0.6 3°:${fmt(score(flat, 3, 0.6))}`);
  process.exit(0);
}
for (const D of DWELLS) {
  console.log(`\n=== dwell ${D}s: hit / grabbed en route / wrong after settling / miss (%) ===`);
  const rows = {};
  const fmt = (r) => `${Math.round(r.hit * 100)}/${Math.round(r.enroute * 100)}/${Math.round(r.wrong * 100)}/${Math.round(r.miss * 100)}`;
  for (const { name, trials } of all) {
    rows[name] = {};
    for (const R of RADII) rows[name][`${R}°`] = fmt(score(trials, R, D));
  }
  const tot = {};
  for (const R of RADII) {
    const flat = all.flatMap((x) => x.trials);
    const r = score(flat, R, D);
    tot[`${R}°`] = `${fmt(r)} ${r.t.toFixed(2)}s`;
  }
  rows['ALL (+ s settle->lock)'] = tot;
  console.table(rows);
}
