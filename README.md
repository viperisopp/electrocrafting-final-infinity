# Get Back to Earth

An interactive art installation about how vast the universe is, and how even that vastness is nothing next to infinity.

Each visitor starts at a random point in the observable universe and steers a ship with a hidden joystick and one button, trying to find Earth. Cosmic events along the way (supernovae, pulsars, black holes, colliding galaxies, quasars, rogue planets) give back fragments of memory, and those fragments hold clues about where home is. A visit lasts about 15 to 25 minutes, and almost no one ever makes it back.

The numbers are real and nothing is exaggerated. A random start lands inside our own supercluster about 1 time in 5.7 million. The point isn't winning: it's to leave with a feel for the scale of the universe, and the knowledge that something this large is still finite.

Inspired by *A Short Stay in Hell* (Steven L. Peck), *Project Hail Mary* (Andy Weir), and [How To Find Earth If You Get Lost In Space](https://www.youtube.com/watch?v=zZ0yxOQyKF0).

Live build: https://viperisopp.github.io/electrocrafting-final-infinity/

## Running it

You need Node.js (version 22 is what CI uses) and Chrome, because the hardware controller uses the Web Serial API.

```sh
npm install      # once
npm run dev      # then open http://localhost:5173/
```

### Show mode (kiosk)

```sh
sh scripts/kiosk.sh            # starts the dev server if needed, opens it full screen
sh scripts/kiosk.sh <url>      # or any other address, e.g. the GitHub Pages build
```

This opens the game in a separate Chrome profile in kiosk mode, with sound allowed to play without a click. Quit with cmd+Q.

### Other commands

```sh
npm test         # simulation tests (Node, no browser)
npm run build    # production build into dist/
npm run preview  # serve the production build locally
```

Every push to `main` builds the site and deploys it to GitHub Pages (`.github/workflows/`).

## Controls

| Input | Joystick controller | Keyboard |
|---|---|---|
| Pitch / yaw | Tilt the stick | Arrow keys (hold Shift for fine turns) |
| Thrust | Hold the button | Hold Space |
| Dismiss a memory or a line of dialogue | Tap the button | Tap Space |
| Skip the intro conversation | Double tap the button | Double tap Space |

Targets lock on by themselves when the crosshair rests on them. Moving the stick cancels the lock.

The screen never shows the distance to Earth. Each start's distance is logged to the browser console only.

### Dev keys

| Key | Action |
|---|---|
| `K` | Connect the controller (pick the Pico in Chrome's port list) |
| `D` | Toggle all debug text |
| `G` / `I` / `C` | Jump to a nearby galaxy / inside one / to a rich cluster |
| `V` | Next galaxy of the same `?type=` |
| `N` | New random start |
| `1`–`7` | Teleport: supercluster, cluster, galaxy, disk, galactic center, star, planet |
| `L` | Lock / release a target by hand |
| `F` | Fullscreen |
| `P` | Photo credits |

### URL options

| Option | Effect |
|---|---|
| `?start=<n>` | Repeat a specific start |
| `?seed=<n>` | Use a different universe (by default every visitor gets the same one) |
| `?jump=galaxy\|inside\|cluster\|supercluster\|planet` | Open at a test viewpoint |
| `?intro=0` / `?intro=1` | Skip or force the intro |
| `?hints=0` | Turn off memory hints |
| `?talk=0` | Turn off the intro dialogue |
| `?debug=1` | Show the debug readout at startup |

## Hardware

A Raspberry Pi Pico 2 running CircuitPython reads an analog joystick module and a thrust button, then sends `x,y,button` lines over USB serial about 100 times a second. The browser reads them with Web Serial (`src/input/serial.js`).

To set it up, copy `firmware/code.py` onto the Pico's `CIRCUITPY` drive as `code.py`.

| Joystick / button | Pico pin |
|---|---|
| GND | GND (pin 38) |
| +5V | **3V3(OUT)** (pin 36): use 3.3 V, not 5 V or VBUS |
| VRx | GP26 / ADC0 (pin 31) |
| VRy | GP27 / ADC1 (pin 32) |
| SW (stick press) | GP15 (pin 20) |
| Thrust button | GP14 (pin 19), with the diagonally opposite leg to GND (pin 18) |

The first time you connect, click **Connect controller** (or press `K`) and pick the Pico. Chrome remembers the choice and reconnects on later visits. Leave the stick alone while it connects, because the first reading is used as its center.

## How it works

The simulation core (`src/sim/`) owns all state and never imports Three.js. Input adapters produce one `controls` object, `sim.update(dt, controls)` advances the world, and the renderer and UI only read `sim.state` once per frame.

```
Keyboard ──┐                                      ┌─> Three.js renderer (src/render/)
           ├─ controls ─> sim.update ─ sim.state ─┤
Pico ──────┘                                      └─> UI overlay (src/ui/)
```

- **Coordinates.** A position is an integer cell (1 million light years per side) plus a local offset. The renderer uses a floating origin, so the camera always sits at (0, 0, 0) and the GPU never sees huge numbers.
- **Random start.** The start is uniform in volume across the 46.5-billion-light-year observable universe, never weighted toward Earth.
- **Seeded universe.** Each cell's contents are generated from a hash of its coordinates and a fixed world seed, so nothing is stored and the universe is the same every time you turn around. A coarser "cosmic web" field places superclusters, filaments and voids, and most cells are empty.
- **Speed.** Thrust follows a logistic curve, and the top speed depends on where you are (solar system, star clump, galaxy, cluster, supercluster or void). Entering a smaller region feels like braking.
- **Director and events.** Space events spawn in and around the galaxies the player explores. Each one unlocks a memory once, and unlocked memories go into a log the player can reopen.

## Project layout

```
src/
  main.js        wires everything together and runs the frame loop
  sim/           simulation: coordinates, universe, ship, director, events, memories, session
  render/        Three.js scene, starfield levels of detail, planets, lensing, event effects
  input/         keyboard.js (dev fallback) and serial.js (Pico over Web Serial)
  ui/            HUD, intro, dialogue, memory overlay and log, hints, credits, debug readouts
data/            intro script and memories
public/          hint images, voice-over and clue audio
docs/            voice-over scripts
firmware/        CircuitPython code for the Pico
scripts/         kiosk launcher and tuning studies
test/            simulation tests
```

`PLAN.md` holds the full design and decision log, and `PRODUCT.md` holds the product brief. Image credits are in `public/hints/CREDITS.md`.
