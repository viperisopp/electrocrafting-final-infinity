// Usage: node scripts/cruise-study.mjs [runs per place]   (R=3 D=1 env vars pick the auto-lock rule)
// Cruise gate study: hold thrust in a straight line from rest for 30 s (no aiming at anything) and see
// whether / when auto-lock grabs something, for different throttle gates. Candidates and throttle are
// recorded per frame with auto-lock off, then the rule is replayed (radius R, dwell D, gate G).
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, ''); // the project folder
const RUNS = Number(process.argv[2] || 30);
const { createSim } = await import(root + '/src/sim/sim.js');
const { qLookDir, normalize3 } = await import(root + '/src/sim/vec.js');
const { TARGET } = await import(root + '/src/sim/target.js');
const { mulberry32, gaussian } = await import(root + '/src/sim/rng.js');
const DEG = Math.PI / 180, DT = 1 / 30;
TARGET.auto = false;
const hold = { pitch: 0, yaw: 0, button: true, dev: [] };
const PLACES = {
  'in a spiral galaxy': (sim) => sim.devJumpToGalaxy(true, 3, 'spiral'),
  'in an elliptical': (sim) => sim.devJumpToGalaxy(true, 3, 'elliptical'),
  'outside a cluster': (sim) => sim.devJumpToCluster(),
  'void near a supercluster': (sim) => sim.devJumpToSupercluster('dense', 1.6e8),
};
const recs = {};
for (const [name, go] of Object.entries(PLACES)) {
  const rng = mulberry32(99 + name.length);
  recs[name] = [];
  for (let k = 0; k < RUNS; k++) {
    const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
    if (!go(sim)) break;
    sim.state.ship.q = qLookDir(normalize3([gaussian(rng), gaussian(rng), gaussian(rng)]));
    const rec = [];
    for (let f = 0; f < 30 / DT; f++) {
      sim.update(DT, hold);
      const c = sim.state.candidate;
      rec.push([c ? c.id : null, c ? Math.max(0, c.theta - Math.atan((c.R || 0) / c.d)) / DEG : Infinity, sim.state.ship.throttle]);
    }
    recs[name].push(rec);
  }
  process.stderr.write(`${name}: ${recs[name].length}\n`);
}
const R = Number(process.env.R || 3), D = Number(process.env.D || 1);
function firstLock(rec, G) {
  let id = null, t = 0;
  for (let i = 0; i < rec.length; i++) {
    const [c, off, thr] = rec[i];
    if (!c || off > R || thr > G) { id = null; t = 0; continue; }
    if (c !== id) { id = c; t = 0; }
    t += DT;
    if (t >= D) return i * DT;
  }
  return null;
}
console.log(`R=${R}° D=${D}s. Cruising straight from rest for 30 s: % of runs that got pulled into a lock, (median s into the thrust)`);
for (const G of [0.05, 0.1, 0.2, 0.3, 0.5, 1.01]) {
  const parts = [];
  for (const [name, rs] of Object.entries(recs)) {
    const ts = rs.map((r) => firstLock(r, G)).filter((x) => x !== null).sort((a, b) => a - b);
    parts.push(`${name}: ${Math.round((ts.length / rs.length) * 100)}% (${ts.length ? ts[ts.length >> 1].toFixed(1) + 's' : '-'})`);
  }
  console.log(`gate ${G > 1 ? 'none' : G}`.padEnd(10), parts.join('   '));
}
