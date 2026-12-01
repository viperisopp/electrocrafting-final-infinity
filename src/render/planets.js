// The planetary system you're in: the star as a glowing sphere with a corona, planets and moons as lit
// spheres with procedural surfaces, rings, faint orbit lines, and bright dots so planets can be found from
// across the system.
//
// Positions come from the sim in precise star-centred coordinates (state.local and body offsets), so a
// planet a few thousand km away sits steady. There is no depth buffer worth having across these scales,
// so bodies are drawn far-to-near (renderOrder) over the background, and each ring tests the view ray
// against its planet to hide the part behind it.

import * as THREE from 'three';
import { PointLayer } from './pointLayer.js';
import { orbitPath, spinAngle, secondsToDays } from '../sim/system.js';

export const NOISE = /* glsl */ `
  float h31(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
  float vnoise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); // quintic: no creases along the lattice
    return mix(mix(mix(h31(i), h31(i + vec3(1, 0, 0)), f.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), f.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float s = 0.0, w = 0.5;
    for (int k = 0; k < 6; k++) { s += w * vnoise(p); p = p * 2.03 + 11.7; w *= 0.5; }
    return s / 0.984;
  }
`;

const bodyVertex = /* glsl */ `
  varying vec3 vObj; // unit-sphere position: turns with the planet, drives the surface pattern
  varying vec3 vWN;  // world normal (world = camera-centred, unrotated)
  varying vec3 vWP;  // world position relative to the camera
  void main() {
    vObj = normalize(position);
    vWN = normalize(mat3(modelMatrix) * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWP = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const planetFragment = /* glsl */ `
  uniform vec3 uLight;    // direction to the star (world)
  uniform vec3 uStarCol;
  uniform int uType;      // see system.js PLANET_TYPES codes
  uniform vec3 uC1, uC2, uC3;
  uniform vec3 uAtmo;
  uniform float uAtmoK, uSeed, uBands, uTime;
  varying vec3 vObj;
  varying vec3 vWN;
  varying vec3 vWP;
  ${NOISE}
  void main() {
    vec3 n = normalize(vWN);
    vec3 V = normalize(-vWP);
    vec3 p = vObj;
    vec3 sp = p + uSeed;
    float lat = p.y;
    float ndl = dot(n, uLight);
    vec3 col;
    float spec = 0.0;
    vec3 emit = vec3(0.0);
    if (uType == 6 || uType == 7) {
      // Gas and ice giants: latitude bands, warped by turbulence, with a storm or two.
      float warp = fbm(p * vec3(3.0, 9.0, 3.0) + uSeed) - 0.5;
      float b = lat + warp * (uType == 6 ? 0.08 : 0.03);
      float band = 0.5 + 0.5 * sin(b * uBands + uSeed);
      float fine = fbm(vec3(b * 30.0, p.x * 2.0, p.z * 2.0) + uSeed);
      col = mix(uC1, uC2, band * (uType == 6 ? 1.0 : 0.55));
      col = mix(col, uC3, smoothstep(0.55, 0.85, fine) * (uType == 6 ? 0.6 : 0.25));
      vec3 storm = normalize(vec3(cos(uSeed), -0.35, sin(uSeed)));
      float s = smoothstep(0.08, 0.0, length(vec2((p.y - storm.y) * 1.8, dot(p.xz, vec2(-storm.z, storm.x)))) * (dot(p.xz, storm.xz) > 0.0 ? 1.0 : 9.0));
      col = mix(col, uC3 * 1.1, s * (uType == 6 ? 0.8 : 0.4));
    } else if (uType == 3 || uType == 4) {
      // Earth-like / ocean worlds: continents, shallows, ice caps, clouds, ocean glint.
      float h = fbm(sp * 2.2);
      float sea = uType == 3 ? 0.59 : 0.68; // ~68% and ~90% ocean (measured fbm quantiles)
      float land = smoothstep(sea, sea + 0.012, h);
      vec3 ocean = mix(uC1 * 1.1 + vec3(0.0, 0.03, 0.06), uC1 * 1.8 + vec3(0.02, 0.14, 0.14), smoothstep(sea - 0.06, sea, h));
      float dry = smoothstep(0.55, 0.8, fbm(sp * 4.0 + 7.0) - abs(lat) * 0.2);
      vec3 ground = mix(uC2, uC3, dry);
      col = mix(ocean, ground, land);
      float ice = smoothstep(0.78, 0.86, abs(lat) + (fbm(sp * 5.0) - 0.5) * 0.2);
      col = mix(col, vec3(0.92, 0.95, 1.0), ice);
      spec = (1.0 - land) * (1.0 - ice) * 0.8;
      float cl = smoothstep(0.5, 0.78, fbm(sp * 3.0 + vec3(uTime * 0.004, 0.0, 0.0) + 31.0));
      col = mix(col, vec3(0.97), cl * 0.9);
      spec *= 1.0 - cl;
    } else if (uType == 2) {
      // Desert: rust and ochre, dark highlands, small polar caps.
      float h = fbm(sp * 3.0);
      col = mix(uC1, uC2, smoothstep(0.35, 0.65, h));
      col = mix(col, uC3, smoothstep(0.6, 0.75, fbm(sp * 6.0 + 3.0)) * 0.7);
      col = mix(col, vec3(0.95), smoothstep(0.9, 0.95, abs(lat) + (h - 0.5) * 0.1));
    } else if (uType == 5) {
      // Icy: bright, with dark cracks.
      float h = fbm(sp * 3.0);
      col = mix(uC1, uC2, h);
      float crack = 1.0 - smoothstep(0.0, 0.025, abs(fbm(sp * 5.0) - 0.5));
      col = mix(col, uC3, crack * 0.7);
    } else if (uType == 0) {
      // Lava: dark crust split by glowing cracks (they glow on the night side too).
      float h = fbm(sp * 4.0);
      col = mix(uC1, uC2, h);
      float crack = 1.0 - smoothstep(0.0, 0.035, abs(fbm(sp * 3.0 + 5.0) - 0.5));
      emit = uC3 * crack * 1.6;
    } else {
      // Barren rock: mottled, with crater-like rings.
      float h = fbm(sp * 4.0);
      float ridge = 1.0 - abs(fbm(sp * 9.0) * 2.0 - 1.0);
      col = mix(uC1, uC2, h) * (0.75 + 0.35 * ridge);
      col = mix(col, uC3, smoothstep(0.62, 0.7, fbm(sp * 2.0 + 9.0)) * 0.6);
    }
    // Light: soft terminator, faint ambient so the night side isn't pure black.
    float diff = max(ndl, 0.0) * smoothstep(-0.05, 0.15, ndl);
    vec3 H = normalize(uLight + V);
    float glint = pow(max(dot(n, H), 0.0), 220.0) * spec * diff * 1.2;
    float edge = 1.0 - max(dot(n, V), 0.0);
    float rim = pow(edge, 3.0) * uAtmoK;
    vec3 atmo = uAtmo * rim * smoothstep(-0.25, 0.4, ndl) * 1.4;
    // Backlit: with the star behind the planet, its atmosphere lights up as a thin bright ring.
    float behind = pow(max(dot(-V, uLight), 0.0), 6.0);
    vec3 halo = uAtmo * pow(edge, 7.0) * behind * (0.3 + 2.5 * uAtmoK);
    // Night side: a little starlight and glow from the rest of the sky, so the shape still reads.
    vec3 night = col * 0.035 + vec3(0.006, 0.008, 0.012);
    vec3 c = col * uStarCol * diff + night + glint * uStarCol + (atmo + halo) * uStarCol + emit * (1.0 - 0.7 * diff);
    gl_FragColor = vec4(c, 1.0);
  }
`;

const starFragment = /* glsl */ `
  uniform vec3 uStarCol;
  uniform float uTime;
  varying vec3 vObj;
  varying vec3 vWN;
  varying vec3 vWP;
  ${NOISE}
  void main() {
    vec3 n = normalize(vWN);
    float mu = max(dot(n, normalize(-vWP)), 0.0);
    float limb = 0.35 + 0.65 * pow(mu, 0.55); // limb darkening
    float gran = fbm(vObj * 70.0 + vec3(uTime * 0.02)); // granulation
    // Near-white centre, the star's colour coming through toward the darker limb.
    vec3 base = mix(uStarCol, vec3(1.0), 0.5);
    gl_FragColor = vec4(base * limb * (1.4 + 0.25 * (gran - 0.5)), 1.0);
  }
`;

const coronaVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const coronaFragment = /* glsl */ `
  uniform vec3 uStarCol;
  uniform float uCore; // star radius as a fraction of the billboard's half-size
  varying vec2 vUv;
  void main() {
    float r = length(vUv * 2.0 - 1.0);
    if (r > 1.0 || r < uCore) discard; // only around the disc, never on top of it
    float x = max(r - uCore, 0.0) / (1.0 - uCore);
    float glow = exp(-x * 9.0) * 0.55 + exp(-x * 2.2) * 0.25;
    gl_FragColor = vec4(mix(uStarCol, vec3(1.0), 0.3) * glow * (1.0 - r * r), 1.0);
  }
`;

const ringVertex = /* glsl */ `
  varying vec2 vLocal; // position in the ring plane, in planet radii
  varying vec3 vWP;
  void main() {
    vLocal = position.xy;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWP = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const ringFragment = /* glsl */ `
  uniform vec3 uPlanetC; // planet centre (world, camera-relative)
  uniform float uPlanetR;
  uniform vec3 uLight, uStarCol, uCol;
  uniform float uInner, uOuter, uSeed;
  varying vec2 vLocal;
  varying vec3 vWP;
  ${NOISE}
  // Distance along a ray (o, unit d) to a sphere, or -1.
  float hitSphere(vec3 o, vec3 d, vec3 c, float r) {
    vec3 oc = o - c;
    float b = dot(oc, d), q = dot(oc, oc) - r * r, h = b * b - q;
    if (h < 0.0) return -1.0;
    float t = -b - sqrt(h);
    return t;
  }
  void main() {
    float r = length(vLocal);
    float t = (r - uInner) / (uOuter - uInner);
    if (t < 0.0 || t > 1.0) discard;
    // Hidden where the planet is in front of the ring.
    float dist = length(vWP);
    float th = hitSphere(vec3(0.0), vWP / dist, uPlanetC, uPlanetR);
    if (th > 0.0 && th < dist) discard;
    // Bands and gaps.
    float dens = vnoise(vec3(t * 55.0 + uSeed, uSeed, 0.0)) * 0.6 + vnoise(vec3(t * 180.0, uSeed, 3.0)) * 0.4;
    dens *= smoothstep(0.0, 0.06, t) * smoothstep(1.0, 0.9, t);
    dens *= 1.0 - 0.85 * smoothstep(0.02, 0.0, abs(t - 0.62)); // a Cassini-like gap
    // The planet's shadow falls across the ring.
    float sh = hitSphere(vWP, uLight, uPlanetC, uPlanetR) > 0.0 ? 0.12 : 1.0;
    vec3 c = uCol * uStarCol * (0.15 + 0.85 * sh);
    gl_FragColor = vec4(c, dens * 0.85);
  }
`;

export function createPlanets(scene) {
  const group = new THREE.Group();
  scene.add(group);
  const sphere = new THREE.SphereGeometry(1, 128, 64);
  const ringGeo = new THREE.RingGeometry(1, 3, 256, 1);
  const quad = new THREE.PlaneGeometry(1, 1);
  // Bright dots so planets read as "wandering stars" from across the system.
  const dots = new PointLayer(scene, { capacity: 64, cpu: true, star: true, renderOrder: 3, gain: 3e6, stretch: 0.5, minPx: 2.6, maxPx: 24 });
  let sysId = null;
  let parts = null;
  const v = new THREE.Vector3();
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
  const Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0);

  function clear() {
    if (!parts) return;
    for (const o of [...group.children]) {
      group.remove(o);
      if (o.material) o.material.dispose();
      if (o.geometry && o.geometry !== sphere && o.geometry !== ringGeo && o.geometry !== quad) o.geometry.dispose();
    }
    parts = null;
  }

  function build(sys) {
    clear();
    const starCol = new THREE.Color(...normCol(sys.star.col));
    // Light falling on planets: the star's tint, softened (eyes adapt to a star's colour).
    const lightCol = new THREE.Color(...normCol(sys.star.col).map((x) => 0.45 + 0.55 * x));
    const common = { transparent: true, depthTest: false, depthWrite: false };
    const star = new THREE.Mesh(sphere, new THREE.ShaderMaterial({ ...common, uniforms: { uStarCol: { value: starCol }, uTime: { value: 0 } }, vertexShader: bodyVertex, fragmentShader: starFragment }));
    const corona = new THREE.Mesh(quad, new THREE.ShaderMaterial({ ...common, blending: THREE.AdditiveBlending, uniforms: { uStarCol: { value: starCol }, uCore: { value: 1 / 6 } }, vertexShader: coronaVertex, fragmentShader: coronaFragment }));
    group.add(star, corona);
    const bodies = sys.bodies.map((b) => {
      const mesh = new THREE.Mesh(sphere, new THREE.ShaderMaterial({
        ...common,
        uniforms: {
          uLight: { value: new THREE.Vector3() }, uStarCol: { value: lightCol }, uType: { value: b.code },
          uC1: { value: new THREE.Color(...b.colors[0]) }, uC2: { value: new THREE.Color(...b.colors[1]) }, uC3: { value: new THREE.Color(...b.colors[2]) },
          uAtmo: { value: new THREE.Color(...b.atmo.col) }, uAtmoK: { value: b.atmo.k }, uSeed: { value: b.seed }, uBands: { value: b.bands }, uTime: { value: 0 },
        },
        vertexShader: bodyVertex, fragmentShader: planetFragment,
      }));
      group.add(mesh);
      let ring = null;
      if (b.rings) {
        ring = new THREE.Mesh(ringGeo, new THREE.ShaderMaterial({
          ...common, side: THREE.DoubleSide,
          uniforms: {
            uPlanetC: { value: new THREE.Vector3() }, uPlanetR: { value: b.R }, uLight: { value: new THREE.Vector3() }, uStarCol: { value: lightCol },
            uCol: { value: new THREE.Color(...b.rings.col) }, uInner: { value: b.rings.inner }, uOuter: { value: b.rings.outer }, uSeed: { value: b.rings.seed },
          },
          vertexShader: ringVertex, fragmentShader: ringFragment,
        }));
        group.add(ring);
      }
      // Orbit line, relative to the orbit's centre (star or parent planet).
      const pts = orbitPath(b).flat();
      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const line = new THREE.LineLoop(lineGeo, new THREE.LineBasicMaterial({ ...common, color: b.kind === 'planet' ? 0x6f8fb0 : 0x58708a, opacity: b.kind === 'planet' ? 0.28 : 0.18 }));
      line.renderOrder = 4;
      group.add(line);
      return { b, mesh, ring, line };
    });
    parts = { star, corona, bodies, starCol };
  }

  return {
    // camera: to face the corona billboard. Returns the distance to the nearest surface (ly) for the near plane.
    update(state, camera) {
      const sys = state.system;
      if (!sys) {
        if (sysId) {
          clear();
          sysId = null;
          dots.clear();
        }
        group.visible = false;
        dots.update(state.ship.pos, 1);
        return Infinity;
      }
      const key = `${sys.id}:${sys.rev || 0}`; // (rev: a planet changed, e.g. into the goldilocks planet)
      if (key !== sysId) {
        build(sys);
        sysId = key;
      }
      group.visible = true;
      const tDays = secondsToDays(state.time);
      const L = state.local; // ship offset from the star
      const starRel = [-L[0], -L[1], -L[2]];
      const { star, corona } = parts;
      star.position.set(...starRel);
      star.scale.setScalar(sys.starR);
      star.material.uniforms.uTime.value = state.time;
      corona.position.set(...starRel);
      corona.scale.setScalar(sys.starR * 12);
      // Up close a sphere's silhouette is wider than its radius: open the corona's hole to match.
      const rd = Math.min(0.999, sys.starR / Math.hypot(...starRel));
      corona.material.uniforms.uCore.value = Math.min(0.95, 0.995 / 6 / Math.sqrt(1 - rd * rd)); // 0.995: hide polygon edge
      corona.quaternion.copy(camera.quaternion);
      let nearest = Math.hypot(...starRel) - sys.starR;
      // Sort everything far-to-near so nearer bodies cover farther ones.
      const order = [{ obj: star, d: Math.hypot(...starRel), extra: [corona] }];
      dots.begin(state.ship.pos);
      for (const e of state.bodies) {
        const part = parts.bodies.find((p) => p.b === e.b);
        const { mesh, ring, line, b } = part;
        mesh.position.set(...e.rel);
        mesh.scale.setScalar(b.R);
        // Spin about the tilted axis.
        qa.setFromUnitVectors(Y, v.set(...b.spinAxis));
        qb.setFromAxisAngle(Y, spinAngle(b, tDays));
        mesh.quaternion.copy(qa).multiply(qb);
        const toStar = v.set(starRel[0] - e.rel[0], starRel[1] - e.rel[1], starRel[2] - e.rel[2]).normalize();
        mesh.material.uniforms.uLight.value.copy(toStar);
        mesh.material.uniforms.uTime.value = state.time;
        if (ring) {
          ring.position.copy(mesh.position);
          ring.scale.setScalar(b.R);
          ring.quaternion.copy(qa).multiply(qb.setFromAxisAngle(X, -Math.PI / 2)); // ring plane = equator
          ring.material.uniforms.uPlanetC.value.copy(mesh.position);
          ring.material.uniforms.uLight.value.copy(toStar);
        }
        // Orbit lines are drawn around the orbit's centre; moons' only when you're near their planet.
        if (b.parent >= 0) {
          const pe = state.bodies[b.parent];
          line.position.set(...pe.rel);
          line.visible = pe.d < 400 * pe.b.R;
        } else line.position.set(...starRel);
        order.push({ obj: mesh, d: e.d, extra: ring ? [ring] : [] });
        nearest = Math.min(nearest, e.d - b.R);
        // Reflected-light dot: brighter for big, pale, close-to-the-star worlds.
        const aStar = Math.hypot(...e.off) / 1.581e-5; // AU from the star
        const sb = 4e-10 * (b.albedo / 0.3) * sys.star.L / (aStar * aStar);
        // (the goldilocks planet: a pale blue dot)
        if (b.type === 'goldilocks') dots.push(e.rel[0], e.rel[1], e.rel[2], 0.62, 0.8, 1, b.R, sb * 1.4);
        else dots.push(e.rel[0], e.rel[1], e.rel[2], 1, 0.97, 0.92, b.R, sb);
      }
      // Dots are pushed relative to the ship; anchor them there.
      dots.end();
      order.sort((a, b) => b.d - a.d);
      order.forEach((o, i) => {
        o.obj.renderOrder = 10 + i * 2;
        for (const x of o.extra) x.renderOrder = 11 + i * 2;
      });
      dots.update(state.ship.pos, camera.userData.pxPerRad || 1000);
      return Math.max(nearest, 1e-16);
    },
  };
}

// Star colours are stored relative to white; brighten so the brightest channel is 1.
function normCol(c) {
  const m = Math.max(...c);
  return c.map((x) => x / m);
}
