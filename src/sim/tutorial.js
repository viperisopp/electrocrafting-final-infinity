// Tutorial hints: a few short lines that teach the controls as they become useful, one at a time, each
// once per visitor (they carry over into a new life; the first screen starts them over: sim.toIntro).
// A hint stays until the button is pressed, or for the knob hint, until a knob is turned (ui/hints.js
// draws it, with a diamond for "press"). While it's up the button only dismisses it; the knobs still turn.
// A "hold the button" hint is different: the button flies as usual, and holding it dismisses the hint. Hints wait while a memory is open or a life is
// ending, and leave a gap after one another.
//
// `when(state, tut)` says when each is due. They're tried in order; one that isn't due yet doesn't
// hold back the ones after it, except where `after` says so.

export const HINTS = [
  {
    id: 'press',
    text: 'press the button to dismiss',
    when: (s) => s.elapsed > 4.5, // as the static clears: first, what the diamond means
  },
  {
    id: 'look',
    text: 'turn the knobs to look around',
    after: 'press',
    when: () => true,
    turned: true, // turning a knob dismisses it too (doing it is the point)
  },
  {
    id: 'fly',
    text: 'hold the button to fly',
    after: 'look',
    when: () => true,
    held: true, // holding the button flies straight away and dismisses it (no press-then-hold)
  },
  {
    id: 'lock',
    text: 'locked on · hold the button to fly to it',
    after: 'fly',
    when: (s) => !!s.target,
    held: true,
  },
  {
    id: 'event',
    text: 'something is happening · slow down and keep it in the crosshair',
    after: 'fly',
    when: (s) => {
      const e = s.director?.active;
      return !!e && e.witnessable() && !e.witnessed;
    },
  },
  {
    id: 'memories',
    text: 'double tap the button to open the memories menu',
    after: 'fly',
    when: (s) => s.memories.unlocked.size > 0, // once the first memory is back (and closed)
  },
];

export const TUTORIAL = {
  gap: 1.5, // s between one hint going and the next coming
  hold: 0.6, // s a hint is up before a press can dismiss it (so a press already under way doesn't)
};

export function createTutorial() {
  return { seen: new Set(), quiet: 0 };
}

// Show the next due hint, if any. Called each frame the ship is flying (sim.js).
export function updateTutorial(tut, state, dt) {
  if (state.hint || state.memory || state.menu || state.swallow || state.intro || state.speaking) return; // (speaking: the intro voice, ui/voice.js)
  tut.quiet += dt;
  if (tut.quiet < TUTORIAL.gap) return;
  for (const h of HINTS) {
    if (tut.seen.has(h.id)) continue;
    if (h.after && !tut.seen.has(h.after)) continue;
    if (!h.when(state, tut)) continue;
    state.hint = { id: h.id, text: h.text, at: state.elapsed };
    return;
  }
}

// The knobs turned while a hint is up: dismiss it if it's one that turning answers.
export function hintTurned(tut, state) {
  const h = state.hint;
  return !!h && !!HINTS.find((x) => x.id === h.id)?.turned && dismissHint(tut, state);
}

// Is this hint one that holding the button answers (the button flies as usual while it's up)?
export function hintHeld(state) {
  const h = state.hint;
  return !!h && !!HINTS.find((x) => x.id === h.id)?.held;
}

// The button was pressed while a hint is up: dismiss it if it's been up long enough.
export function dismissHint(tut, state) {
  const h = state.hint;
  if (!h || state.elapsed - h.at < TUTORIAL.hold) return false;
  tut.seen.add(h.id);
  tut.quiet = 0;
  state.hint = null;
  return true;
}
