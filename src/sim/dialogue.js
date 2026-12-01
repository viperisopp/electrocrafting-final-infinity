// The intro conversation (data/intro.json): after the first press, the voice speaks to the visitor, and
// at a few points offers them a choice of what to say back. A knob moves through the choices, a press
// picks one, and he answers it; the branches all come back together, so every visitor hears the same
// terms. Nothing moves and no time passes until he's finished: the life (and Earth's calendar) starts
// when he lets you go.
//
// The sim doesn't know how long a line is: the UI (ui/dialogue.js) plays it and sets `ready` once it's
// done. Then a node with choices waits for a pick; one without goes straight on to `next`.

import { MENU } from './memoryMenu.js';

export const DIALOGUE = {
  settle: 0.4, // s after the choices appear before a press counts (so a press under way doesn't)
};

export function startDialogue(script) {
  const d = { script, id: null, node: null, ready: false, readyAt: null, index: 0, acc: 0, turning: false, path: [], last: null };
  go(d, script.start);
  return d;
}

// One frame of the conversation. Returns true when it's over.
export function updateDialogue(d, controls, pressed, clock) {
  if (!d.ready) return false;
  if (d.readyAt === null) d.readyAt = clock;
  const n = d.node;
  if (!n.choices) return n.end || !n.next ? true : (go(d, n.next), false);

  const turn = (controls.yaw || 0) - (controls.pitch || 0); // right or down: the next choice
  if (turn) {
    if (!d.turning) {
      d.acc = 0;
      step(d, Math.sign(turn));
    } else {
      d.acc += turn;
      while (Math.abs(d.acc) >= MENU.step) {
        step(d, Math.sign(d.acc));
        d.acc -= Math.sign(d.acc) * MENU.step;
      }
    }
    d.turning = true;
  } else d.turning = false;

  if (pressed && clock - d.readyAt > DIALOGUE.settle) {
    const c = n.choices[d.index];
    d.path.push(`${d.id}:${d.index}`);
    d.last = { id: d.id, index: d.index }; // (the UI shows the pick a moment longer)
    go(d, c.next);
  }
  return false;
}

function go(d, id) {
  const n = d.script.nodes[id];
  if (!n) throw new Error(`intro dialogue: no node "${id}"`);
  Object.assign(d, { id, node: n, ready: false, readyAt: null, index: 0, acc: 0 });
}

function step(d, dir) {
  d.index = Math.max(0, Math.min(d.node.choices.length - 1, d.index + dir));
}
