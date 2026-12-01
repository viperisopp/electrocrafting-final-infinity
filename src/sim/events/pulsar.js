// Pulsar: one of the stars around you is really a neutron star, spinning fast and sweeping two beams of
// light around like a lighthouse. At first all you see is the beams: two long lines turning across the
// sky. The star itself looks like any other; follow the lines to where they meet, fly to that star (lock
// on to it like any star) and once you're there it shows itself, flaring each time a beam comes round,
// and its memory comes back.
//
// Its spin is slowed down a lot so you can see it turn (a real one spins up to hundreds of times a
// second), the flares stay under 3 a second, and the flare is on the star, never the whole screen.

import { delta } from '../coords.js';
import { normalize3, cross } from '../vec.js';

const DEG = Math.PI / 180;
export const PULSAR = {
  period: 1.6, // s per turn (two flares a turn, one per beam)
  tilt: 25 * DEG, // its beams lean this far off its spin axis
  beamLength: 0.8, // how far the beams reach, as a fraction of how far away it was when it appeared
  beamWidth: 2.5 * DEG, // a beam's drawn half-width
  beamFalloff: 3.5, // how fast a beam fades along its length: brightness ~ (1 - fraction of its length)^this
  flare: 0.4, // how close (radians of its turn) a beam must come round to you to flare it
  reveal: [0.35, 0.15], // it shows itself between these fractions of the distance it appeared at...
  reach: 0.02, // ...and its memory comes back once you're this close (ly: inside its planetary system)
  lockCone: 3 * DEG, // aim this close to its star and the lock picks it (see lockCone below)
  leave: 3, // it's over once you're this many times farther than it appeared
};

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function createPulsar({ id, pos, dist, rng, ship }) {
  const P = PULSAR;
  // Spin axis square to the line to you, so you see the beams side on as they turn (they never sweep
  // across you and give the star away from afar).
  const v = delta(pos, ship);
  const u = normalize3([v.x, v.y, v.z]);
  const p1 = normalize3(cross(u, Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), p2 = cross(u, p1);
  const a = rng() * 2 * Math.PI;
  const spin = normalize3([0, 1, 2].map((k) => Math.cos(a) * p1[k] + Math.sin(a) * p2[k]));
  const e1 = normalize3(cross(spin, Math.abs(spin[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), e2 = cross(spin, e1);
  const phase0 = rng() * 2 * Math.PI;

  return {
    kind: 'pulsar',
    label: 'pulsar',
    id,
    pos,
    t: 0,
    duration: Infinity,
    dist,
    d: dist, // how far you are from it now
    left: false,
    reached: false,
    owed: true, // its memory waits until you've found it (director.js)
    standoff: P.reach / 2,
    spin,
    update(dt, state, d) {
      this.t += dt;
      if (d === undefined) return;
      this.d = d;
      if (d < P.reach) this.reached = true;
      if (d > P.leave * dist) this.left = true;
    },
    get done() {
      return this.left;
    },
    // No watching it from afar: you find it.
    witnessable() {
      return false;
    },
    // Aim within this of its star and the lock goes to it, over any nearer star in the same direction
    // (sim.js); none once you've found it.
    lockCone() {
      return this.reached ? 0 : P.lockCone;
    },
    earned() {
      return this.reached;
    },
    // For the debug readout.
    hint() {
      return this.reached ? 'found' : `follow its beams to the star: ${this.d < 1 ? (this.d * 63241).toFixed(0) + ' AU' : this.d.toFixed(1) + ' ly'}`;
    },
    // Where its beam points now (the other one points the opposite way).
    beam() {
      const ph = phase0 + (2 * Math.PI * this.t) / P.period;
      const c = Math.cos(ph), s = Math.sin(ph);
      return [0, 1, 2].map((k) => Math.cos(P.tilt) * spin[k] + Math.sin(P.tilt) * (c * e1[k] + s * e2[k]));
    },
    // What the renderer draws: b = fade in; reveal = how much the star shows itself (0 until you're
    // close); pulse = a beam coming round to face you (0..1).
    visual(shipPos) {
      const m = this.beam();
      let pulse = 0;
      let reveal = 0;
      if (shipPos) {
        const w = delta(this.pos, shipPos);
        const L = Math.hypot(w.x, w.y, w.z) || 1;
        const to = [w.x / L, w.y / L, w.z / L];
        // how far round its turn a beam is from you (either beam), measured about the spin axis
        const mp = normalize3(m.map((x, k) => x - dot(m, spin) * spin[k]));
        const tp = normalize3(to.map((x, k) => x - dot(to, spin) * spin[k]));
        pulse = Math.exp(-((Math.acos(Math.min(1, Math.abs(dot(mp, tp)))) / P.flare) ** 2));
        reveal = smooth(P.reveal[0] * dist, P.reveal[1] * dist, L);
      }
      return { pulsar: true, b: Math.min(1, this.t / 2), pulse, reveal, beam: m, beamLength: P.beamLength * dist, beamWidth: P.beamWidth, beamFalloff: P.beamFalloff, color: [0.72, 0.84, 1.0] };
    },
  };
}
