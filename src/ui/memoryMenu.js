// The memories menu on screen (sim/memoryMenu.js). Top left, once a memory has come back: "open memory"
// with two small diamonds before it (two presses: a double tap). Opened, a list drops down beneath it:
// every clue in order, the ones found by name, the rest locked, then "exit". The selected row carries
// the hint's selected diamond; a press on a locked row gives it a small shake.

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export function createMemoryMenu(parent = document.body) {
  const root = el('nav');
  root.id = 'memmenu';
  root.setAttribute('aria-label', 'Memories');
  const head = el('div', 'mm-head');
  const taps = el('span', 'mm-taps');
  taps.setAttribute('aria-hidden', 'true');
  taps.append(el('span', 'mm-tap'), el('span', 'mm-tap'));
  head.append(taps, el('span', 'mm-label', 'open memory'));
  const list = el('ol', 'mm-list');
  list.setAttribute('role', 'listbox');
  root.append(head, list);
  parent.append(root);

  let rows = [];
  let key = '';
  let lastDenied = null;
  return {
    update(state) {
      const have = state.memories?.unlocked.size > 0;
      const menu = state.menu;
      root.classList.toggle('shown', !!have && !state.swallow && !state.intro);
      root.classList.toggle('open', !!menu && !state.memory);
      if (!menu) {
        key = '';
        return;
      }
      // (re)build the rows when what's in them changes
      const k = menu.items.map((x) => `${x.id}:${x.have ? 1 : 0}`).join('|');
      if (k !== key) {
        key = k;
        list.replaceChildren();
        rows = menu.items.map((it) => {
          const li = el('li', `mm-item${it.exit ? ' exit' : it.have ? '' : ' locked'}`);
          li.setAttribute('role', 'option');
          const mark = el('span', 'mm-mark');
          mark.setAttribute('aria-hidden', 'true');
          li.append(mark);
          if (it.exit) li.append(el('span', 'mm-title', 'exit'));
          else {
            li.append(el('span', 'mm-n', String(it.n)), el('span', 'mm-title', it.have ? it.title : 'locked'));
          }
          list.append(li);
          return li;
        });
      }
      rows.forEach((li, i) => {
        const on = i === menu.index;
        li.classList.toggle('selected', on);
        li.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      if (menu.denied && menu.denied !== lastDenied) {
        lastDenied = menu.denied;
        const li = rows[menu.index];
        li.classList.remove('denied');
        void li.offsetWidth; // (restart the shake)
        li.classList.add('denied');
      }
    },
  };
}
