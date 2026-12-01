// Development fallback for the knobs: arrows = pitch and yaw, space = the button.
// Produces the same controls object the Pico will: { pitch, yaw, button } plus dev actions.

const DEV_KEYS = {
  KeyL: 'toggleLock', // development: lock / release by hand (normally the crosshair locks by itself)
  KeyG: 'jumpGalaxy',
  KeyV: 'nextGalaxy', // next galaxy of the same ?type= (compare variety)
  KeyI: 'jumpInside',
  KeyC: 'jumpCluster',
  KeyN: 'newStart',
  KeyF: 'fullscreen',
  KeyD: 'toggleText', // all on-screen text: debug readout, lock-on debug, target labels
  KeyP: 'credits', // the photo credits screen
  // Teleports, one per level (also buttons in the debug readout; see TELEPORTS in ui/debug.js)
  Digit1: 'tpSupercluster',
  Digit2: 'tpCluster',
  Digit3: 'tpGalaxy',
  Digit4: 'tpDisk',
  Digit5: 'tpCenter',
  Digit6: 'tpStar',
  Digit7: 'tpPlanet',
};

export function createKeyboard(target = window, { turnRate = 0.8 } = {}) {
  const down = new Set();
  const tapped = new Set(); // pressed since the last read, even if already released (quick taps)
  const dev = [];
  target.addEventListener('keydown', (e) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    down.add(e.code);
    tapped.add(e.code);
    if (!e.repeat && DEV_KEYS[e.code]) dev.push(DEV_KEYS[e.code]);
  });
  target.addEventListener('keyup', (e) => down.delete(e.code));
  target.addEventListener('blur', () => down.clear());

  return {
    read(dt) {
      const held = (code) => down.has(code) || tapped.has(code);
      const rate = turnRate * (down.has('ShiftLeft') || down.has('ShiftRight') ? 0.25 : 1) * dt;
      const out = {
        pitch: ((held('ArrowUp') ? 1 : 0) - (held('ArrowDown') ? 1 : 0)) * rate,
        yaw: ((held('ArrowRight') ? 1 : 0) - (held('ArrowLeft') ? 1 : 0)) * rate,
        button: held('Space'), // a tap shorter than a frame still counts as one frame held
        dev: dev.splice(0),
      };
      tapped.clear();
      return out;
    },
  };
}
