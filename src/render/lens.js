// Gravitational lensing for the black hole event (sim/events/blackhole.js). The scene is drawn into a
// texture, then a full-screen pass bends it around the black hole like a point-mass lens: light seen at
// angle theta from it comes from beta = theta - thetaE^2 / theta behind it, so the stars around it are
// stretched into arcs and a second, flipped image appears just outside the Einstein ring. Inside the
// shadow nothing comes back: black, edged by a thin photon ring.

import * as THREE from 'three';
import { delta } from '../sim/coords.js';

const vertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const fragment = /* glsl */ `
  uniform sampler2D tScene;
  uniform vec2 uRes;        // drawing-buffer px
  uniform vec2 uCenter;     // the black hole on screen, px (origin bottom left)
  uniform float uPxPerRad;
  uniform float uShadow;    // shadow angular radius (rad)
  uniform float uEinstein;  // Einstein angle (rad)
  uniform float uK;         // 0..1 fade in
  uniform float uRing;      // photon ring brightness
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * uRes;
    vec2 d = p - uCenter;
    float r = length(d);
    float theta = r / uPxPerRad;
    vec3 col;
    if (theta < uShadow * 1.0001) {
      col = vec3(0.0);
    } else {
      float beta = theta - uEinstein * uEinstein / theta;   // where this light really comes from
      vec2 dir = d / max(r, 1e-6);
      vec2 src = uCenter + dir * beta * uPxPerRad;
      vec2 uv = clamp(src / uRes, vec2(0.0), vec2(1.0));
      col = texture2D(tScene, uv).rgb;
      // the stretched light is spread over more sky: a little dimmer far in, brighter near the ring
      float ring = exp(-pow((theta - uShadow * 1.04) / (uShadow * 0.05), 2.0));
      col += ring * vec3(1.0, 0.82, 0.55) * uRing; // the photon ring, warm
      // a soft dark rim fading into the shadow
      col *= smoothstep(uShadow, uShadow * 1.15, theta) * 0.75 + 0.25 * step(uShadow * 1.15, theta) + 0.0;
    }
    vec3 base = texture2D(tScene, vUv).rgb;
    gl_FragColor = vec4(mix(base, col, uK), 1.0);
  }
`;

export function createLens(renderer) {
  const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
  const material = new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms: {
      tScene: { value: target.texture },
      uRes: { value: new THREE.Vector2() },
      uCenter: { value: new THREE.Vector2() },
      uPxPerRad: { value: 1000 },
      uShadow: { value: 0 },
      uEinstein: { value: 0 },
      uK: { value: 0 },
      uRing: { value: 0.9 },
    },
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  const scene = new THREE.Scene();
  scene.add(quad);
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const v = new THREE.Vector3();

  return {
    // Draws the frame. Returns false (nothing done) when there's no black hole in view.
    render(state, mainScene, camera, pxPerRad) {
      const e = state.director?.active;
      const vis = e && e.visual && e.visual();
      if (!vis || !vis.lens) return false;
      const dv = delta(state.ship.pos, e.pos);
      const d = Math.hypot(dv.x, dv.y, dv.z);
      const shadow = Math.atan(vis.shadow / d);
      const einstein = Math.atan(vis.einstein / d);
      v.set(dv.x, dv.y, dv.z).project(camera);
      // behind you, or so far off screen its ring can't reach in: draw normally
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      const ppr = pxPerRad; // already in drawing-buffer px (scene.js)
      const cx = ((v.x + 1) / 2) * size.x, cy = ((v.y + 1) / 2) * size.y;
      const reach = einstein * 3 * ppr;
      if (v.z > 1 || cx < -reach || cx > size.x + reach || cy < -reach || cy > size.y + reach) return false;
      if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
      renderer.setRenderTarget(target);
      renderer.render(mainScene, camera);
      renderer.setRenderTarget(null);
      const u = material.uniforms;
      u.uRes.value.copy(size);
      u.uCenter.value.set(cx, cy);
      u.uPxPerRad.value = ppr;
      u.uShadow.value = shadow;
      u.uEinstein.value = einstein;
      u.uK.value = vis.k;
      u.uRing.value = vis.ring ?? 0.9;
      renderer.render(scene, ortho);
      return true;
    },
  };
}
