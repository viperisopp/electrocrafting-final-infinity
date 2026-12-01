// Colliding galaxies (sim/events/collision.js), drawn as a small gravity simulation run live: the two
// galaxies' cores are softened point masses (sim/events/collision.js: a bound orbit with a little
// dynamical friction, so they pass, swing apart, fall back and merge); their stars are test particles
// that feel both cores but not each other (Toomre & Toomre 1972). That's enough for the real thing to
// happen on its own: a close pass flings long curved tidal tails out of each disk and pulls a bridge of
// stars between them.
//
// Units inside the simulation: G = 1, the larger galaxy's mass = 1 and its disk radius = 1 (setup.unit
// ly). The event says how far into the encounter to be (simT); this steps the simulation up to there.
// Drawn in real light years from the ship (floating origin), like the remnants.

import * as THREE from 'three';
import { delta } from '../sim/coords.js';
import { mulberry32, gaussian } from '../sim/rng.js';
import { initialCores, stepCores, SOFT2, CORE_STEP } from '../sim/events/collision.js';

const N_DISK = [7000, 5000]; // stars in each disk (larger, smaller)
const N_BULGE = [1400, 900]; // in each bulge (carried along with its core)
const EPS2 = SOFT2;
const STEP = CORE_STEP; // simulation time per integration step (the cores' own, so they match the sim)
const MAX_STEPS = 400; // per frame, so a jump in time can't stall it

const vertex = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aYoung;
  uniform float uScale;   // px per radian
  uniform float uBurst;   // 0..1: how far the collision has lit up new stars
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float px = aSize * uScale / max(-mv.z, 1e-6);
    gl_PointSize = clamp(px, 1.0, 40.0);
    float a = aAlpha * mix(1.0, uBurst, aYoung);
    vAlpha = a * min(1.0, px * px); // under a pixel: fade rather than shrink
    vColor = aColor;
    gl_Position = projectionMatrix * mv;
  }
`;
const fragment = /* glsl */ `
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 q = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(q, q);
    if (r2 > 1.0) discard;
    float a = exp(-r2 * 3.0) * vAlpha * uOpacity;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

// A random unit vector within `tilt` of `axis` (axis is +z).
function tilted(rng, tilt) {
  const a = rng() * 2 * Math.PI, t = tilt * Math.sqrt(rng());
  return [Math.sin(t) * Math.cos(a), Math.sin(t) * Math.sin(a), Math.cos(t)];
}

function basis(n) {
  const u = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const l = Math.hypot(...e1);
  const a = e1.map((x) => x / l);
  const b = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
  return [a, b];
}

function build(setup) {
  const rng = mulberry32(setup.seed);
  const { q } = setup;
  const Rd = [1, Math.sqrt(q)]; // disk radii scale with sqrt(mass)
  const cores = initialCores(setup); // the same cores the sim times the encounter with
  const { M, core } = cores;
  // Orbit plane is z = 0 and the orbit runs counter-clockwise; disks spinning the same way (prograde)
  // grow the longest tails, so they mostly do, tilted.
  const normals = [tilted(rng, 0.7), rng() < 0.75 ? tilted(rng, 1.0) : tilted(rng, 1.0).map((x) => -x)];

  const nDisk = N_DISK[0] + N_DISK[1], nBulge = N_BULGE[0] + N_BULGE[1];
  const n = nDisk + nBulge;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n), alpha = new Float32Array(n), young = new Float32Array(n);
  const p = new Float64Array(nDisk * 3), v = new Float64Array(nDisk * 3);
  const bulge = []; // [which core, offset x, y, z]
  let k = 0;
  for (let gI = 0; gI < 2; gI++) {
    const [e1, e2] = basis(normals[gI]);
    const c = core[gI];
    for (let i = 0; i < N_DISK[gI]; i++, k++) {
      // exponential-ish disk out to ~1.1 Rd, with a faint two-armed pattern
      // (half spread evenly over the disk's area, so there are plenty of outer stars to make the tails)
      let r = Rd[gI] * (rng() < 0.5 ? Math.min(1.15, 0.08 - 0.33 * Math.log(1 - 0.96 * rng())) : 0.1 + 1.0 * Math.sqrt(rng()));
      let th = rng() * 2 * Math.PI;
      if (rng() < 0.45) th = Math.round(th / Math.PI) * Math.PI + 2.2 * Math.log(r / Rd[gI] + 0.2) + 0.25 * gaussian(rng);
      const z = 0.02 * Rd[gI] * gaussian(rng);
      const ct = Math.cos(th), st = Math.sin(th);
      const vc = Math.sqrt((M[gI] * r * r) / Math.pow(r * r + EPS2, 1.5));
      for (let j = 0; j < 3; j++) {
        p[k * 3 + j] = c.p[j] + r * (ct * e1[j] + st * e2[j]) + z * normals[gI][j];
        v[k * 3 + j] = c.v[j] + vc * (-st * e1[j] + ct * e2[j]);
      }
      const outer = Math.min(1, r / Rd[gI]);
      // inner disk warm white, outer disk blue-white; a few become knots of new stars once it's lit up
      const isYoung = rng() < 0.07 + 0.1 * outer;
      const cc = isYoung ? (rng() < 0.6 ? [0.55, 0.72, 1.0] : [1.0, 0.5, 0.75]) : [1.0 - 0.35 * outer, 0.9 - 0.12 * outer, 0.78 + 0.22 * outer];
      col.set(cc, k * 3);
      size[k] = setup.unit * (isYoung ? 0.05 : 0.04) * (0.7 + 0.6 * rng());
      alpha[k] = isYoung ? 0.9 : 0.2 + 0.5 * outer; // (the inner disk piles up: keep each faint)
      young[k] = isYoung ? 1 : 0;
    }
  }
  for (let gI = 0; gI < 2; gI++) {
    for (let i = 0; i < N_BULGE[gI]; i++, k++) {
      const r = 0.16 * Rd[gI] * Math.pow(rng(), 1.6);
      const u = [gaussian(rng), gaussian(rng), gaussian(rng)];
      const l = Math.hypot(...u) || 1;
      bulge.push([gI, (u[0] / l) * r, (u[1] / l) * r, (u[2] / l) * r]);
      col.set([1.0, 0.86, 0.62], k * 3);
      size[k] = setup.unit * (0.05 + 0.08 * rng());
      alpha[k] = 0.14;
    }
  }

  const g = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', posAttr);
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
  g.setAttribute('aYoung', new THREE.BufferAttribute(young, 1));
  const m = new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms: { uScale: { value: 1000 }, uOpacity: { value: 0 }, uBurst: { value: 0 } },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  pts.renderOrder = 9;

  let t = 0;
  let periT = null; // simulation time of the closest approach (once it's happened)
  let lastSep = Infinity;
  const acc = (x, y, z, out) => {
    let ax = 0, ay = 0, az = 0;
    for (let c = 0; c < 2; c++) {
      const dx = core[c].p[0] - x, dy = core[c].p[1] - y, dz = core[c].p[2] - z;
      const r2 = dx * dx + dy * dy + dz * dz + EPS2;
      const f = M[c] / (r2 * Math.sqrt(r2));
      ax += f * dx;
      ay += f * dy;
      az += f * dz;
    }
    out[0] = ax;
    out[1] = ay;
    out[2] = az;
  };
  const a = [0, 0, 0];
  // One leapfrog (kick-drift-kick) step for everything.
  function step(h) {
    // stars: kick (from where the cores are now), drift, then kick again from where the cores have moved to
    for (let i = 0; i < nDisk; i++) {
      acc(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], a);
      v[i * 3] += 0.5 * h * a[0];
      v[i * 3 + 1] += 0.5 * h * a[1];
      v[i * 3 + 2] += 0.5 * h * a[2];
    }
    const sep = stepCores(cores, h);
    for (let i = 0; i < nDisk * 3; i++) p[i] += h * v[i];
    for (let i = 0; i < nDisk; i++) {
      acc(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], a);
      v[i * 3] += 0.5 * h * a[0];
      v[i * 3 + 1] += 0.5 * h * a[1];
      v[i * 3 + 2] += 0.5 * h * a[2];
    }
    t += h;
    if (periT === null && sep > lastSep) periT = t;
    lastSep = sep;
  }
  function write() {
    const L = setup.unit;
    for (let i = 0; i < nDisk * 3; i++) pos[i] = p[i] * L;
    for (let i = 0; i < bulge.length; i++) {
      const [c, x, y, z] = bulge[i];
      const o = (nDisk + i) * 3;
      pos[o] = (core[c].p[0] + x) * L;
      pos[o + 1] = (core[c].p[1] + y) * L;
      pos[o + 2] = (core[c].p[2] + z) * L;
    }
    posAttr.needsUpdate = true;
  }
  write();
  return {
    pts,
    // Step up to simulation time T (a bounded number of steps a frame).
    advance(T) {
      let s = 0;
      while (t + STEP <= T && s++ < MAX_STEPS) step(STEP);
      if (s) write();
    },
    // 0..1: new stars lighting up after the closest pass
    burst() {
      return periT === null ? 0 : Math.min(1, (t - periT) / 2.5);
    },
  };
}

export function createCollisions(scene) {
  let cur = null; // { id, sim }
  return {
    update(state, camera) {
      const e = state.director?.active;
      const v = e && e.visual ? e.visual(state.ship.pos) : null;
      if (!v || !v.collision) {
        if (cur) {
          scene.remove(cur.sim.pts);
          cur.sim.pts.geometry.dispose();
          cur.sim.pts.material.dispose();
          cur = null;
        }
        return;
      }
      if (!cur || cur.id !== v.id) {
        if (cur) scene.remove(cur.sim.pts);
        cur = { id: v.id, sim: build(v.setup) };
        scene.add(cur.sim.pts);
      }
      const sim = cur.sim;
      sim.advance(v.simT);
      // The view is fixed in space; the camera looks from the ship (floating origin).
      const dv = delta(state.ship.pos, e.pos);
      sim.pts.position.set(dv.x, dv.y, dv.z);
      // Its orbit plane, fixed for the whole encounter: turned roughly toward where you first saw it from
      // (within ~40 deg of face-on), so the tails are seen spread out rather than edge-on.
      if (!sim.oriented) {
        const r = mulberry32(v.setup.seed ^ 0x5bd1e995);
        const L = Math.hypot(dv.x, dv.y, dv.z) || 1;
        const toYou = new THREE.Vector3(-dv.x / L, -dv.y / L, -dv.z / L);
        const [a, b] = basis([toYou.x, toYou.y, toYou.z]);
        const tilt = 0.7 * Math.sqrt(r()), az = r() * 2 * Math.PI;
        const n = toYou.clone().multiplyScalar(Math.cos(tilt))
          .addScaledVector(new THREE.Vector3(...a), Math.sin(tilt) * Math.cos(az))
          .addScaledVector(new THREE.Vector3(...b), Math.sin(tilt) * Math.sin(az));
        sim.pts.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n.normalize());
        sim.pts.rotateZ(r() * 2 * Math.PI);
        sim.oriented = true;
      }
      const u = sim.pts.material.uniforms;
      u.uScale.value = camera.userData.pxPerRad || 1000;
      u.uOpacity.value = v.b;
      u.uBurst.value = 0.25 + 0.75 * sim.burst();
    },
  };
}
