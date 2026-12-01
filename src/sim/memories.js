// Memories: the list from data/memories.json, and which ones have been found.
// Each is a clue to the way home, a scrapbook page: { id, event, n, title, notes, photos, audio }, where
// event is the kind of event that returns it (director.js), photos are [{ src, label, credit }] and src /
// audio are paths served from public/. Each comes back once. An entry without an event (or an event with
// no entry of its own) is handed out in list order instead.

export function createMemories(list = []) {
  return { list, unlocked: new Set() };
}

export function unlock(memories, id) {
  if (memories.unlocked.has(id)) return false;
  memories.unlocked.add(id);
  return true;
}

// The next memory not yet found, or null once they all are.
export function nextMemory(memories) {
  return memories.list.find((m) => !memories.unlocked.has(m.id)) || null;
}

// The memory an event of this kind returns: its own clue (null if that's already found), or, for a kind
// with no clue of its own, the next one without an event.
export function memoryFor(memories, kind) {
  const own = memories.list.filter((m) => m.event === kind);
  if (own.length) return own.find((m) => !memories.unlocked.has(m.id)) || null;
  return memories.list.find((m) => !m.event && !memories.unlocked.has(m.id)) || null;
}
