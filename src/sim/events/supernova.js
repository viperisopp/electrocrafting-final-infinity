// Supernova: a star in the galaxy you're in flares until it outshines everything around it, holds,
// then fades over a minute, cooling from blue-white to orange. Witness it (keep the crosshair on it)
// while it's bright and it returns a memory. As it fades, its remnant swells around it: a shell of
// glowing, colourful filaments that stays where it was (drawn by render/events.js).

export const SUPERNOVA = {
  rise: 1.4, // s to peak
  peak: 14, // s held at peak
  fade: 18, // s per e-fold of the fade
  tail: 55, // s of fading before it's gone
  standoff: 0.04, // arrival distance if you fly to it, as a fraction of how far away it appeared
  remnant: 0.12, // remnant radius, as a fraction of how far away it appeared (~14 deg across)
};

const mix = (a, b, k) => a.map((x, i) => x + (b[i] - x) * k);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

export function createSupernova({ id, pos, dist, rng }) {
  const S = SUPERNOVA;
  const duration = S.rise + S.peak + S.tail;
  return {
    kind: 'supernova',
    label: 'supernova',
    id,
    pos,
    t: 0,
    duration,
    standoff: S.standoff * dist,
    // left behind: starts swelling as the flare dies down, and stays
    remnant: { R: S.remnant * dist, seed: Math.floor(rng() * 2 ** 31), after: S.rise + S.peak * 0.5 },
    update(dt) {
      this.t += dt;
    },
    get done() {
      return this.t >= duration;
    },
    // Worth witnessing while it's still bright (not in its last dim seconds).
    witnessable() {
      return this.t > 0.4 && this.t < duration - 12;
    },
    // What the renderer draws: b = brightness 0..1, colour, flash = the ignition flash 0..1.
    visual() {
      const t = this.t;
      let b;
      if (t < S.rise) b = (t / S.rise) ** 2;
      else if (t < S.rise + S.peak) b = 1;
      else b = Math.exp(-(t - S.rise - S.peak) / S.fade);
      if (t > duration - 4) b *= Math.max(0, (duration - t) / 4); // last few seconds: out
      const age = clamp01((t - S.rise) / (S.peak + 2 * S.fade));
      const color = mix([0.82, 0.9, 1.0], [1.0, 0.62, 0.32], age);
      return { b, color, flash: t < 0.9 ? 1 - t / 0.9 : 0 };
    },
  };
}
