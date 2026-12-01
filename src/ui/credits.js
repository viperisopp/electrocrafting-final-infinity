// Photo credits: every clue photo's source and licence, on one screen (the clue pages themselves don't
// carry them). P on the keyboard shows / hides it, for a curator or anyone who asks; the full list,
// with links, is also in public/hints/CREDITS.md (for a wall label).

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export function createCredits(memories, parent = document.body) {
  const box = el('section');
  box.id = 'credits';
  box.setAttribute('aria-label', 'Photo credits');
  box.append(el('h2', 'credits-title', 'Photo credits'));
  const list = el('div', 'credits-list');
  for (const m of memories.filter((x) => x.photos && x.photos.length).sort((a, b) => a.n - b.n)) {
    const group = el('div', 'credits-group');
    group.append(el('h3', '', `${m.n} · ${m.title}`));
    const dl = el('dl');
    for (const p of m.photos) dl.append(el('dt', '', p.label), el('dd', '', p.credit));
    group.append(dl);
    list.append(group);
  }
  box.append(list);
  parent.append(box);
  let open = false;
  return {
    toggle(on = !open) {
      open = on;
      box.classList.toggle('open', open);
    },
  };
}
