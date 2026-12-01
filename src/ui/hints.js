// A tutorial hint (sim/tutorial.js): one short line of small white text low in the view, a diamond (a
// square turned 45°) before it: press the button. Inside the diamond a smaller filled one marks it as
// selected, breathing while it waits; on the press it grows to fill the diamond and the line fades away.

const el = (tag, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

export function createHints(parent = document.body) {
  const box = el('div');
  box.id = 'hint';
  box.setAttribute('role', 'status');
  box.setAttribute('aria-live', 'polite');
  const text = el('span', 'hint-text');
  const mark = el('span', 'hint-press');
  mark.setAttribute('aria-hidden', 'true');
  box.append(mark, text);
  parent.append(box);

  let shown = null;
  let leaving = null;
  return {
    update(state) {
      const h = state.memory || state.swallow ? null : state.hint;
      if (h && h.id !== shown) {
        clearTimeout(leaving);
        shown = h.id;
        text.textContent = h.text;
        box.classList.remove('pressed');
        box.classList.add('open');
      } else if (!h && shown) {
        shown = null;
        // pressed: the diamond fills, then the line fades
        box.classList.add('pressed');
        leaving = setTimeout(() => box.classList.remove('open'), 220);
      }
    },
  };
}
