// Lock-on debug: draws how the candidate is chosen, and a menu to tune it live.
//
// Overlay (centred on the crosshair):
//   dashed circle   the largest lock radius anything can have (TARGET.cone)
//   dotted circle   how far off the crosshair a lock is kept once made (TARGET.keep)
//   per object      its lock zone: its disc plus its lock radius. The crosshair has to be inside a zone
//                   for that object to be lockable; where zones overlap, the lowest score wins.
//                   green = picked, yellow = lockable, grey = crosshair outside its zone,
//                   red x = can't be seen from here (too small, too faint or too far), never picked.
// Menu: sliders for the TARGET settings, overlay switches, and the top candidates with their numbers.

import { TARGET, fmtDist } from '../sim/target.js';

const DEG = Math.PI / 180;
const COL = {
  picked: '125, 255, 160',
  eligible: '255, 211, 107',
  outside: '150, 172, 195',
  unseen: '255, 107, 107',
};

// [key in TARGET, label, min, max, step, to slider, from slider, format]
const deg = [(v) => v / DEG, (v) => v * DEG, (v) => `${(v / DEG).toFixed(2)}°`];
const log10 = [(v) => Math.log10(v), (v) => Math.pow(10, v), (v) => v.toPrecision(2)];
const plain = [(v) => v, (v) => v, (v) => v.toFixed(2)];
const SLIDERS = [
  ['minSeen', 'min on-screen bright.', 0.02, 0.6, 0.01, ...plain],
  ['cone', 'max lock radius', 2, 25, 0.5, ...deg],
  ['reachMin', 'min lock radius', 0.2, 6, 0.1, ...deg],
  ['soft', 'crosshair slack', 0, 3, 0.05, ...deg],
  ['sticky', 'stickiness', 1, 2.5, 0.05, ...plain],
  ['keep', 'keep lock within', 5, 40, 1, ...deg],
  ['sizeMin', 'smallest visible', 0.01, 0.5, 0.01, ...deg],
  ['sizeFull', 'full-radius size', 0.5, 15, 0.25, ...deg],
  ['minFlux', 'faintest star', -6, -2, 0.1, ...log10],
  ['fluxFull', 'full-radius star', 1, 5, 0.1, ...log10],
  ['distPow', 'prefer nearer', 0, 1, 0.05, ...plain],
];

export function createLockDebug(parent = document.body) {
  const canvas = document.createElement('canvas');
  canvas.id = 'lockdbg-canvas';
  const ctx = canvas.getContext('2d');

  const panel = document.createElement('div');
  panel.id = 'lockdbg-panel';
  panel.innerHTML = `
    <div class="ld-head">lock-on debug <span class="ld-hint">D hides all text</span></div>
    <label><input type="checkbox" data-opt="overlay" checked> overlay</label>
    <label><input type="checkbox" data-opt="unseen" checked> unseen (red x)</label>
    <label><input type="checkbox" data-opt="labels" checked> labels</label>
    <div class="ld-sliders"></div>
    <div class="ld-reset"><button type="button">reset</button></div>
    <pre class="ld-table"></pre>`;
  parent.append(canvas, panel);

  const opts = { overlay: true, unseen: true, labels: true };
  for (const box of panel.querySelectorAll('input[type=checkbox]')) {
    box.addEventListener('change', () => {
      opts[box.dataset.opt] = box.checked;
      box.blur(); // so space / arrows go back to flying
    });
  }

  const defaults = { ...TARGET };
  const sliders = panel.querySelector('.ld-sliders');
  const rows = SLIDERS.map(([key, label, min, max, step, to, from, fmt]) => {
    const row = document.createElement('label');
    row.className = 'ld-row';
    row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><output></output>`;
    const input = row.querySelector('input');
    const out = row.querySelector('output');
    const sync = () => {
      input.value = to(TARGET[key]);
      out.textContent = fmt(TARGET[key]);
    };
    input.addEventListener('input', () => {
      TARGET[key] = from(Number(input.value));
      out.textContent = fmt(TARGET[key]);
    });
    input.addEventListener('change', () => input.blur());
    sliders.appendChild(row);
    sync();
    return sync;
  });
  panel.querySelector('.ld-reset button').addEventListener('click', (e) => {
    Object.assign(TARGET, defaults);
    rows.forEach((sync) => sync());
    e.target.blur();
  });
  const table = panel.querySelector('.ld-table');

  let visible = true;
  let tick = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);
  resize();

  function circle(x, y, r, rgb, a, width = 1, dash = null) {
    ctx.beginPath();
    ctx.setLineDash(dash || []);
    ctx.lineWidth = width;
    ctx.strokeStyle = `rgba(${rgb}, ${a})`;
    ctx.arc(x, y, Math.max(r, 0.5), 0, 2 * Math.PI);
    ctx.stroke();
  }
  function cross(x, y, s, rgb, a) {
    ctx.setLineDash([]);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = `rgba(${rgb}, ${a})`;
    ctx.beginPath();
    ctx.moveTo(x - s, y - s);
    ctx.lineTo(x + s, y + s);
    ctx.moveTo(x + s, y - s);
    ctx.lineTo(x - s, y + s);
    ctx.stroke();
  }
  function text(str, x, y, rgb, a = 0.9) {
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.strokeText(str, x, y);
    ctx.fillStyle = `rgba(${rgb}, ${a})`;
    ctx.fillText(str, x, y);
  }
  const short = (s) => (s.length > 28 ? s.slice(0, 27) + '…' : s);

  function draw(state, view) {
    const W = window.innerWidth, H = window.innerHeight;
    ctx.clearRect(0, 0, W, H);
    if (!opts.overlay) return;
    const ppr = H / (2 * Math.tan((view.fov * DEG) / 2)); // CSS px per radian at the centre
    const cx = W / 2, cy = H / 2;
    circle(cx, cy, TARGET.cone * ppr, '200, 220, 240', 0.45, 1, [6, 5]);
    circle(cx, cy, TARGET.keep * ppr, '200, 220, 240', 0.25, 1, [1, 5]);
    text(`max lock radius ${(TARGET.cone / DEG).toFixed(1)}°`, cx + TARGET.cone * ppr * 0.72 + 4, cy - TARGET.cone * ppr * 0.72, '200, 220, 240', 0.6);
    text(`lock kept within ${(TARGET.keep / DEG).toFixed(0)}°`, cx + TARGET.keep * ppr * 0.72 + 4, cy - TARGET.keep * ppr * 0.72, '200, 220, 240', 0.45);
    // crosshair
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(220, 235, 255, 0.8)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - 7, cy);
    ctx.lineTo(cx + 7, cy);
    ctx.moveTo(cx, cy - 7);
    ctx.lineTo(cx, cy + 7);
    ctx.stroke();

    const report = state.lockReport || [];
    let labels = 0;
    // Only the best few get zones and labels (report is sorted by score); the rest are just dots.
    const zoned = new Set();
    let nEl = 0, nOut = 0;
    for (const e of report) {
      if (e.status === 'picked' || (e.status === 'eligible' && nEl++ < 12) || (e.status === 'outside' && nOut++ < 6)) zoned.add(e);
    }
    // Draw back to front: unseen, outside, eligible, picked on top.
    const order = { unseen: 0, outside: 1, eligible: 2, picked: 3 };
    const sorted = [...report].sort((a, b) => order[a.status] - order[b.status]);
    for (const e of sorted) {
      const p = view.project(state.ship.pos, e.pos, e.rel);
      if (!p) continue;
      const [x, y] = p;
      const rgb = COL[e.status];
      if (e.status === 'unseen') {
        if (!opts.unseen) continue;
        cross(x, y, 3, rgb, 0.7);
        continue;
      }
      const disc = e.alpha * ppr;
      const zone = (e.alpha + e.reach) * ppr;
      const strong = e.status === 'picked';
      if (!zoned.has(e)) {
        ctx.fillStyle = `rgba(${rgb}, 0.5)`;
        ctx.fillRect(x - 1, y - 1, 2, 2);
        continue;
      }
      if (strong) {
        ctx.fillStyle = `rgba(${rgb}, 0.07)`;
        ctx.beginPath();
        ctx.arc(x, y, zone, 0, 2 * Math.PI);
        ctx.fill();
      }
      circle(x, y, zone, rgb, strong ? 0.95 : e.status === 'eligible' ? 0.6 : 0.22, strong ? 1.6 : 1);
      if (disc > 2) circle(x, y, disc, rgb, strong ? 0.8 : 0.4, 1, [2, 3]);
      else {
        ctx.fillStyle = `rgba(${rgb}, ${strong ? 1 : 0.7})`;
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
      if (strong) {
        // From the crosshair to the nearest edge of the disc: the "offset" being scored.
        const dx = x - cx, dy = y - cy, L = Math.hypot(dx, dy);
        if (L > disc + 2) {
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = `rgba(${rgb}, 0.8)`;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(x - (dx / L) * disc, y - (dy / L) * disc);
          ctx.stroke();
        }
      }
      if (opts.labels && (strong || (e.status === 'eligible' && labels < 5))) {
        if (!strong) labels++;
        // (the picked one sits under the reticle's own label, so put its numbers below it)
        const str = `${short(e.label)}  ${fmtDist(e.d)}  score ${e.score.toFixed(2)}`;
        if (strong) text(str, x - 30, y + 30, rgb, 1);
        else text(str, x + 6, y - 6, rgb, 0.75);
      }
    }
  }

  function updateTable(state) {
    const report = state.lockReport || [];
    const head = '    name                    dist          size°  seen   vis lock r°   off°   score';
    const lines = report.slice(0, 10).map((e) => {
      const tag = { picked: ' ▶ ', eligible: ' · ', outside: '   ', unseen: ' x ' }[e.status];
      const sc = Number.isFinite(e.score) ? e.score.toFixed(2) : e.vis < 0 ? 'unseen' : 'out';
      return (
        tag +
        ' ' + (e.label.length > 22 ? e.label.slice(0, 21) + '…' : e.label).padEnd(22) +
        ' ' + fmtDist(e.d).padEnd(13) +
        ' ' + (e.alpha / DEG).toPrecision(2).padStart(6) +
        ' ' + (e.seen === null || e.seen === undefined ? '  —' : e.seen.toFixed(2)).padStart(5) +
        ' ' + (e.vis < 0 ? '  — ' : e.vis.toFixed(2)).padStart(5) +
        ' ' + (e.reach / DEG).toFixed(1).padStart(7) +
        ' ' + (e.off / DEG).toFixed(1).padStart(6) +
        ' ' + sc.padStart(7)
      );
    });
    const level = state.scale?.level ?? '-';
    table.textContent = [`level: ${level}   considered: ${report.length}${report.length >= 120 ? '+' : ''}`, head, ...lines].join('\n');
  }

  return {
    get wantsReport() {
      return visible;
    },
    setVisible(v) {
      visible = v;
      if (!v) ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    update(state, view) {
      if (!visible) return;
      draw(state, view);
      if (tick++ % 6 === 0) updateTable(state); // the table only needs to be readable
    },
  };
}
