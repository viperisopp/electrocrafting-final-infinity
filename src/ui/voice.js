// The voice of the ship's years (the intro conversation is ui/dialogue.js): a line as health falls past each mark, one as the life ends, and one as the next begins. Recorded files go in
// public/voice/ (m4a, or mp3), named below without the extension (docs/voiceover-scripts.md has the
// age lines' words); any that aren't there yet are simply skipped. A line due while a memory's voice-over is playing waits
// until the memory is closed, so the two never talk over each other.

export const AGE_LINES = [
  { key: 'age-1', below: 0.75, src: 'voice/age-1-greying' },
  { key: 'age-2', below: 0.4, src: 'voice/age-2-slowing' },
  { key: 'age-3', below: 0.15, src: 'voice/age-3-last-years' },
];
export const END_LINE = 'voice/age-4-goodbye'; // as the view goes dark (old age)
export const NEW_LIFE_LINE = 'voice/age-5-again'; // as the new life fades in

export function createVoice() {
  const audio = new Audio();
  audio.preload = 'auto';
  let said = new Set();
  let run = null;
  let queued = null;
  let ending = null; // the phase of the last old-age ending seen

  let speaking = false;
  audio.addEventListener('playing', () => (speaking = true));
  audio.addEventListener('pause', () => (speaking = false));
  audio.addEventListener('ended', () => (speaking = false));

  // Play a line: name.m4a, or name.mp3 if there's no m4a. (Missing, or autoplay blocked: silence.)
  function say(name) {
    const tries = ['.m4a', '.mp3'];
    const next = () => {
      const ext = tries.shift();
      if (!ext) return (audio.onerror = null);
      audio.src = name + ext;
      audio.currentTime = 0;
      audio.play().catch(() => {});
    };
    audio.onerror = next;
    next();
  }

  return {
    update(state) {
      state.speaking = speaking; // (the tutorial hints wait while a line is speaking)
      if (state.run !== run) {
        run = state.run;
        said = new Set();
        queued = null;
      }
      if (state.intro) {
        if (!audio.paused) audio.pause(); // (the first screen, or the intro conversation: not now)
        return;
      }
      const sw = state.swallow;
      if (sw && sw.cause === 'age') {
        if (sw.phase !== ending) {
          ending = sw.phase;
          say(sw.phase === 'in' ? END_LINE : NEW_LIFE_LINE);
        }
        return;
      }
      ending = null;
      if (sw) return;
      for (const l of AGE_LINES) {
        if (state.health < l.below && !said.has(l.key)) {
          said.add(l.key);
          queued = l.src; // (if several are passed at once, only the latest is said)
        }
      }
      if (queued && !state.memory && !speaking) {
        say(queued);
        queued = null;
      }
    },
  };
}
