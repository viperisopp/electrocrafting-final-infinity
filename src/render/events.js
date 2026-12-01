// Draws the event going on now (sim/director.js). Each kind gives a visual() the renderer turns into
// sprites: the supernova is a point that blazes into a wide glow, then cools and fades; the pulsar is a
// small hard point that flares each time its beam crosses you, its two beams drawn as faint cones
// sweeping round (in real light years from the ship, like the remnants); the rogue planet is a dim red
// point that becomes a dark banded planet as you reach it.
// Sprites sit one unit from the camera in the event's direction (floating origin), sized by angle.

import * as THREE from 'three';
import { delta } from '../sim/coords.js';
import { NOISE } from './planets.js';

function glowTexture() {
  const n = 256;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d');
  // A blinding core plus a long, soft scatter: light filling the eye or the lens around a very bright
  // point. alpha = sharp core + broad wing, falling to zero at the edge.
  const img = g.createImageData(n, n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const r = Math.hypot(x - n / 2 + 0.5, y - n / 2 + 0.5) / (n / 2);
      const edge = Math.max(0, 1 - r);
      const a = r >= 1 ? 0 : Math.min(1, Math.exp(-r * 22) + 0.6 * Math.exp(-r * 3.4) + 0.2 * edge * edge);
      const k = (y * n + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255;
      img.data[k + 3] = Math.round(a * 255 * Math.min(1, edge * 6));
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Four thin light spikes: the shape that marks a point source far brighter than anything around it, so a
// supernova reads as one even in front of a glowing galaxy core.
function spikeTexture() {
  const n = 512;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d');
  const img = g.createImageData(n, n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (x - n / 2 + 0.5) / (n / 2), dy = (y - n / 2 + 0.5) / (n / 2);
      const along = (u, v) => Math.exp(-Math.abs(v) * 90) * Math.max(0, 1 - Math.abs(u)) ** 1.6;
      const a = Math.min(1, along(dx, dy) + along(dy, dx));
      const k = (y * n + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255;
      img.data[k + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// A beam: a long thin cone, apex at the pulsar, along +y, length 1 and radius 1 (scaled per frame).
// Brightest at the star, fading out along its length and toward its silhouette, so it reads as light
// in a haze rather than a solid.
function beamMesh() {
  const geo = new THREE.ConeGeometry(1, 1, 40, 12, true);
  geo.translate(0, -0.5, 0); // apex at the origin, opening along -y ...
  geo.rotateX(Math.PI); // ... then along +y
  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() }, uOpacity: { value: 0 }, uFalloff: { value: 3 } },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying float vFacing;
      void main() {
        vAlong = position.y;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 n = normalize(normalMatrix * normal);
        vFacing = abs(dot(n, normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uFalloff;
      varying float vAlong;
      varying float vFacing;
      void main() {
        // bright at the star, thinning out fast along the beam (uFalloff: the higher, the faster)
        float a = uOpacity * pow(1.0 - clamp(vAlong, 0.0, 1.0), uFalloff) * vFacing;
        gl_FragColor = vec4(uColor * a, a);
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const m = new THREE.Mesh(geo, mat);
  m.frustumCulled = false;
  m.renderOrder = 9;
  m.visible = false;
  return m;
}

// The rogue planet up close: a dark banded giant, warm only inside (a faint deep-red glow through its
// cloud bands), lit dimly on one side by the galaxy's glow and edged by it. Opaque, so it hides the stars
// behind it. A unit sphere, placed one unit from the camera and scaled to its angular size like the
// sprites (the same picture as the real thing at its real distance).
function rogueMesh() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uLight: { value: new THREE.Vector3(0, 1, 0) }, uTime: { value: 0 }, uFade: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vObj;
      varying vec3 vWN;
      varying vec3 vWP;
      void main() {
        vObj = normalize(position);
        vWN = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWP = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uLight;
      uniform float uTime;
      uniform float uFade;
      varying vec3 vObj;
      varying vec3 vWN;
      varying vec3 vWP;
      ${NOISE}
      void main() {
        vec3 n = normalize(vWN);
        vec3 v = normalize(-vWP);
        // cloud bands: latitude stripes, torn by turbulence
        float lat = vObj.y + 0.08 * (fbm(vObj * 3.0 + vec3(0.0, 0.0, uTime * 0.01)) - 0.5);
        float tw = fbm(vObj * vec3(1.5, 7.0, 1.5));
        float band = 0.5 + 0.32 * sin(lat * 11.0 + 3.0 * tw) + 0.18 * sin(lat * 27.0 + 5.0 * tw);
        float storm = fbm(vObj * 9.0 + 3.1);
        float albedo = mix(0.3, 0.62, band) * mix(0.8, 1.15, storm);
        // its own heat, a faint ember showing through the thinnest gaps in the clouds
        vec3 heat = vec3(0.2, 0.036, 0.015) * pow(1.0 - band, 3.0) * mix(0.5, 1.4, storm);
        // the galaxy's glow from one side (and a little all round), and a thin edge of it round the limb
        float lit = max(dot(n, normalize(uLight)), 0.0);
        vec3 col = heat + vec3(0.48, 0.46, 0.5) * albedo * (0.07 + lit * 0.55);
        float limb = pow(1.0 - max(dot(n, v), 0.0), 4.0);
        col += vec3(0.28, 0.30, 0.42) * limb * (0.25 + 0.75 * lit) * 0.5;
        gl_FragColor = vec4(col * uFade, uFade);
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 48), mat);
  m.frustumCulled = false;
  m.renderOrder = 8; // over the stars (2), so it blots out the ones behind it
  m.visible = false;
  return m;
}

// A quasar's disk: a flat ring of gas around its horizon, white-hot at the inner edge and cooling to
// orange outward, streaked into spiral lanes that turn (faster inside). Additive light, both faces.
// A unit ring in its own x-y plane, scaled to its outer radius; uInner is the inner edge (fraction).
function diskMesh() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uInner: { value: 0.25 }, uTime: { value: 0 }, uOpacity: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() {
        vP = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uInner;
      uniform float uTime;
      uniform float uOpacity;
      varying vec2 vP;
      void main() {
        float r = length(vP);
        if (r < uInner || r > 1.0) discard;
        float x = (r - uInner) / (1.0 - uInner); // 0 inner edge .. 1 outer
        // spiral lanes, turning faster further in (like orbits do)
        float a = atan(vP.y, vP.x) + uTime * 0.9 / (0.15 + x) + 5.0 * log(r);
        float lanes = 0.45 + 0.55 * (0.5 + 0.5 * sin(a * 3.0)) * (0.6 + 0.4 * sin(a * 7.0 + 1.7));
        vec3 hot = vec3(0.75, 0.88, 1.0), warm = vec3(1.0, 0.45, 0.12);
        vec3 col = mix(hot, warm, smoothstep(0.0, 0.5, x));
        float glow = pow(1.0 - x, 1.2) * smoothstep(0.0, 0.03, x) * lanes;
        float a2 = uOpacity * glow;
        gl_FragColor = vec4(col * a2, a2);
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const m = new THREE.Mesh(new THREE.CircleGeometry(1, 128), mat);
  m.frustumCulled = false;
  m.renderOrder = 9;
  m.visible = false;
  return m;
}

export function createEvents(scene) {
  const tex = glowTexture();
  const spikeTex = spikeTexture();
  const make = (map = tex) => {
    const m = new THREE.SpriteMaterial({ map, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true });
    const s = new THREE.Sprite(m);
    s.renderOrder = 10;
    s.visible = false;
    scene.add(s);
    return s;
  };
  const halo = make(); // the wide glow
  const core = make(); // the point itself
  const spikes = make(spikeTex);
  spikes.material.rotation = Math.PI / 4;
  const beams = [beamMesh(), beamMesh()];
  for (const b of beams) scene.add(b);
  const rogue = rogueMesh();
  scene.add(rogue);
  const rogueDot = make(); // its own point: it can be about alongside another event
  const disk = diskMesh();
  scene.add(disk);
  const UP = new THREE.Vector3(0, 1, 0);
  const DEG = Math.PI / 180;

  // The pulsar: its beams as long faint cones turning from it; close up, a hard blue-white point that
  // flares into a glow with spikes as a beam comes round (on the star only: no screen flash, under 3 a
  // second).
  function pulsar(v, dir, dv, camera) {
    const [r, g, b] = v.color;
    const px = camera.userData.pxPerRad || 1000;
    // From afar it's only the beams; the star shows itself (and flares) as you close in on it.
    const p = v.pulse * v.b * v.reveal;
    core.material.color.setRGB(r, g, b);
    core.material.opacity = v.b * v.reveal;
    core.scale.setScalar(Math.max(22 / px, 2 * (0.3 + 0.9 * p) * DEG));
    halo.material.color.setRGB(r, g, b);
    halo.material.opacity = 0.8 * p;
    halo.scale.setScalar(2 * (0.5 + 6 * p) * DEG);
    spikes.material.color.setRGB(r, g, b);
    spikes.material.opacity = 0.9 * p;
    spikes.scale.setScalar(2 * (0.8 + 5 * p) * DEG);
    core.visible = v.b * v.reveal > 0.002;
    halo.visible = spikes.visible = p > 0.01;
    const axis = new THREE.Vector3(v.beam[0], v.beam[1], v.beam[2]);
    const rad = Math.tan(v.beamWidth) * v.beamLength;
    beams.forEach((m, i) => {
      m.position.set(dv.x, dv.y, dv.z);
      m.quaternion.setFromUnitVectors(UP, i ? axis.clone().negate() : axis);
      m.scale.set(rad, v.beamLength, rad);
      m.material.uniforms.uColor.value.setRGB(r, g, b);
      m.material.uniforms.uOpacity.value = 1.3 * v.b;
      m.material.uniforms.uFalloff.value = v.beamFalloff;
      m.visible = v.b > 0;
    });
    return 0;
  }

  // The quasar: a blinding blue-white point (with spikes, and a glow that fills the view around it) inside
  // its hot disk, two narrow jets out of its poles; all flickering together.
  const Z = new THREE.Vector3(0, 0, 1);
  function quasar(v, dir, dv, L, camera) {
    const px = camera.userData.pxPerRad || 1000;
    const b = v.b;
    const col = [0.78, 0.88, 1.0];
    core.material.color.setRGB(1, 1, 1);
    core.material.opacity = Math.min(1, 0.2 + b);
    core.scale.setScalar(Math.max(26 / px, 2 * (0.5 + 1.6 * b) * DEG));
    halo.material.color.setRGB(...col);
    halo.material.opacity = 0.5 * b;
    halo.scale.setScalar(2 * (1.5 + 9 * b) * DEG);
    spikes.material.color.setRGB(...col);
    spikes.material.opacity = Math.min(1, 1.1 * b);
    spikes.scale.setScalar(2 * (2 + 10 * b) * DEG);
    halo.visible = core.visible = b > 0.002;
    spikes.visible = b > 0.05;
    const axis = new THREE.Vector3(v.axis[0], v.axis[1], v.axis[2]);
    // the disk, in real light years round it
    disk.visible = b > 0.002;
    disk.position.set(dv.x, dv.y, dv.z);
    disk.quaternion.setFromUnitVectors(Z, axis);
    disk.scale.setScalar(v.disk[1]);
    const du = disk.material.uniforms;
    du.uInner.value = v.disk[0] / v.disk[1];
    du.uTime.value = v.t;
    du.uOpacity.value = 2.2 * b;
    // the jets
    const rad = Math.tan(v.jetWidth) * v.jetLength;
    beams.forEach((m, i) => {
      m.position.set(dv.x, dv.y, dv.z);
      m.quaternion.setFromUnitVectors(UP, i ? axis.clone().negate() : axis);
      m.scale.set(rad, v.jetLength, rad);
      m.material.uniforms.uColor.value.setRGB(0.6, 0.78, 1.0);
      m.material.uniforms.uOpacity.value = 1.6 * b;
      m.material.uniforms.uFalloff.value = 1.6;
      m.visible = b > 0.002;
    });
    // the ignition jolts the view if it's in front of you
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    return v.flash > 0 && fwd.dot(dir) > 0.5 ? v.flash : 0;
  }

  // The rogue planet: a dim deep-red point while it's far; close up, the planet itself.
  function roguePlanet(v, dir, L, camera) {
    const px = camera.userData.pxPerRad || 1000;
    const ang = Math.asin(Math.min(1, v.R / L)); // its angular radius
    const discPx = ang * px;
    const disc = Math.min(1, Math.max(0, (discPx - 1.5) / 4)); // the disc takes over from the point
    // a faint red-orange point about the size of a dim star, so it hides among them
    rogueDot.position.copy(dir);
    rogueDot.material.color.setRGB(1.0, 0.5, 0.32);
    rogueDot.material.opacity = 0.55 * v.b * (1 - disc);
    rogueDot.scale.setScalar(20 / px); // device px
    rogueDot.visible = rogueDot.material.opacity > 0.002;
    rogue.visible = disc > 0;
    if (rogue.visible) {
      // one unit away, scaled so it subtends what the real one does
      rogue.position.copy(dir);
      rogue.scale.setScalar(Math.sin(ang)); // a sphere of radius sin(a) one unit away subtends a
      rogue.quaternion.setFromUnitVectors(UP, new THREE.Vector3(v.spinAxis[0], v.spinAxis[1], v.spinAxis[2]));
      rogue.rotateY(v.t * 0.05);
      const u = rogue.material.uniforms;
      u.uLight.value.set(v.light[0], v.light[1], v.light[2]);
      u.uTime.value = v.t;
      u.uFade.value = disc * v.b;
    }
    return 0;
  }

  return {
    // Returns how hard to shake the view this frame (the ignition, if it's in front of you).
    update(state, camera) {
      const e = state.director?.active;
      beams[0].visible = beams[1].visible = false;
      rogue.visible = rogueDot.visible = false;
      disk.visible = false;
      // the rogue planet, if there is one (alongside whatever else is going on)
      const side = state.director?.side;
      if (side) {
        const sv = delta(state.ship.pos, side.pos);
        const sL = Math.hypot(sv.x, sv.y, sv.z) || 1;
        roguePlanet(side.visual(), new THREE.Vector3(sv.x / sL, sv.y / sL, sv.z / sL), sL, camera);
      }
      if (!e || !e.visual) {
        halo.visible = core.visible = spikes.visible = false;
        return 0;
      }
      const v = e.visual(state.ship.pos);
      if (v.lens || v.collision) {
        // drawn by lens.js (a bend in the view) or collision.js (its own stars), not as sprites
        halo.visible = core.visible = spikes.visible = false;
        return 0;
      }
      const dv = delta(state.ship.pos, e.pos);
      const L = Math.hypot(dv.x, dv.y, dv.z) || 1;
      const dir = new THREE.Vector3(dv.x / L, dv.y / L, dv.z / L);
      for (const s of [halo, core, spikes]) s.position.copy(dir);
      if (v.pulsar) return pulsar(v, dir, dv, camera);
      if (v.quasar) return quasar(v, dir, dv, L, camera);
      const [r, g, b] = v.color;
      halo.material.color.setRGB(r, g, b);
      core.material.color.setRGB(Math.min(1, r * 1.1), Math.min(1, g * 1.1), 1);
      halo.material.opacity = Math.min(1, v.b);
      core.material.opacity = Math.min(1, 0.3 + v.b);
      // at peak it outshines the galaxy: a glow ~40 deg across around a blinding point
      halo.scale.setScalar(2 * (1 + 19 * v.b) * DEG); // angular diameter (one unit away)
      const px = camera.userData.pxPerRad || 1000;
      core.scale.setScalar(Math.max(18 / px, 2 * (0.4 + 3.2 * v.b) * DEG));
      spikes.material.color.setRGB(Math.min(1, r * 1.05), Math.min(1, g * 1.05), 1);
      spikes.material.opacity = Math.min(1, v.b * 1.1);
      spikes.scale.setScalar(2 * (1.5 + 9 * v.b) * DEG);
      halo.visible = core.visible = v.b > 0.002;
      spikes.visible = v.b > 0.05;
      // In front of you? (the camera looks down -z in its own frame)
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      return v.flash > 0 && fwd.dot(dir) > 0.5 ? v.flash : 0;
    },
  };
}
