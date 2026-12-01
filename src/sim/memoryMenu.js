// The memories menu: once a memory has come back, a double tap of the button opens a list of every
// clue, found or not, with "exit" at the end. A knob moves through it; a press opens the one selected
// (its page again, then back to the list), or does nothing on one not found yet, or closes the list on
// "exit". The ship waits while it's open (like a memory), and Earth's calendar runs on.

export const MENU = {
  tap: 0.3, // s: a press shorter than this is a tap...
  gap: 0.45, // ...and two taps this close together (release to press) are a double tap
  step: 0.09, // radians of knob turn per step through the list (a turn from rest steps at once)
};

// What the list holds: the clues in order (found or not), then "exit".
export function menuItems(memories) {
  const clues = memories.list.filter((m) => m.n).sort((a, b) => a.n - b.n);
  return [
    ...clues.map((m) => ({ id: m.id, n: m.n, title: m.title, have: memories.unlocked.has(m.id) })),
    { id: 'exit', exit: true },
  ];
}

export function openMenu(state) {
  const items = menuItems(state.memories);
  const first = items.findIndex((x) => x.have);
  state.menu = { items, index: Math.max(0, first), acc: 0, turning: false, openedAt: state.clock };
  state.ship.throttle = 0;
  state.ship.speed = 0;
}

// Watch the button for a double tap. Call every frame with the raw button (before anything eats it).
// Returns true on the second tap of a double tap.
export function doubleTap(taps, button, clock) {
  let fired = false;
  if (button && !taps.held) taps.downAt = clock;
  if (!button && taps.held) {
    if (clock - taps.downAt < MENU.tap) {
      if (clock - taps.lastTap < MENU.gap + MENU.tap) {
        fired = true;
        taps.lastTap = -1e9;
      } else taps.lastTap = clock;
    } else taps.lastTap = -1e9;
  }
  taps.held = button;
  return fired;
}

// The events' names, for "from the ..." on a page opened again.
const LABELS = { blackhole: 'black hole', rogue: 'rogue planet', collision: 'colliding galaxies', goldilocks: 'goldilocks planet' };

// One frame with the menu open: the knobs move the selection; a press acts on it. Returns the memory to
// show again, if one was chosen.
export function updateMenu(state, controls, pressed) {
  const menu = state.menu;
  const turn = (controls.yaw || 0) - (controls.pitch || 0); // right or down: further down the list
  if (turn) {
    if (!menu.turning) {
      menu.acc = 0;
      move(menu, Math.sign(turn));
    } else {
      menu.acc += turn;
      while (Math.abs(menu.acc) >= MENU.step) {
        move(menu, Math.sign(menu.acc));
        menu.acc -= Math.sign(menu.acc) * MENU.step;
      }
    }
    menu.turning = true;
  } else menu.turning = false;

  if (!pressed || state.clock - menu.openedAt < 0.3) return null;
  const it = menu.items[menu.index];
  if (it.exit) {
    state.menu = null;
    state.buttonLatch = true;
    return null;
  }
  if (!it.have) {
    menu.denied = state.clock; // (not found yet: the UI gives a small shake)
    return null;
  }
  const m = state.memories.list.find((x) => x.id === it.id);
  return m ? { ...m, event: LABELS[m.event] || m.event } : null;
}

function move(menu, dir) {
  menu.index = Math.max(0, Math.min(menu.items.length - 1, menu.index + dir));
}
