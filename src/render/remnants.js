// Supernova remnants (sim/director.js `remnants`): what a supernova leaves behind, and stays.
// A shell of thin glowing filaments, each in one gas's colour (oxygen teal, hydrogen red, sulphur
// magenta, warm orange), over a faint blue-violet haze inside. Built once per remnant from its seed;
// it swells and brightens over ~40 s as the supernova fades, then holds.

import * as THREE from 'three';
import { delta } from '../sim/coords.js';
import { mulberry32, gaussian } from '../sim/rng.js';

const N = 7000;
const GROW_S = 40;
const PALETTE = [
  [0.3, 0.95, 0.85], // oxygen teal
  [1.0, 0.32, 0.36], // hydrogen red
  [0.92, 0.36, 0.9], // sulphur magenta
  [1.0, 0.62, 0.28], // warm orange
  [0.5, 0.7, 1.0], // blue
];

const vertex = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  uniform float uScale;   // px per radian
  uniform float uGrow;    // 0..1 expansion
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position * uGrow, 1.0);
    float px = aSize * uGrow * uScale / max(-mv.z, 1e-6);
    gl_PointSize = clamp(px, 1.0, 48.0);
    vAlpha = aAlpha * min(1.0, px * px); // under a pixel: fade rather than shrink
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
    float a = exp(-r2 * 2.5) * vAlpha * uOpacity * 1.6;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

function build(R, seed) {
  const rng = mulberry32(seed);
  const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), size = new Float32Array(N), alpha = new Float32Array(N);
  const unit = () => {
    const v = [gaussian(rng), gaussian(rng), gaussian(rng)];
    const l = Math.hypot(...v) || 1;
    return v.map((x) => x / l);
  };
  // Filaments: arcs of great circles on the shell, each with a colour, wandering a little.
  const fil = Array.from({ length: 26 }, () => {
    const n = unit();
    const a = unit();
    const u = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
    const ul = Math.hypot(...u) || 1;
    const U = u.map((x) => x / ul);
    const V = [n[1] * U[2] - n[2] * U[1], n[2] * U[0] - n[0] * U[2], n[0] * U[1] - n[1] * U[0]];
    return { n, U, V, start: rng() * Math.PI * 2, span: 0.6 + rng() * 2.2, wob: rng() * 6, col: PALETTE[Math.floor(rng() * PALETTE.length)], r: 0.82 + 0.2 * rng() };
  });
  for (let i = 0; i < N; i++) {
    let p, c, s, a;
    if (i < N * 0.72) {
      const f = fil[i % fil.length];
      const t = f.start + rng() * f.span;
      const wobble = 0.08 * Math.sin(t * f.wob + f.wob);
      const ct = Math.cos(t), st = Math.sin(t);
      const d = [ct * f.U[0] + st * f.V[0] + wobble * f.n[0], ct * f.U[1] + st * f.V[1] + wobble * f.n[1], ct * f.U[2] + st * f.V[2] + wobble * f.n[2]];
      const r = R * (f.r + 0.03 * gaussian(rng));
      p = d.map((x) => x * r + gaussian(rng) * 0.012 * R);
      // edges of a filament shift toward the next colour, so they're not flat
      const k = rng() * 0.35;
      const c2 = PALETTE[(PALETTE.indexOf(f.col) + 1) % PALETTE.length];
      c = f.col.map((x, j) => x + (c2[j] - x) * k);
      s = R * (0.012 + 0.02 * rng());
      a = 0.5 + 0.5 * rng();
    } else {
      // the haze inside, densest toward the shell
      const r = R * Math.pow(rng(), 0.35) * 0.9;
      p = unit().map((x) => x * r);
      c = rng() < 0.5 ? [0.55, 0.55, 1.0] : [0.75, 0.45, 0.95];
      s = R * (0.04 + 0.05 * rng());
      a = 0.12 + 0.12 * rng();
    }
    pos.set(p, i * 3);
    col.set(c, i * 3);
    size[i] = s;
    alpha[i] = a;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), R * 1.3);
  const m = new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms: { uScale: { value: 1000 }, uGrow: { value: 0 }, uOpacity: { value: 0 } },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  pts.renderOrder = 9;
  return pts;
}

export function createRemnants(scene) {
  const built = new Map(); // seed -> Points
  return {
    update(state, camera) {
      const list = state.director?.remnants || [];
      const live = new Set();
      for (const r of list) {
        live.add(r.seed);
        let pts = built.get(r.seed);
        if (!pts) {
          pts = build(r.R, r.seed);
          built.set(r.seed, pts);
          scene.add(pts);
        }
        const k = Math.min(1, Math.max(0, (state.elapsed - r.start) / GROW_S));
        const ease = 1 - Math.pow(1 - k, 3);
        const dv = delta(state.ship.pos, r.pos);
        pts.position.set(dv.x, dv.y, dv.z);
        pts.material.uniforms.uGrow.value = 0.25 + 0.75 * ease;
        pts.material.uniforms.uOpacity.value = ease;
        pts.material.uniforms.uScale.value = camera.userData.pxPerRad || 1000;
        pts.visible = k > 0;
      }
      for (const [seed, pts] of built) {
        if (live.has(seed)) continue;
        scene.remove(pts);
        pts.geometry.dispose();
        pts.material.dispose();
        built.delete(seed);
      }
    },
  };
}
