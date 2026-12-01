import test from 'node:test';
import assert from 'node:assert/strict';
import { CELL, OBSERVABLE_RADIUS_LY, makePos, normalize, delta, offset, clone, translate } from '../src/sim/coords.js';
import { mulberry32 } from '../src/sim/rng.js';
import { Universe, CAPS, SPEED } from '../src/sim/universe.js';
import { createSim, randomStartPos, distanceFromEarthLy } from '../src/sim/sim.js';

test('normalize keeps offsets inside the cell', () => {
  const p = normalize({ cx: 0, cy: 0, cz: 0, x: 2.5e6, y: -1, z: -3.5e6 });
  assert.deepEqual([p.cx, p.cy, p.cz], [2, -1, -4]);
  for (const a of ['x', 'y', 'z']) assert.ok(p[a] >= 0 && p[a] < CELL);
});

test('delta and offset round-trip', () => {
  const rng = mulberry32(1);
  for (let i = 0; i < 1000; i++) {
    const a = makePos(Math.floor(rng() * 90000 - 45000), 7, -3, rng() * CELL, rng() * CELL, rng() * CELL);
    const v = { x: (rng() - 0.5) * 4e9, y: (rng() - 0.5) * 1e3, z: (rng() - 0.5) * 1e-4 };
    const b = offset(a, v.x, v.y, v.z);
    const d = delta(a, b);
    assert.ok(Math.abs(d.x - v.x) < 1e-5 && Math.abs(d.y - v.y) < 1e-8 && Math.abs(d.z - v.z) < 1e-9, JSON.stringify({ d, v }));
    const back = delta(b, a);
    assert.ok(Math.abs(back.x + v.x) < 1e-5);
  }
});

test('small steps are not lost far from Earth (1 AU/s at 60 fps)', () => {
  const p = makePos(46000, 0, 0, 999999.5, 0, 0);
  const start = clone(p);
  const step = 1.581e-5 / 60;
  for (let i = 0; i < 600; i++) translate(p, step, 0, 0);
  assert.ok(Math.abs(delta(start, p).x - 600 * step) / (600 * step) < 1e-3);
});

test('random starts are uniform in volume and inside the observable universe', () => {
  const rng = mulberry32(42);
  let inner = 0;
  const n = 20000;
  for (let i = 0; i < n; i++) {
    const r = distanceFromEarthLy(randomStartPos(rng));
    assert.ok(r <= OBSERVABLE_RADIUS_LY * 1.000001);
    if (r < OBSERVABLE_RADIUS_LY / 2) inner++;
  }
  // inner half-radius holds 1/8 of the volume
  assert.ok(Math.abs(inner / n - 0.125) < 0.01, `inner fraction ${inner / n}`);
});

test('the same seed gives the same universe, in any visiting order', () => {
  const a = new Universe(7);
  const b = new Universe(7);
  const cells = [];
  const rng = mulberry32(3);
  for (let i = 0; i < 300; i++) cells.push([Math.floor(rng() * 400), Math.floor(rng() * 400), Math.floor(rng() * 400)]);
  const sig = (u, list) => list.map(([x, y, z]) => u.getCell(x, y, z).galaxies.map((g) => `${g.type}${g.R.toFixed(3)}${g.pos.x.toFixed(3)}`).join('|'));
  const first = sig(a, cells);
  const second = sig(b, [...cells].reverse()).reverse();
  assert.deepEqual(first, second);
  a.cells.clear();
  a.supercells.clear();
  assert.deepEqual(sig(a, cells), first);
});

test('galaxy density is plausible (mostly empty cells)', () => {
  const u = new Universe(11);
  let n = 0;
  let empty = 0;
  const cells = 20000;
  const rng = mulberry32(5);
  for (let i = 0; i < cells; i++) {
    const c = u.getCell(Math.floor(rng() * 5000), Math.floor(rng() * 5000), Math.floor(rng() * 5000));
    n += c.galaxies.length;
    if (!c.galaxies.length) empty++;
  }
  console.log(`  mean galaxies per 1 Mly cell: ${(n / cells).toFixed(4)}, empty: ${((100 * empty) / cells).toFixed(1)}%`);
  assert.ok(n / cells > 0.0005 && n / cells < 0.05);
  assert.ok(empty / cells > 0.9);
});

test('regionAt gives the right tiers when jumping into a galaxy', () => {
  const sim = createSim({ worldSeed: 20261119, startSeed: 9 });
  assert.ok(sim.state.region.cap > 0);
  const g = sim.devJumpToGalaxy(true);
  assert.ok(g, 'found a galaxy');
  sim.update(1 / 60, { pitch: 0, yaw: 0, button: false, dev: [] });
  const r = sim.state.region;
  assert.ok(['star', 'planet'].includes(r.level), r.level);
  assert.equal(r.level, sim.state.scale.level, 'the readout and the targeting level agree');
  assert.ok(r.name && r.detail, `${r.name} (${r.detail})`);
  const gCap = SPEED.galaxyK * g.R;
  assert.ok(r.cap <= gCap);
  sim.devJumpToGalaxy(false);
  assert.ok(sim.state.region.cap > gCap && sim.state.region.cap < CAPS.deepVoid);
  assert.ok(r.floor <= CAPS.galaxyMin + 1e-9, 'inside a galaxy you can crawl between stars');
});

test('flying out and back returns to the same galaxies', () => {
  const sim = createSim({ worldSeed: 1, startSeed: 2 });
  const start = clone(sim.state.ship.pos);
  const before = sim.universe.galaxiesNear(start, 2).map((e) => e.g.id).sort();
  const controls = { pitch: 0, yaw: 0, button: true };
  for (let i = 0; i < 60 * 30; i++) sim.update(1 / 60, controls);
  assert.ok(Math.hypot(...Object.values(delta(start, sim.state.ship.pos))) > 1e7, 'travelled far');
  const after = new Universe(1).galaxiesNear(start, 2).map((e) => e.g.id).sort();
  assert.deepEqual(after, before);
});

test('galaxy traits are deterministic and vary between galaxies of one type', async () => {
  const { makeGalaxy, galaxyCloud } = await import('../src/sim/galaxy.js');
  const pos = { cx: 0, cy: 0, cz: 0, x: 0, y: 0, z: 0 };
  const a = makeGalaxy('a', 424242, pos, 0.2);
  const b = makeGalaxy('a', 424242, pos, 0.2);
  assert.deepEqual(a.traits, b.traits, 'same seed, same traits');
  const styles = new Set();
  const scales = new Set();
  for (let i = 0; i < 400; i++) {
    const g = makeGalaxy('g' + i, (i * 2654435761) >>> 0, pos, 0.2);
    if (g.traits.arm) styles.add(g.traits.arm.style);
    if (g.type === 'spiral') scales.add(g.traits.h.toFixed(2));
  }
  assert.deepEqual([...styles].sort(), ['flocculent', 'grand', 'multi']);
  assert.ok(scales.size > 10, 'disk scale lengths differ');
  const c = galaxyCloud(a);
  assert.ok(c.count > 60000 && Number.isFinite(c.pos[0]));
});

test('bright stars are deterministic and young ones follow the spiral arms', async () => {
  const { makeGalaxy, brightChunk, armAt, BRIGHT_CHUNK } = await import('../src/sim/galaxy.js');
  const pos = { cx: 0, cy: 0, cz: 0, x: 0, y: 0, z: 0 };
  let g;
  for (let i = 0; ; i++) {
    g = makeGalaxy('t' + i, (i * 2654435761) >>> 0, pos, 0.2);
    if (g.type === 'spiral' && g.R > 50000) break;
  }
  const a = brightChunk(g, 50, 3, 0);
  g.bchunks = null;
  const b = brightChunk(g, 50, 3, 0);
  assert.equal(a.count, b.count);
  assert.deepEqual(Array.from(a.pos.slice(0, 6)), Array.from(b.pos.slice(0, 6)));
  // Blue (young) stars should be much denser on arms than between them, per unit of disk area.
  let on = 0, off = 0, areaOn = 0, areaOff = 0;
  const r = 0.55 * g.R;
  for (let t = 0; t < 360; t++) {
    const th = (t / 360) * 2 * Math.PI;
    const ch = brightChunk(g, Math.floor((r * Math.cos(th)) / BRIGHT_CHUNK), Math.floor((r * Math.sin(th)) / BRIGHT_CHUNK), 0);
    for (let s = 0; s < ch.count; s++) if (ch.col[s * 3 + 2] > 0.9) (armAt(g, ch.pos[s * 3], ch.pos[s * 3 + 1]).arm > 0.5 ? on++ : off++);
    (armAt(g, r * Math.cos(th), r * Math.sin(th)).arm > 0.5 ? areaOn++ : areaOff++);
  }
  assert.ok(on / Math.max(areaOn, 1) > 2 * (off / Math.max(areaOff, 1)), `on-arm ${on}/${areaOn} vs off-arm ${off}/${areaOff}`);
});

test('locking a star and holding thrust arrives near it and stops', () => {
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  sim.devJumpToGalaxy(true, 3, 'spiral');
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const hold = { ...idle, button: true };
  sim.update(1 / 60, idle);
  assert.ok(sim.state.candidate, 'something is under the crosshair');
  for (let f = 0; f < 90 && !sim.state.target; f++) sim.update(1 / 60, idle); // rest the crosshair on it: auto-lock
  const t = sim.state.target;
  assert.ok(t, 'resting the crosshair on it locked it');
  let arrived = false;
  for (let f = 0; f < 60 * 90 && !arrived; f++) {
    sim.update(1 / 60, hold);
    arrived = !!sim.state.arrived;
  }
  assert.ok(arrived, 'arrived within 90 s');
  assert.equal(sim.state.ship.speed, 0);
  const d = delta(sim.state.ship.pos, t.pos);
  assert.ok(Math.hypot(d.x, d.y, d.z) < 2 * t.standoff, 'stopped at the arrival distance');
});

test('targets follow the hierarchy down to a star, skipping levels when something deeper is in view', async () => {
  const { qLookDir } = await import('../src/sim/vec.js');
  const { levelKinds } = await import('../src/sim/target.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const hold = { ...idle, button: true };
  const settle = (n) => { for (let k = 0; k < n; k++) sim.update(1 / 60, idle); };
  settle(1);
  for (let tries = 0; sim.state.region.web > 0.03 && tries < 80; tries++) { sim.newRandomStart(); settle(1); }
  const order = ['supercluster', 'group', 'galaxy', 'star', 'planet'];
  assert.equal(sim.state.scale.level, 'supercluster', 'starts in a void');
  let reachedStar = false;
  for (let step = 0; step < 8 && !reachedStar; step++) {
    const level = sim.state.scale.level;
    let c = null;
    for (let k = 0; k < 600 && !c; k++) {
      const a = k * 0.61, e = Math.asin(((k * 0.37) % 2) - 1);
      sim.state.ship.q = qLookDir([Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)]);
      sim.state.candidate = null;
      settle(8);
      c = sim.state.candidate;
    }
    assert.ok(c, `something lockable at level ${level}`);
    assert.ok(levelKinds(level).includes(c.kind), `at level ${level} the candidate is a ${c.kind}`);
    for (let f = 0; f < 90 && !sim.state.target; f++) sim.update(1 / 60, idle); // rest the crosshair on it: auto-lock
    const before = sim.state.arrivedAt;
    for (let f = 0; f < 60 * 120 && sim.state.arrivedAt === before; f++) sim.update(1 / 60, hold);
    assert.notEqual(sim.state.arrivedAt, before, `arrived at the ${c.kind}`);
    settle(30);
    // (going "into the galaxy" from its outskirts stays at the star level, just deeper in)
    const down = order.indexOf(sim.state.scale.level) - order.indexOf(level);
    assert.ok(down > 0 || (down === 0 && c.kind === 'galaxy interior'), `went down from ${level} to ${sim.state.scale.level}`);
    reachedStar = c.kind === 'star';
  }
  assert.ok(reachedStar, 'got all the way to a star');
});

test('planetary systems are deterministic and follow the star', async () => {
  const { makeSystem } = await import('../src/sim/system.js');
  const sun = { id: 'g/n1,2,3/4', L: 1, Rsun: 1, col: [1, 1, 1] };
  assert.deepEqual(makeSystem(sun).bodies.map((b) => b.type), makeSystem(sun).bodies.map((b) => b.type));
  // Gas giants only past the snow line (bar the odd hot Jupiter), lava worlds only close in.
  for (let i = 0; i < 200; i++) {
    const sys = makeSystem({ ...sun, id: 's' + i });
    for (const b of sys.bodies.filter((x) => x.kind === 'planet')) {
      const aAU = b.a / 1.581e-5;
      if (b.type === 'lava') assert.ok(aAU < 0.85, `lava world at ${aAU} AU`);
      if (b.type === 'icegiant') assert.ok(aAU > 2.7, `ice giant at ${aAU} AU`);
    }
  }
});

test('locking a planet arrives beside it and stays parked as it orbits', () => {
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  const body = sim.devJumpToPlanet('gas', 40);
  assert.ok(body, 'found a gas giant');
  assert.equal(sim.state.scale.level, 'planet');
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const hold = { ...idle, button: true };
  sim.update(1 / 60, idle);
  assert.equal(sim.state.candidate && sim.state.candidate.id, body.id, 'the planet in front is the candidate');
  for (let f = 0; f < 90 && !sim.state.target; f++) sim.update(1 / 60, idle); // rest the crosshair on it: auto-lock
  assert.equal(sim.state.target && sim.state.target.id, body.id);
  const before = sim.state.arrivedAt;
  for (let f = 0; f < 60 * 60 && sim.state.arrivedAt === before; f++) sim.update(1 / 60, hold);
  assert.notEqual(sim.state.arrivedAt, before, 'arrived');
  const at = () => sim.state.bodies.find((e) => e.b.id === body.id).d / body.R;
  const d0 = at();
  assert.ok(d0 > 3.5 && d0 < 5, `parked at ${d0} radii`);
  for (let f = 0; f < 60 * 30; f++) sim.update(1 / 60, idle);
  assert.ok(Math.abs(at() - d0) < 0.05, 'still parked after 30 s of orbiting');
  // Flying straight at it can never put you inside.
  for (let f = 0; f < 60 * 30; f++) sim.update(1 / 60, hold);
  assert.ok(at() >= 1.0, `outside the planet (${at()} radii)`);
});

test('lock-on picks a visible object, inside its lock radius, with the best score', async () => {
  const { qLookDir } = await import('../src/sim/vec.js');
  const { TARGET } = await import('../src/sim/target.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  sim.devJumpToGalaxy(true, 3, 'spiral');
  sim.state.lockDebug = true;
  let picked = 0;
  for (let k = 0; k < 40; k++) {
    const a = k * 0.61, e = Math.asin(((k * 0.37) % 2) - 1);
    sim.state.ship.q = qLookDir([Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)]);
    sim.state.candidate = null;
    sim.update(1 / 60, idle);
    const r = sim.state.lockReport;
    const p = r.find((x) => x.status === 'picked');
    if (!sim.state.candidate) {
      assert.ok(!p, 'no candidate, nothing marked picked');
      continue;
    }
    picked++;
    assert.ok(p && p.id === sim.state.candidate.id, 'the report marks the candidate');
    assert.ok(p.vis >= 0, 'never something you cannot see');
    assert.ok(p.off <= p.reach && p.reach <= TARGET.cone + 1e-12, 'crosshair inside its lock radius');
    for (const x of r) if (x.status === 'eligible') assert.ok(x.score >= p.score / TARGET.sticky - 1e-9, 'nothing eligible scores clearly better');
    for (const x of r) if (x.status === 'unseen') assert.notEqual(x.id, sim.state.candidate.id);
  }
  assert.ok(picked > 10, `found candidates in most directions (${picked}/40)`);
});

test('lock-on never offers what the renderer says is not visibly drawn', async () => {
  const { setVisibilityProbe, TARGET } = await import('../src/sim/target.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  sim.devJumpToGalaxy(true, 3, 'spiral');
  sim.update(1 / 60, idle);
  assert.ok(sim.state.candidate, 'with everything visible there is a candidate');
  try {
    setVisibilityProbe(() => 0);
    sim.state.candidate = null;
    sim.update(1 / 60, idle);
    assert.equal(sim.state.candidate, null, 'nothing visible: nothing to lock');
    sim.update(1 / 60, { ...idle, button: true });
    sim.update(1 / 60, idle);
    for (let f = 0; f < 90; f++) sim.update(1 / 60, idle);
    assert.equal(sim.state.target, null, 'resting on it locks nothing');
    // Only one object is (just) bright enough to see: it must be the pick, whatever else is nearer the crosshair.
    sim.state.lockDebug = true;
    setVisibilityProbe(() => 1);
    sim.update(1 / 60, idle);
    const other = sim.state.lockReport.find((e) => e.status === 'eligible');
    assert.ok(other, 'a second lockable star to test with');
    setVisibilityProbe((c) => (c.id === other.id ? TARGET.minSeen : TARGET.minSeen * 0.99));
    sim.state.candidate = null;
    sim.update(1 / 60, idle);
    assert.equal(sim.state.candidate && sim.state.candidate.id, other.id, 'only the visible one is offered');
  } finally {
    setVisibilityProbe(null);
  }
});

test('the region readout follows the hierarchy and level changes re-decide the lock', async () => {
  const { qLookDir } = await import('../src/sim/vec.js');
  const { lockFits } = await import('../src/sim/target.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const names = { supercluster: /^void$/, group: /^supercluster$/, galaxy: /^galaxy (cluster|group) \(\d+ galaxies\)$/, star: / galaxy \(/, planet: /^planetary system$/ };
  const seen = new Set();
  const check = () => {
    const { region: r, scale } = sim.state;
    assert.equal(r.level, scale.level);
    assert.match(r.name, names[r.level], `${r.level}: ${r.name}`);
    if (sim.state.target) assert.ok(lockFits(sim.state.target, scale), `lock ${sim.state.target.kind} fits ${scale.level}`);
    seen.add(r.level);
  };
  sim.devJumpToCluster();
  sim.update(1 / 60, idle);
  check();
  sim.devJumpToGalaxy(true, 3, 'spiral');
  sim.update(1 / 60, idle);
  check();
  // Lock a star, then jump out of the galaxy: the star lock can't survive the level change.
  for (let k = 0; k < 60 && !sim.state.candidate; k++) {
    sim.state.ship.q = qLookDir([Math.cos(k), Math.sin(k * 0.7) * 0.5, Math.sin(k)]);
    sim.update(1 / 60, idle);
  }
  sim.toggleLock();
  assert.equal(sim.state.target && sim.state.target.kind, 'star');
  const starLock = sim.state.target;
  sim.devJumpToGalaxy(false, 40);
  sim.state.target = starLock; // (a jump clears locks anyway; put it back to test the level rule)
  sim.update(1 / 60, idle);
  check();
  assert.notEqual(sim.state.scale.level, 'star');
  assert.equal(sim.state.target, null, 'leaving the galaxy dropped the star lock');
  sim.devJumpToPlanet('gas', 40);
  sim.update(1 / 60, idle);
  check();
  assert.ok(seen.has('planet') && seen.has('star') && (seen.has('galaxy') || seen.has('group')), [...seen].join(','));
});

test('every star has at least one planet (giants and hot stars included)', async () => {
  const { makeSystem } = await import('../src/sim/system.js');
  const stars = [
    { L: 0.02, Rsun: 0.2 }, { L: 1, Rsun: 1 }, { L: 8, Rsun: 1.8 }, // dwarf, sun-like, A star
    { L: 300, Rsun: 30 }, { L: 2e4, Rsun: 400 }, // red giant, red supergiant
    { L: 900, Rsun: 5 }, { L: 5e4, Rsun: 12 }, // B star, O / blue supergiant
  ];
  for (const st of stars)
    for (let i = 0; i < 200; i++) {
      const sys = makeSystem({ ...st, id: `test/${st.L}/${i}`, pos: makePos(0, 0, 0, 0, 0, 0), col: [1, 1, 1] });
      assert.ok(sys.bodies.some((b) => b.kind === 'planet'), `L=${st.L} #${i} has a planet`);
    }
});

test('auto-lock: rests lock after the dwell, sweeps and cruising do not, the knob cancels a lock and the ship faces it', async () => {
  const { qLookDir, qMul, qAxisAngle } = await import('../src/sim/vec.js');
  const { TARGET } = await import('../src/sim/target.js');
  const { delta } = await import('../src/sim/coords.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  sim.devJumpToGalaxy(true, 3, 'spiral');
  const s = sim.state;
  const look = (p) => { const d = delta(s.ship.pos, p); s.ship.q = qLookDir([d.x, d.y, d.z].map((x) => x / Math.hypot(d.x, d.y, d.z))); };
  // Find two lockable stars a few degrees apart.
  s.lockDebug = true;
  let a = null, b = null;
  for (let k = 0; k < 200 && !b; k++) {
    s.ship.q = qLookDir([Math.cos(k * 0.7), Math.sin(k * 0.3) * 0.6, Math.sin(k * 0.7)]);
    s.target = null;
    sim.update(1 / 60, idle);
    const el = (s.lockReport || []).filter((e) => e.vis >= 0 && e.c.star);
    for (const x of el) for (const y of el) if (x !== y && !b) {
      const dx = delta(s.ship.pos, x.pos), dy = delta(s.ship.pos, y.pos);
      const ang = Math.acos((dx.x * dy.x + dx.y * dy.y + dx.z * dy.z) / Math.hypot(dx.x, dx.y, dx.z) / Math.hypot(dy.x, dy.y, dy.z));
      if (ang > 2.5 * TARGET.autoRadius && ang < 0.25 * Math.PI) { a = x; b = y; }
    }
  }
  assert.ok(a && b, 'two stars to test with');
  // Resting on a: no lock before the dwell, locked after it.
  s.target = null; s.candidate = null; s.autoLock.id = null;
  look(a.pos);
  const frames = Math.round(TARGET.autoDwell * 60);
  for (let f = 0; f < frames - 6; f++) sim.update(1 / 60, idle);
  assert.equal(s.target, null, 'not locked before the dwell');
  for (let f = 0; f < 20 && !s.target; f++) sim.update(1 / 60, idle);
  assert.ok(s.target, 'locked after resting on it');
  const first = s.target.id;
  // Any steering at all restarts the count.
  s.target = null; s.autoLock.id = null;
  look(a.pos);
  for (let f = 0; f < frames - 6; f++) sim.update(1 / 60, idle);
  sim.update(1 / 60, { ...idle, yaw: 1e-6 }); // the tiniest knob turn
  assert.equal(s.autoLock.t, 0, 'steering resets the lock count');
  for (let f = 0; f < 10; f++) sim.update(1 / 60, idle);
  assert.equal(s.target, null, 'still counting from zero after the nudge');
  for (let f = 0; f < frames + 20 && !s.target; f++) sim.update(1 / 60, idle);
  assert.equal(s.target?.id, first, 'locks again after resting the full time');
  // Once locked, the ship turns to face it by itself, without thrust.
  look(a.pos);
  s.ship.q = qMul(s.ship.q, qAxisAngle(0, 1, 0, 0.5 * TARGET.keep)); // knocked a little off it (not by the knob)
  const off0 = s.target.theta;
  for (let f = 0; f < 180; f++) sim.update(1 / 60, idle);
  assert.equal(s.target?.id, first, 'still locked');
  assert.ok(s.ship.throttle === 0 && s.target.theta < 0.1 * Math.max(off0, 0.05), `turned to face the lock without thrust (${(off0 * 180 / Math.PI).toFixed(1)} -> ${(s.target.theta * 180 / Math.PI).toFixed(2)} deg)`);
  // Any knob movement cancels the lock.
  sim.update(1 / 60, { ...idle, yaw: 1e-6 });
  assert.equal(s.target, null, 'the tiniest knob turn cancels the lock');
  // Turn onto b and rest: b locks.
  look(b.pos);
  sim.update(1 / 60, { ...idle, yaw: 1e-6 });
  for (let f = 0; f < frames + 20 && !s.target; f++) sim.update(1 / 60, idle);
  assert.ok(s.target && s.target.id !== first, 'resting on something else locks it');
  // Sweeping quickly across things never locks.
  s.target = null; s.autoLock.id = null;
  for (let f = 0; f < 120; f++) {
    s.ship.q = qLookDir([Math.cos(f * 0.05), 0.1, Math.sin(f * 0.05)]); // ~170 deg/s
    sim.update(1 / 60, idle);
  }
  assert.equal(s.target, null, 'a fast sweep locks nothing');
  // Cruising (throttle above the gate, nothing locked) locks nothing new.
  s.ship.throttle = 0.6;
  look(a.pos);
  for (let f = 0; f < frames + 30; f++) sim.update(1 / 60, { ...idle, button: true });
  assert.equal(s.target, null, 'no auto-lock while cruising');
});

test('events: a supernova appears ahead at the outer rim, leaves a remnant; witnessing it returns a memory and pauses the ship', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { DIRECTOR, WITNESS, eventOffset } = await import('../src/sim/director.js');
  const { qLookDir } = await import('../src/sim/vec.js');
  const { delta } = await import('../src/sim/coords.js');
  const mems = [{ id: 'm1', title: 'one', media: null }, { id: 'm2', title: 'two', media: null }];
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: mems });
  const g = sim.devJumpToGalaxy(true, 3, 'spiral'); // in the disk at 0.55 R: neither the rim nor the centre
  assert.ok(g, 'in a galaxy');
  const s = sim.state;
  s.director.seen.set(g.id, new Set(['pulsar', 'rogue'])); // (halfway out is the pulsar's place, and the rogue planet's)
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  for (let f = 0; f < 10 * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.active, null, 'no event halfway out');
  const { offset } = await import('../src/sim/coords.js');
  const r = 0.9 * g.R;
  s.ship.pos = offset(g.pos, g.u[0] * r, g.u[1] * r, g.u[2] * r); // now at the outer rim
  // Not enough stars in view: nothing.
  const need = DIRECTOR.minStars;
  DIRECTOR.minStars = 1e9;
  for (let f = 0; f < 3 * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.active, null, 'no supernova without enough stars in view');
  assert.ok(s.director.ahead.length >= need, `there are enough stars here for the real threshold (${s.director.ahead.length})`);
  DIRECTOR.minStars = need;
  for (let f = 0; f < (DIRECTOR.firstDelay + 1) * 30 && !s.director.active; f++) sim.update(1 / 30, idle);
  const e = s.director.active;
  assert.ok(e && e.kind === 'supernova', 'a supernova happened at the outer rim');
  const { starRecord } = await import('../src/sim/galaxy.js');
  assert.ok(s.director.ahead.some((h) => { const p = starRecord(g, h).pos; const dv = delta(p, e.pos); return Math.hypot(dv.x, dv.y, dv.z) < 1e-6; }), 'one of the stars in view exploded');
  assert.equal(s.director.remnants.length, 1, 'it leaves a remnant');
  assert.ok(s.director.remnants[0].R > 0 && s.director.remnants[0].pos === e.pos);
  assert.ok(eventOffset(s.ship, e).theta <= DIRECTOR.ahead + 1e-6, 'it appeared ahead, in view');
  // Looking elsewhere: nothing is witnessed.
  const away = delta(s.ship.pos, e.pos);
  s.ship.q = qLookDir([-away.x, -away.y, -away.z].map((x) => x / Math.hypot(away.x, away.y, away.z)));
  for (let f = 0; f < 5 * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.memory, null, 'not witnessed while looking away');
  // Looking at it for the witness time: a memory, and the ship stops.
  const look = () => { const v = delta(s.ship.pos, e.pos); s.ship.q = qLookDir([v.x, v.y, v.z].map((x) => x / Math.hypot(v.x, v.y, v.z))); };
  for (let f = 0; f < (WITNESS.time + 1) * 30 && !s.memory; f++) { look(); sim.update(1 / 30, idle); }
  assert.equal(s.memory?.id, 'm1', 'witnessing returned the first memory');
  assert.equal(s.ship.speed, 0);
  // Held button: the ship stays put, and a press within the first second doesn't close it.
  const pos0 = { ...s.ship.pos };
  for (let f = 0; f < 10; f++) sim.update(1 / 30, { ...idle, button: true });
  sim.update(1 / 30, idle);
  sim.update(1 / 30, { ...idle, button: true });
  assert.ok(s.memory, 'too soon to close');
  assert.deepEqual(s.ship.pos, pos0, 'the ship waits');
  for (let f = 0; f < 40; f++) sim.update(1 / 30, idle);
  sim.update(1 / 30, { ...idle, button: true });
  assert.equal(s.memory, null, 'a press closes it');
  for (let f = 0; f < 30; f++) sim.update(1 / 30, { ...idle, button: true });
  assert.equal(s.ship.throttle, 0, 'the closing press does not also thrust');
  // The same event can't be witnessed twice.
  for (let f = 0; f < 6 * 30 && s.director.active === e; f++) { look(); sim.update(1 / 30, idle); }
  assert.equal(s.memory, null, 'one memory per event');
  assert.ok(s.memories.unlocked.has('m1') && !s.memories.unlocked.has('m2'));
});

test('arriving at a galaxy offers its core, each spiral arm and its rim as targets, and the arm points sit on the arms', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { galaxyLandmarks, armAt } = await import('../src/sim/galaxy.js');
  const { qLookDir } = await import('../src/sim/vec.js');
  const { delta } = await import('../src/sim/coords.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11 });
  const g = sim.devJumpToGalaxy(false, 1.3, 'spiral');
  assert.ok(g && g.traits.arm, 'a spiral to visit');
  const marks = galaxyLandmarks(g);
  const arms = marks.filter((m) => m.key.startsWith('arm'));
  assert.ok(marks.some((m) => m.key === 'core'), 'a core');
  assert.equal(marks.filter((m) => m.key.startsWith('rim')).length, 4, 'four rim points');
  assert.ok(arms.length >= 2, 'a point per arm');
  for (const m of arms) assert.ok(armAt(g, m.at[0], m.at[1]).arm > 0.5, `${m.label} sits on its arm`);
  // From the outskirts, looking at each one makes it the candidate.
  const s = sim.state;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  sim.update(1 / 60, idle);
  assert.equal(s.scale.level, 'star', 'arrived at the galaxy');
  let offered = 0;
  for (const m of marks) {
    const id = `${g.id}#${m.key}`;
    const w = [0, 1, 2].map((i) => g.pos[['x', 'y', 'z'][i]] + m.at[0] * g.u[i] + m.at[1] * g.v[i] + m.at[2] * g.n[i]);
    const dv = delta(s.ship.pos, { ...g.pos, x: w[0], y: w[1], z: w[2] });
    const L = Math.hypot(dv.x, dv.y, dv.z);
    s.ship.q = qLookDir([dv.x / L, dv.y / L, dv.z / L]);
    s.candidate = null;
    s.target = null;
    sim.update(1 / 60, idle);
    if (s.candidate?.id === id) offered++;
  }
  assert.ok(offered >= marks.length - 2, `most places are offered when looked at (${offered}/${marks.length})`);
});

// A sim parked near the centre of a big spiral that has (or hasn't) a quasar.
async function nearCentre(withQuasar) {
  const { createSim } = await import('../src/sim/sim.js');
  const { hasQuasar } = await import('../src/sim/events/quasar.js');
  for (let pick = 0; pick < 12; pick++) {
    const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [{ id: 'm1', title: 'one', media: null }] });
    const g = sim.devJumpToGalaxy(0.1, 3, 'spiral', pick);
    if (g && g.R >= 45000 && hasQuasar(g) === withQuasar) return { sim, g };
  }
  throw new Error('no such galaxy nearby');
}

test('events: a quasar at the centre of some big galaxies; watch it long enough for its memory', async () => {
  const { DIRECTOR } = await import('../src/sim/director.js');
  const { QUASAR } = await import('../src/sim/events/quasar.js');
  const { qLookDir } = await import('../src/sim/vec.js');
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  // a quiet core: nothing happens there
  {
    const { sim } = await nearCentre(false);
    for (let f = 0; f < 3 * 30; f++) sim.update(1 / 30, idle);
    assert.notEqual(sim.state.director.active?.kind, 'quasar', 'no quasar where the galaxy has none');
  }
  const { sim, g } = await nearCentre(true);
  const s = sim.state;
  s.director.seen.set(g.id, new Set(['rogue'])); // (it could turn up here first)
  for (let f = 0; f < (DIRECTOR.firstDelay + 1) * 30 && !s.director.active; f++) sim.update(1 / 30, idle);
  const e = s.director.active;
  assert.equal(e?.kind, 'quasar', 'a quasar at the centre');
  const dv = delta(g.pos, e.pos);
  assert.ok(Math.hypot(dv.x, dv.y, dv.z) < 1e-6 * g.R, 'it is at the centre');
  const look = () => { const v = delta(s.ship.pos, e.pos); s.ship.q = qLookDir([v.x, v.y, v.z]); };
  // a short look isn't enough
  for (let f = 0; f < (QUASAR.ignite + 3) * 30; f++) { look(); sim.update(1 / 30, idle); }
  assert.ok(!s.memory, 'a glance is not enough');
  for (let f = 0; f < (QUASAR.watch + 1) * 30 && !s.memory; f++) { look(); sim.update(1 / 30, idle); }
  assert.equal(s.memory?.id, 'm1', `watching it ${QUASAR.watch} s returns its memory`);
  assert.equal(s.memory.event, 'quasar');
  s.memory = null;
  const r = 0.8 * g.R;
  s.ship.pos = offset(g.pos, g.u[0] * r, g.u[1] * r, g.u[2] * r);
  sim.update(1 / 30, idle);
  assert.notEqual(s.director.active, e, 'it ends once you leave the centre');
  for (let f = 0; f < 60 * 30; f++) { s.ship.pos = offset(g.pos, -g.u[0] * 0.05 * g.R, 0, 0); sim.update(1 / 30, idle); if (s.director.active?.kind === 'quasar') break; }
  assert.notEqual(s.director.active?.kind, 'quasar', 'once per galaxy');
});

test('events: a quasar pulls you in gently, you can thrust out, and falling in starts a new run', async () => {
  const { DIRECTOR } = await import('../src/sim/director.js');
  const { SWALLOW } = await import('../src/sim/events/blackhole.js');
  const { qLookDir } = await import('../src/sim/vec.js');
  const { sim, g } = await nearCentre(true);
  const s = sim.state;
  s.director.seen.set(g.id, new Set(['rogue']));
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  for (let f = 0; f < (DIRECTOR.firstDelay + 1) * 30 && !s.director.active; f++) sim.update(1 / 30, idle);
  const e = s.director.active;
  assert.equal(e?.kind, 'quasar');
  const away = (k) => { s.ship.pos = offset(g.pos, g.u[0] * k * e.shadow, g.u[1] * k * e.shadow, g.u[2] * k * e.shadow); s.ship.q = qLookDir(g.u); };
  const dist = () => { const v = delta(e.pos, s.ship.pos); return Math.hypot(v.x, v.y, v.z) / e.shadow; };
  s.memories.unlocked.add('m1');

  // drifting: pulled closer, but slowly; nothing else can be locked meanwhile
  away(5);
  for (let f = 0; f < 5 * 30; f++) {
    sim.update(1 / 30, idle);
    assert.ok(!s.target && (!s.candidate || s.candidate.kind === 'event'), 'nothing else locks while in its pull');
  }
  const after = dist();
  assert.ok(after < 5 && after > 3.5, `pulled in, gently (5 -> ${after.toFixed(2)} horizons in 5 s)`);
  // thrusting away gets you out, even from close in
  away(2);
  const hold = { ...idle, button: true };
  for (let f = 0; f < 0.4 * 30; f++) sim.update(1 / 30, hold); // (a press only flies once it's longer than a tap)
  const held = dist();
  for (let f = 0; f < 4 * 30; f++) sim.update(1 / 30, hold);
  assert.ok(dist() > held && !s.swallow, `thrusting away escapes (${held.toFixed(2)} -> ${dist().toFixed(2)} horizons)`);

  // flying straight through it at speed still counts (no lock: a lock on it would stop you short)
  sim.TARGET.autoDwell = Infinity;
  away(30);
  s.ship.q = qLookDir(g.u.map((x) => -x));
  for (let f = 0; f < 20 * 30 && !s.swallow; f++) sim.update(1 / 30, { ...idle, button: true });
  assert.equal(s.swallow?.phase, 'in', 'swallowed');
  sim.TARGET.autoDwell = 0.5;
  const elapsed = s.elapsed;
  sim.update(1 / 30, idle);
  assert.equal(s.elapsed, elapsed, 'everything stops while it goes dark');
  for (let f = 0; f < (SWALLOW.dark + 0.5) * 30 && s.swallow?.phase !== 'out'; f++) sim.update(1 / 30, idle);
  assert.equal(s.run, 2, 'a new run');
  assert.ok(s.elapsed < 1 && s.memories.unlocked.size === 0 && !s.director.active, 'calendar, memories and events start over');
  for (let f = 0; f < (SWALLOW.wake + 0.5) * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.swallow, null, 'and the view comes back');
});

test('passing a star fast goes straight through; slow, it still brakes you', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { qLookDir, normalize3 } = await import('../src/sim/vec.js');
  const pass = (T) => {
    const sim = createSim({ worldSeed: 20261119, startSeed: 3, memories: [] });
    sim.devJumpToStar();
    const s = sim.state;
    sim.TARGET.autoDwell = Infinity;
    const star = s.region.star;
    const dir = normalize3([1, 0.3, 0.2]), side = normalize3([0.3, -1, 0]);
    // 15 ly back, aimed to pass 0.004 ly (~250 AU) from the star
    s.ship.pos = offset(star.pos, -dir[0] * 15 + side[0] * 0.004, -dir[1] * 15 + side[1] * 0.004, -dir[2] * 15 + side[2] * 0.004);
    Object.assign(s, { system: null, local: null, passing: false, wasNearStar: false });
    s.ship.q = qLookDir(dir);
    s.ship.cap = s.region.capWide;
    s.ship.floor = 1;
    Object.assign(s.taps, { held: true, downAt: -1e9 }); // the button already held (past a tap)
    s.buttonHeld = true;
    let before = 0, slowest = Infinity;
    for (let f = 0; f < 10 * 30; f++) {
      s.ship.throttle = T; // hold a steady speed
      sim.update(1 / 30, { pitch: 0, yaw: 0, button: true, dev: [] });
      if (s.region.starDist < SPEED.starReach) slowest = Math.min(slowest, s.ship.speed);
      else if (slowest === Infinity) before = s.ship.speed;
    }
    return { before, slowest };
  };
  const fast = pass(0.35);
  assert.ok(fast.before > SPEED.passStar && fast.slowest !== Infinity, `fast pass came near the star (${fast.before.toFixed(1)} ly/s)`);
  assert.ok(fast.slowest > 0.9 * fast.before, `not slowed: ${fast.before.toFixed(1)} -> ${fast.slowest.toFixed(1)} ly/s`);
  const slow = pass(0.1);
  assert.ok(slow.before < SPEED.passStar && slow.slowest < 0.1 * slow.before, 'slow: braked as before');
});

test('events: a pulsar deep in the disk is one of the stars ahead; first only its beams, found by flying to it', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { DIRECTOR } = await import('../src/sim/director.js');
  const { PULSAR } = await import('../src/sim/events/pulsar.js');
  const { starRecord } = await import('../src/sim/galaxy.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [{ id: 'm1', title: 'one', media: null }] });
  const g = sim.devJumpToGalaxy(true, 3, 'spiral'); // in the disk at 0.55 R
  const s = sim.state;
  s.director.seen.set(g.id, new Set(['rogue'])); // (it can turn up anywhere)
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  // not without enough stars in view
  const min = DIRECTOR.minStars;
  DIRECTOR.minStars = 1e9;
  for (let f = 0; f < 3 * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.active, null, 'no pulsar without enough stars ahead');
  DIRECTOR.minStars = min;
  // not while you're moving fast (you'd blow past it)
  for (let f = 0; f < 3 * 30; f++) {
    s.ship.throttle = 0.5;
    sim.update(1 / 30, idle);
  }
  assert.equal(s.director.active, null, 'no pulsar while moving fast');
  s.ship.throttle = 0;
  for (let f = 0; f < 30 && !s.director.active; f++) sim.update(1 / 30, idle);
  const e = s.director.active;
  assert.equal(e?.kind, 'pulsar', 'a pulsar deep in the disk');
  const counted = s.director.ahead.some((h) => { const p = starRecord(g, h).pos; const v = delta(p, e.pos); return Math.hypot(v.x, v.y, v.z) < 1e-9; });
  assert.ok(counted, 'it is one of the stars counted ahead');
  // from afar: beams only, nothing to watch, no memory
  for (let f = 0; f < PULSAR.period * 2 * 30; f++) sim.update(1 / 30, idle);
  const far = e.visual(s.ship.pos);
  assert.ok(far.beamLength > 0.5 * e.dist && far.reveal === 0, 'beams only from afar');
  assert.ok(!e.witnessable() && !s.memory, 'not found yet');
  // aim at it and the lock goes to it (not to a nearer star in the same direction)
  const { qLookDir } = await import('../src/sim/vec.js');
  const aim = () => { const v = delta(s.ship.pos, e.pos); s.ship.q = qLookDir([v.x, v.y, v.z]); };
  aim();
  sim.update(1 / 30, idle);
  assert.equal(s.candidate?.id, e.id, 'aiming at the pulsar offers its star');
  // part way there it starts to show itself; the beams come round to face you as it turns (never at you)
  const go = (k) => { const v = delta(e.pos, s.ship.pos); const L = Math.hypot(v.x, v.y, v.z); s.ship.pos = offset(e.pos, (v.x / L) * k, (v.y / L) * k, (v.z / L) * k); };
  go(0.2 * e.dist);
  let peak = 0;
  for (let f = 0; f < PULSAR.period * 60; f++) { sim.update(1 / 60, idle); peak = Math.max(peak, e.visual(s.ship.pos).pulse); }
  const near = e.visual(s.ship.pos);
  assert.ok(near.reveal > 0.3 && peak > 0.9 && !s.memory, 'close: it shows itself and flares, still not found');
  // at the star: found
  go(0.01);
  sim.update(1 / 30, idle);
  assert.equal(s.memory?.id, 'm1', 'reaching it returns the memory');
});

test('events: a rogue planet drifts between the stars, alongside other events; lock on and fly to it for its memory', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { DIRECTOR } = await import('../src/sim/director.js');
  const { ROGUE } = await import('../src/sim/events/rogue.js');
  const { qLookDir } = await import('../src/sim/vec.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [{ id: 'm1', title: 'one', media: null }, { id: 'm2', title: 'two', media: null }] });
  const g = sim.devJumpToGalaxy(true, 3, 'spiral'); // mid disk: the pulsar's place too
  const s = sim.state;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  // only with enough stars in view to hide among
  const min = ROGUE.minStars;
  ROGUE.minStars = 1e9;
  for (let f = 0; f < 2 * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.side, null, 'no rogue planet without stars in view');
  ROGUE.minStars = min;
  assert.ok(s.director.ahead.length > ROGUE.minStars, 'plenty of stars in view here');
  for (let f = 0; f < 30 && !s.director.side; f++) sim.update(1 / 30, idle);
  const e = s.director.side;
  assert.equal(e?.kind, 'rogue', 'a rogue planet out between the stars');
  assert.equal(s.director.active?.kind, 'pulsar', 'alongside the pulsar');
  assert.ok(e.dist >= ROGUE.dist[0] && e.dist <= ROGUE.dist[1], 'a few ly away');
  // it slides across the sky
  const p0 = clone(e.pos);
  for (let f = 0; f < 2 * 30; f++) sim.update(1 / 30, idle);
  const moved = delta(p0, e.pos);
  assert.ok(Math.hypot(moved.x, moved.y, moved.z) > 0.5 * ROGUE.drift * e.dist, 'it drifts');
  assert.ok(!s.memory, 'no memory yet');
  // aim at it: the lock offers it (not the pulsar, nor a star)
  const aim = () => { const v = delta(s.ship.pos, e.pos); s.ship.q = qLookDir([v.x, v.y, v.z]); };
  aim();
  sim.update(1 / 30, idle);
  assert.equal(s.candidate?.id, e.id, 'aiming at it offers it');
  // close in: it stops drifting, and reaching it returns the memory
  const go = (k) => { const v = delta(e.pos, s.ship.pos); const L = Math.hypot(v.x, v.y, v.z); s.ship.pos = offset(e.pos, (v.x / L) * k, (v.y / L) * k, (v.z / L) * k); };
  go(0.005 * e.dist);
  const p1 = clone(e.pos);
  for (let f = 0; f < 30; f++) sim.update(1 / 30, idle);
  const m1 = delta(p1, e.pos);
  assert.ok(Math.hypot(m1.x, m1.y, m1.z) === 0, 'it has stopped drifting by the time you are close');
  assert.ok(!s.memory, 'not there yet');
  go(10 * e.R);
  sim.update(1 / 30, idle);
  assert.equal(s.memory?.id, 'm1', 'reaching it returns the memory');
  assert.ok(s.director.seen.get(g.id).has('rogue'), 'this galaxy has had its rogue planet');
  // fly away from it: it's over, and there won't be another here
  s.memory = null;
  const far = 4 * e.dist;
  go(far);
  for (let f = 0; f < 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.side, null, 'over once you leave it');
  for (let f = 0; f < (DIRECTOR.gap + 5) * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.side, null, 'once found, not again in this galaxy');
});

test('events: a rogue planet you fly away from without reaching can turn up again', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { DIRECTOR } = await import('../src/sim/director.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [{ id: 'm1', title: 'one', media: null }] });
  sim.devJumpToGalaxy(true, 3, 'spiral');
  const s = sim.state;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  for (let f = 0; f < 3 * 30 && !s.director.side; f++) sim.update(1 / 30, idle);
  const e = s.director.side;
  assert.equal(e?.kind, 'rogue');
  // left behind (it's far off now)
  const v = delta(e.pos, s.ship.pos);
  const L = Math.hypot(v.x, v.y, v.z);
  s.ship.pos = offset(e.pos, (v.x / L) * 4 * e.dist, (v.y / L) * 4 * e.dist, (v.z / L) * 4 * e.dist);
  for (let f = 0; f < 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.side, null, 'gone');
  for (let f = 0; f < (DIRECTOR.gap + 3) * 30 && !s.director.side; f++) sim.update(1 / 30, idle);
  assert.ok(s.director.side && s.director.side !== e, 'another one turns up later');
  assert.ok(!s.memory);
});

test('events: colliding galaxies out among the galaxies of a cluster; witnessed once the tails are out', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { COLLISION } = await import('../src/sim/events/collision.js');
  const { qLookDir } = await import('../src/sim/vec.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [{ id: 'm1', title: 'one', media: null }] });
  const grp = sim.devJumpToCluster(0.8);
  const s = sim.state;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  sim.update(1 / 30, idle);
  assert.equal(s.scale.level, 'galaxy', 'out among the galaxies of a cluster');
  // not until you've explored galaxies in two other clusters
  for (let f = 0; f < 2 * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.active, null, 'no collision before exploring other clusters');
  s.director.explored.add('elsewhere-1');
  for (let f = 0; f < 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.active, null, 'nor after only one');
  // ...and not in a cluster you've already explored
  s.director.explored.add(grp.id);
  s.director.explored.add('elsewhere-2');
  for (let f = 0; f < 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.active, null, 'not in a cluster you have explored');
  s.director.explored.delete(grp.id);
  for (let f = 0; f < 2 * 30 && !s.director.active; f++) sim.update(1 / 30, idle);
  const e = s.director.active;
  assert.equal(e?.kind, 'collision', 'two galaxies colliding');
  assert.ok(e.dist >= COLLISION.distClamp[0] && e.dist <= COLLISION.distClamp[1], 'a few hundred thousand ly away');
  // watching from the start: nothing to witness until they've passed and the tails are out
  const aim = () => { const v = delta(s.ship.pos, e.pos); s.ship.q = qLookDir([v.x, v.y, v.z]); s.target = null; };
  let firstWitnessable = null;
  for (let f = 0; f < 60 * 30 && !s.memory; f++) {
    aim();
    sim.update(1 / 30, idle);
    if (firstWitnessable === null && e.witnessable()) firstWitnessable = e.visual().simT;
  }
  assert.ok(firstWitnessable > e.periT, 'not witnessable before they pass');
  assert.equal(s.memory?.id, 'm1', 'witnessing it returns a memory');
  assert.equal(s.memory.event, 'colliding galaxies');
  // once per cluster
  assert.ok(s.director.seen.get(grp.id).has('collision'));
  // they merge: a new galaxy is born there, a real one you can lock on to and fly into
  s.memory = null;
  for (let f = 0; f < 150 * 30 && s.director.active; f++) {
    aim();
    sim.update(1 / 30, idle);
  }
  assert.equal(s.director.active, null, 'the event ends once the merger is done');
  const baby = sim.universe.galaxiesNear(e.pos, 1).map((x) => x.g).find((g) => g.name === 'baby galaxy');
  assert.ok(baby, 'a baby galaxy is born');
  assert.equal(baby.type, 'peculiar');
  const v = delta(baby.pos, e.pos);
  assert.ok(Math.hypot(v.x, v.y, v.z) < 1, 'where they merged');
  aim();
  sim.update(1 / 30, idle);
  assert.equal(s.candidate?.label, 'baby galaxy (Pec)', 'it can be locked on to');
});

test('events: a black hole once a run, at a random moment within 15 min, ahead in a dark patch; escape it for its memory', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { BLACK_HOLE } = await import('../src/sim/events/blackhole.js');
  const { forward } = await import('../src/sim/ship.js');
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  // its moment is in the window, and differs from run to run
  const times = [];
  for (let seed = 1; seed <= 6; seed++) {
    const t = createSim({ worldSeed: 20261119, startSeed: seed, memories: [] }).state.director.blackHoleAt;
    assert.ok(t >= BLACK_HOLE.window[0] && t <= BLACK_HOLE.window[1], 'within the window');
    times.push(t);
  }
  assert.ok(new Set(times.map(Math.round)).size > 3, 'a random moment');

  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [{ id: 'm1', title: 'one', media: null }] });
  const g = sim.devJumpToGalaxy(0.75, 3, 'spiral');
  const s = sim.state;
  s.director.seen.set(g.id, new Set(['supernova', 'pulsar', 'quasar', 'rogue']));
  s.director.sideCooldown = Infinity;
  for (let f = 0; f < 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.director.active, null, 'not before its time');
  s.elapsed = s.director.blackHoleAt;
  sim.update(1 / 30, idle);
  const e = s.director.active;
  assert.equal(e?.kind, 'blackhole', 'its time: a black hole');
  // just ahead, and you're already in its pull
  const v = delta(s.ship.pos, e.pos);
  const L = Math.hypot(v.x, v.y, v.z);
  const f = forward(s.ship);
  assert.ok((v.x * f[0] + v.y * f[1] + v.z * f[2]) / L > Math.cos(31 * (Math.PI / 180)), 'ahead of you (in view)');
  assert.ok(L < BLACK_HOLE.reach * e.shadow && e.caught !== undefined, 'you are inside its reach');
  assert.ok(e.darkness <= 2, `in a dark patch of sky (${e.darkness} stars within 4 deg)`);
  // nothing to lock on to; it drifts you in
  for (let i = 0; i < 3 * 30; i++) sim.update(1 / 30, idle);
  const L2 = Math.hypot(...Object.values(delta(e.pos, s.ship.pos)));
  assert.ok(L2 < L, 'pulled toward it');
  assert.ok(!s.target && s.candidate?.id !== e.id, 'nothing to lock (a lock would fly you in)');
  assert.ok(!s.memory, 'no memory for seeing it');
  // turn away and thrust out of it: the memory
  const { qLookDir } = await import('../src/sim/vec.js');
  const away = delta(e.pos, s.ship.pos);
  for (let i = 0; i < 60 * 30 && !s.memory; i++) {
    s.ship.q = qLookDir([away.x, away.y, away.z]);
    sim.update(1 / 30, { ...idle, button: true });
  }
  assert.equal(s.memory?.id, 'm1', 'escaping returns its memory');
  assert.ok(Math.hypot(...Object.values(delta(e.pos, s.ship.pos))) >= BLACK_HOLE.reach * e.shadow * 0.99, 'only once out of its reach');
  // once a run
  s.memory = null;
  for (let i = 0; i < 20 * 30; i++) sim.update(1 / 30, { ...idle, button: true });
  assert.notEqual(s.director.active?.kind, 'blackhole', 'over once you are well away');
  s.elapsed = BLACK_HOLE.deadline + 10;
  for (let i = 0; i < 30; i++) sim.update(1 / 30, idle);
  assert.notEqual(s.director.active?.kind, 'blackhole', 'only once a run');
});

test('events: by the deadline the black hole comes regardless, sized so you can still get away', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { BLACK_HOLE } = await import('../src/sim/events/blackhole.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [] });
  sim.devJumpToGalaxy(0.75, 3, 'spiral');
  const s = sim.state;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  // cruising fast: not yet, even past its moment...
  s.ship.throttle = 0.5;
  s.elapsed = s.director.blackHoleAt + 1;
  for (let i = 0; i < 5 * 30; i++) sim.update(1 / 30, { ...idle, button: true });
  assert.notEqual(s.director.active?.kind, 'blackhole', 'not while you are flying fast');
  // ...but at the deadline, yes
  const speed = s.ship.speed;
  s.elapsed = BLACK_HOLE.deadline;
  sim.update(1 / 30, { ...idle, button: true });
  const e = s.director.active;
  assert.equal(e?.kind, 'blackhole', 'by the deadline, regardless');
  assert.ok(e.shadow >= BLACK_HOLE.size[1] * speed * 0.9, 'big enough for the speed you were going');
});

test('events: the goldilocks planet: a chance in each new star system (growing until one is found, then rare); arrive for its memory', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { systemEntered, goldilocksChance, GOLDILOCKS } = await import('../src/sim/director.js');
  const { makeSystem } = await import('../src/sim/system.js');
  const { qLookDir } = await import('../src/sim/vec.js');
  // the chance: 10%, growing 10% a system without one, to 50%; rare once found
  const sim0 = createSim({ worldSeed: 20261119, startSeed: 5, memories: [] });
  const d = sim0.state.director;
  assert.equal(goldilocksChance(d), GOLDILOCKS.chance[0]);
  let n = 0;
  for (let i = 0; i < 40 && !d.goldilocksFound; i++) {
    const sys = makeSystem({ id: `test-star-${i}`, pos: null, L: 1, Rsun: 1, col: [1, 1, 1] });
    const before = goldilocksChance(d);
    assert.ok(before >= 0.1 - 1e-9 && before <= 0.5 + 1e-9, 'between 10% and 50%');
    systemEntered(d, sys);
    n++;
    const g = sys.bodies.find((b) => b.type === 'goldilocks');
    if (g) {
      assert.equal(g.kind, 'planet');
      assert.ok(g.a > 0.5 * sys.hz && g.a < 2 * sys.hz, 'near the middle of the habitable zone');
      assert.equal(g.label.endsWith('goldilocks planet'), true);
      d.goldilocksFound = 1; // (as if reached)
    }
  }
  assert.ok(d.goldilocksFound, `one turned up (after ${n} systems)`);
  assert.equal(goldilocksChance(d), GOLDILOCKS.after, 'then rare');

  // arrive at one: its memory
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [{ id: 'm1', title: 'one', media: null }] });
  const r = sim.devEvent('goldilocks');
  assert.ok(r, 'a system with a goldilocks planet');
  const s = sim.state;
  const b = s.system.bodies.find((x) => x.type === 'goldilocks');
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  for (let f = 0; f < 120 * 30 && !s.memory; f++) {
    const e = s.bodies.find((x) => x.b === b);
    if (!s.target) s.ship.q = qLookDir(e.rel);
    if (s.candidate?.id === b.id && !s.target) sim.toggleLock();
    sim.update(1 / 30, { ...idle, button: true });
  }
  assert.equal(s.memory?.id, 'm1', 'arriving at it returns its memory');
  assert.equal(s.memory.event, 'goldilocks planet');
});

test('memories: each event returns its own clue (once), from data/memories.json', async () => {
  const { createMemories, memoryFor, unlock } = await import('../src/sim/memories.js');
  const fs = await import('node:fs');
  const list = JSON.parse(fs.readFileSync(new URL('../data/memories.json', import.meta.url)));
  const kinds = ['collision', 'blackhole', 'quasar', 'pulsar', 'supernova', 'rogue', 'goldilocks'];
  assert.deepEqual(list.map((m) => m.event), kinds, 'one clue per event, biggest scale first');
  assert.deepEqual(list.map((m) => m.n), [1, 2, 3, 4, 5, 6, 7]);
  for (const m of list) assert.ok(m.title && m.notes.length && m.photos.length >= 2 && m.photos.every((p) => p.src && p.label && p.credit), `${m.id} is complete`);
  const mem = createMemories(list);
  const q = memoryFor(mem, 'quasar');
  assert.equal(q.id, 'clue-3');
  unlock(mem, q.id);
  assert.equal(memoryFor(mem, 'quasar'), null, 'once found, a second quasar returns nothing');
  assert.equal(memoryFor(mem, 'supernova').id, 'clue-5', 'others are unaffected');
});

test('the months on Earth run faster the faster you go: one every 3 s stopped, up to 6 a second flat out', async () => {
  const { createSim, monthRate, EARTH_TIME } = await import('../src/sim/sim.js');
  assert.ok(Math.abs(monthRate(0) - 1 / 3) < 1e-9, 'stopped: a month every 3 s');
  assert.ok(Math.abs(monthRate(1) - 6) < 1e-9, 'flat out: 6 a second');
  assert.ok(monthRate(0.5) > monthRate(0.2) && monthRate(0.5) < monthRate(0.8), 'in between, rising with the throttle');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [] });
  sim.devJumpToGalaxy(0.75, 3, 'spiral');
  const s = sim.state;
  s.director.blackHoleAt = Infinity;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  for (let f = 0; f < 9 * 30; f++) sim.update(1 / 30, idle);
  assert.ok(Math.abs(s.months - 3) < 0.05, `stopped for 9 s: 3 months (${s.months.toFixed(2)})`);
  const m0 = s.months;
  for (let f = 0; f < 30 * 30; f++) sim.update(1 / 30, { ...idle, button: true });
  assert.ok(s.ship.throttle > 0.9 && s.monthRate > 0.9 * EARTH_TIME.top, 'flat out after holding the button');
  assert.ok(s.months - m0 > 30, `30 s of flying: well over 30 months (${(s.months - m0).toFixed(0)})`);
});

test('a life lasts 80 to 100 years of the calendar: health holds near 100%, falls away at the end, and 0 starts a new run', async () => {
  const { createSim, lifespanMonths, healthAt, LIFE } = await import('../src/sim/sim.js');
  const spans = Array.from({ length: 200 }, (_, i) => lifespanMonths(i) / 12);
  assert.ok(Math.min(...spans) >= 80 && Math.max(...spans) <= 100, 'every life is 80-100 years');
  assert.ok(Math.max(...spans) - Math.min(...spans) > 15, 'and they vary');
  const L = 90 * 12;
  assert.equal(healthAt(0, L), 1, '100% at birth');
  assert.ok(healthAt(L / 2, L) > 0.99, 'still ~100% at half way');
  const h20 = healthAt(L - 240, L), h10 = healthAt(L - 120, L), h5 = healthAt(L - 60, L);
  assert.ok(h20 > 0.85 && h10 < h20 && h5 < 0.55, `falling ever faster near the end (${h20.toFixed(2)} ${h10.toFixed(2)} ${h5.toFixed(2)})`);
  assert.ok(h20 - h10 < h10 - healthAt(L, L), 'the last ten years fall harder than the ten before');
  assert.equal(healthAt(L, L), 0, '0 at the end');

  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [] });
  sim.devJumpToGalaxy(0.75, 3, 'spiral');
  const s = sim.state;
  s.director.blackHoleAt = Infinity;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  sim.devAge(0.5); // six months left: 18 s stopped
  assert.ok(s.health > 0, 'alive');
  for (let f = 0; f < 20 * 30 && !s.swallow; f++) sim.update(1 / 30, idle);
  assert.equal(s.swallow?.cause, 'age', 'old age ends the run');
  assert.equal(s.run, 1);
  for (let f = 0; f < (LIFE.end.dark + 0.5) * 30 && s.swallow?.phase !== 'out'; f++) sim.update(1 / 30, idle);
  assert.equal(s.run, 2, 'a new life');
  assert.equal(s.months, 0);
  assert.equal(s.health, 1, 'healthy again');
  for (let f = 0; f < (LIFE.end.wake + 0.5) * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.swallow, null, 'and the view comes back');
});

test('the first screen: nothing moves and no time passes until the button is pressed, and that press does not thrust', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [], intro: true });
  const s = sim.state;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  for (let f = 0; f < 60; f++) sim.update(1 / 30, { ...idle, yaw: 1 });
  assert.equal(s.intro, 'waiting');
  assert.equal(s.months, 0, 'no time passes');
  assert.equal(s.ship.throttle, 0);
  for (let f = 0; f < 30; f++) sim.update(1 / 30, { ...idle, button: true }); // pressed, and held
  assert.equal(s.intro, null, 'the press wakes you');
  assert.equal(s.ship.throttle, 0, 'holding that press does not thrust');
  assert.ok(s.months > 0, 'and time starts');
  sim.update(1 / 30, idle);
  for (let f = 0; f < 30; f++) sim.update(1 / 30, { ...idle, button: true });
  assert.ok(s.ship.throttle > 0, 'a fresh press thrusts');
  sim.toIntro();
  assert.equal(s.intro, 'waiting', 'and back to the first screen for the next visitor');
});

test('tutorial hints: one at a time, in order, each dismissed by a press that does not also thrust; once per visitor', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories: [], hints: true });
  sim.devJumpToGalaxy(0.75, 3, 'spiral');
  const s = sim.state;
  s.director.blackHoleAt = Infinity;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const run = (sec, c = idle) => { for (let f = 0; f < sec * 30; f++) sim.update(1 / 30, c); };
  run(6);
  assert.equal(s.hint?.id, 'press', 'first: what the diamond means');
  run(1, { ...idle, yaw: 1 });
  assert.equal(s.hint?.id, 'press', 'turning does not dismiss it');
  run(1, { ...idle, button: true });
  assert.equal(s.hint, null, 'pressing does');
  run(0.2);
  run(2);
  assert.equal(s.hint?.id, 'look', 'then: look around');
  run(1, { ...idle, yaw: 1 });
  assert.equal(s.hint, null, 'turning a knob dismisses the knob hint');
  run(2);
  assert.equal(s.hint?.id, 'fly', 'then: fly');
  run(1, { ...idle, yaw: 1 });
  assert.equal(s.hint?.id, 'fly', 'turning does not dismiss the others');
  run(1, { ...idle, button: true });
  assert.equal(s.hint, null, 'holding the button dismisses it...');
  assert.ok(s.ship.throttle > 0, '...and flies, in the same hold');
  assert.deepEqual([...s.tutorial.seen], ['press', 'look', 'fly']);
  sim.newRun();
  assert.deepEqual([...s.tutorial.seen], ['press', 'look', 'fly'], 'a new life keeps them');
  sim.toIntro();
  assert.equal(s.tutorial.seen.size, 0, 'the next visitor gets them again');
});

test('events: once found, the rogue planet falls away behind you slowly as you leave, not in a blink', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const memories = (await import('../data/memories.json', { with: { type: 'json' } })).default;
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories });
  sim.TARGET.autoDwell = 0.5; // (an earlier test turns auto-lock off)
  const s = sim.state;
  s.director.blackHoleAt = Infinity;
  sim.devEvent('rogue');
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const radii = () => { const r = s.director.side; const v = delta(s.ship.pos, r.pos); return Math.hypot(v.x, v.y, v.z) / r.R; };
  for (let f = 0; f < 60; f++) sim.update(1 / 30, idle);
  for (let f = 0; f < 120 * 30 && !s.memory; f++) sim.update(1 / 30, { ...idle, button: true });
  assert.ok(s.memory, 'reached it');
  for (let f = 0; f < 60; f++) sim.update(1 / 30, idle);
  sim.update(1 / 30, { ...idle, button: true });
  sim.update(1 / 30, idle);
  for (let f = 0; f < 90; f++) sim.update(1 / 30, { ...idle, yaw: 1 }); // turn away
  for (let f = 0; f < 10 * 30; f++) sim.update(1 / 30, { ...idle, button: true });
  assert.ok(radii() < 100, `10 s of thrust later it's still big in the view (${radii().toFixed(0)} radii)`);
  for (let f = 0; f < 25 * 30; f++) sim.update(1 / 30, { ...idle, button: true });
  assert.ok(!s.director.side || radii() > 1000, 'but you do get away');
});

test('memories menu: a double tap opens it once a memory is back; the knob moves through it; a press reopens a memory or exits', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const memories = (await import('../data/memories.json', { with: { type: 'json' } })).default;
  const sim = createSim({ worldSeed: 20261119, startSeed: 11, memories });
  sim.devJumpToGalaxy(0.75, 3, 'spiral');
  const s = sim.state;
  s.director.blackHoleAt = Infinity;
  s.director.cooldown = Infinity;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const frames = (n, c = idle) => { for (let f = 0; f < n; f++) sim.update(1 / 30, c); };
  const doubleTap = () => { frames(3, { ...idle, button: true }); frames(4); frames(3, { ...idle, button: true }); frames(2); };
  frames(30);
  doubleTap();
  assert.equal(s.menu, null, 'nothing to open before any memory');
  s.memories.unlocked.add('clue-3');
  frames(30);
  doubleTap();
  assert.ok(s.menu, 'a double tap opens it');
  assert.equal(s.menu.items.length, 8, 'the seven clues and exit');
  assert.equal(s.menu.items[s.menu.index].id, 'clue-3', 'starting on one found');
  assert.equal(s.ship.speed, 0, 'the ship waits');
  frames(1, { ...idle, yaw: 0.02 });
  assert.equal(s.menu.index, 3, 'a turn steps down');
  frames(1);
  frames(1, { ...idle, pitch: 0.02 });
  assert.equal(s.menu.index, 2, 'and back up');
  frames(15);
  frames(2, { ...idle, button: true });
  frames(2);
  assert.equal(s.memory?.id, 'clue-3', 'a press opens it again');
  frames(40);
  frames(2, { ...idle, button: true });
  frames(2);
  assert.equal(s.memory, null);
  assert.ok(s.menu, 'and closing it is back to the list');
  frames(20 * 1, { ...idle, yaw: 0.2 }); // all the way down
  assert.ok(s.menu.items[s.menu.index].exit, 'exit is at the end');
  frames(2);
  frames(2, { ...idle, button: true });
  frames(2);
  assert.equal(s.menu, null, 'exit closes it');
});

test('a tap never flies: only a press held longer than a tap thrusts', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const { MENU } = await import('../src/sim/memoryMenu.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 5, memories: [] });
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const hold = { ...idle, button: true };
  sim.update(1 / 60, idle);
  for (let k = 0; k < 2; k++) {
    for (let f = 0; f < 0.2 * 60; f++) sim.update(1 / 60, hold); // a tap (and another: a double tap)
    assert.equal(sim.state.ship.throttle, 0, 'a tap does not thrust');
    for (let f = 0; f < 0.2 * 60; f++) sim.update(1 / 60, idle);
  }
  for (let f = 0; f < (MENU.tap + 0.2) * 60; f++) sim.update(1 / 60, hold);
  assert.ok(sim.state.ship.throttle > 0, 'holding past a tap flies');
});

test('idle reset: two minutes with nobody at the controls goes back to the first screen', async () => {
  const { createSim, IDLE } = await import('../src/sim/sim.js');
  const sim = createSim({ worldSeed: 20261119, startSeed: 5, memories: [], intro: true });
  const s = sim.state;
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  sim.update(1 / 30, { ...idle, button: true }); // wake
  sim.update(1 / 30, idle);
  assert.equal(s.intro, null);
  for (let f = 0; f < (IDLE.reset - 10) * 30; f++) sim.update(1 / 30, idle);
  sim.update(1 / 30, { ...idle, yaw: 0.01 }); // someone touches a knob: the clock starts over
  const run = s.run;
  for (let f = 0; f < (IDLE.reset - 10) * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.intro, null, 'not yet');
  for (let f = 0; f < 11 * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.intro, 'waiting', 'back to the static');
  assert.ok(s.run > run && s.months === 0, 'a fresh life for the next visitor');
  for (let f = 0; f < (IDLE.reset + 5) * 30; f++) sim.update(1 / 30, idle);
  assert.equal(s.run, run + 1, 'and it stays there (no resets while waiting)');
});

test('intro conversation: after the first press he talks, the knob picks a reply, every branch reaches the end, and only then does the life begin', async () => {
  const { createSim } = await import('../src/sim/sim.js');
  const fs = await import('node:fs');
  const script = JSON.parse(fs.readFileSync(new URL('../data/intro.json', import.meta.url), 'utf8'));
  // every choice and next points at a real node, and every path ends
  for (const [id, n] of Object.entries(script.nodes)) {
    for (const t of [n.next, ...(n.choices || []).map((c) => c.next)].filter(Boolean)) assert.ok(script.nodes[t], `${id} -> ${t}`);
    assert.ok(n.end || n.next || n.choices, `${id} goes somewhere`);
  }
  const idle = { pitch: 0, yaw: 0, button: false, dev: [] };
  const run = (picks) => {
    const sim = createSim({ worldSeed: 20261119, startSeed: 5, memories: [], intro: true, hints: true, dialogue: script });
    const s = sim.state;
    sim.update(1 / 30, { ...idle, button: true });
    sim.update(1 / 30, idle);
    assert.equal(s.intro, 'talking');
    const heard = [];
    for (let guard = 0; s.dialogue && guard < 100; guard++) {
      const d = s.dialogue;
      heard.push(d.id);
      for (let f = 0; f < 30; f++) sim.update(1 / 30, idle); // he's speaking: nothing happens
      assert.equal(s.dialogue.id, d.id, 'waits for the line to finish');
      assert.equal(s.elapsed, 0, 'no time passes while he talks');
      d.ready = true; // (the UI: the line's done)
      if (d.node.choices) {
        for (let k = 0; k < picks[d.path.length]; k++) { sim.update(1 / 30, { ...idle, yaw: 0.2 }); sim.update(1 / 30, idle); }
        assert.equal(d.index, picks[d.path.length]);
        for (let f = 0; f < 15; f++) sim.update(1 / 30, idle);
        sim.update(1 / 30, { ...idle, button: true });
        sim.update(1 / 30, idle);
      } else sim.update(1 / 30, idle);
    }
    assert.equal(s.intro, null, 'over: the life begins');
    assert.ok(s.tutorial.seen.has('press'), 'answering him taught the press');
    for (let f = 0; f < 30; f++) sim.update(1 / 30, idle);
    assert.ok(s.elapsed > 0.9, 'and time runs');
    return heard;
  };
  const a = run([0, 0, 0]), b = run([2, 1, 2]);
  assert.notDeepEqual(a, b, 'different choices, different replies');
  for (const shared of ['terms', 'memories', 'life', 'close']) assert.ok(a.includes(shared) && b.includes(shared), `everyone hears ${shared}`);
});
