// A batch of glowing points anchored at one universe position.
//
// Each point has a physical radius (ly) and a surface brightness. The shader works out its angular
// size: resolved objects keep a constant brightness, unresolved ones fade as 1/d², so stars,
// galaxies and clusters all behave consistently at every scale.
//
// Precision: the camera sits at the origin. Non-cpu layers store float32 offsets from their anchor and
// move the whole Points object by delta(ship, anchor). The star layer (cpu: true) instead recomputes
// every point relative to the ship in float64 each frame, so stars stay rock steady at AU scales.

import * as THREE from 'three';
import { delta, clone } from '../sim/coords.js';

// Same formula as the vertex shader's FOCUS block. Two candidate brightnesses, and the dimmer wins:
// the level dimming for where you are now, and the distance dimming, which slides from that toward
// the target's dimming as w goes 0 (far from the target) -> 1 (on arrival). flag 1 = in focus.
export const focusBrightness = (dim, flag, dimT, tflag, w) => {
  const now = dim + (1 - dim) * flag;
  return Math.min(now, now + (dimT + (1 - dimT) * tflag - now) * w);
};

const vertexShader = /* glsl */ `
  attribute vec3 acolor;
  attribute float psize;
  attribute float sb;
  #ifdef FOCUS
  // Focus dimming (see starfield.js updateFocus). afocus: 1 = part of what you're in, 0 = background
  // (dimmed to uDim). atfocus: the same for what you'll be in once you reach the locked target (dimmed
  // to uDimT, slid toward by uW as you close in). The dimmer of the two wins. afrom: the brightness
  // shown when the focus last changed, faded from by uMix (0 -> 1, eased) so nothing ever jumps.
  attribute float afocus;
  attribute float atfocus;
  attribute float afrom;
  uniform float uDim, uDimT, uW, uMix;
  #endif
  uniform float uPxPerRad, uGain, uMinPx, uMaxPx, uNearA, uNearB, uFarA, uFarB, uOpacity, uStretch;
  varying vec3 vColor;
  varying float vAlpha;
  #ifdef STAR
  varying float vCore;
  #endif
  #ifdef GALAXY
  attribute vec3 anormal;
  attribute vec3 aaxis;
  attribute vec4 ashape;
  attribute vec4 ashape2;
  attribute vec4 ashape3;
  attribute vec3 atint;
  varying vec3 vN;
  varying vec3 vU;
  varying vec4 vShape;
  varying vec4 vShape2;
  varying vec4 vShape3;
  varying vec3 vTint;
  varying float vPx;
  varying float vSeed;
  #endif
  void main() {
    #ifdef GALAXY
    vN = normalize(mat3(modelViewMatrix) * anormal);
    vU = normalize(mat3(modelViewMatrix) * aaxis);
    vShape = ashape;
    vShape2 = ashape2;
    vShape3 = ashape3;
    vTint = atint;
    vSeed = fract(dot(aaxis, vec3(12.9898, 78.233, 37.719)) * 43.758) * 100.0;
    #endif
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float d = max(length(mv.xyz), 1e-20);
    float px = 2.0 * psize / d * uPxPerRad;
    // Received flux: surface brightness times covered area, falling as 1/d^2 once unresolved.
    // uStretch < 1 compresses the huge range of star brightnesses (like an astrophoto's stretch).
    float flux = sb * min(1.0, (px * px) / (uMinPx * uMinPx));
    float I = uGain * (uStretch == 1.0 ? flux : pow(flux, uStretch));
    float size = clamp(px, uMinPx, uMaxPx);
    if (px < uMinPx && I > 1.0) size = min(size * (1.0 + 0.45 * log(I)), uMaxPx);
    #ifdef STAR
    // Stars: a core the size of the star (or a minimum dot) plus a glare halo that grows with
    // brightness, so the star you've just flown up to blazes instead of being one more dot.
    float base = max(px, uMinPx);
    float lg = log(max(I, 1.0));
    size = min(base * (1.0 + 0.45 * lg + 0.02 * lg * lg), uMaxPx); // only the very brightest bloom big
    vCore = clamp(base / size, 0.02, 1.0);
    #endif
    float a = 1.0 - exp(-I);
    if (uNearB > 0.0) a *= smoothstep(uNearA * psize, uNearB * psize, d);
    if (uFarB > 0.0) a *= 1.0 - smoothstep(uFarA, uFarB, d);
    a *= uOpacity;
    #ifdef FOCUS
    float now = mix(uDim, 1.0, afocus);
    float goal = min(now, mix(now, mix(uDimT, 1.0, atfocus), uW));
    a *= mix(afrom, goal, uMix);
    #endif
    vColor = acolor;
    vAlpha = a;
    #ifdef GALAXY
    vPx = px;
    #endif
    gl_Position = projectionMatrix * mv;
    gl_PointSize = a < 0.003 ? 0.0 : size;
  }
`;

const fragmentShader = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  #ifdef STAR
  varying float vCore;
  #endif
  #ifdef GALAXY
  varying vec3 vN;
  varying vec3 vU;
  varying vec4 vShape;  // type, arms, twist, flattening (E/dwarf/irr) or stage (disks)
  varying vec4 vShape2; // bulge, bar, ring, dust (fractions of R)
  // Per-galaxy traits: x = disk scale length (disks) / core radius (E, dE) / elongation (Irr, Pec);
  // y = arm flocculence 0..1 (disks) / elongation angle (Irr, Pec); z = star formation; w = lopsidedness.
  varying vec4 vShape3;
  varying vec3 vTint;
  varying float vPx;
  varying float vSeed;

  float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float s = 0.0, w = 0.5;
    for (int k = 0; k < 4; k++) { s += w * vnoise(p); p = p * 2.03 + 17.1; w *= 0.5; }
    return s;
  }
  // Sharp sparse points (HII knots, globular clusters): cell noise thresholded.
  float sparks(vec2 p, float density) {
    vec2 i = floor(p), f = fract(p);
    float h = h21(i + vSeed);
    vec2 c = vec2(h21(i + 3.1 + vSeed), h21(i + 7.7 + vSeed));
    float d = length(f - c);
    return step(1.0 - density, h) * exp(-d * d * 90.0);
  }
  #endif
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    #ifdef GALAXY
    // The sprite spans 1.25 galaxy radii; look at it orthographically along -z.
    vec2 s = vec2(p.x, -p.y) * 1.25;
    // How much structure this many pixels can carry: 0 = blurry blob, 1 = telescope-image detail.
    float detail = smoothstep(18.0, 140.0, vPx);
    vec3 n = vN;
    float nz = abs(n.z) < 0.1 ? (n.z < 0.0 ? -0.1 : 0.1) : n.z;
    vec3 q = vec3(s, -(s.x * n.x + s.y * n.y) / nz); // point on the disk plane under this pixel
    float path = min(1.0 / abs(nz), 5.0);           // edge-on disks look brighter and thinner
    vec3 v = cross(n, vU);
    float a = dot(q, vU), b = dot(q, v);
    float r = length(vec2(a, b));
    float type = vShape.x;
    float bright;
    vec3 col = vColor;
    const vec3 CORE = vec3(1.0, 0.86, 0.62), OLD = vec3(1.0, 0.84, 0.68), YOUNG = vec3(0.45, 0.64, 1.0), HII = vec3(1.0, 0.22, 0.55);
    bool disk = type < 0.5 || (type > 2.5 && type < 5.5);
    if (disk) {
      float stage = vShape.w;
      float bul = vShape2.x, bar = vShape2.y, ring = vShape2.z, dust = vShape2.w;
      float armed = (type < 0.5 || (type > 2.5 && type < 3.5)) ? 1.0 : 0.0;
      // Arms: log spirals, starting at the bar ends for barred galaxies.
      float r0 = bar > 0.0 ? bar : 0.05;
      float wind = bar > 0.0 ? vShape.z * log(max(r, r0) / r0) : vShape.z * log(1.0 + r / r0);
      // Flocculent and multi-arm galaxies: break up and wiggle the arm pattern (seeded per galaxy).
      float wob = vShape3.y * (fbm(vec2(a, b) * 3.0 + vSeed * 3.1) - 0.5) * 5.0;
      float ph = vShape.y * (atan(b, a) - wind) + wob;
      float arm = pow(0.5 + 0.5 * cos(ph), mix(4.0, 2.0, stage)) * armed;
      // Lopsided galaxies: one side's arms are stronger.
      arm *= max(0.2, 1.0 + 6.0 * vShape3.w * cos(atan(b, a) - vSeed));
      if (bar > 0.0) arm *= smoothstep(0.8 * r0, 1.2 * r0, r);
      // Flocculent breakup of the arms, stronger in late types.
      float fl = fbm(vec2(a, b) * 9.0 + vSeed * 13.0);
      arm *= mix(1.0, 0.4 + 1.2 * fl, detail * (0.4 + 0.6 * stage));
      float hd = vShape3.x;
      float old = exp(-r / hd);
      float young = old * 1.8 * arm * (0.5 + 0.9 * vShape3.z);
      if (type > 4.5) young = 0.0;
      float ringL = ring > 0.0 ? exp(-pow((r - ring) / (type > 4.5 ? 0.05 : 0.025), 2.0)) * (type > 4.5 ? 0.9 : 0.35) : 0.0;
      ringL *= mix(1.0, 0.5 + fl, detail);
      if (type > 4.5) old *= 0.25; // ring galaxies: mostly empty between core and ring
      float edge = smoothstep(1.3, 0.9, r);
      // Dust lanes along the inner edge of each arm, and a smooth dust ring for dusty S0s.
      float laneOff = 0.9;
      float lane = armed * pow(0.5 + 0.5 * cos(ph - laneOff), 18.0) * smoothstep(0.05, 0.2, r);
      if (type > 3.5 && type < 4.5) lane = exp(-pow((r - 0.35) / 0.04, 2.0));
      lane *= dust * detail * (0.5 + 0.8 * fbm(vec2(a, b) * 22.0 + vSeed));
      float absorb = clamp(1.0 - 0.85 * lane, 0.0, 1.0);
      // HII regions strung along arms and rings.
      float knots = sparks(vec2(a, b) * 60.0, 0.12 + 0.5 * vShape3.z) * (arm + ringL * 2.0) * detail;
      float diskL = ((0.25 * old + young) * edge + ringL) * path * 0.45 * absorb;
      float bulge = 2.2 * exp(-dot(s, s) / (2.0 * bul * bul * 0.36));
      float barL = bar > 0.0 ? 1.1 * exp(-0.5 * (pow(a / bar, 4.0) + pow(b / (0.22 * bar), 2.0))) * path * 0.45 : 0.0;
      bright = diskL + bulge + barL + knots * 1.2;
      vec3 dcol = mix(OLD, YOUNG, clamp((young + ringL) / (0.25 * old + young + ringL + 1e-4), 0.0, 1.0));
      col = (dcol * diskL + CORE * (bulge + barL) + mix(YOUNG, HII, 0.6) * knots * 1.2) / max(bright, 1e-4);
    } else if (type > 5.5) {
      // Irregular: lopsided blotchy body of blue clumps and pink knots.
      vec2 nd = length(n.xy) > 1e-3 ? normalize(n.xy) : vec2(0.0, 1.0);
      vec2 e = vec2(dot(s, vec2(-nd.y, nd.x)), dot(s, nd) / mix(1.0, vShape.w, length(n.xy)));
      // Each irregular is stretched along its own axis.
      float ca = cos(vShape3.y), sa = sin(vShape3.y), el = sqrt(max(vShape3.x, 1.0));
      e = vec2(ca * e.x + sa * e.y, -sa * e.x + ca * e.y);
      e = vec2(e.x / el, e.y * el);
      float body = exp(-dot(e - vec2(0.1, 0.0), e - vec2(0.1, 0.0)) / 0.12);
      float blot = fbm(e * 4.0 + vSeed * 7.0);
      float clumps = pow(blot, mix(1.5, 3.5, detail)) * 3.0 * exp(-dot(e, e) / 0.35);
      float knots = sparks(e * 30.0, 0.15 + 0.3 * vShape3.z) * clumps * detail;
      bright = 0.6 * body + clumps + knots * 2.0;
      col = (OLD * 0.6 * body + YOUNG * clumps + HII * knots * 2.0) / max(bright, 1e-4);
      bright *= smoothstep(1.1, 0.6, length(e));
    } else {
      // Ellipticals and dwarfs: smooth flattened ellipsoid seen in projection, redder in the middle.
      vec2 nd = length(n.xy) > 1e-3 ? normalize(n.xy) : vec2(0.0, 1.0);
      float along = dot(s, nd), across = dot(s, vec2(-nd.y, nd.x));
      float squash = mix(1.0, vShape.w, length(n.xy));
      float re = length(vec2(across, along / squash));
      float scale = vShape3.x;
      bright = 1.6 * pow(1.0 + (re * re) / (scale * scale), -1.5) * smoothstep(1.0, 0.6, re);
      col = mix(vColor, vec3(1.0, 0.8, 0.58), exp(-re / 0.1) * 0.6);
      // Globular clusters swarm around big ellipticals.
      if (type < 1.5) {
        float gc = sparks(s * 45.0, 0.12) * exp(-length(s) / 0.45) * detail;
        bright += gc * 1.5;
      }
    }
    col *= vTint;
    float f = 1.0 - exp(-bright * 1.3);
    // Tiny sprites cannot show structure; fall back to a soft dot.
    float small = smoothstep(4.0, 10.0, 1.0 / max(fwidth(p.x), 1e-4));
    f = mix(exp(-r2 * 4.0), f, small);
    gl_FragColor = vec4(col * vAlpha * f, 1.0);
    #elif defined(STAR)
    float r = sqrt(r2);
    float core = 1.0 - smoothstep(vCore * 0.6, vCore, r);
    // Optical glare falls off as a power law, not a Gaussian: a wide, soft bloom around bright stars.
    float halo = (1.0 - vCore) * pow(1.0 + r / (vCore * 0.5 + 0.015), -1.3) * (1.0 - r2);
    float f = max(core, exp(-r2 * 4.0) * vCore) + halo * 1.5;
    // Overexposed cores read white, as in photos; the colour survives in the halo.
    vec3 c = mix(vColor, vec3(1.0), core * (1.0 - vCore) * 0.8);
    gl_FragColor = vec4(c * vAlpha * f, 1.0);
    #else
    float f = exp(-r2 * 4.0);
    gl_FragColor = vec4(vColor * vAlpha * f, 1.0);
    #endif
  }
`;

export class PointLayer {
  constructor(scene, opts) {
    const cap = opts.capacity;
    this.capacity = cap;
    this.cpu = !!opts.cpu;
    this.count = 0;
    this.anchor = null;
    this.positions = new Float32Array(cap * 3);
    this.colors = new Float32Array(cap * 3);
    this.sizes = new Float32Array(cap);
    this.sbs = new Float32Array(cap);
    this.local = this.cpu ? new Float64Array(cap * 3) : null;
    this.galaxy = !!opts.galaxy;

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage);
    this.sizeAttr = new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage);
    this.sbAttr = new THREE.BufferAttribute(this.sbs, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('acolor', this.colAttr);
    geo.setAttribute('psize', this.sizeAttr);
    geo.setAttribute('sb', this.sbAttr);
    if (opts.focus) {
      this.focus = new Float32Array(cap).fill(1);
      this.tfocus = new Float32Array(cap).fill(1);
      this.ffrom = new Float32Array(cap).fill(1);
      this.focusAttrs = [this.focus, this.tfocus, this.ffrom].map((a) => new THREE.BufferAttribute(a, 1).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('afocus', this.focusAttrs[0]);
      geo.setAttribute('atfocus', this.focusAttrs[1]);
      geo.setAttribute('afrom', this.focusAttrs[2]);
    }
    if (this.galaxy) {
      this.normals = new Float32Array(cap * 3);
      this.axes = new Float32Array(cap * 3);
      this.shapes = new Float32Array(cap * 4);
      this.shapes2 = new Float32Array(cap * 4);
      this.shapes3 = new Float32Array(cap * 4);
      this.tints = new Float32Array(cap * 3);
      this.extraAttrs = [
        new THREE.BufferAttribute(this.normals, 3),
        new THREE.BufferAttribute(this.axes, 3),
        new THREE.BufferAttribute(this.shapes, 4),
        new THREE.BufferAttribute(this.shapes2, 4),
        new THREE.BufferAttribute(this.shapes3, 4),
        new THREE.BufferAttribute(this.tints, 3),
      ];
      geo.setAttribute('anormal', this.extraAttrs[0]);
      geo.setAttribute('aaxis', this.extraAttrs[1]);
      geo.setAttribute('ashape', this.extraAttrs[2]);
      geo.setAttribute('ashape2', this.extraAttrs[3]);
      geo.setAttribute('ashape3', this.extraAttrs[4]);
      geo.setAttribute('atint', this.extraAttrs[5]);
    }
    geo.setDrawRange(0, 0);
    this.geometry = geo;

    const u = (v) => ({ value: v });
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uPxPerRad: u(1000),
        uGain: u(opts.gain ?? 1),
        uMinPx: u(opts.minPx ?? 1.5),
        uMaxPx: u(opts.maxPx ?? 256),
        uNearA: u(opts.nearA ?? 0),
        uNearB: u(opts.nearB ?? 0),
        uFarA: u(opts.farA ?? 0),
        uFarB: u(opts.farB ?? 0),
        uOpacity: u(opts.opacity ?? 1),
        uStretch: u(opts.stretch ?? 1),
        uDim: u(1),
        uDimT: u(1),
        uW: u(0),
        uMix: u(1),
      },
      vertexShader,
      fragmentShader,
      defines: { ...(this.galaxy ? { GALAXY: '' } : opts.star ? { STAR: '' } : {}), ...(opts.focus ? { FOCUS: '' } : {}) },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    // Absorbing layers (dust) darken what is already drawn: dst *= (1 - src).
    if (opts.absorb) {
      this.material.blending = THREE.CustomBlending;
      this.material.blendEquation = THREE.AddEquation;
      this.material.blendSrc = THREE.ZeroFactor;
      this.material.blendDst = THREE.OneMinusSrcColorFactor;
      // Leave destination alpha alone: zeroing it makes the browser composite those pixels as black.
      this.material.blendSrcAlpha = THREE.ZeroFactor;
      this.material.blendDstAlpha = THREE.OneFactor;
    }
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = opts.renderOrder ?? 0;
    scene.add(this.points);
  }

  get opacity() {
    return this.material.uniforms.uOpacity.value;
  }
  // How noticeable a point of this layer (size psize, surface brightness sb) is from distance d: its
  // brightness (the shader's alpha, worked out exactly as the vertex shader does, including focus
  // dimming when i, its index, is given) times how much of a dot it makes, relative to a 2 CSS px dot.
  // A full-brightness 2 px dot (or anything bigger) is 1; a faint speck is near 0.
  apparent(d, psize, sb, i = -1) {
    const u = this.material.uniforms;
    if (!this.points.visible && this.count > 0) return 0;
    const px = ((2 * psize) / d) * u.uPxPerRad.value;
    const minPx = u.uMinPx.value;
    const flux = sb * Math.min(1, (px * px) / (minPx * minPx));
    const I = u.uGain.value * (u.uStretch.value === 1 ? flux : Math.pow(flux, u.uStretch.value));
    let size = Math.min(Math.max(px, minPx), u.uMaxPx.value);
    if (this.material.defines.STAR !== undefined) {
      const lg = Math.log(Math.max(I, 1));
      size = Math.min(Math.max(px, minPx) * (1 + 0.45 * lg + 0.02 * lg * lg), u.uMaxPx.value);
    } else if (px < minPx && I > 1) size = Math.min(size * (1 + 0.45 * Math.log(I)), u.uMaxPx.value);
    let a = 1 - Math.exp(-I);
    const ss = (e0, e1, x) => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    if (u.uNearB.value > 0) a *= ss(u.uNearA.value * psize, u.uNearB.value * psize, d);
    if (u.uFarB.value > 0) a *= 1 - ss(u.uFarA.value, u.uFarB.value, d);
    a *= u.uOpacity.value;
    if (this.focus && i >= 0) a *= this.focusShown(i);
    const ref = 2 * Math.min(window.devicePixelRatio || 1, 2); // 2 CSS px, in the device px the shader uses
    return a * Math.min(1, (size / ref) ** 2);
  }
  set opacity(v) {
    this.material.uniforms.uOpacity.value = v;
  }
  setUniform(name, v) {
    this.material.uniforms[name].value = v;
  }

  begin(anchor) {
    this.anchor = clone(anchor);
    this.count = 0;
  }

  // x, y, z: light years from the anchor
  push(x, y, z, r, g, b, size, sb) {
    if (this.count >= this.capacity) return false;
    const i = this.count++;
    const buf = this.cpu ? this.local : this.positions;
    buf[i * 3] = x;
    buf[i * 3 + 1] = y;
    buf[i * 3 + 2] = z;
    this.colors[i * 3] = r;
    this.colors[i * 3 + 1] = g;
    this.colors[i * 3 + 2] = b;
    this.sizes[i] = size;
    this.sbs[i] = sb;
    if (this.focus) this.focus[i] = this.tfocus[i] = this.ffrom[i] = 1;
    return true;
  }

  // Galaxy sprites only: disk normal, in-plane reference axis, shape (type, arms, twist, flat-or-stage),
  // shape2 (bulge, bar, ring, dust), shape3 (per-galaxy traits, see the fragment shader) and tint.
  pushShape(n, u, type, arms, twist, flatOrStage, bulge = 0, bar = 0, ring = 0, dust = 0, shape3 = [0.2, 0, 0.5, 0], tint = [1, 1, 1]) {
    const i = this.count - 1;
    this.normals.set(n, i * 3);
    this.axes.set(u, i * 3);
    this.shapes.set([type, arms, twist, flatOrStage], i * 4);
    this.shapes2.set([bulge, bar, ring, dust], i * 4);
    this.shapes3.set(shape3, i * 4);
    this.tints.set(tint, i * 3);
  }

  // Focus brightness of point i as the shader works it out: goal (mix = 1) or currently shown.
  focusGoal(i) {
    const u = this.material.uniforms;
    return focusBrightness(u.uDim.value, this.focus[i], u.uDimT.value, this.tfocus[i], u.uW.value);
  }
  focusShown(i) {
    return this.ffrom[i] + (this.focusGoal(i) - this.ffrom[i]) * this.material.uniforms.uMix.value;
  }
  // Freeze what's on screen as the starting point of a new fade (call before changing flags or dims).
  focusSnapshot() {
    for (let i = 0; i < this.count; i++) this.ffrom[i] = this.focusShown(i);
  }
  // Freshly built points: start them at their goal, with no fade.
  focusSettle() {
    for (let i = 0; i < this.count; i++) this.ffrom[i] = this.focusGoal(i);
  }
  // Point i in focus (1) or background (0), now and once at the target; call focusDone() after a batch.
  setFocus(i, now, atTarget = 1) {
    this.focus[i] = now;
    this.tfocus[i] = atTarget;
  }
  focusDone() {
    for (const a of this.focusAttrs) a.needsUpdate = true;
  }

  end() {
    if (this.focus) this.focusDone();
    this.geometry.setDrawRange(0, this.count);
    this.colAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.sbAttr.needsUpdate = true;
    this.posAttr.needsUpdate = true;
    if (this.galaxy) for (const a of this.extraAttrs) a.needsUpdate = true;
  }

  clear() {
    this.count = 0;
    this.geometry.setDrawRange(0, 0);
  }

  update(shipPos, pxPerRad) {
    this.material.uniforms.uPxPerRad.value = pxPerRad;
    this.points.visible = this.count > 0 && this.opacity > 0.001 && !!this.anchor;
    if (!this.points.visible) return;
    const d = delta(shipPos, this.anchor);
    if (this.cpu) {
      const L = this.local;
      const P = this.positions;
      for (let i = 0, n = this.count * 3; i < n; i += 3) {
        P[i] = L[i] + d.x;
        P[i + 1] = L[i + 1] + d.y;
        P[i + 2] = L[i + 2] + d.z;
      }
      this.posAttr.needsUpdate = true;
      this.points.position.set(0, 0, 0);
    } else {
      this.points.position.set(d.x, d.y, d.z);
    }
  }
}
