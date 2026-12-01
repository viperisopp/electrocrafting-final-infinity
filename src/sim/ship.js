// Heading from pitch/yaw, a slow logistic throttle, and speed mapped onto the region's speed range.
//
// Every region has a floor (slowest cruising speed: explore what's around you at that scale) and a
// cap (top speed: cross the whole thing). Throttle 0..1 sweeps between them on a log scale,
//   speed = floor * (cap / floor) ^ throttle
// so a range of 1 ly/s .. 4000 ly/s inside a galaxy feels as smooth as 1e6 .. 2.5e7 ly/s in a void.
// Holding the button grows the throttle logistically: a slow start, the steepest change at the
// inflection point INFLECT_S seconds in, then levelling off at the cap about as long again later.

import { translate } from './coords.js';
import { qMul, qAxisAngle, qNormalize, qRotate } from './vec.js';

const T0 = 0.02; // throttle the instant the button goes down (speed ~ floor)
export const INFLECT_S = 10; // seconds of holding until the inflection point (throttle 0.5)
const ACCEL = Math.log((1 - T0) / T0) / INFLECT_S; // logistic rate that puts the inflection there
const DECAY = 0.4; // how fast throttle bleeds off after release (1/s): eases down over ~10 s, then coasts to a stop
const CAP_RISE = 1.5; // how fast the range may grow when leaving a region (1/s, in log space)

export function createShip(pos, q = [0, 0, 0, 1]) {
  return { pos, q, throttle: 0, cap: 0, floor: 0, speed: 0 };
}

export function forward(ship) {
  return qRotate(ship.q, [0, 0, -1]);
}

// Shrinking is immediate (braking into a smaller region); growing is eased (leaving one).
function ease(cur, target, dt) {
  if (!cur || target < cur) return target;
  return Math.exp(Math.log(cur) + (Math.log(target) - Math.log(cur)) * (1 - Math.exp(-CAP_RISE * dt)));
}

// controls: { pitch, yaw } are angle changes this frame in radians; button is held state.
// ramp: how much faster than usual the throttle builds (sim.js speeds it up inside planetary systems).
export function updateShip(ship, dt, controls, regionCap, regionFloor = regionCap / 50, ramp = 1) {
  if (controls.yaw) ship.q = qMul(ship.q, qAxisAngle(0, 1, 0, -controls.yaw));
  if (controls.pitch) ship.q = qMul(ship.q, qAxisAngle(1, 0, 0, controls.pitch));
  ship.q = qNormalize(ship.q);

  if (controls.button) {
    if (ship.throttle < T0) ship.throttle = T0;
    ship.throttle += ramp * ACCEL * ship.throttle * (1 - ship.throttle) * dt;
  } else {
    ship.throttle *= Math.exp(-DECAY * dt);
    if (ship.throttle < 1e-4) ship.throttle = 0;
  }

  ship.cap = ease(ship.cap, regionCap, dt);
  ship.floor = Math.min(ease(ship.floor, regionFloor, dt), ship.cap);

  const T = ship.throttle;
  let speed = T > 0 ? ship.floor * Math.pow(ship.cap / ship.floor, T) : 0;
  if (T < T0) speed *= T / T0; // after release: coast from the floor down to a stop
  ship.speed = speed;
  const f = forward(ship);
  const step = ship.speed * dt;
  translate(ship.pos, f[0] * step, f[1] * step, f[2] * step);
}
