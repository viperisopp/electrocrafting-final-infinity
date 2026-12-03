// Wires everything together and runs the frame loop:
// input -> controls -> sim.update(dt, controls) -> renderer reads sim.state -> UI.
//
// URL options: ?seed=<world seed>  ?start=<start seed>  ?debug=1 (dev readouts; D toggles)  ?jump=galaxy|inside|cluster|supercluster  ?radii=<distance in galaxy radii for jump=galaxy>
//              ?type=spiral|barred|lenticular|ring|irregular|peculiar|elliptical|dwarf (for jump=galaxy)
//              ?jump=supercluster&kind=dense|spread  park outside a dense or spread-out supercluster (&back=<ly from its centre>)
//              ?jump=planet&ptype=gas|icegiant|terrestrial|ocean|desert|rocky|lava|ice  park beside a planet
//              ?intro=0  skip the first screen (skipped with ?jump unless ?intro=1)   ?hints=0  no tutorial hints   ?talk=0  no intro conversation
//              ?pick=<n> jump to the nth galaxy of that type instead of the nearest (V steps to the next one)

import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import './style.css';
import { createSim, distanceFromEarthLy } from './sim/sim.js';
import { createKeyboard } from './input/keyboard.js';
import { createSerialInput } from './input/serial.js';
import { createRenderer } from './render/scene.js';
import { createDebug } from './ui/debug.js';
import { createTargetHud } from './ui/target.js';
import { createHud } from './ui/hud.js';
import { createMemoryOverlay } from './ui/memoryOverlay.js';
import { createVoice } from './ui/voice.js';
import { createIntro } from './ui/intro.js';
import { createHints } from './ui/hints.js';
import { createCredits } from './ui/credits.js';
import { createMemoryMenu } from './ui/memoryMenu.js';
import memories from '../data/memories.json';
import introScript from '../data/intro.json';
import { createDialogue } from './ui/dialogue.js';
import { createLockDebug } from './ui/lockDebug.js';
import { setVisibilityProbe } from './sim/target.js';

const params = new URLSearchParams(location.search);
const worldSeed = Number(params.get('seed')) || 20261119; // the universe is the same for every visitor
const startSeed = Number(params.get('start')) || (crypto.getRandomValues(new Uint32Array(1))[0] >>> 0);

const sim = createSim({ worldSeed, startSeed, memories, intro: params.get('intro') === '1' || (params.get('intro') !== '0' && !params.get('jump')), hints: params.get('hints') !== '0', dialogue: params.get('talk') === '0' ? null : introScript });
const keyboard = createKeyboard(window);
// The joystick on the Pico (firmware/code.py), over Web Serial. Its turns add to the keyboard's,
// so the dev keys keep working while it's plugged in. K (or the button) connects it the first time;
// after that the browser reconnects to the approved Pico on every reload.
const pad = createSerialInput();
const connectPad = () => {
  if (!navigator.serial) return console.warn('[serial] Web Serial needs Chrome or Edge');
  pad.connect().then(() => padButton.remove()).catch((err) => console.warn('[serial]', err.message));
};
const padButton = document.createElement('button');
padButton.textContent = 'Connect controller';
padButton.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:1000;padding:6px 10px;font:inherit;opacity:0.6;';
padButton.onclick = () => { padButton.blur(); connectPad(); }; // blur so Space (thrust) never re-clicks it
if (navigator.serial) document.body.append(padButton);
pad.autoConnect().then(() => { if (pad.connected) padButton.remove(); }).catch(() => {});
window.addEventListener('keydown', (e) => { if (e.code === 'KeyK' && !e.repeat && !pad.connected) connectPad(); });
const view = createRenderer(document.getElementById('view'), sim.universe);
// Lock-on only offers what's visibly drawn: ask the renderer how bright each candidate looks.
setVisibilityProbe(view.starfield.apparent);
const debug = createDebug(document.body, (action) => handleDev(action));
const targetHud = createTargetHud();
// Where you are (top) and the month on Earth (bottom), as text over the view.
const hud = createHud();
// Events (the witness ring, the ignition flash) and the memories they return.
const memoryOverlay = createMemoryOverlay();
// The lines spoken as you age, and at the end of a life.
const voice = createVoice();
const lockDebug = createLockDebug();
// The first screen: soft static until the first press, then the plain view, readouts hidden.
const intro = createIntro();
// The intro conversation: he speaks, the visitor picks what to say back (?talk=0 skips it).
// Tutorial hints, one at a time, the button dismisses each.
const hints = createHints();
const dialogue = createDialogue();
// Photo credits for the clue pages (P).
const credits = createCredits(memories);
// The memories menu (top left; a double tap opens it).
const memoryMenu = createMemoryMenu();
// D shows / hides the development text (debug readout, lock-on debug, target labels). Hidden unless ?debug=1.
function setText(on) {
  document.body.classList.toggle('no-text', !on);
  debug.setVisible(on);
  lockDebug.setVisible(on);
}
let textOn = params.get('debug') === '1';
setText(textOn);

function logStart(label) {
  const d = distanceFromEarthLy(sim.state.ship.pos);
  console.log(`[start] ${label}: ${(d / 1e9).toFixed(3)} billion ly from Earth (start seed ${startSeed}, world seed ${worldSeed})`);
}
logStart('random start');

let pick = Number(params.get('pick')) || 0;

function handleDev(action) {
  if (action === 'toggleText') return setText((textOn = !textOn));
  if (action === 'credits') return credits.toggle();
  if (action === 'toggleLock') return sim.toggleLock();
  if (action === 'fullscreen') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
    return;
  }
  let result;
  // Teleports, one per level (keys 1-7 or the debug buttons).
  const tp = {
    tpSupercluster: () => sim.devJumpIntoSupercluster(),
    tpCluster: () => sim.devJumpToCluster(0.8),
    tpGalaxy: () => sim.devJumpToGalaxy(false, 1.3, params.get('type')),
    tpDisk: () => sim.devJumpToGalaxy(true, 3, params.get('type')),
    tpCenter: () => sim.devJumpToGalaxy(0.12, 3, params.get('type')),
    tpStar: () => sim.devJumpToStar(),
    tpPlanet: () => sim.devJumpToPlanet(params.get('ptype'), 4),
  }[action];
  if (tp) {
    result = tp();
    console.log(`[dev] ${action}`, result ? 'ok' : '(nothing found nearby)', sim.state.scale?.name ?? '');
    view.starfield.reset();
    return;
  }
  // Events (the debug panel's event buttons): go where one belongs and start it now.
  if (action === 'age') return sim.devAge(6);
  if (action.startsWith('ev:')) {
    result = sim.devEvent(action.slice(3));
    console.log(`[dev] ${action}`, result ? `${result.label} started` : '(nowhere suitable nearby)');
    view.starfield.reset();
    return;
  }
  if (action === 'newStart') {
    sim.newRandomStart();
    logStart('new random start');
  } else if (action === 'jumpGalaxy' || action === 'jumpInside' || action === 'nextGalaxy') {
    if (action === 'nextGalaxy') pick++;
    else if (action === 'jumpGalaxy') pick = Number(params.get('pick')) || 0;
    result = sim.devJumpToGalaxy(action === 'jumpInside', Number(params.get('radii')) || 3, params.get('type'), pick);
    console.log(`[dev] jump to galaxy #${pick}`, result ? `${result.type} (${result.hubble}), radius ${Math.round(result.R)} ly - ${result.traits.desc}` : '(none nearby)');
  } else if (action === 'jumpPlanet') {
    result = sim.devJumpToPlanet(params.get('ptype'), Number(params.get('radii')) || 4);
    console.log('[dev] jump to planet', result ? result.label : '(none found)');
  } else if (action === 'jumpSupercluster') {
    result = sim.devJumpToSupercluster(params.get('kind') || 'dense', Number(params.get('back')) || 1.0e8);
    console.log('[dev] jump to supercluster', result ? `compactness ${result.compact.toFixed(2)}` : '(none found)');
  } else if (action === 'jumpCluster') {
    result = sim.devJumpToCluster();
    console.log('[dev] jump to cluster', result ? `${result.N} galaxies, radius ${(result.R / 1e6).toFixed(1)} Mly` : '(none nearby)');
  }
  view.starfield.reset();
}

// ?jump=galaxy|inside|cluster|supercluster starts at a test viewpoint (development only).
const jump = { galaxy: 'jumpGalaxy', inside: 'jumpInside', cluster: 'jumpCluster', supercluster: 'jumpSupercluster', planet: 'jumpPlanet' }[params.get('jump')];
if (jump) handleDev(jump);

let last = performance.now();
let lastRun = sim.state.run;
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  const kb = keyboard.read(dt);
  const joy = pad.read(dt);
  const controls = { pitch: kb.pitch + joy.pitch, yaw: kb.yaw + joy.yaw, button: kb.button || joy.button, dev: kb.dev };
  for (const a of controls.dev) handleDev(a);
  sim.state.lockDebug = lockDebug.wantsReport;
  sim.update(dt, controls);
  if (sim.state.run !== lastRun) {
    lastRun = sim.state.run; // a black hole ended the run: the new one starts somewhere else
    view.starfield.reset();
  }
  view.draw(sim.state);
  intro.update(sim.state, dt, controls);
  hints.update(sim.state);
  memoryMenu.update(sim.state);
  targetHud.update(sim.state, view);
  hud.update(sim.state, dt);
  memoryOverlay.update(sim.state, view);
  voice.update(sim.state);
  dialogue.update(sim.state, dt);
  debug.update(sim.state, view.starfield.stats, dt);
  lockDebug.update(sim.state, view);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Handy from the console while tuning.
window.sim = sim;
import('./sim/director.js').then((m) => (window.DIRECTOR = m.DIRECTOR)); // live tuning, e.g. DIRECTOR.minStars = 40
window.view = view;
