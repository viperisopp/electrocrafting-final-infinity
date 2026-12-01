// Black hole: a lone black hole, dark against a dark patch of sky. Once a run, at a random moment
// (but always within the first 15 minutes: BLACK_HOLE.window, director.js), one is suddenly there just
// ahead of you, in the emptiest part of the sky in view, and you're already inside its pull. You don't
// see it, only what it does to the light behind it: a black disc with a faint thin ring, and the few
// stars around it smeared into arcs (render/lens.js). Black on black: what gives it away is the sky
// bending and the ship drifting toward it without your touching the controls.
//
// Its memory comes back only once you've escaped its pull. Thrusting away from it holds you against the
// pull (sim.js), so you can always get out; drift, and it has you. Cross the shadow's edge (the horizon)
// and the run is over: the view goes dark and a new run starts (sim.js).
//
// Its size is set by how fast you're going when it appears (escaping takes a few seconds of thrust at
// that speed), so it's the same trap whether you're among stars or between galaxies.

export const BLACK_HOLE = {
  shadow: 0.004, // (the quasar's horizon: as a fraction of its galaxy's radius)
  einstein: 1.4, // the Einstein ring (where the bending is strongest) in shadow radii: tight, so it only
  // bends light from just behind it (a wide one drags bright light from far off into an arc around it)
  standoff: 8, // (the quasar's arrival distance, in shadow radii)
  reach: 10, // it pulls within this many shadow radii...
  pull: 0.35, // ...growing to this many shadow radii per second at the horizon
  window: [4 * 60, 13 * 60], // s into the run: it appears at a random moment in here, once you're nearly
  deadline: 15 * 60, // stopped and nothing else is going on; by this time it comes regardless
  start: 7, // how far away it appears, in shadow radii (inside its reach: you're already caught)
  search: 30 * (Math.PI / 180), // it appears within this of your heading (in view), wherever is darkest
  size: [3, 2], // its shadow radius: at least this many times the slowest cruising speed here, or this
  // many times your speed then (ly / ly per s), whichever is bigger
  ring: 0.25, // how bright its photon ring is (the old one was 0.9): faint, to stay hard to see
  gone: 25, // once you've escaped, it's over when you're this many shadow radii away
};

// Pulled in: the view fades to black, holds, the new run starts, and the view fades back in (s).
export const SWALLOW = { fade: 2.2, dark: 3.5, wake: 2.5 };

// How fast it pulls the ship in (ly/s) at distance d (ly).
export function pullSpeed(e, d) {
  const B = BLACK_HOLE;
  const x = (B.reach - d / e.shadow) / (B.reach - 1); // 0 at the edge of its reach, 1 at the horizon
  return x <= 0 ? 0 : B.pull * e.shadow * Math.min(1, x) ** 2;
}

export function createBlackHole({ id, pos, shadow }) {
  const B = BLACK_HOLE;
  return {
    kind: 'blackhole',
    label: 'black hole',
    id,
    pos,
    t: 0,
    duration: Infinity,
    pulls: true, // it pulls you in, and falling in ends the run (sim.js)
    shadow, // ly (also the horizon: cross it and you're gone)
    einstein: B.einstein * shadow, // ly
    left: false,
    caught: false, // inside its pull
    escaped: false, // ...and back out of it
    owed: true, // its memory waits until you've escaped (director.js)
    update(dt, state, dist) {
      this.t += dt;
      if (dist === undefined) return;
      if (dist < B.reach * shadow) this.caught = true;
      else if (this.caught) this.escaped = true;
      if (this.escaped && dist > B.gone * shadow) this.left = true;
    },
    earned() {
      return this.escaped;
    },
    get done() {
      return this.left;
    },
    // Nothing to watch or lock on to (a lock would fly you into it): you get away from it.
    witnessable() {
      return false;
    },
    hint() {
      return this.escaped ? 'escaped' : 'caught in its pull: thrust away from it';
    },
    // What render/lens.js draws: how strongly it's showing (fade in) and its sizes.
    visual() {
      return { lens: true, k: Math.min(1, this.t / 2), shadow: this.shadow, einstein: this.einstein, ring: B.ring };
    },
  };
}
