# Voice-over scripts

The seven clue scripts now live in `docs/audio/`, one file per clue (the scrapbook pages have no text,
so the recordings carry everything). This file keeps the other voice lines.

---

# Voice lines: a life

Each run is one life: somewhere between 80 and 100 years of Earth's calendar (different every run, never
shown). The health readout under the month stays near 100% for most of it, then falls away faster and
faster at the end. These lines play as it falls, and when it runs out. Keep them short (5 to 15
seconds), quieter and closer to the mic than the clues.

Drop them in `public/voice/` with the names given. A line that's due while a clue is playing waits
until the clue is closed.

## 1. Health below 75%
**File:** `age-1-greying.mp3`

> Back home, the people you left are getting older.
>
> So are you.

## 2. Health below 40%
**File:** `age-2-slowing.mp3`

> Everything takes a little longer now.
>
> There isn't as much time as there was. Choose where you go.

## 3. Health below 15%
**File:** `age-3-last-years.mp3`

> Not long now.
>
> If home is out there, it'll have to be soon.

## 4. Health at 0: the view goes dark
**File:** `age-4-goodbye.mp3` · plays over the fade to black (about 12 seconds of dark)

> That was a whole life.
>
> You didn't make it home this time. But you saw things no one on Earth ever will.

## 5. The new life begins
**File:** `age-5-again.mp3` · plays as the view fades back in

> Again.
>
> Somewhere new. Everything you remembered is gone, but you know a little more about the way home.

*Notes: health is 1 − e^((age − lifespan) / 8 years), scaled to 100% at birth and 0 at the end. It's
about 92% twenty years before the end, 71% at ten, 46% at five. Line 4 should fit in the dark: about 4
seconds of fade, then 8 held (LIFE.end in src/sim/sim.js). Lengthen `dark` if the recording runs long.*
