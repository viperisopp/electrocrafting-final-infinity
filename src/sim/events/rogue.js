// Rogue planet: a giant planet thrown out of its own system long ago, drifting alone between the stars
// with no sun to light it. From afar it's a dim, deep-red point (the last of its inner heat) sliding
// slowly across the stars, which none of them do. It only turns up with a few stars in view, and looks
// much like a faint red one of them, so it's easy to miss unless you watch for the one that moves. Aim
// at it and the lock takes it; fly to it and it grows into a dark, banded world lit only by the faint glow of the galaxy, and its memory comes back.
//
// It drifts far faster than a real one would (so you can see it move), and slows to a stop as you
// close in, so you can arrive beside it.
// It's as big as a large Jupiter: positions are only good to ~1e-10 ly this far out in a cell
// (coords.js), and anything much smaller would shake as you park beside it.

import { delta, translate } from '../coords.js';
import { normalize3, cross } from '../vec.js';

const DEG = Math.PI / 180;
export const ROGUE = {
  dist: [4, 10], // ly away when it appears
  minStars: 15, // it appears whenever more than this many stars are in view ahead (director.js), to hide among
  R: 9e-9, // ly (~1.2 Jupiter radii)
  drift: 0.2 * DEG, // how fast it slides across the sky when it appears (radians a second)...
  still: [0.01, 0.1], // ...slowing to a stop between these fractions of that distance
  standoff: 8, // arrival distance, in its radii (it fills ~15 deg of the view)
  reach: 20, // its memory comes back within this many radii
  lockCone: 3 * DEG, // aim this close to it and the lock takes it
  leave: 3, // it's over once you're this many times farther than it appeared
  linger: 0.35, // once found, leaving it you go at most this many times your distance from it per second...
  lingerRange: 3000, // ...until you're this many radii away (where it's shrunk to a point): ~15 s to pull away
};

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function createRogue({ id, pos, dist, rng, g, ship }) {
  const P = ROGUE;
  const R = P.R;
  // Drift sideways across the line of sight (that's what you see move).
  const v = delta(ship, pos);
  const u = normalize3([v.x, v.y, v.z]);
  const p1 = normalize3(cross(u, Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), p2 = cross(u, p1);
  const a = rng() * 2 * Math.PI;
  const dir = [0, 1, 2].map((k) => Math.cos(a) * p1[k] + Math.sin(a) * p2[k]);
  const speed = P.drift * dist; // ly/s
  const spinAxis = normalize3([rng() - 0.5, 1.5, rng() - 0.5]);

  return {
    kind: 'rogue',
    label: 'rogue planet',
    id,
    pos, // moves (in place, so a lock on it follows)
    t: 0,
    duration: Infinity,
    dist,
    d: dist,
    R,
    left: false,
    reached: false,
    owed: true, // its memory waits until you've reached it (director.js)
    standoff: P.standoff * R,
    galaxy: g,
    spinAxis,
    update(dt, state, d) {
      this.t += dt;
      if (d === undefined) return;
      this.d = d;
      const s = speed * smooth(P.still[0] * dist, P.still[1] * dist, d) * dt;
      if (s > 0) translate(this.pos, dir[0] * s, dir[1] * s, dir[2] * s);
      if (d < P.reach * R) this.reached = true;
      if (d > P.leave * dist) this.left = true;
    },
    get done() {
      return this.left;
    },
    witnessable() {
      return false;
    },
    lockCone() {
      return this.reached ? 0 : P.lockCone;
    },
    earned() {
      return this.reached;
    },
    hint() {
      if (this.reached) return 'found';
      const d = this.d;
      const txt = d >= 0.1 ? d.toFixed(2) + ' ly' : d >= 1e-4 ? (d / 1.581e-5).toFixed(0) + ' AU' : (d * 9.461e12).toPrecision(3) + ' km';
      return `a dim red point drifting across the stars: ${txt}`;
    },
    // What the renderer draws: b = fade in; R its radius (ly); light = the direction to the galaxy's
    // centre (the only light it gets).
    visual() {
      const c = delta(this.pos, g.pos);
      return { rogue: true, b: Math.min(1, this.t / 3), R, light: normalize3([c.x, c.y, c.z]), spinAxis, t: this.t };
    },
  };
}
