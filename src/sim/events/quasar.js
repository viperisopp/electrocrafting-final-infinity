// Quasar: the supermassive black hole at the centre of a big galaxy, feeding. Gas spiralling into it
// heats until its disk outshines the whole galaxy, and two jets of particles shoot out of its poles,
// far beyond the galaxy's edge. Reach the centre of a galaxy that has one and its core ignites: a
// blinding blue-white point inside a hot swirling disk, the jets lancing out above and below, its light
// flickering as clumps of gas fall in. Watch it (WATCH s with the crosshair on it) and its memory comes
// back.
//
// It's still a black hole: it pulls you in, gently, and if you fall in the run is over (sim.js, the
// same pull and horizon as events/blackhole.js). Thrusting away always gets you out.
//
// Not every galaxy has one: only big spirals, lenticulars and ellipticals can (real quasars live in
// massive galaxies), and only about half of those do (hasQuasar). Which ones is fixed per galaxy, so a
// galaxy's core is either a quasar every time you come back, or quiet.
// Sizes are exaggerated so they can be seen: its horizon is BLACK_HOLE.shadow of the galaxy's radius.

import { BLACK_HOLE } from './blackhole.js';
import { mulberry32 } from '../rng.js';

export const QUASAR = {
  types: new Set(['spiral', 'barred', 'lenticular', 'elliptical']), // galaxies big enough to host one...
  minR: 45000, // ...at least this big (ly)...
  chance: 0.5, // ...and this fraction of those do
  watch: 8, // s of watching it (crosshair on it) for its memory: two of its flickers; well before its
  // pull could matter (it ignites while you're ~60 horizons away, far outside its reach)
  disk: [1.6, 16], // its glowing disk's inner and outer edge, in horizon radii (wide, to show against the bulge)
  jetLength: 1.4, // its jets' length, in galaxy radii (they reach out beyond the galaxy)
  jetWidth: 0.55 * (Math.PI / 180), // a jet's drawn half-width (radians)
  flicker: 4, // s per flicker (clumps of gas falling in)
  ignite: 2.5, // s from first light to full blaze
  leave: 0.6, // it's over once you're this far from the centre (x galaxy radius)
};

// Does this galaxy have a quasar at its heart? Fixed per galaxy.
export function hasQuasar(g) {
  const Q = QUASAR;
  return Q.types.has(g.type) && g.R >= Q.minR && mulberry32((g.seed ^ 0x51a5a7) >>> 0)() < Q.chance;
}

export function createQuasar({ id, pos, g }) {
  const Q = QUASAR;
  const shadow = BLACK_HOLE.shadow * g.R;
  const phase = (g.seed % 1000) / 1000;
  return {
    kind: 'quasar',
    label: 'quasar',
    id,
    pos,
    t: 0,
    duration: Infinity,
    pulls: true, // it pulls you in, and falling in ends the run (sim.js)
    shadow, // ly: its horizon
    standoff: BLACK_HOLE.standoff * shadow,
    witnessTime: Q.watch,
    left: false,
    update(dt, state, dist) {
      this.t += dt;
      if (dist !== undefined && dist > Q.leave * g.R) this.left = true;
    },
    get done() {
      return this.left;
    },
    witnessable() {
      return this.t > Q.ignite;
    },
    // What the renderer draws: b = how alight (ignition, then a slow flicker), flash = the ignition's
    // jolt; the disk and jets along its spin axis (the galaxy's).
    visual() {
      const lit = Math.min(1, this.t / Q.ignite);
      const f = this.t / Q.flicker + phase;
      const flick = 0.82 + 0.12 * Math.sin(2 * Math.PI * f) + 0.06 * Math.sin(2 * Math.PI * f * 2.7 + 1.3);
      return {
        quasar: true,
        b: lit * lit * flick,
        flash: this.t < 1.2 ? Math.max(0, 1 - Math.abs(this.t - 0.6) / 0.6) * 0.6 : 0,
        axis: g.n,
        disk: [Q.disk[0] * shadow, Q.disk[1] * shadow],
        jetLength: Q.jetLength * g.R,
        jetWidth: Q.jetWidth,
        t: this.t,
      };
    },
  };
}
