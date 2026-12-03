// The intro conversation on screen (sim/dialogue.js has the rules, data/intro.json the words). Each line is
// only heard: its recording plays (public/voice/intro/, m4a or mp3), and when it's done the choices come
// up low in the view, small white text like the hints, the selected one marked with the hint's diamond.
// A press fills the diamond, the others fade, and he answers.
//
// Until a line is recorded, its words show instead (dim, centred), for as long as they'd take to say,
// so the whole conversation can be tried before anything is recorded.

export const DIALOGUE_UI = {
  firstDelay: 2.2, // s after the first press before he speaks (space fading in through the static)
  gap: 0.5, // s after a line before the choices (or the next line)
  wordsPerSecond: 2.4, // for a line not recorded yet: how long its words stay up
};

const el = (tag, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

export function createDialogue(parent = document.body) {
  const box = el('div');
  box.id = 'dialogue';
  box.setAttribute('aria-live', 'polite');
  const caption = el('p', 'dl-caption');
  const list = el('ol', 'dl-choices');
  box.append(caption, list);
  parent.append(box);

  const audio = new Audio();
  audio.preload = 'auto';

  let shown = null; // the node on screen
  let wait = 0; // s until the current line counts as said
  let phase = 'idle'; // 'delay' | 'speaking' | 'caption' | 'gap' | 'choosing'
  let rows = [];

  function play(name, onMissing) {
    const tries = ['.m4a', '.mp3'];
    const next = () => {
      const ext = tries.shift();
      if (!ext) {
        audio.onerror = null;
        return onMissing();
      }
      audio.src = name + ext;
      audio.currentTime = 0;
      // Sound not allowed yet (Chrome blocks it until a click or key on the page, and the Pico's button
      // doesn't count): show the words instead, so it never waits forever for a line that can't play.
      audio.play().catch((err) => {
        if (err.name !== 'NotAllowedError') return; // (AbortError: just the switch to the next format)
        audio.onerror = null;
        onMissing();
      });
    };
    audio.onerror = next;
    next();
  }

  function speak(node) {
    phase = 'speaking';
    caption.classList.remove('shown');
    const missing = () => {
      phase = 'caption';
      caption.textContent = node.line;
      caption.classList.add('shown');
      wait = 1 + node.line.split(/\s+/).length / DIALOGUE_UI.wordsPerSecond;
    };
    if (node.audio) play(node.audio, missing);
    else missing();
  }

  audio.addEventListener('ended', () => {
    if (phase === 'speaking') {
      phase = 'gap';
      wait = DIALOGUE_UI.gap;
    }
  });

  function showChoices(node) {
    list.replaceChildren();
    rows = node.choices.map((c) => {
      const li = el('li', 'dl-choice');
      const mark = el('span', 'dl-mark');
      mark.setAttribute('aria-hidden', 'true');
      const t = el('span', 'dl-text');
      t.textContent = c.text;
      li.append(mark, t);
      list.append(li);
      return li;
    });
    list.classList.remove('picked');
    list.classList.add('shown');
  }

  // the pick: its diamond fills, the rest fade, then the list goes
  function picked(index) {
    rows.forEach((r, i) => r.classList.toggle('chosen', i === index));
    list.classList.add('picked');
    setTimeout(() => list.classList.remove('shown'), 450);
  }

  function stop() {
    audio.pause();
    audio.onerror = null;
    caption.classList.remove('shown');
    list.classList.remove('shown');
    box.classList.remove('open');
    shown = null;
    phase = 'idle';
  }

  return {
    update(state, dt) {
      const d = state.dialogue;
      if (!d) {
        if (shown) stop();
        return;
      }
      box.classList.add('open');
      if (d.id !== shown) {
        const first = shown === null;
        if (!first && d.last) picked(d.last.index);
        shown = d.id;
        caption.classList.remove('shown');
        if (first) {
          phase = 'delay';
          wait = DIALOGUE_UI.firstDelay;
        } else speak(d.node);
      }
      if (phase === 'delay' && (wait -= dt) <= 0) speak(d.node);
      else if (phase === 'caption' && (wait -= dt) <= 0) {
        caption.classList.remove('shown');
        phase = 'gap';
        wait = DIALOGUE_UI.gap;
      } else if (phase === 'gap' && (wait -= dt) <= 0) {
        phase = d.node.choices ? 'choosing' : 'done';
        if (d.node.choices) showChoices(d.node);
        d.ready = true;
      }
      if (phase === 'choosing') rows.forEach((r, i) => r.classList.toggle('selected', i === d.index));
    },
  };
}
