// The first screen: soft static, opaque (space is hidden behind it), nothing else. One press of the button
// (space, or the hardware button) and it fades away (INTRO.fade), leaving the plain view of space with
// nothing on it. The readouts (hud, lock ring, witness ring) stay hidden until the visitor first moves
// (thrusts or turns) after the intro conversation; then they fade in.

export const INTRO = {
  fade: 5, // s for the static to fade out after the press (space fading in)
  dim: 1, // how much the static hides the view behind it (1 = completely: opaque)
  snow: 0.3, // how bright the static is (0-1)
  grain: 2, // px per grain of static (bigger is coarser)
};

export function createIntro(parent = document.body) {
  const canvas = document.createElement('canvas');
  canvas.id = 'intro';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.display = 'none';
  parent.append(canvas);
  const ctx = canvas.getContext('2d');

  // a few tiles of soft grey noise; each frame shows one at a random offset, so it shimmers
  const tiles = Array.from({ length: 4 }, () => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const n = c.getContext('2d');
    const img = n.createImageData(256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 70 + Math.random() * 120;
      img.data[i + 3] = 255;
    }
    n.putImageData(img, 0, 0);
    return c;
  });
  let patterns = null;

  let wasWaiting = null;
  let fading = null; // s since the press
  let uiShown = true;

  function size() {
    const w = window.innerWidth, h = window.innerHeight;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      patterns = null;
    }
  }

  function setUi(on) {
    if (on === uiShown) return;
    uiShown = on;
    document.body.classList.toggle('ui-hidden', !on);
  }

  function draw() {
    const W = canvas.width, H = canvas.height, g = INTRO.grain;
    if (!patterns) patterns = tiles.map((c) => ctx.createPattern(c, 'repeat'));
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = `rgba(0,0,0,${INTRO.dim})`;
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.globalAlpha = INTRO.snow;
    ctx.scale(g, g);
    ctx.translate(-Math.random() * 256, -Math.random() * 256);
    ctx.fillStyle = patterns[(Math.random() * tiles.length) | 0];
    ctx.fillRect(0, 0, W / g + 256, H / g + 256);
    ctx.restore();
  }

  return {
    update(state, dt, controls = {}) {
      const waiting = state.intro === 'waiting';
      if (waiting && wasWaiting !== true) {
        // (back to) the first screen
        fading = null;
        canvas.style.display = '';
        canvas.style.opacity = '1';
        setUi(false);
      } else if (!waiting && wasWaiting === true) fading = 0; // just pressed
      wasWaiting = waiting;

      if (waiting || fading !== null) {
        size();
        draw();
      }
      if (fading !== null) {
        fading += dt;
        const k = Math.max(0, 1 - fading / INTRO.fade);
        canvas.style.opacity = String(k * k * (3 - 2 * k)); // eased
        if (fading >= INTRO.fade) {
          fading = null;
          canvas.style.display = 'none';
        }
        return;
      }
      // the readouts come in once the visitor first moves
      if (!state.intro && !uiShown && (state.ship.throttle > 0.02 || controls.pitch || controls.yaw)) setUi(true);
    },
  };
}
