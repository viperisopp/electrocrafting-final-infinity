// The lock, kept quiet: the crosshair's bars slide away as it rests on something, leaving its centre dot
// on the target (hud.js). This is only the dev text beside the target (name, distance, arrival time;
// hidden with D), plus a short "arrived" note when the ship drops out at a destination.

import { fmtDist, TARGET } from '../sim/target.js';

export function createTargetHud(parent = document.body) {
  const ring = document.createElement('div');
  ring.id = 'target';
  const label = document.createElement('div');
  label.className = 'target-label';
  const sub = document.createElement('div');
  sub.className = 'target-sub';
  ring.append(label, sub);
  const note = document.createElement('div');
  note.id = 'arrived';
  parent.append(ring, note);

  return {
    update(state, view) {
      const locked = state.target;
      const t = locked || state.candidate;
      const p = t && view.project(state.ship.pos, t.pos, t.body ? t.rel : null);
      if (!p) ring.style.display = 'none';
      else {
        ring.style.display = '';
        ring.style.transform = `translate(${p[0]}px, ${p[1]}px)`;
        ring.classList.toggle('locked', !!locked);
        // Arrival time while flying to a lock: at the current speed until the arrival cap (arriveK x
        // distance to go) takes over, then every e-fold of the remaining distance takes 1/arriveK s,
        // down to the drop-out at a tenth of the standoff.
        const togo = t.d - (t.standoff || 0);
        const v = state.ship.speed, k = TARGET.arriveK;
        let eta = 0;
        // Only once at (near) the approach's top speed: while thrust is still building it would overestimate.
        const top = Math.min(state.ship.cap || Infinity, k * togo);
        if (locked && t.kind !== 'supercluster' && state.ship.throttle > 0 && v >= 0.8 * top && togo > 0) {
          const brakeAt = Math.min(togo, v / k); // distance to go when braking starts
          eta = Math.ceil((togo - brakeAt) / v + Math.max(0, Math.log(brakeAt / (0.1 * t.standoff)) / k));
        }
        label.textContent = `${t.label} · ${fmtDist(t.d)}`;
        sub.textContent = eta ? `arriving in ${eta < 90 ? `${eta} s` : `${Math.round(eta / 60)} min`}` : '';
      }
      const since = state.elapsed - state.arrivedAt;
      if (state.arrived && since < 4) {
        note.textContent = `arrived · ${state.arrived.label}`;
        note.style.opacity = String(Math.min(1, 4 - since));
      } else note.style.opacity = '0';
    },
  };
}
