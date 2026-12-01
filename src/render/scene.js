// Three.js setup with a floating origin: the camera never moves from (0, 0, 0);
// everything else is placed relative to the ship each frame.

import * as THREE from 'three';
import { createStarfield } from './starfield.js';
import { createPlanets } from './planets.js';
import { createEvents } from './events.js';
import { createRemnants } from './remnants.js';
import { createCollisions } from './collision.js';
import { createLens } from './lens.js';
import { delta } from '../sim/coords.js';

export function createRenderer(canvas, universe) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 1);

  // Points are additive with no depth test, so a huge near/far range costs nothing.
  const camera = new THREE.PerspectiveCamera(70, 1, 1e-9, 1e12);
  const scene = new THREE.Scene();
  const starfield = createStarfield(scene, universe);
  const planets = createPlanets(scene);
  const events = createEvents(scene);
  const remnants = createRemnants(scene);
  const collisions = createCollisions(scene);
  const lens = createLens(renderer);
  let flash = 0; // the ignition flash of an event in view, 0..1 (read by the UI)

  function resize() {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  const pxPerRad = () => renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));

  const v = new THREE.Vector3();
  return {
    starfield,
    get flash() {
      return flash;
    },
    get fov() {
      return camera.fov;
    },
    // Screen position (CSS px) of a universe position as seen from the ship, or null if behind.
    // rel: the same thing as a precise ship-relative vector (planets), used instead when given.
    project(shipPos, pos, rel) {
      if (rel) v.set(rel[0], rel[1], rel[2]);
      else {
        const d = delta(shipPos, pos);
        v.set(d.x, d.y, d.z);
      }
      v.project(camera);
      if (v.z > 1 || v.z < -1) return null;
      return [((v.x + 1) / 2) * window.innerWidth, ((1 - v.y) / 2) * window.innerHeight];
    },
    draw(state) {
      const q = state.ship.q;
      camera.quaternion.set(q[0], q[1], q[2], q[3]);
      flash = events.update(state, camera);
      camera.userData.pxPerRad = pxPerRad();
      remnants.update(state, camera);
      collisions.update(state, camera);
      // An ignition in front of you shakes the view for a moment.
      if (flash > 0) {
        const a = 0.006 * flash * flash;
        const jolt = new THREE.Quaternion().setFromEuler(new THREE.Euler((Math.random() - 0.5) * a, (Math.random() - 0.5) * a, 0));
        camera.quaternion.multiply(jolt);
      }
      camera.userData.pxPerRad = pxPerRad();
      starfield.update(state, pxPerRad());
      // Near a planet the near plane has to come in to a fraction of the distance to its surface.
      const surface = planets.update(state, camera);
      const near = Math.min(1e-9, Math.max(1e-16, 0.3 * surface));
      if (Math.abs(near - camera.near) > 0.01 * near) {
        camera.near = near;
        camera.updateProjectionMatrix();
      }
      // A black hole in view bends the frame around it; otherwise draw straight to the screen.
      if (!lens.render(state, scene, camera, pxPerRad())) renderer.render(scene, camera);
    },
  };
}
