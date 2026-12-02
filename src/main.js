import * as THREE from 'three';
import { buildRegion } from './worlds/region.js';
import { buildMotorway } from './worlds/motorway.js';
import { Car } from './vehicle.js';
import { buildPlayer, buildJet } from './models.js';
import { EngineAudio } from './audio.js';
import { Hud } from './hud.js';
import { state, save, recordDrive, careerRating } from './state.js';
import { JETS, CITIES, otherCities, fuelStop, flightTime, roadBetween, LEARNER, CARS } from './catalog.js';
import { REGIONS } from '../tools/regions.mjs';
import { CITY } from '../tools/driving-city.mjs';
import { buildCity, setCityHooks } from './worlds/city.js';
import * as P from './progress.js';
import { Phone } from './phone.js';
import { buildCabin } from './worlds/cabin.js';
// Whitmore (uk) is no longer a place you can go: it stays built only so tools/lesson-check.mjs can
// drive its fixture routes headless
import { buildUK, lPlateTex, MPH } from './worlds/uk.js';
import { LESSONS, LessonRun, carefulDriver, TELL_ME, SHOW_ME, randomPlate, plateOptions, testDef } from './lessons.js';
import { FreeExam } from './freedrive.js';
import { SignTeacher } from './signTeach.js';
import { KENT_ROUTES, KENT_AREAS, CENTRES } from './kent/lesson-routes.js';
import { generateTest, signsOnRoute, shiftedPool } from './kent/test-routes.js';
import { autoPool, wholeCityPool } from './kent/auto-pool.js';
import { signQuestion } from './sign-quiz.js';
import { showGuide, testEverything, cockpitCheck } from './guides.js';
import { buildCar } from './models.js';
import { TRAFFIC } from './catalog.js';
import { loadAll, updateCulling, loadRegion, misc } from './assets.js';
import { createPipeline } from './render.js';
import { Traffic } from './traffic.js';
import { adviceFor } from './dl25.js';
import { correctionFor } from './coach.js';

// ---------- renderer ----------
const canvas = document.getElementById('game');
// the 3D game fills the top 90% of the screen; the controls dock sits in the bottom 10%
const GAME_VH = 0.9;
const viewW = () => window.innerWidth;
const viewH = () => Math.round(window.innerHeight * GAME_VH);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(viewW(), viewH());
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const camera = new THREE.PerspectiveCamera(62, viewW() / viewH(), 0.3, 12000);
const pipeline = createPipeline(renderer, camera);
window.addEventListener('resize', () => {
  camera.aspect = viewW() / viewH();
  camera.updateProjectionMatrix();
  renderer.setSize(viewW(), viewH());
  pipeline.setSize(viewW(), viewH());
  hud?.syncDockHeight?.();
});
// The learner car's three mirrors. The interior mirror sits top centre (its 2px frame is #mirror: 296 x 74
// at top 16px, style.css). The door mirrors sit one each side, mid-height at the screen's edge (frames
// #mirror-l / #mirror-r at the same DOOR_* numbers): each shows when you signal its way, both when you
// check your mirrors (Q) or reverse, so the habit is the real one: interior mirror, then the door mirror
// on the side you're going.
// A mirror shows what is behind you on your left on its left. A camera looking backwards shows it on the
// right, so every mirror renders to a small target and is drawn back flipped on a quad (a flipped camera
// would turn every face in the scene inside out). Measured on screen: a door mirror shows the car's own
// flank on its inside edge, and a car overtaking on your right is on the right of the interior mirror.
const IN_W = 292, IN_H = 70, DOOR_W = 200, DOOR_H = 124, DOOR_EDGE = 22;
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
function mirrorView(w, h, fov) {
  const rt = new THREE.WebGLRenderTarget(w * 2, h * 2);
  const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: rt.texture, depthTest: false, depthWrite: false }));
  q.scale.x = -1; // flipped left to right (three.js turns the winding round for a negative scale)
  const scene = new THREE.Scene(); scene.add(q);
  return { rt, scene, cam: new THREE.PerspectiveCamera(fov, w / h, 0.3, 600), w, h };
}
const mirrors = { inside: mirrorView(IN_W, IN_H, 42), left: mirrorView(DOOR_W, DOOR_H, 36), right: mirrorView(DOOR_W, DOOR_H, 36) };
const doors = { left: 0, right: 0 }; // seconds left showing each door mirror
const doorsFit = () => viewW() >= 760 && viewH() >= 520; // no room on a small screen
/** render mirror m from its camera and draw it flipped at (x, yTop) in CSS pixels */
function drawMirror(m, x, yTop, hideCar) {
  renderer.setRenderTarget(m.rt);
  if (hideCar) car.model.root.visible = false;
  renderer.render(world.scene, m.cam);
  car.model.root.visible = true;
  renderer.setRenderTarget(null);
  renderer.setScissorTest(true);
  renderer.setScissor(x, viewH() - yTop - m.h, m.w, m.h);
  renderer.setViewport(x, viewH() - yTop - m.h, m.w, m.h);
  renderer.render(m.scene, quadCam);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, viewW(), viewH());
}
const draw = () => {
  if (!renderer.domElement.width || !renderer.domElement.height) return; // minimised / zero-size window
  updateCulling(camera.position);
  pipeline.render(world.scene);
  if (car?.drive && mode === 'car') {
    // forward, and (cos h, -sin h): measured on screen, that is the car's left as you see it from behind
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading), rx = Math.cos(car.heading), rz = -Math.sin(car.heading);
    const auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    const mi = mirrors.inside;
    mi.cam.position.set(car.pos.x + fx * 0.2, car.pos.y + 1.25, car.pos.z + fz * 0.2);
    mi.cam.lookAt(car.pos.x - fx * 30, car.pos.y + 0.9, car.pos.z - fz * 30);
    drawMirror(mi, (viewW() - IN_W) / 2, 18, true);
    // the door mirrors see the car's own flank, as real ones do
    if (doorsFit()) for (const side of ['left', 'right']) {
      if (!(doors[side] > 0)) continue;
      const m = mirrors[side], k = side === 'left' ? 1 : -1, half = (car.model.width || 1.75) / 2;
      const px = car.pos.x + rx * k * (half + 0.12) + fx * 0.55, pz = car.pos.z + rz * k * (half + 0.12) + fz * 0.55;
      m.cam.position.set(px, car.pos.y + 1.0, pz);
      m.cam.lookAt(px - fx * 30 + rx * k * 3.2, car.pos.y + 0.75, pz - fz * 30 + rz * k * 3.2);
      drawMirror(m, side === 'left' ? DOOR_EDGE : viewW() - DOOR_EDGE - DOOR_W, Math.round(viewH() / 2 - DOOR_H / 2), false);
    }
    renderer.shadowMap.autoUpdate = auto;
  }
};

const hud = new Hud();
const audio = new EngineAudio();
const signTeach = new SignTeacher(hud);
// the examiner that's always on while you free-drive (route-based lessons use LessonRun instead)
const freeExam = new FreeExam({
  flash: (text) => { hud.toast(text, 2600); audio.sfx('spend'); },
  tip: (text) => { hud.toast(text, 2600); },
});
const $ = (id) => document.getElementById(id);

// ---------- worlds ----------
// Every city is built from the real map around its driving test centre (worlds/region.js), one per
// entry in tools/regions.mjs, so adding a city to that table adds it here; its road data is fetched
// on the way there (loadRegion), so the first visit awaits it.
const cityBuilder = (id, name, extra = {}) => (r) => buildRegion(r, { id, name, data: misc(`${id}Region`), ...extra });
const CITY_IDS = Object.keys(REGIONS).filter((id) => REGIONS[id].ready); // only cities whose map is baked and checked
const builders = {
  motorway: buildMotorway, uk: buildUK,
  city: (r) => buildCity(r, { data: misc('cityRegion') }), // Driving City: the areas joined into one map (tools/city-merge.mjs), home included
  ...Object.fromEntries(CITY_IDS.map((id) => [id, cityBuilder(id, REGIONS[id].name)])),
};
// the worlds built from a region.json: Driving City, and any town still built on its own
const REGION_WORLDS = ['city', ...CITY_IDS];
const ensureWorldData = (id) => (REGION_WORLDS.includes(id) && !worlds[id] ? loadRegion(id) : Promise.resolve());
const HOMES = ['city']; // the world you live in: the save remembers it (Driving City; Kent was home before it)
const worlds = {};
function getWorld(id) {
  if (!worlds[id]) {
    const w = builders[id](renderer);
    w.cars = [];
    w.addCar = (carId, at, spec) => {
      const c = new Car(carId, at, spec);
      w.scene.add(c.model.root);
      w.cars.push(c);
      return c;
    };
    w.garage.forEach((g) => {
      if (!P.isWrittenOff(g.id)) addLearnerCar(w, g.id, g); // a written-off car isn't in the garage
      // empty bay recovery action: if this starter car was written off, walk up and press E to recover it
      w.interactions = w.interactions || [];
      w.interactions.push({
        x: g.x, z: g.z, r: 3.5,
        when: () => P.isWrittenOff(g.id),
        label: () => {
          const spec = CARS[g.id];
          const cost = Math.min(Math.max(0, state.balance), Math.round((spec?.price || 0) * 0.15));
          return `Recover your ${spec?.maker || ''} ${spec?.model || g.id}${cost > 0 ? ` (${P.shortMoney(cost)})` : ''}`;
        },
        action: () => recoverOwnedCar(g.id),
      });
    });
    if (w.learnerAt) rebuildLearner(w);
    if (w.parked) addEyesightCar(w, { x: w.parked.x, z: w.parked.z, heading: 0 });
    for (const spot of w.eyesight || []) addEyesightCar(w, spot); // Kent: one at each test centre
    // cars bought from the phone fill the extra bays at this home
    P.boughtCarsIn(id).forEach((carId, i) => { if (!P.isWrittenOff(carId) && w.slots?.[i]) addLearnerCar(w, carId, w.slots[i]); });
    w.traffic = w.trafficSystem || new Traffic(w.scene, w.life || {});
    if (!w.trafficSystem && w.signalHeads) w.traffic.heads = w.signalHeads; // the cities' lights: traffic stops on red
    w.interactions = w.interactions || [];
    // the prompt names the places while they fit on one line, and counts them once they don't
    if (w.terminal) w.interactions.push({ ...w.terminal, car: true, label: () => {
      const to = otherCities(w.id);
      // Driving City holds every town that used to be its own map, so from home the list is empty:
      // the terminal is somewhere to look at the jets, not somewhere to leave from.
      if (!to.length) return 'Look in at the terminal';
      return to.length <= 4 ? `Fly or drive to ${to.map((c) => CITIES[c].name).join(', ')}` : `Fly or drive to ${to.length} other cities`;
    }, action: openJets });
    if (w.jetPark) w.interactions.push({ ...w.jetPark, car: true, label: () => `Open the jet park (${P.ownedJetIds().length} aircraft)`, action: openJets });
    worlds[id] = w;
  }
  return worlds[id];
}

// ---------- player ----------
const player = { mesh: null, pos: new THREE.Vector3(), heading: 0, speed: 0 };
let world = null;
let mode = 'menu'; // menu | foot | car | jets | cutscene
let car = null;
let camMode = 0;
let camShake = 0, crashCooldown = 0; // a jolt + a short mute so one bump doesn't spam the crash sound
let damageCooldown = 0; // one crash bills the repairs once, not every overlapping frame
let cutscene = null;
let controlsOpen = false; // the H card: the world waits while it's open
let gamePaused = false;

function toggleControls() {
  controlsOpen = hud.controls(!controlsOpen, { car: mode === 'car' ? car : null, trans: state.uk.trans });
}
// Esc pauses: the frame loop stops stepping the world while gamePaused is set (it still
// renders, so you see the frozen scene behind the overlay)
function togglePause() {
  if (!gamePaused && (controlsOpen || !(mode === 'car' || mode === 'foot'))) return; // you can only pause while driving or on foot
  gamePaused = !gamePaused;
  if (gamePaused) keys.clear();
  document.getElementById('pausescreen')?.classList.toggle('hidden', !gamePaused);
}
document.getElementById('pause-resume')?.addEventListener('click', () => togglePause());
hud.onControlsClose = () => { if (controlsOpen) toggleControls(); };

// ---- your faults: click the tally top left ("3 faults · 1 serious") to see each one, what it was and
// what to do next time. The world waits while it's open, like the pause screen ----
const faultsEl = document.getElementById('faultsscreen');
let faultsOpen = false;
let faultsKind = 'minor';
const FAULT_SEV = { minor: 'Driving fault', serious: 'Serious fault', dangerous: 'Dangerous fault' };
function faultAgo(secs) {
  const s = Math.max(0, Math.round(secs));
  return s < 5 ? 'just now' : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
}
function renderFaults() {
  const all = freeExam.faults;
  const want = (f) => faultsKind === 'all' || (faultsKind === 'minor' ? f.sev === 'minor' : f.sev !== 'minor');
  const n = { minor: all.filter((f) => f.sev === 'minor').length, serious: all.filter((f) => f.sev !== 'minor').length };
  const tabs = [['minor', `Driving faults · ${n.minor}`], ['serious', `Serious · ${n.serious}`], ['all', `All · ${all.length}`]];
  document.getElementById('faults-tabs').innerHTML = tabs.map(([k, label]) =>
    `<button type="button" role="tab" data-kind="${k}" aria-selected="${k === faultsKind}">${label}</button>`).join('');
  // one card per kind of fault (newest first), with how many times and when the last one was
  const groups = new Map();
  for (const f of all.filter(want)) {
    const key = `${f.sev}|${f.cat}`;
    const g = groups.get(key) || { sev: f.sev, cat: f.cat, n: 0, last: 0 };
    g.n++; g.last = Math.max(g.last, f.t); groups.set(key, g);
  }
  const list = [...groups.values()].sort((a, b) => b.last - a.last);
  const body = document.getElementById('faults-body');
  if (!list.length) {
    body.innerHTML = `<p class="faults-none">${faultsKind === 'serious' ? 'No serious faults. Keep it that way.' : 'Nothing here yet. Drive on and anything the examiner marks shows up here.'}</p>`;
    return;
  }
  body.innerHTML = list.map((g) => {
    // the heading says what happened in plain words when the mark has them ("pulled out in front of
    // traffic"); the line under it is the box on the examiner's sheet ("Junctions: observation")
    const said = /\(([^)]+)\)\s*$/.exec(g.cat)?.[1];
    const box = g.cat.replace(/\s*\([^)]*\)\s*$/, '');
    const what = said ? said.charAt(0).toUpperCase() + said.slice(1) : box;
    const [why, tip] = adviceFor(g.cat);
    const fix = correctionFor(g.cat) || tip;
    return `<div class="fault-card ${g.sev}">
      <div class="fc-head"><span class="fc-sev">${FAULT_SEV[g.sev]}</span><span class="fc-when">${g.n > 1 ? `×${g.n} · last ` : ''}${faultAgo(freeExam.t - g.last)}</span></div>
      <div class="fc-what">${esc(what)}</div>
      ${said ? `<div class="fc-area">On the examiner's sheet: ${esc(box)}</div>` : ''}
      ${fix ? `<div class="fc-row"><b>Next time</b>${esc(fix)}</div>` : ''}
      ${why ? `<div class="fc-row"><b>Why it matters</b>${esc(why)}</div>` : ''}
    </div>`;
  }).join('');
}
function openFaults(kind) {
  if (faultsOpen || lesson || !(mode === 'car' || mode === 'foot') || gamePaused) return;
  faultsKind = kind === 'serious' ? 'serious' : 'minor';
  faultsOpen = true;
  gamePaused = true;
  keys.clear();
  renderFaults();
  faultsEl.classList.remove('hidden');
}
function closeFaults() {
  if (!faultsOpen) return;
  faultsOpen = false;
  faultsEl.classList.add('hidden');
  gamePaused = false;
}
hud.onFaults = openFaults;
document.getElementById('faults-close').addEventListener('click', (e) => { e.currentTarget.blur(); closeFaults(); });
faultsEl.addEventListener('click', (e) => {
  if (e.target === faultsEl) { closeFaults(); return; }
  const t = e.target.closest('[data-kind]');
  if (t) { faultsKind = t.dataset.kind; renderFaults(); }
});
// the "goals today" chip opens the phone on Today
hud.onGoals = () => { if (mode === 'foot' || mode === 'car') { phone.tab = 'today'; togglePhone(); } };
// the top-left Settings button: straight to the phone's Settings tab (manual/auto, which car, plate, theme)
hud.onSettings = () => {
  if (mode === 'phone') { phone.tab = 'settings'; phone.render(); return; }
  if (mode === 'foot' || mode === 'car') { phone.tab = 'settings'; togglePhone(); }
};
// the "stop and get my report" button on the lesson card: ends it now (asks twice on a mock/real test so one misclick never wipes a 15-min drive)
let stopConfirmTimer = null;
const resetStopBtn = () => {
  clearTimeout(stopConfirmTimer);
  stopConfirmTimer = null;
  if (hud.lessonStopEl) hud.lessonStopEl.textContent = 'Stop and get my report';
};
hud.onStopLesson = () => {
  if (!lesson || !car) return;
  if ((lesson.def.mock || lesson.def.real) && !stopConfirmTimer) {
    if (hud.lessonStopEl) hud.lessonStopEl.textContent = 'Click again to stop test';
    stopConfirmTimer = setTimeout(resetStopBtn, 4000);
    return;
  }
  resetStopBtn();
  lesson.quit(car);
};

function enterWorld(target, spawn) {
  if (lesson) lesson.cancel('Lesson stopped');
  world = typeof target === 'string' ? getWorld(target) : target;
  world.scene.add(player.mesh);
  camera.near = world.near ?? 0.3; // tight interiors need a closer clipping plane
  camera.updateProjectionMatrix();
  const s = spawn || world.spawn;
  player.pos.set(s.x, 0, s.z);
  player.heading = s.heading;
  player.speed = 0;
  player.mesh.visible = true;
  car = null;
  mode = 'foot';
  if (HOMES.includes(world.id)) { state.world = world.id; save(); }
  snapCamera();
}

// ---------- input ----------
const keys = new Set();
const down = (...codes) => codes.some((c) => keys.has(c));
// the learner car's gearbox keys are one-shot presses, picked up by the next readInput()
const press = { shift: null, ignition: false, pbrakeToggle: false };
const learnerCar = () => mode === 'car' && car?.drive;
window.addEventListener('keydown', (e) => {
  if (e.target?.tagName === 'INPUT') return; // typing on the phone (your number plate): the game keys stay out of it
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  const tabTogglesPhone = e.code === 'Tab' && !faultsOpen && !controlsOpen && !gamePaused && (mode === 'foot' || mode === 'car' || mode === 'phone');
  if (tabTogglesPhone) e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  // the fault review (click the tally top left): Esc closes it, nothing else reaches the car meanwhile
  if (faultsOpen) { if (e.code === 'Escape') { e.preventDefault(); closeFaults(); } return; }
  // H: the controls card (the world waits while it's open); H or Esc closes it
  if (e.code === 'KeyH' && (controlsOpen || mode === 'foot' || mode === 'car')) { toggleControls(); return; }
  if (controlsOpen) { if (e.code === 'Escape') toggleControls(); return; }
  // Esc pauses the world while driving or on foot (and resumes it); while paused, only Esc works
  if (e.code === 'Escape' && (mode === 'car' || mode === 'foot')) { e.preventDefault(); togglePause(); return; }
  if (gamePaused) { if (e.code === 'Escape') togglePause(); return; }
  if (learnerCar() && !(import.meta.env.DEV && window.__game?.autoDrive)) {
    // Shift (held) is the clutch (readInput); P park, N neutral, D drive, R reverse, 1-5 a manual's gears (D is
    // first in a manual, P its neutral), I engine, Space handbrake. 0 and 9, the old neutral and park, still work.
    const g = { KeyP: 'P', KeyN: 'N', KeyD: 'D', KeyR: 'R', Digit1: 1, Digit2: 2, Digit3: 3, Digit4: 4, Digit5: 5, Digit0: 'N', Digit9: 'P', Numpad1: 1, Numpad2: 2, Numpad3: 3, Numpad4: 4, Numpad5: 5, Numpad0: 'N', Numpad9: 'P' }[e.code];
    if (g != null) press.shift = car.drive.kind === 'auto' && typeof g === 'number' && g > 1 ? null : g;
    if (e.code === 'KeyI') press.ignition = true;
    if (e.code === 'Space') press.pbrakeToggle = true;
  }
  if (tabTogglesPhone && !e.repeat) { togglePhone(); return; } // (P is Park now; Tab stays normal keyboard nav inside dialogs)
  if (mode === 'quiz') {
    const idx = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Numpad1: 0, Numpad2: 1, Numpad3: 2, Numpad4: 3 }[e.code];
    if (idx != null) { $('quiz-a')?.children[idx]?.click(); return; }
    if (e.code === 'Escape' && quizCancel) { e.preventDefault(); quizCancel(); }
    return;
  }
  if (mode === 'phone' || mode === 'result') { if (e.code === 'Escape') mode === 'phone' ? togglePhone() : closeResult(); return; }
  if (e.code === 'KeyE') interact();
  if (mode === 'car' && (e.code === 'KeyZ' || e.code === 'KeyX')) {
    const dir = e.code === 'KeyZ' ? 'left' : 'right';
    drive.indicator = drive.indicator === dir ? null : dir;
    drive.turned = 0;
  }
  if (mode === 'car' && e.code === 'KeyQ') { drive.mirrorPressed = true; drive.mirrorFlash = 0.6; }
  if (e.code === 'KeyV' && mode === 'car') {
    camMode = (camMode + 1) % 3; // (C is the clutch)
    hud.toast(['Chase view', 'Wide view', 'Bonnet view'][camMode], 1200);
  }
  if (e.code === 'KeyM') { const m = audio.toggleMute(); hud.toast(m ? 'Sound off' : 'Sound on', 1200); }
  if (e.code === 'Escape' && mode === 'jets') closeJets();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

function readInput() {
  const learner = learnerCar();
  const out = {
    // the pedals as they sit in the footwell, left to right: C clutch, B brake, A accelerator (the up and
    // down arrows are the accelerator and brake too); the left and right arrows steer, and walk you on foot
    up: down('KeyA', 'ArrowUp'),
    down: down('KeyB', 'ArrowDown'),
    steer: (down('ArrowRight') ? 1 : 0) - (down('ArrowLeft') ? 1 : 0),
    brake: learner ? false : down('Space'), // the learner car's Space is the parking brake (a press, not a hold)
    run: down('ShiftLeft', 'ShiftRight'),
    clutch: learner ? down('KeyC', 'ShiftLeft', 'ShiftRight') : false, // (Shift was the clutch: it still is)
    shift: press.shift, ignition: press.ignition, pbrakeToggle: press.pbrakeToggle,
  };
  press.shift = null; press.ignition = false; press.pbrakeToggle = false;
  return out;
}

// ---------- interactions ----------
function nearestCar(maxDist) {
  let best = null, bd = maxDist;
  for (const c of world.cars) {
    if (c.id && P.isWrittenOff(c.id)) continue; // a written-off wreck can't be driven
    const d = c.pos.distanceTo(player.pos);
    if (d < bd) { bd = d; best = c; }
  }
  return best;
}

function nearIt(it, pos, extra) {
  return Math.hypot(pos.x - it.x, pos.z - it.z) < it.r + extra;
}
function activeInteraction() {
  const list = world.interactions || [];
  const ok = (it) => !it.when || it.when();
  if (mode === 'foot') return list.find((it) => ok(it) && nearIt(it, player.pos, 2));
  if (mode === 'car') return list.find((it) => ok(it) && it.car && nearIt(it, car.pos, 4));
  return null;
}

function currentPrompt() {
  const it = activeInteraction();
  if (it) return `<kbd>E</kbd> ${it.label()}`;
  if (mode === 'foot') {
    const c = nearestCar(4.5);
    if (c) return `<kbd>E</kbd> Drive the ${c.name}`;
  }
  return '';
}

function interact() {
  const it = activeInteraction();
  if (it && (mode !== 'car' || car.speedKmh < 40)) {
    if (car) car.park();
    return it.action();
  }
  if (mode === 'foot') {
    const c = nearestCar(4.5);
    if (c) {
      car = c;
      mode = 'car';
      player.mesh.visible = false;
      camMode = 0;
      snapCamera();
      c.setCondition?.(P.carCondition(c.id)); // pick the car up in the state the last crash left it
      if (c.drive) learnerHello(c);
      else { const cond = P.carCondition(c.id); hud.toast(`${c.spec.maker} ${c.spec.model} · ${c.spec.topSpeed} km/h top speed${cond < 100 ? ` · condition ${cond}%` : ''}`, 2600); }
      freeExam.reset(); // every drive is a fresh test
    }
  } else if (mode === 'car') {
    if (car.speedKmh > 20) return hud.toast('Slow down to get out', 1400);
    const side = new THREE.Vector3(Math.cos(car.heading), 0, -Math.sin(car.heading)); // driver's left
    player.pos.copy(car.pos).addScaledVector(side, car.model.width / 2 + 1.1);
    player.heading = car.heading;
    player.speed = 0;
    player.mesh.visible = true;
    car.park();
    if (car.drive) { car.drive.parkingBrake = true; car.drive.engineOn = false; car.drive.rpm = 0; car.drive.gear = car.drive.neutral; } // handbrake on, engine off, out of gear
    const drove = !lesson && freeExam.dist > 30;
    car = null;
    mode = 'foot';
    snapCamera();
    hud.exam(null, false);
    if (drove) showDriveResult(freeExam.result()); // every drive gets its result
    return;
  }
}

// ---------- jets ----------
let jetDest = null;
function openJets() {
  if (car) car.park();
  mode = 'jets';
  const from = world.id;
  const dests = otherCities(from);
  if (!dests.includes(jetDest)) jetDest = dests[0];
  const render = () => {
    // Nowhere to fly: every place a jet went is a district of Driving City now, so the panel is the
    // hangar rather than a departures board. It asked for CITIES[undefined].name before this and
    // threw, which lost you the jet park altogether.
    const flying = Boolean(jetDest);
    $('jets-title').textContent = flying ? `Where to${state.name ? `, ${state.name}` : ''}?` : 'Your jet park';
    $('jet-dest').innerHTML = dests.map((c) => `<button data-c="${c}" class="${c === jetDest ? 'on' : ''}">${CITIES[c].name}</button>`).join('');
    for (const b of $('jet-dest').children) b.onclick = () => { jetDest = b.dataset.c; render(); };
    const list = $('jet-list');
    list.innerHTML = '';
    for (const id of P.ownedJetIds()) {
      const j = JETS[id];
      const stop = flying && fuelStop(j, from, jetDest);
      const b = document.createElement('button');
      b.className = flying ? 'card' : 'card static';
      b.disabled = !flying;
      b.innerHTML = `<div class="maker">${j.maker}</div><div class="model">${j.model}</div>
        <div class="spec">Range ${j.range} · Mach ${j.mach}<br>Up to ${j.seats} passengers${j.note ? `<br>${j.note}` : ''}</div>
        <div class="dest">${flying ? `${CITIES[from].name} → ${CITIES[jetDest].name} · ${flightTime(j, from, jetDest)}${stop ? `<br><span class="stop">Fuel stop in ${stop}</span>` : ' · nonstop'}` : 'Parked at your jet park'}</div>`;
      if (flying) b.onclick = () => { closeJets(true); travel(id, jetDest); };
      list.appendChild(b);
    }
    if (!flying) {
      const note = document.createElement('div');
      note.className = 'card static';
      note.innerHTML = `<div class="maker">Nowhere to fly</div><div class="model">It is all one city</div>
        <div class="spec">Every town a jet used to go to is part of Driving City, joined to the rest by road.<br>Drive to the test centre you want and take your test there.</div>`;
      list.appendChild(note);
      return;
    }
    // or take the motorway: a marked drive, the way a real test would have you on the road
    const rb = roadBetween(from, jetDest);
    const road = document.createElement('button');
    road.className = 'card';
    road.innerHTML = `<div class="maker">By road</div><div class="model">${rb?.road || 'Motorway'}</div>
      <div class="spec">${rb?.miles ? `${rb.miles} miles` : 'Motorway'} · national speed limit<br>Marked like a driving test, report on arrival</div>
      <div class="dest">${CITIES[from].name} → ${CITIES[jetDest].name} · in your own car</div>`;
    road.onclick = () => { closeJets(true); driveTo(jetDest); };
    list.appendChild(road);
  };
  render();
  $('jets').classList.remove('hidden');
}
// ---------- by road: a motorway leg to another city, marked by the examiner ----------
let roadTrip = null;
async function driveTo(to) {
  const from = world.id;
  if (car) car.park();
  car = null;
  mode = 'cutscene';
  hud.show(false);
  await fade(1);
  await ensureWorldData(to); // the city's real road map, if this is the first visit
  const mw = getWorld('motorway');
  mw.setRoute(from, to);
  renderer.compile(mw.scene, camera);
  renderer.compile(getWorld(to).scene, camera); // build the destination now so arrival never stalls
  roadTrip = { from, to };
  enterWorld('motorway', mw.start);
  // your car is waiting in lane 1, engine running: the drive starts the moment you move off
  for (const old of mw.cars.filter((c) => c.id === 'learner')) mw.scene.remove(old.model.root);
  mw.cars = mw.cars.filter((c) => c.id !== 'learner');
  const c = addLearnerCar(mw, 'learner', mw.start);
  c.prepare({ engineOn: true, parkingBrake: true });
  car = c; mode = 'car'; player.mesh.visible = false; camMode = 0;
  freeExam.reset();
  snapCamera();
  hud.show(true);
  await fade(0);
  const rb = roadBetween(from, to);
  hud.toast(`${rb?.road || 'Motorway'} to ${CITIES[to].name}${rb?.miles ? ` · ${rb.miles} miles` : ''}. National speed limit, keep left, take the exit at the end. This drive is marked like a test.`, 6500);
}
async function arriveByRoad() {
  const { to } = roadTrip;
  roadTrip = null;
  const r = freeExam.result();
  mode = 'cutscene';
  hud.show(false);
  await fade(1);
  if (car) { car.park(); car = null; }
  P.emit('roadtrip');
  enterWorld(to);
  hud.show(true);
  await fade(0);
  hud.exam(null, false);
  showDriveResult(r, `Road trip · ${CITIES[to].name}`);
}
function closeJets(keepMode) {
  $('jets').classList.add('hidden');
  if (!keepMode) mode = car ? 'car' : 'foot';
}
$('jets-cancel').onclick = () => closeJets();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fade = async (to) => { $('fade').style.opacity = to; await wait(850); };
function runCutscene(cs) {
  return new Promise((resolve) => { cutscene = { ...cs, t: 0, resolve }; });
}

function takeoff(w, jetId) {
  const jet = buildJet(JETS[jetId]);
  const { x, z0 } = w.runway;
  jet.position.set(x, 0, z0);
  w.scene.add(jet);
  return {
    dur: 9,
    update(t) {
      const z = z0 + 5 * t * t;
      const air = Math.max(0, t - 5);
      jet.position.set(x, air * air * 2.4, z);
      jet.rotation.x = -Math.min(0.2, air * 0.16);
      jet.userData.blob.visible = jet.position.y < 0.5;
      audio.jet(Math.min(1, 0.45 + t / 5));
      if (t < 4.6) {
        // tracking shot alongside the jet, slightly ahead of the nose
        camera.position.set(x - 38, 3, z + 30);
        camera.fov = 42;
      } else {
        camera.position.set(x - 18, Math.max(2.5, jet.position.y - 2), z - 52);
        camera.fov = 58;
      }
      camera.updateProjectionMatrix();
      camera.lookAt(jet.position.x, jet.position.y + 3, jet.position.z + 8);
      w.env.follow(jet.position);
    },
    end() { w.scene.remove(jet); },
  };
}

function landing(w, jetId) {
  const jet = buildJet(JETS[jetId]);
  const { x, z0 } = w.runway;
  const zTD = z0 + 30;
  w.scene.add(jet);
  const cam = new THREE.Vector3(x - 46, 5, zTD + 70);
  return {
    dur: 8,
    update(t) {
      let z, y, pitch;
      if (t < 4.5) {
        const k = 1 - t / 4.5;
        z = zTD - 380 * k;
        y = 90 * k * k;
        pitch = -0.07;
      } else {
        const u = Math.min(3.5, t - 4.5);
        z = zTD + 84 * u - 12 * u * u;
        y = 0;
        pitch = -0.07 * Math.max(0, 1 - u * 1.5);
      }
      jet.position.set(x, y, z);
      jet.rotation.x = pitch;
      jet.userData.blob.visible = y < 0.5;
      audio.jet(Math.max(0.15, 0.8 - t * 0.08));
      camera.position.copy(cam);
      camera.fov = 45;
      camera.updateProjectionMatrix();
      camera.lookAt(jet.position.x, jet.position.y + 3, jet.position.z);
      w.env.follow(jet.position);
    },
    end() { w.scene.remove(jet); },
  };
}

let flight = null;
const titleCase = (n) => n.charAt(0) + n.slice(1).toLowerCase();

async function travel(jetId, to) {
  const from = world;
  const route = { to, label: CITIES[to].name };
  const j = JETS[jetId];
  const time = flightTime(j, from.id, to);
  if (car) car.park();
  car = null;
  mode = 'cutscene';
  player.mesh.visible = false;
  hud.show(false);

  await runCutscene(takeoff(from, jetId));
  await fade(1);
  $('card-eyebrow').textContent = 'Wheels up';
  $('card-title').textContent = `${from.name} → ${route.label.toUpperCase()}`;
  $('card-sub').textContent = `${j.maker} ${j.model} · ${time}`;
  $('card').classList.remove('hidden');
  await wait(300);
  // build the cabin for this jet while the card is up
  const cabin = buildCabin(renderer, j, { fromName: titleCase(from.name), toName: route.label, time });
  cabin.cars = [];
  cabin.traffic = null;
  cabin.interactions.push({ ...cabin.mySeat, r: 0.9, label: () => `Take your seat and land in ${route.label}`, action: land });
  renderer.compile(cabin.scene, camera);
  // build the destination now, while the card is up, so landing never stalls
  await ensureWorldData(route.to); // the city's real road map, if this is the first visit
  renderer.compile(getWorld(route.to).scene, camera);
  flight = { jetId, to: route.to, cabin };
  await wait(1500);
  $('card').classList.add('hidden');
  enterWorld(cabin);
  hud.show(true);
  await fade(0);
  hud.toast(`Cruising at 45,000 ft in your ${j.model}. Have a walk around, then take your seat to land.`, 5500);
}

async function land() {
  if (!flight) return;
  const { jetId, to } = flight;
  mode = 'cutscene';
  hud.show(false);
  await fade(1);
  const dest = getWorld(to);
  world = dest;
  dest.scene.add(player.mesh);
  player.mesh.visible = false;
  const landed = runCutscene(landing(dest, jetId));
  await fade(0);
  await landed;
  await fade(1);
  audio.jet(0);
  flight = null;
  P.recordFlight();
  enterWorld(dest.id);
  hud.show(true);
  await fade(0);
  hud.toast(dest.id === 'city' ? 'Home to Driving City. Your cars are in the garage by the house.'
    : `Welcome to ${CITIES[dest.id]?.name || dest.name}. Your cars are in the car park by the terminal.`, 5200);
}

// ---------- the reward loop ----------
let lastPlace = '';
let hudSlow = 0;
let prevMode = 'foot';
const homeId = () => (HOMES.includes(world.id) ? world.id : HOMES.includes(state.world) ? state.world : 'city');

function refreshHudExtras() {}

P.onNotify((r) => {
  hud.reward(r);
  if (r.kind === 'goal' || r.kind === 'win' || r.kind === 'bonus') audio.sfx('cash');
  if (r.kind === 'level') audio.sfx('level');
  refreshHudExtras();
});

function recoverOwnedCar(carId) {
  if (!P.recoverCar(carId)) return false;
  const w = world;
  const existing = w?.cars?.find((c) => c.id === carId);
  if (existing) {
    existing.setCondition?.(100);
  } else if (w) {
    const bay = w.garage?.find((g) => g.id === carId);
    const at = bay || { x: player.pos.x + 3, z: player.pos.z, heading: player.heading || 0 };
    addLearnerCar(w, carId, at);
  }
  const c = CARS[carId];
  hud.toast(`${c?.maker || ''} ${c?.model || 'Car'} recovered and ready to drive`, 3200);
  refreshHudExtras();
  return true;
}

function repairOwnedCar(carId) {
  if (!P.repairCar(carId)) { hud.toast('Not enough funds to repair', 2400); return false; }
  if (car?.id === carId) car.setCondition?.(100);
  for (const c of world?.cars || []) if (c.id === carId) c.setCondition?.(100);
  refreshHudExtras();
  return true;
}

const phone = new Phone({
  homeId,
  sfx: (k) => audio.sfx(k),
  close: () => togglePhone(),
  onCarBought(carId, home) {
    const w = worlds[home];
    if (!w) return;
    // deliver it right where you're standing (so a replacement after a write-off is at hand); a car
    // bought for a home you're not in waits in its garage bay
    const at = w === world
      ? { x: player.pos.x + 3, z: player.pos.z, heading: player.heading || 0 }
      : w.slots?.[P.boughtCarsIn(home).length - 1];
    if (at) addLearnerCar(w, carId, at);
    if (w === world) hud.toast(`${CARS[carId]?.model || 'Your car'} delivered — press E to drive`, 3500);
  },
  onCarRepaired(carId) {
    if (car?.id === carId) car.setCondition?.(100);
    for (const c of world.cars) if (c.id === carId) c.setCondition?.(100);
  },
  garageIssues: () => P.garageIssues(),
  recoverCar: (carId) => recoverOwnedCar(carId),
  repairCar: (carId) => repairOwnedCar(carId),
  onJetBought(jetId) { for (const id of ['city', ...CITY_IDS]) worlds[id]?.addJet?.(jetId); },
  setLook: (l) => { player.mesh.userData.setLook?.(l); save(); },
  startLesson: (id) => startLesson(id),
  startTest: (centre, seed, kind) => startTest(centre, seed, kind),
  signDrill: () => signDrill(10),
  guide: (id) => { if (mode === 'phone') togglePhone(); if (mode === 'foot' || mode === 'car') showGuide(id, guideHooks); },
  testAll: () => { if (mode === 'phone') togglePhone(); if (mode === 'foot' || mode === 'car') testEverything(guideHooks, [...TELL_ME, ...SHOW_ME]); },
  setTrans: (t) => setLearnerTrans(t),
  setLessonCar: (id) => setLessonCar(id),
  lessonCars: () => lessonCarList(),
  setPaint: (hex) => setPaint(hex),
  setPlate: (text) => setPlate(text),
  setName: (text) => { state.name = String(text || '').replace(/[<>]/g, '').trim().slice(0, 24); save(); hud.toast(state.name ? `Sarah will call you ${state.name}` : 'Sarah won\'t use a name', 2400); },
  myPlate: () => myPlate(),
  goHome: () => goHome(),
  toast: (t, ms) => hud.toast(t, ms),
  save,
});

function togglePhone() {
  keys.clear();
  if (mode === 'phone') {
    phone.show(false);
    mode = prevMode;
    hud.show(true);
    return;
  }
  if (!['foot', 'car', 'jets'].includes(mode)) return;
  if (mode === 'jets') closeJets();
  prevMode = mode;
  mode = 'phone';
  phone.show(true);
}

function closeResult() {
  if (mode !== 'result') return;
  clearTimeout(lessonClearTimer);
  if (!lesson) { hud.lesson(null); hud.satnav(null); }
  $('result').classList.add('hidden');
  mode = prevMode;
}
/** the verdict for a free drive, shown on the same result sheet when you pull over and get out */
function showDriveResult(r, title = 'Drive report') {
  recordDrive(r); // the drive is banked into state.career for the overall rating
  const rating = careerRating();
  $('res-name').textContent = title;
  $('res-medal').textContent = r.passed ? 'TEST PASSED' : (r.serious + r.dangerous > 0 ? 'TEST FAILED · SERIOUS FAULT' : 'TEST FAILED · TOO MANY FAULTS');
  $('res-medal').style.color = r.passed ? 'var(--green-soft)' : 'var(--red-soft)';
  $('res-time').textContent = `${r.minor}`;
  const career = rating.score != null
    ? `<div class="career">Driver rating <b>${rating.score}</b> · grade <b>${rating.grade}</b> · ${rating.passes} of ${rating.drives} drives passed · ${rating.km} km
</div>`
    : '';
  $('res-sub').innerHTML = `driving fault${r.minor === 1 ? '' : 's'} · ${r.serious} serious · ${r.dangerous} dangerous · ${(r.dist / 1000).toFixed(1)} km driven${career}`;
  $('res-retry').classList.add('hidden');
  $('result').querySelector('.modal').classList.remove('sheet');
  prevMode = 'foot';
  mode = 'result';
  audio.sfx(r.passed ? 'medal' : 'spend');
  $('result').dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
  $('result').classList.remove('hidden');
}
$('res-ok').onclick = closeResult;

// ---------- driving lessons (Whitmore, England) ----------
let lesson = null;
const autoState = {};
const drive = { indicator: null, turned: 0, blink: 0, mirrorPressed: false, mirrorFlash: 0, trafficHit: false };
let mirrorThisFrame = false; // Q this frame, kept past the per-frame reset for the HUD

function plateCoords(c) {
  const p = c.spec?.fit?.plates || {};
  const low = (c.model.height || 1.4) < 1.3;
  return {
    fy: p.fy ?? (low ? 0.36 : 0.44),
    ry: p.ry ?? (low ? 0.44 : 0.46),
    ly: p.ly ?? (low ? 0.46 : 0.64),
    lx: p.lx ?? 0,
    fzOff: p.fzOff ?? 0,
    rzOff: p.rzOff ?? 0,
  };
}

function addLPlates(c) {
  const tex = lPlateTex();
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.04 });
  const pc = plateCoords(c);
  for (const z of [1, -1]) {
    const pl = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 0.18), mat);
    pl.position.set(pc.lx * z, pc.ly, z * (c.model.length / 2 + 0.015) + (z > 0 ? pc.fzOff : pc.rzOff));
    pl.rotation.y = z > 0 ? 0 : Math.PI;
    c.model.body.add(pl);
  }
}

// the automatic learner car wears a blue AUTO badge beside its L plates
function addAutoBadge(c) {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 48;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#1d4fb8'; ctx.fillRect(0, 0, 128, 48);
  ctx.fillStyle = '#fff'; ctx.font = '800 34px Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('AUTO', 64, 26);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.04 });
  const pc = plateCoords(c);
  const g = new THREE.Group();
  for (const z of [1, -1]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.105), mat);
    m.position.set((-pc.lx || 0.32) * z, pc.ly, z * (c.model.length / 2 + 0.015) + (z > 0 ? pc.fzOff : pc.rzOff));
    m.rotation.y = z > 0 ? 0 : Math.PI;
    g.add(m);
  }
  c.model.body.add(g);
  c.autoBadge = g;
  g.visible = c.trans === 'auto';
}
// UK number plates: white at the front, yellow at the back, 520 x 111 mm
function addNumberPlates(c, text) {
  const pc = plateCoords(c);
  for (const z of [1, -1]) {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 112;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = z > 0 ? '#f4f4f2' : '#f2d300'; ctx.fillRect(0, 0, 512, 112);
    ctx.fillStyle = '#111'; ctx.font = '800 84px "Arial Narrow", Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 60);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const pl = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.11), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0.05 }));
    pl.position.set(0, z > 0 ? pc.fy : pc.ry, z * (c.model.length / 2 + 0.015) + (z > 0 ? pc.fzOff : pc.rzOff));
    pl.rotation.y = z > 0 ? 0 : Math.PI;
    c.model.body.add(pl);
  }
}
/** your registration: made up once, then yours to change on the phone */
function myPlate() {
  if (!state.uk.plate) { state.uk.plate = randomPlate(); save(); }
  return state.uk.plate;
}
/** the car you learn in: your chosen car's looks (in your paint), with calm learner handling so a test is still a test */
function lessonSpecFor(id) {
  const own = !id || id === 'learner' || !CARS[id] || P.isWrittenOff(id); // a written-off car can't be the lesson car
  const base = own ? LEARNER : CARS[id];
  return { ...base, color: state.uk.paint ?? base.color, topSpeed: LEARNER.topSpeed, accel: LEARNER.accel, grip: LEARNER.grip, steer: LEARNER.steer };
}
/** every car you drive is a learner car: its own looks, the learner gearbox, L plates on the back.
 *  The dedicated test car ('learner') also takes the calm handling of the chosen lesson car. */
function addLearnerCar(w, carId, at) {
  const base = carId === 'learner' ? lessonSpecFor(state.uk.lessonCar) : (CARS[carId] || LEARNER);
  const c = w.addCar(carId, at, { ...base, trans: state.uk.trans });
  addLPlates(c); addAutoBadge(c);
  addNumberPlates(c, carId === 'learner' ? myPlate() : randomPlate()); // your plate is on your test car
  return c;
}
/** (re)build a world's dedicated test car from the chosen lesson car, paint, plate and gearbox.
 *  If you are sitting in it, the new car takes its place under you. */
function rebuildLearner(w) {
  if (!w.learnerAt) return null;
  const i = w.cars.findIndex((c) => c.id === 'learner');
  const old = i >= 0 ? w.cars[i] : null;
  if (old) { w.scene.remove(old.model.root); w.cars.splice(i, 1); }
  const c = addLearnerCar(w, 'learner', old ? { x: old.pos.x, z: old.pos.z, heading: old.heading } : w.learnerAt);
  if (old && car === old) { c.pos.copy(old.pos); c.sync(0); car = c; }
  return c;
}
/** the phone's "Learning in" choice: every learner car already built changes gearbox (and badge) */
function setLearnerTrans(t) {
  if (lesson && !(import.meta.env.DEV && window.__game?.autoQuiz)) { hud.toast('Finish (or stop) this lesson before you change car', 2600); return; }
  state.uk.trans = t; save();
  for (const w of Object.values(worlds)) for (const c of w.cars) if (c.drive) { c.setTrans(t); if (c.autoBadge) c.autoBadge.visible = t === 'auto'; }
}
/** the phone's "Lesson car" choice: take lessons in any car you own (it wears L plates) */
function setLessonCar(id) {
  if (lesson && !(import.meta.env.DEV && window.__game?.autoQuiz)) { hud.toast('Finish (or stop) this test before you change car', 2600); return; }
  state.uk.lessonCar = !id || id === 'learner' ? null : id; save();
  for (const w of Object.values(worlds)) rebuildLearner(w);
  const base = CARS[state.uk.lessonCar];
  hud.toast(`Tests now in your ${base ? `${base.maker} ${base.model}` : 'VW Polo'}`, 2600);
}
/** the phone's "Your car": a paint colour (null = the car's own) and your registration */
function setPaint(hex) {
  if (lesson && !(import.meta.env.DEV && window.__game?.autoQuiz)) { hud.toast('Finish (or stop) this test before you repaint', 2600); return; }
  if (car?.id === 'learner' && car.speedKmh > 5) { hud.toast('Pull over and stop before you repaint', 2400); return; }
  state.uk.paint = Number.isInteger(hex) ? hex : null; save();
  for (const w of Object.values(worlds)) rebuildLearner(w);
}
function setPlate(text) {
  const t = String(text || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 8);
  if (t.replace(/ /g, '').length < 2) { hud.toast('A plate needs at least two letters or numbers', 2400); return; }
  if (lesson && !(import.meta.env.DEV && window.__game?.autoQuiz)) { hud.toast('Finish (or stop) this test before you change the plate', 2600); return; }
  if (car?.id === 'learner' && car.speedKmh > 5) { hud.toast('Pull over and stop before you change the plate', 2400); return; }
  state.uk.plate = t; save();
  for (const w of Object.values(worlds)) rebuildLearner(w);
  hud.toast(`Your plate is now ${t}`, 2400);
}
/** every car you can take a lesson in: the free learner Polo plus the cars you own */
function lessonCarList() {
  const sel = state.uk.lessonCar || 'learner';
  const SHORT = { f458: 'Ferrari', rangerover: 'Range Rover', g63: 'G-Wagon', cullinan: 'Rolls-Royce' };
  return [...Object.keys(CARS).filter((id) => P.ownsCar(id)).map((id) => ({ id, name: SHORT[id] || `${CARS[id].maker} ${CARS[id].model}`, sel: sel === id })),
    { id: 'learner', name: 'VW Polo', sel: sel === 'learner' }];
}
/** getting into the learner car: which car and gearbox (the HUD's hints teach the keys, step by step) */
function learnerHello(c) {
  hud.toast(`${c.name} learner car · ${c.trans === 'manual' ? 'manual' : 'automatic'}`, 2600);
}

function updateIndicators(dt, dHeading) {
  if (drive.indicator !== drive.lastInd) { drive.lastInd = drive.indicator; drive.turned = 0; }
  if (drive.indicator) {
    // Self-cancel like a real stalk: once the car has turned the way you signalled (a real turn, not
    // a lane change) and the wheel comes back from that side. Counted as the net heading change
    // since it went on, a left signal given going round a roundabout (turning right) and kept
    // through the left turn off it came out near zero and never cancelled: it was still flashing
    // at the next roundabout, straight on, and that was "Signals: correctly".
    const way = drive.indicator === 'left' ? 1 : -1; // left turns raise the heading; positive steer is right
    drive.turned += Math.max(0, way * Math.atan2(Math.sin(dHeading), Math.cos(dHeading)));
    if (drive.turned > 0.6 && way * car.steer > -0.04) drive.indicator = null;
  }
  drive.blink += dt;
  const lit = drive.indicator && drive.blink % 0.8 < 0.4;
  if (drive.indicator && Math.floor((drive.blink - dt) / 0.4) !== Math.floor(drive.blink / 0.4)) audio.sfx(lit ? 'tick' : 'tock');
  hud.indicators(world.units === 'mph', drive.indicator, lit);
}

let voice = null;
function speak(text) {
  if (audio.muted || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    voice = voice || synth.getVoices().find((v) => /en-GB/i.test(v.lang)) || null;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = 'en-GB';
    u.rate = 1.02;
    synth.speak(u);
  } catch { /* no speech: the text panel is enough */ }
}

// a UK number plate: 520 x 111 mm, with characters 79 mm tall. The eyesight check sizes its
// camera from these, so they live here rather than as bare numbers inside the builder.
const PLATE_W = 0.52, PLATE_H = 0.111, PLATE_CHAR = 79 / 111;

/** the dark blue car whose number plate the eyesight check reads; spot { x, z, heading, centre? } */
function addEyesightCar(w, spot) {
  const spec = { ...TRAFFIC[0], color: 0x1d2b44 };
  const m = buildCar(spec);
  m.root.position.set(spot.x, w.heightAt ? w.heightAt(spot.x, spot.z) : 0, spot.z); // on the ground, hills and all
  m.root.rotation.y = spot.heading; // nose into the bay, number plate facing the aisle
  w.scene.add(m.root);
  if (spot.heading) w.colliders.obb(spot.x, spot.z, 2.0, 4.8, spot.heading);
  else w.colliders.box(spot.x, spot.z, 2.0, 4.8);
  const plateCanvas = document.createElement('canvas');
  plateCanvas.width = 1040; plateCanvas.height = 222; // a real plate's shape, at 2 px per mm
  const tex = new THREE.CanvasTexture(plateCanvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy(); // a plate read at 20 m is all mipmap; without this it is mush
  const pl = new THREE.Mesh(new THREE.PlaneGeometry(PLATE_W, PLATE_H), new THREE.MeshBasicMaterial({ map: tex }));
  pl.position.set(0, 0.5, -(m.length / 2 + 0.02));
  pl.rotation.y = Math.PI;
  m.root.add(pl);
  const setPlate = (text) => {
    const ctx = plateCanvas.getContext('2d');
    const W = plateCanvas.width, H = plateCanvas.height;
    ctx.fillStyle = '#f2d300'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#111'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // Characters as tall as the real thing. They were 84px on a 112px plate - two thirds of life
    // size - which is not a plate anyone could read at 20 m. 0.716 is Arial's cap height per em.
    const font = (px) => `800 ${px}px "Arial Narrow", Arial, sans-serif`;
    const size = Math.round((H * PLATE_CHAR) / 0.716);
    ctx.font = font(size);
    const max = W * 0.94, tw = ctx.measureText(text).width;
    if (tw > max) ctx.font = font(Math.floor(size * (max / tw))); // a wide plate stays inside its edges
    ctx.fillText(text, W / 2, H * 0.54);
    tex.needsUpdate = true;
    w.plate = text;
  };
  spot.plateMesh = pl; spot.carRoot = m.root; // eyeViewpoint needs both: what to look at, and what to look past
  spot.setPlate = setPlate;
  // Whitmore has one eyesight car; in Kent, setPlate(text, centre) picks the test centre's
  const prev = w.setPlate;
  w.setPlate = (text, centre) => (spot.centre && centre && spot.centre !== centre && prev ? prev(text, centre) : setPlate(text));
  setPlate(randomPlate());
}

// Stand the eyesight car on its bay and find somewhere its plate can actually be read from.
//
// Two things were hiding it. A test centre's forecourt is not always at the terrain height the car
// was parked at - Stoke's is a slab 60 cm up, and the car sat underneath it with only its roof
// showing - so drop a ray on to whatever is really there and put the car on top of it. Then an
// examiner picks a car you can see: walk back 20 m, and if a hedge or a verge is in the way, step
// aside or come forward until the plate is in plain sight. The question states the distance reached.
const EYE_BACK = [20, 17, 14]; // 20 m is the test; nearer only if nothing else is clear
const EYE_SIDE = [1, -1, 3, -3, 0];
const EYE_HIGH = [1.7, 2.3]; // eye height, then standing on the kerb: Burgess Hill has a hedge across its forecourt
function eyeViewpoint(spot, groundAt) {
  const fx = Math.sin(spot.heading), fz = Math.cos(spot.heading), lx = Math.cos(spot.heading), lz = -Math.sin(spot.heading);
  const under = (o, root) => { for (let p = o; p; p = p.parent) if (p === root) return true; return false; };
  // Only what could possibly be in the way. A test centre has five thousand meshes in sight and a
  // raycast walks every one of them (and every blade inside an instanced clump), which made the
  // worst case - nothing clear, so every candidate tried - take seven seconds with the game frozen.
  // Filter on the bounding SPHERE, never on an object's position: a tile mesh is anchored far from
  // the hedge it holds, and filtering by position is exactly what hid Stoke's forecourt from this.
  const bay = new THREE.Vector3(spot.x, groundAt(spot.x, spot.z), spot.z);
  const sphere = new THREE.Sphere();
  const meshes = [];
  world.scene.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry || under(o, spot.carRoot)) return;
    if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
    if (!o.geometry.boundingSphere) return;
    sphere.copy(o.geometry.boundingSphere).applyMatrix4(o.matrixWorld);
    if (sphere.center.distanceTo(bay) - sphere.radius < 40) meshes.push(o); // every candidate is within 21 m of the bay
  });
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  /** what you'd stand on at a point: more than a step above the terrain is a roof or a tree, not a floor */
  const floor = (x, z) => {
    const g = groundAt(x, z);
    ray.set(new THREE.Vector3(x, g + 12, z), down);
    ray.near = 0; ray.far = 24;
    const hit = ray.intersectObjects(meshes, false)[0];
    return hit && hit.point.y - g <= 1.5 && hit.point.y > g ? hit.point.y : g;
  };
  const bayY = floor(spot.x, spot.z);
  if (spot.carRoot && bayY > spot.carRoot.position.y + 0.01) { spot.carRoot.position.y = bayY; spot.carRoot.updateMatrixWorld(true); }
  const at = spot.plateMesh
    ? spot.plateMesh.getWorldPosition(new THREE.Vector3())
    : new THREE.Vector3(spot.x, bayY + 0.5, spot.z);
  // Judge each spot by rendering it and looking at the plate, not by casting a ray at it. Rays and
  // the renderer disagree here: Coventry's forecourt grass is drawn from a shader that moves its
  // vertices, so a ray passes through what the eye plainly sees, and the check stood the player in
  // front of a wall of grass and asked them to read a plate behind it. A draw is also cheaper than
  // a cast against a merged forecourt tile, and it measures the one thing that matters.
  let best = null, bestSeen = -1;
  // measured from the plate, not from the bay: 20 m from the plate is what the real check means
  for (const h of EYE_HIGH) for (const d of EYE_BACK) for (const s of EYE_SIDE) {
    // eye height off the bay's own surface. Not off whatever happens to be underfoot: at Coventry
    // that put the camera on top of a hedge, looking down into the grass with the car off the top
    // of the screen. You and the car are standing on the same forecourt.
    const cand = { x: at.x - fx * d + lx * s, y: bayY + h, z: at.z - fz * d + lz * s, d, at };
    aimAtPlate(cand);
    const seen = plateSeen(spot.plateMesh);
    if (seen > 0.68) return { ...cand, seen }; // a plate with nothing in front of it shows about 0.78; hedges covering part of it score lower
    if (seen > bestSeen) { bestSeen = seen; best = { ...cand, seen }; }
  }
  return best; // nothing clear anywhere: the least hidden, rather than refuse to run the test
}

/** point the camera at a viewpoint's plate, zoomed to read it; the frame loop then leaves it alone */
function aimAtPlate(view) {
  // At the usual 62 degree field of view a plate's 79 mm characters come out three pixels tall: no
  // one can read that, so the four look-alike answers were a one-in-four guess. So focus - a field
  // of view narrow enough to land the characters near 20 px whatever the size of the window.
  const zoom = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan((viewH() * PLATE_H * PLATE_CHAR) / (view.d * 2 * 20))), 6, 30);
  const drop = view.d * Math.tan(THREE.MathUtils.degToRad(zoom) / 2) * 0.36; // aim low, so the plate sits above the card you answer on
  eyeShot = {
    pos: new THREE.Vector3(view.x, view.y, view.z),
    look: view.at.clone().setY(view.at.y - drop),
    fov: zoom,
  };
  snapCamera();
}

/**
 * Take the planting out of the forecourt for the few seconds the eyesight check lasts, and give it
 * back afterwards. A real test centre has a clear view across its car park; the map's does not, and
 * where it doesn't there is nothing to be done by standing somewhere else - Coventry's bay is in
 * long grass and Burgess Hill's is inside a hedge, which the camera was then inside too. Scenery is
 * merged one mesh per tile, so this is the whole tile's bushes, for a shot 9 degrees wide of a car
 * 20 m away. Returns the undo.
 */
function clearSceneryForCheck() {
  const hidden = [];
  world.scene.traverse((o) => { if (o.visible && typeof o.name === 'string' && o.name.startsWith('scenery')) { o.visible = false; hidden.push(o); } });
  return () => { for (const o of hidden) o.visible = true; };
}

const PLATE_CORNERS = [[-0.26, -0.0555], [0.26, -0.0555], [0.26, 0.0555], [-0.26, 0.0555]];
/** render, then count how much of the plate's rectangle on screen is really the plate: 0 to 1 */
function plateSeen(mesh) {
  if (!mesh) return 1;
  const fwd = camera.getWorldDirection(new THREE.Vector3());
  const p = new THREE.Vector3();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const W = renderer.domElement.width, H = renderer.domElement.height;
  for (const [cx, cy] of PLATE_CORNERS) {
    p.set(cx, cy, 0).applyMatrix4(mesh.matrixWorld);
    if (p.clone().sub(camera.position).dot(fwd) <= 0) return 0; // behind you: project() would lie
    p.project(camera);
    const px = (p.x * 0.5 + 0.5) * W, py = (-p.y * 0.5 + 0.5) * H;
    x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
  }
  const ax = Math.max(0, Math.floor(x0)), bx = Math.min(W, Math.ceil(x1));
  const ay = Math.max(0, Math.floor(y0)), by = Math.min(H, Math.ceil(y1));
  if (bx - ax < 4 || by - ay < 2) return 0; // off the screen, or too small to read anyway
  draw();
  try {
    const gl = renderer.getContext();
    const w = bx - ax, h = by - ay, n = w * h, buf = new Uint8Array(n * 4);
    gl.readPixels(ax, H - by, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf); // GL counts rows from the bottom
    let yellow = 0, dark = 0;
    for (let i = 0; i < n; i++) {
      const r = buf[i * 4], g = buf[i * 4 + 1], b = buf[i * 4 + 2];
      if (r > 110 && g > 90 && b < 120 && r + g > 2.2 * b) yellow++;
      if (0.3 * r + 0.6 * g + 0.1 * b < 90) dark++; // the characters: a fifth of a plate is black
    }
    // The characters have to be there too. Burgess Hill's camera sat inside a hedge, where the
    // glare washed the whole frame one shade of yellow and counting yellow alone called it perfect.
    return dark < n * 0.05 ? 0 : yellow / n;
  } catch { return 1; } // can't read the buffer: take the spot rather than hunt for ever
}

// multiple-choice modal for the eyesight check and show me / tell me. Resolves true if right, or null if cancelled.
let quizCancel = null;
// reveal: shows green/red feedback before closing (everywhere except the real test, where the examiner stays silent)
// autoAdvance: if false (Road Signs drill), waits for a click after a wrong pick instead of auto-skipping on a timer
function quiz({ title, q, a, plate = false, img = null, cancelable = false, reveal = false, autoAdvance = true, keepMode = false }) {
  return new Promise((resolve) => {
    keys.clear();
    if (document.activeElement?.blur) document.activeElement.blur();
    const order = a.map((_, i) => i).sort(() => Math.random() - 0.5);
    $('quiz-title').textContent = title;
    $('quiz-q').textContent = q;
    const plateEl = $('quiz-plate');
    plateEl.textContent = '';
    if (typeof img === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(img)) {
      const im = document.createElement('img');
      im.src = img;
      im.alt = 'road sign';
      plateEl.appendChild(im);
      plateEl.classList.remove('hidden');
    } else {
      plateEl.classList.add('hidden');
    }
    $('quiz').dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
    $('quiz').classList.toggle('eyes', plate); // the eyesight check: nothing blurred over the view, and the card clear of the car
    const closeBtn = $('quiz-close');
    if (closeBtn) {
      closeBtn.classList.toggle('hidden', !cancelable);
      closeBtn.onclick = cancelable ? () => done(null) : null;
    }
    const box = $('quiz-a');
    box.innerHTML = '';
    box.classList.remove('reveal');
    box.parentElement.querySelector('.quiz-note')?.remove();
    let shown = false, revealTimer = null, closed = false, pickedOk = false;
    for (const i of order) {
      const b = document.createElement('button');
      b.textContent = a[i];
      if (plate) b.className = 'plate';
      if (i === 0) b.dataset.right = '1';
      b.onclick = () => {
        b.blur();
        if (shown) { done(pickedOk); return; } // the answer is up: any click carries on
        if (!reveal) { done(i === 0); return; }
        shown = true;
        pickedOk = i === 0;
        box.classList.add('reveal');
        if (pickedOk) {
          audio.sfx('cp');
          b.classList.add('right');
          const note = document.createElement('p');
          note.className = 'quiz-note ok';
          note.textContent = 'Correct!';
          box.after(note);
          revealTimer = setTimeout(() => done(true), 650);
        } else {
          audio.sfx('spend');
          b.classList.add('wrong');
          box.querySelector('[data-right]').classList.add('right');
          const note = document.createElement('p');
          note.className = 'quiz-note';
          note.textContent = 'Not quite — the right answer is in green. Click any button to continue.';
          box.after(note);
          if (autoAdvance) revealTimer = setTimeout(() => done(false), 7000);
        }
      };
      box.appendChild(b);
    }
    const back = mode;
    mode = 'quiz';
    $('quiz').classList.remove('hidden');
    quizCancel = cancelable ? () => done(null) : null;
    function done(ok) {
      clearTimeout(revealTimer);
      if (closed) return; // the reveal's timer and a click can both arrive
      closed = true;
      quizCancel = null;
      if (closeBtn) closeBtn.onclick = null;
      if (!keepMode) {
        $('quiz').classList.add('hidden');
        $('quiz').classList.remove('eyes');
        mode = back;
      }
      if (ok != null && !shown) audio.sfx(ok ? 'cp' : 'spend'); // (a revealed answer already sounded)
      keys.clear();
      resolve(ok);
    }
    if (import.meta.env.DEV && window.__game?.autoQuiz) setTimeout(() => done(true), 0);
  });
}

// the study guides (guides.js): the world waits while one is open, as it does for a question
let guideBack = null;
const guideHooks = {
  open: () => { keys.clear(); guideBack = mode; mode = 'guide'; },
  close: () => { if (mode === 'guide') mode = guideBack || 'foot'; guideBack = null; },
  quiz: (item) => quiz(item),
  toast: (t, ms) => hud.toast(t, ms),
  sfx: (k) => audio.sfx(k),
  theme: () => (state.theme === 'dark' ? 'dark' : 'light'),
};
/** ten road signs to name, from the phone (study at home; not marked) */
let signDrillActive = false;
async function signDrill(n = 10) {
  if (signDrillActive) return;
  signDrillActive = true;
  const returnMode = mode === 'phone' ? prevMode : mode;
  if (mode === 'phone') { phone.show(false); hud.show(true); }
  mode = 'quiz'; // hold paused across the whole drill so the car never rolls between questions
  keys.clear();
  let right = 0, seen = 0;
  try {
    for (let i = 0; i < n; i++) {
      const ok = await quiz({ ...signQuestion(), title: `Road signs · ${i + 1} of ${n}`, cancelable: true, reveal: true, autoAdvance: false, keepMode: i < n - 1 });
      if (ok == null) break;
      seen++;
      if (ok) right++;
    }
  } finally {
    $('quiz').classList.add('hidden');
    $('quiz').classList.remove('eyes');
    mode = returnMode;
    keys.clear();
    signDrillActive = false;
  }
  if (seen > 0) hud.toast(`Road signs: ${right} of ${seen} right`, 3800);
}
let lessonClearTimer = null;
const lessonHooks = {
  playerName: () => state.name || '',
  quiz: (item) => quiz(item),
  // at a red light in a lesson the instructor sometimes asks you to name a sign (not marked)
  signQuiz: () => quiz({ ...signQuestion(), title: 'While we wait at the lights · not marked', reveal: true }).then((ok) => { if (ok) hud.toast('Right!', 1800); return ok; }),
  estop(on) { $('estop').classList.toggle('hidden', !on); if (on) audio.sfx('go'); },
  say(text) { speak(text); },
  hud(info) { hud.lesson(info); },
  satnav(info) { hud.satnav(info); },
  // an angled start pulls up behind a parked car: a body and a box to steer round
  parkedCar(p) {
    const m = buildCar({ ...TRAFFIC[1 % TRAFFIC.length], color: 0x6b1f2a });
    m.root.position.set(p.x, world.heightAt ? world.heightAt(p.x, p.z) : 0, p.z);
    m.root.rotation.y = p.heading;
    world.scene.add(m.root);
    return { m, box: world.colliders.obb(p.x, p.z, 1.9, 4.5, p.heading) };
  },
  removeParked(h) { h.m.root.parent?.remove(h.m.root); world.colliders.remove(h.box); },
  flash(text) { hud.toast(text, 2600); audio.sfx('spend'); },
  cancelled(why) {
    clearTimeout(lessonClearTimer);
    resetStopBtn();
    lesson = null;
    freeExam.reset();
    hud.exam(null, false);
    hud.lesson(null);
    hud.satnav(null);
    $('estop').classList.add('hidden');
    if (why) hud.toast(why, 2600);
  },
  result(r) {
    resetStopBtn();
    const run = lesson;
    lesson = null;
    freeExam.reset();
    hud.exam(null, false);
    clearTimeout(lessonClearTimer);
    hud.lesson(null);
    hud.satnav(null);
    const uk = state.uk;
    const rec = (uk.lessons[r.id] = uk.lessons[r.id] || { tries: 0, passed: false, best: null });
    const firstPass = r.passed && !rec.passed;
    rec.tries += 1;
    if (r.passed) { rec.passed = true; rec.best = rec.best == null ? r.counts.minor : Math.min(rec.best, r.counts.minor); }
    // only the real test counts: the licence, the money and the tally. A mock is practice of the same
    // format, and it goes in the history so you can see yourself improve
    // (a test you stopped yourself has no result, so it isn't a test taken and stays out of the history)
    const stopped = r.terminated === 'player';
    if (r.real && !stopped) uk.tests += 1;
    let reward = 0;
    if (r.real && r.passed && !uk.licence) reward = 5_000_000;
    // the real UK rule: pass in an automatic, drive automatics only; pass in a manual, drive both
    let licenceNews = null;
    if (r.passed && r.real) {
      if (r.trans === 'manual' && uk.licence !== 'full') { uk.licence = 'full'; licenceNews = 'Full UK driving licence (manual and automatic). Well done.'; }
      else if (r.trans === 'auto' && !uk.licence) { uk.licence = 'auto'; licenceNews = 'UK driving licence: automatic cars only. Pass in a manual to upgrade it.'; }
    }
    if (licenceNews) setTimeout(() => hud.reward({ kind: 'level', title: licenceNews }), 1500);
    // the test history (Kent tests only): what you need to see yourself improve
    if (r.mock && !r.practice && r.sheet && !stopped) {
      const rows = {};
      for (const R of r.sheet.rows) if (R.d || R.s || R.x) rows[R.key] = [R.d, R.s, R.x];
      uk.history.push({ at: new Date().toISOString(), id: r.id, title: r.title, kind: r.real ? 'real' : 'mock', centre: r.generated?.centre || (r.id === 'mock-canterbury' ? 'canterbury' : 'herne'), centreName: r.generated?.centreName || null,
        trans: r.trans, seed: r.generated?.seed ?? null, passed: r.passed, minor: r.counts.minor, serious: r.counts.serious, dangerous: r.counts.dangerous, rows, main: r.brief?.main || '', minutes: +(r.time / 60).toFixed(1) });
      if (uk.history.length > 60) uk.history.splice(0, uk.history.length - 60);
    }
    save();
    if (reward) { addFundsUI(reward, 'Passed your UK driving test'); }
    if (r.passed) P.emit('lesson');
    $('res-name').textContent = r.mock ? `${r.title} · ${r.trans === 'manual' ? 'manual' : 'automatic'}` : `Lesson · ${r.title}`;
    $('res-medal').textContent = r.terminated === 'danger' ? 'TEST STOPPED · DANGEROUS FAULT'
      : r.terminated === 'serious' ? 'TEST STOPPED · SERIOUS FAULT'
      : r.terminated === 'player' ? 'STOPPED EARLY · REPORT SO FAR'
      : !r.passed ? 'NOT PASSED'
      : r.real ? (uk.licence === 'full' ? 'PASSED · FULL UK LICENCE' : 'PASSED · AUTOMATIC LICENCE')
      : r.mock ? 'MOCK PASSED · READY FOR THE REAL TEST' : 'PASSED';
    $('res-medal').style.color = r.passed ? 'var(--green-soft)' : 'var(--red-soft)';
    // a generated test can be driven again on the same seed: offer it in the action row, not buried in the sheet
    const retry = $('res-retry');
    if (r.generated) { retry.dataset.retest = `${r.generated.centre}:${r.generated.seed}`; retry.classList.remove('hidden'); }
    else retry.classList.add('hidden');
    $('res-time').textContent = `${r.counts.minor}`;
    $('res-sub').innerHTML = `driving fault${r.counts.minor === 1 ? '' : 's'} · ${r.counts.serious} serious · ${r.counts.dangerous} dangerous${reward ? ` · +£${reward.toLocaleString('en-GB')}` : ''}${sheetHtml(r)}`;
    $('result').querySelector('.modal').classList.toggle('sheet', !!(r.sheet && r.mock));
    drawResultMap(r.map);
    prevMode = mode;
    mode = 'result';
    if (car) car.park();
    audio.sfx(r.passed ? 'medal' : 'spend');
    $('result').dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
    $('result').classList.remove('hidden');
    return run;
  },
};
// ---------- the examiner's marking sheet (DL25) on the result screen ----------
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** tally strokes, the way an examiner marks driving faults: |||| then a fifth across them */
const tally = (n) => (n ? '<span class="tally">' + '<s>||||</s> '.repeat(Math.floor(n / 5)) + '|'.repeat(n % 5) + '</span>' : '');
function sheetHtml(r) {
  if (!r.sheet || !r.mock) { // lessons: the faults and the lesson's tasks; tests get the whole DL25
    const lines = r.lines.length ? r.lines.map((l) => `<div class="${l.sev}">${l.sev === 'minor' ? 'Driving fault' : l.sev === 'serious' ? 'Serious' : 'Dangerous'} · ${esc(l.cat)}${l.n > 1 ? ` ×${l.n}` : ''}</div>`).join('') : '<div>No faults at all. Textbook.</div>';
    const tasks = r.tasks ? `<div class="tasks">${Object.entries(r.tasks).map(([k, v]) => `<span class="${v ? 'done' : ''}">${v ? '✓' : '·'} ${{ up4: 'Up to fourth', down: 'Changed down for a junction', block: 'Block change', start: 'Started the engine', bite: 'Found the bite', biteDown: 'Clutch down at the bite', stall: 'Stalled on purpose', recover: 'Recovered the stall', astart: 'Started the engine', select: 'Selected D', creep: 'Creep control', reverse: 'Reversed in R', select2: 'Back into D', secureP: 'Parked: handbrake and P' }[k] || k}</span>`).join('')}</div>` : '';
    // the instructor's debrief by skill (coach.js): how many, how many cleanly, and each step
    const k = r.skill;
    const skill = k ? `<div class="skill"><h4>Today's skill: ${esc(k.name)}</h4>
        <div class="skill-head"><b>${k.clean}</b> of <b>${k.done}</b> done cleanly</div>
        <div class="skill-steps">${k.steps.map((x) => `<div class="${x.ok === x.of ? 'ok' : 'miss'}"><span>${esc(x.name)}</span><b>${x.ok}/${x.of}</b></div>`).join('')}</div>
        ${k.issues.length ? `<div class="skill-issues">${k.issues.map((t) => `<div>${esc(t)}</div>`).join('')}</div>` : ''}</div>` : '';
    return `${skill}<div class="faults">${lines}</div>${tasks}`;
  }
  const S = r.sheet, B = r.brief || { improve: [] };
  const rows = S.rows.map((R) => `<tr class="${R.d || R.s || R.x ? 'hit' : ''}"><td>${esc(R.label)}${Object.keys(R.subs).length ? `<small>${Object.entries(R.subs).map(([k, n]) => `${k}${n > 1 ? ' ×' + n : ''}`).join(' · ')}</small>` : ''}</td><td>${tally(R.d)}</td><td class="s">${R.s ? (R.habitual ? 'S*' : 'S'.repeat(R.s)) : ''}</td><td class="x">${R.x ? 'D'.repeat(R.x) : ''}</td></tr>`).join('');
  const improve = B.improve.map((i) => `<div class="imp"><b>${esc(i.row)}</b>${i.s || i.x ? ` <em>${i.x ? 'dangerous' : 'serious'}</em>` : ''} <span>${i.d ? `${i.d} driving fault${i.d === 1 ? '' : 's'}` : ''}</span>
      ${i.where.map((w) => `<div class="where">${esc(w)}</div>`).join('')}<div class="why">${esc(i.why)}</div><div class="tip">Practise: ${esc(i.tip)}</div></div>`).join('');
  const g = r.generated;
  return `<div class="dl25">
      <div class="verdict">${esc(B.spoken || B.verdict || '')}</div>
      ${g ? `<div class="route">${esc(g.centreName)} · seed ${g.seed} · ${g.manoeuvre === 'baypark' ? 'forward bay park' : 'pull up on the right and reverse'} · independent driving by ${g.indep.mode === 'signs' ? `signs for ${esc(g.indep.target)}` : 'sat nav'} · ${(r.time / 60).toFixed(1)} min · ${esc(g.stretches.join(', '))}</div>` : ''}
      ${g ? '<div class="map-panel"><canvas id="res-map" width="360" height="200"></canvas><div class="map-legend"><span class="start">Start</span><span class="d">Driving</span><span class="s">Serious / dangerous</span></div></div>' : '<canvas id="res-map" width="360" height="200"></canvas>'}
      <table><thead><tr><th>DL25</th><th>Driving faults</th><th>S</th><th>D</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="total">Total driving faults <b>${S.total}</b> · serious <b>${S.serious}</b> · dangerous <b>${S.dangerous}</b> · ${r.terminated === 'player' ? 'NO RESULT: stopped before the end' : `${S.passed ? 'PASS' : 'FAIL'} (15 or fewer driving faults, no serious or dangerous)`}</div>
      ${S.habitual.length ? `<div class="note">S* ${esc(S.habitual.join(', '))}: four or more driving faults of the same kind. Examiners can mark a fault repeated like that as serious (DT1: a fault can "by constant repetition, be regarded as serious").</div>` : ''}
      ${improve ? `<h4>What to improve</h4>${improve}` : '<h4>Nothing to improve today</h4>'}
      ${checklistHtml(r.checks)}
      ${r.signs?.length ? `<h4>Signs on your route</h4><div class="signs">${r.signs.map((x) => `<span>${esc(x.sign)}${x.n > 1 ? ` ×${x.n}` : ''}</span>`).join('')}</div>` : ''}
    </div>`;
}
/** every instruction the examiner gave, in order: ✓ carried out cleanly, ✗ with the first fault marked on it */
function checklistHtml(checks) {
  if (!checks?.length) return '';
  const ok = checks.filter((c) => c.st === 'ok').length;
  const mark = { ok: '✓', bad: '✗', cut: '·', now: '·' };
  return `<h4>The examiner's instructions · ${ok} of ${checks.length} done cleanly</h4><ol class="checks">${checks.map((c) => `<li class="${c.st}${c.sev ? ' ' + c.sev : ''}"><i>${mark[c.st] || '·'}</i><span>${esc(c.text)}${c.st === 'bad' && c.why ? `<em>${esc(c.why)}</em>` : c.st === 'cut' ? '<em>the test ended here</em>' : ''}</span></li>`).join('')}</ol>`;
}
/** the route with a dot where each fault happened (amber driving, red serious, purple dangerous) */
function drawResultMap(map) {
  const cv = document.getElementById('res-map'); if (!cv || !map?.pts?.length) return;
  const ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of map.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const k = Math.min((W - 24) / Math.max(1, x1 - x0), (H - 24) / Math.max(1, z1 - z0)), ox = (W - (x1 - x0) * k) / 2, oz = (H - (z1 - z0) * k) / 2;
  const P = (x, z) => [ox + (x - x0) * k, oz + (z - z0) * k];
  ctx.clearRect(0, 0, W, H); ctx.fillStyle = 'rgba(255,255,255,0.04)'; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(53,174,226,0.9)'; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.beginPath();
  map.pts.forEach(([x, z], i) => { const [a, b] = P(x, z); if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); }); ctx.stroke();
  const [sx, sz] = P(...map.pts[0]); ctx.fillStyle = '#e8c77a'; ctx.beginPath(); ctx.arc(sx, sz, 5, 0, Math.PI * 2); ctx.fill();
  // dots match the table: amber driving fault, red serious or dangerous (--amber / --red)
  for (const f of map.faults) { const [a, b] = P(f.x, f.z); ctx.fillStyle = f.sev === 'minor' ? '#ffb340' : '#ff453a'; ctx.beginPath(); ctx.arc(a, b, f.sev === 'minor' ? 4 : 6, 0, Math.PI * 2); ctx.fill(); }
}
$('result').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.retest) { const i = b.dataset.retest.lastIndexOf(':'); closeResult(); startTest(b.dataset.retest.slice(0, i), +b.dataset.retest.slice(i + 1), 'mock'); } // a route driven again is practice
});
function addFundsUI(amount, title) {
  state.balance += amount;
  state.log.push({ amount, reason: title, at: new Date().toISOString() });
  save();
  hud.reward({ kind: 'win', title, amount });
}

// Whitmore is not a place you can go any more; this stays so tools/lesson-check.mjs can drive its fixtures
async function goUK() {
  if (world.id === 'uk') return;
  mode = 'cutscene';
  if (car) { car.park(); car = null; }
  hud.show(false);
  await fade(1);
  enterWorld('uk');
  renderer.compile(world.scene, camera);
  hud.show(true);
  await fade(0);
}
async function goHome() {
  mode = 'cutscene';
  if (car) { car.park(); car = null; }
  hud.show(false);
  await fade(1);
  await ensureWorldData('city');
  enterWorld(HOMES.includes(state.world) ? state.world : 'city');
  hud.show(true);
  await fade(0);
}
/** fill the Kent tiles round a point while the screen is faded (the lesson starts somewhere the player isn't) */
/** build the tiles round a point. With `radius`, stop as soon as everything that near is finished. */
async function warmTiles(x, z, ms = 1500, radius = 0) {
  if (!world.tiles) return;
  world.player = { x, z, r: 0 };
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    world.tiles.update(x, z, 0.016);
    if (radius && world.tiles.readyAround(x, z, radius)) return;
    await wait(0);
  }
}
/**
 * A test from a pool, or { route: null, why }. A seed now and then has no fair route from a centre
 * (Manchester's estates are thin): a new test just takes the next seed rather than telling the player
 * it couldn't plan one. A retry of a given route can't -- it is that route or none.
 */
function planTest(w, pool, seed) {
  const fixed = seed != null;
  let why = null;
  for (let k = 0; k < (fixed ? 1 : 6); k++) {
    const s = fixed ? seed : Math.floor(Math.random() * 1e9) >>> 0;
    try { return generateTest(w.net, pool, s); } catch (err) { why = err.message; }
  }
  return { route: null, why };
}
/**
 * A 15-minute driving test from one of Driving City's test centres (an area id: 'kent' is Herne Bay,
 * 'leeds', 'manchester' ...; 'any' picks one) on a route made from a seed (a new one each time, or the seed
 * of a test you want to retry). The route is planned off the map round that centre, inside its own area.
 *
 * 'whole' is the whole-city mock instead: one drive from a town's centre to a neighbour's over the link
 * road between them, about half an hour. It is a mock only -- the real test is the DVSA format, 15
 * minutes inside one town -- so a real test asked for 'whole' falls back to the town it would start in.
 */
async function startTest(centre = 'any', seed = null, kind = 'mock') {
  const areas = CITY.areas.map((a) => a.id);
  if (centre === 'herne') centre = 'kent'; // a retry from before the city: Herne Bay is its Kent area now
  // the whole city is a mock: an examiner's test stays in its area
  // ('whole' picks a pair; 'whole:<from>:<to>' is a retry of one, the pair being part of that route)
  let whole = centre === 'whole' || centre.startsWith('whole:');
  if (whole && kind === 'real') { whole = false; centre = 'any'; }
  if (centre === 'any') centre = areas[Math.floor(Math.random() * areas.length)];
  if (!whole && !areas.includes(centre)) { hud.toast("That test centre isn't in Driving City any more. Start a new test from the phone.", 4000); return; }
  await ensureWorldData('city');
  const w = getWorld('city');
  if (whole) {
    // a town and one it has a link road to, so the drive between them is a road and not the ring road
    const pairs = CITY.links.filter((l) => areas.includes(l.a) && areas.includes(l.b));
    const asked = centre.split(':').slice(1);
    const linked = asked.length === 2 && pairs.some((l) => (l.a === asked[0] && l.b === asked[1]) || (l.a === asked[1] && l.b === asked[0]));
    let ia, ib;
    if (linked) [ia, ib] = asked;
    else { const l = pairs[Math.floor(Math.random() * pairs.length)]; [ia, ib] = Math.random() < 0.5 ? [l.b, l.a] : [l.a, l.b]; }
    const A = w.areas.find((a) => a.id === ia), B = w.areas.find((a) => a.id === ib);
    const pool = wholeCityPool(w.net, w.net.testCentres.find((t) => t.area === ia), w.net.testCentres.find((t) => t.area === ib),
      { idA: ia, idB: ib, boundsA: A.box, boundsB: B.box, timeK: REGIONS[ia]?.timeK, nameA: A.name, nameB: B.name });
    const gen = planTest(w, pool, linked ? seed : null);
    if (!gen.route) { hud.toast(`Couldn't plan a drive across the city (${gen.why}). Try again.`, 4000); return; }
    gen.meta.area = ia; // the town it starts in: where the eyesight car is parked, and where the car starts
    gen.signs = signsOnRoute(w.net, gen.route);
    return startLesson(testDef(gen, 'mock'));
  }
  const tc = w.net.testCentres.find((t) => t.area === centre), area = w.areas.find((a) => a.id === centre);
  // The two areas off the Kent sheet keep their hand-made, measured pools (moved to where they sit in
  // the city); the rest are read off the map
  const pool = KENT_AREAS[centre] ? shiftedPool(KENT_AREAS[centre], [area.x, area.z], { key: centre, world: 'city', tc })
    : autoPool(w.net, tc, { key: centre, world: 'city', bounds: area.box, timeK: REGIONS[centre]?.timeK });
  pool.name = area.name;
  const gen = planTest(w, pool, seed);
  if (!gen.route) { hud.toast(`Couldn't plan a test route there (${gen.why}). Try again.`, 4000); return; }
  gen.signs = signsOnRoute(w.net, gen.route);
  return startLesson(testDef(gen, kind));
}
/** to a city for its test, with the region's map loaded first */
async function goCity(id) {
  // the area's map first, so a dropped download never strands you behind the fade
  try { await ensureWorldData(id); } catch { hud.toast('Couldn\'t download that area\'s map. Check your connection and try again.', 4000); return; }
  mode = 'cutscene';
  if (car) { car.park(); car = null; }
  hud.show(false);
  await fade(1);
  enterWorld(id);
  renderer.compile(world.scene, camera);
  hud.show(true);
  await fade(0);
}
// set while a lesson or test is being set up (the fades, the eyesight check, the tell me question):
// the learner car is already yours but the lesson isn't built yet, and free driving's tally must not
// come back on in that gap and sit over the eyesight check
let lessonStarting = false;
async function startLesson(id) {
  lessonStarting = true;
  try { return await setUpLesson(id); } finally { lessonStarting = false; }
}
async function setUpLesson(id) {
  let def = typeof id === 'object' ? id : LESSONS.find((l) => l.id === id); // (let: the parking practice resolves its route where the car is, below)
  // Kent lessons start at their test centre; the Whitmore ones are practice in the made-up town; a
  // city's test starts at that city's centre
  // Kent's lessons are Herne Bay's and the Canterbury mock's, and both towns are areas of Driving City
  // now, so every one of them runs there: nothing is left that needs the Kent world.
  const kentLesson = def.world === 'kent';
  const where = kentLesson ? 'city' : REGION_WORLDS.includes(def.world) ? def.world : 'uk';
  if (world.id !== where) await (where === 'uk' ? goUK() : goCity(where));
  if (world.id !== where) return; // the trip was called off (its map wouldn't download): don't start the lesson in the wrong world
  const tiled = where !== 'uk'; // Kent and the cities stream tiles: warm them behind a fade
  clearTimeout(lessonClearTimer);
  resetStopBtn();
  if (lesson) lesson.cancel();
  hud.exam(null, false); // a set lesson marks its own route; hide the free-drive tally
  // sitting in one of your own cars: the lesson or test is in that one (its looks, the learner's calm handling)
  if (car && car.id !== 'learner' && CARS[car.id] && P.ownsCar(car.id) && state.uk.lessonCar !== car.id) {
    state.uk.lessonCar = car.id; save();
    for (const w of Object.values(worlds)) rebuildLearner(w);
  }
  const prevSnap = { car, mode, px: player.pos.x, pz: player.pos.z, ph: player.heading };
  const restoreBefore = () => {
    eyeShot = null;
    if (prevSnap.car && world.cars.includes(prevSnap.car)) {
      car = prevSnap.car;
      player.mesh.visible = false;
      prevMode = 'car';
    } else {
      car = null;
      player.pos.set(prevSnap.px, world.heightAt ? world.heightAt(prevSnap.px, prevSnap.pz) : 0, prevSnap.pz);
      player.heading = prevSnap.ph;
      player.mesh.visible = true;
      prevMode = 'foot';
    }
    snapCamera();
  };
  const learner = world.cars.find((c) => c.id === 'learner') || rebuildLearner(world);
  if (car && car !== learner) car.park();
  car = learner;
  mode = 'car';
  player.mesh.visible = false;
  camMode = 0;
  eyeShot = null; // a cancelled or restarted lesson must not inherit the eyesight shot
  drive.indicator = null;
  for (const k in autoState) delete autoState[k];
  const inCity = where === 'city';
  // a Kent lesson's centre is the city area it now sits in: Herne Bay's routes are the Kent area, the
  // Canterbury mock is Canterbury
  const centre = inCity
    ? (kentLesson ? CENTRES[def.centre || KENT_ROUTES[def.route]?.centre]?.area || 'kent' : def.generated?.area || def.generated?.centre)
    : null;
  // the gearbox you're learning in (the clutch and gears lessons are always in the manual)
  learner.setTrans(def.trans || state.uk.trans);
  if (learner.autoBadge) learner.autoBadge.visible = learner.trans === 'auto';
  const autoQuiz = Boolean(import.meta.env.DEV && window.__game?.autoQuiz);
  if (tiled && !autoQuiz) { hud.show(false); await fade(1); }
  const pre = [];
  if (def.checks && inCity && world.eyesight?.some((e) => e.centre === centre)) { // an eyesight car is parked at every Driving City centre
    // the real test opens with an eyesight check (read a number plate about 20 m away) and a tell me question
    const spot = world.eyesight?.find((e) => e.centre === centre) ?? { x: world.parked.x, z: world.parked.z, heading: 0 };
    world.setPlate?.(randomPlate(), centre);
    player.mesh.visible = true;
    car = null;
    mode = 'foot';
    // stand 20 m behind the car (and a step to its left), looking at its number plate
    const fx = Math.sin(spot.heading), fz = Math.cos(spot.heading), lx = Math.cos(spot.heading), lz = -Math.sin(spot.heading);
    const groundAt = (x, z) => (world.heightAt ? world.heightAt(x, z) : 0); // a test centre can sit on a hill
    player.pos.set(spot.x - fx * 22 + lx, groundAt(spot.x - fx * 22 + lx, spot.z - fz * 22 + lz), spot.z - fz * 22 + lz);
    player.heading = spot.heading;
    // Everything within 80 m has to be standing before we can tell what it hides: at Stoke a verge
    // arrived a second after the check had picked its spot, and hid the plate behind it.
    if (tiled) await warmTiles(player.pos.x, player.pos.z, autoQuiz ? 0 : 8000, 80);
    // Stand where the plate can be seen and look. The question says how far away that turned out
    // to be, which is 20 m unless something still had to be stepped round.
    const undo = [];
    const replant = () => { for (const u of undo) u(); undo.length = 0; };
    const frame = () => {
      // the forecourt as the map has it first: ten of the twelve centres have a plain view across
      // their car park, and clearing those of their planting only costs them their car park
      let view = eyeViewpoint(spot, groundAt);
      if (view.seen <= 0.68) { undo.push(clearSceneryForCheck()); view = eyeViewpoint(spot, groundAt); }
      aimAtPlate(view); // eyeViewpoint left the camera on its last trial shot, so set the chosen one
      player.pos.set(view.x - fx, groundAt(view.x - fx, view.z - fz), view.z - fz); // a step behind the camera, out of its shot
      return view;
    };
    let view = frame();
    if (tiled) { hud.show(true); await fade(0); }
    draw();
    if (!autoQuiz) {
      // no distance here: the second look below can move you, and the question states the real one
      hud.toast('Look at the dark blue car ahead — read its number plate', 3200);
      await wait(3400);
      // Tiles keep arriving while that message is up, and a new one brings its own scenery, so
      // this is the first moment the scene is certainly finished. Clear it and look again before
      // asking: Burgess Hill's first look was taken before its forecourt hedge existed, and the
      // answer was given facing the inside of it.
      view = frame();
    }
    snapCamera(); // the shot, exactly, at the moment of reading
    const eyes = await quiz({ title: 'Eyesight check', q: `Read the number plate on the dark blue car ${centre === 'canterbury' ? 'parked in front of the test centre' : 'in the bay ahead'} (about ${Math.round(view.d)} metres away). Which is it?`, a: plateOptions(world.plate), plate: true, cancelable: true });
    if (eyes == null) {
      replant();
      restoreBefore();
      mode = prevMode;
      return;
    }
    if (!eyes) {
      replant();
      restoreBefore();
      hud.exam(null, false);
      hud.lesson(null);
      $('res-name').textContent = def.real ? 'Driving test result' : 'Mock test result';
      $('res-medal').textContent = 'NOT PASSED · EYESIGHT';
      $('res-medal').style.color = 'var(--red-soft)';
      $('res-time').textContent = 'Eyesight';
      $('res-sub').innerHTML = `The plate was <b>${esc(world.plate)}</b>. You couldn't read the number plate, so the test can't go ahead. On the real test you'd get a second try with a different car.`;
      $('res-retry').classList.add('hidden');
      $('result').querySelector('.modal').classList.remove('sheet');
      mode = 'result';
      $('result').dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
      $('result').classList.remove('hidden');
      return;
    }
    const tm = TELL_ME[Math.floor(Math.random() * TELL_ME.length)];
    const tmRes = await quiz({ title: 'Tell me', ...tm, cancelable: true, reveal: !def.real });
    if (tmRes == null) {
      replant();
      restoreBefore();
      mode = prevMode;
      return;
    }
    if (!tmRes) pre.push('Show me/tell me: tell me question');
    eyeShot = null;
    replant();
    if (tiled && !autoQuiz) { hud.show(false); await fade(1); }
    car = learner;
    mode = 'car';
    player.mesh.visible = false;
  }
  if (def.park && world.net?.parked) {
    // parking practice: the nearest marked space to the car, reached travelling the way its side's
    // traffic flows (a via 70 m back along the street in that lane), ending alongside the car in front
    const net = world.net, from = car.pos, sp = net.parked.nearestSpace(from.x, from.z, 3000);
    // (the screen is faded out by now: bring it back before saying so, or the player is left in the dark)
    if (!sp) { lesson = null; mode = 'car'; if (tiled && !autoQuiz) { hud.show(true); await fade(0); } hud.toast('No marked parking space within 3 km of here. Drive into town and try again.', 4500); return; }
    const w = net.ways.get(sp.way), k = sp.side > 0 ? 1 : -1, at = (s) => net.laneCentre(w, k, Math.max(0, Math.min(w.len, s)));
    const via = at(sp.s - sp.side * 70), to = at(sp.s + sp.side * (sp.len / 2 + 2.4 + 1.2));
    def = { ...def, spec: { centre: 'herne', start: { x: from.x, z: from.z }, vias: [{ x: via.x, z: via.z }], to: { x: to.x, z: to.z }, end: 'parallel', space: sp, noUturn: true } };
  }
  lesson = new LessonRun(world, def, lessonHooks);
  pre.forEach((cat) => lesson.fault('minor', cat));
  const st = lesson.route.start;
  car.pos.set(st.x, 0, st.z);
  car.heading = st.heading;
  car.park();
  car.prepare({ engineOn: !def.engineOff, parkingBrake: true }); // handbrake on, out of gear (the clutch lessons start with the engine off)
  snapCamera();
  if (tiled) {
    lesson.waiting = true; // the lesson clock doesn't run while the tiles fill in behind the fade
    await warmTiles(st.x, st.z, autoQuiz ? 0 : 1500);
    lesson.waiting = false;
    if (!autoQuiz) { hud.show(true); await fade(0); }
    const centreName = def.generated?.centreName || (centre === 'canterbury' ? 'Canterbury' : 'Herne Bay');
    hud.toast(`${centreName} driving test centre · ${car.trans === 'manual' ? 'manual' : 'automatic'}. Z and X are the indicators, Q checks your mirrors.`, 4000);
  }
  // a first lesson starts with the cockpit drill, and some with the picture that goes with them
  // (the gear stick for the gears lesson, the clutch and gas see-saw for the clutch one)
  if (!autoQuiz && (def.cockpit || def.guide)) {
    lesson.waiting = true;
    if (def.cockpit) await cockpitCheck(guideHooks);
    if (def.guide) await showGuide(def.guide.id, guideHooks, { pages: def.guide.pages, quiz: false, title: 'Before we start' });
    if (lesson) lesson.waiting = false;
  }
}

// ---------- the learner gearbox: dashboard, sounds, messages ----------
const fb = { stalls: 0, grinds: 0, crank: 0, msgT: -1, car: null };
function driveFeedback(c) {
  const d = c.drive;
  if (fb.car !== c) { fb.car = c; fb.stalls = d.stalls; fb.grinds = d.grinds; fb.msgT = d.msg?.t ?? -1; }
  if (d.stalls !== fb.stalls) { fb.stalls = d.stalls; audio.sfx('stall'); }
  if (d.grinds !== fb.grinds) { fb.grinds = d.grinds; audio.sfx('grind'); }
  if (d.crank > 0 && fb.crank <= 0) audio.sfx('crank');
  fb.crank = d.crank;
  // the stall itself is on the dashboard (warning) and in the hint, so no third copy as a toast
  if (d.msg && d.msg.t !== fb.msgT) { fb.msgT = d.msg.t; if (!/^Stalled/.test(d.msg.text)) hud.toast(d.msg.text, 2600); }
  habits(c, d);
  hud.drivetrain(c);
}
/**
 * Two habits an instructor keeps coming back to, said now and then in a manual (never on the real
 * test, where nobody teaches): after a stall, the clutch and gas see-saw; and at a long wait, the
 * handbrake and neutral so the left leg can rest instead of holding the clutch down.
 */
const habit = { stalls: null, waitT: 0, last: { stall: -1e9, rest: -1e9 } };
function habits(c, d) {
  const now = performance.now() / 1000;
  if (d.kind !== 'manual' || lesson?.def?.real || (import.meta.env.DEV && window.__game?.autoDrive)) { habit.stalls = d.stalls; habit.waitT = 0; return; }
  if (habit.stalls != null && d.stalls > habit.stalls && now - habit.last.stall > 90) {
    habit.last.stall = now;
    setTimeout(() => hud.toast('Clutch and gas are a see-saw: as your left foot lifts the clutch to the bite, your right foot adds a little gas. Lift too far with too little gas and it stalls.', 6500), 2800);
  }
  habit.stalls = d.stalls;
  // stopped, engine running, in gear with the clutch held down: count the seconds
  const holding = d.engineOn && Math.abs(c.vF) < 0.05 && d.gear !== 'N' && d.pedal >= 0.72;
  habit.waitT = holding ? (habit.waitT || now) : 0;
  if (holding && now - habit.waitT > 7 && now - habit.last.rest > 180) {
    habit.last.rest = now;
    hud.toast('A long wait? Handbrake on (Space), neutral (N), and take your foot off the clutch to rest your leg. Back into first when it is nearly time to go.', 6500);
  }
}

// ---------- crash damage ----------
/** Bill the repairs for a crash of severity `sev` (m/s); a hard hit writes the car off. */
function applyCrash(sev) {
  const r = P.damageCar(car.id, sev);
  if (r.insured) { audio.sfx('spend'); hud.toast(`Crash — insurance excess ${P.shortMoney(r.cost)}`, 3200); return; }
  if (r.writeOff) {
    audio.sfx('crash');
    hud.toast(`Your ${r.car} is written off and has been towed away. Recover it in your garage or Phone → Settings.`, 6500);
    writeOffCurrentCar();
  } else {
    audio.sfx('spend');
    hud.toast(`Crash — repairs ${P.shortMoney(r.cost)} · the car is at ${r.condition}%`, 3200);
    if (car.setCondition) car.setCondition(r.condition); // show the knocks
  }
}
/** Eject the player and tow the wreck away. */
function writeOffCurrentCar() {
  const c = car;
  const side = new THREE.Vector3(Math.cos(c.heading), 0, -Math.sin(c.heading)); // step out on the driver's side
  player.pos.copy(c.pos).addScaledVector(side, (c.model.width || 2) / 2 + 1.1);
  player.heading = c.heading; player.speed = 0; player.mesh.visible = true;
  c.park?.();
  const i = world.cars.indexOf(c);
  if (i >= 0) { world.scene.remove(c.model.root); world.cars.splice(i, 1); } // the wreck is towed away
  if (lesson) { lesson.cancel?.(); lesson = null; }
  car = null; mode = 'foot';
  hud.exam(null, false);
  snapCamera();
}

// ---------- sound ----------
let musicKey = '';
function updateSoundscape() {
  if (!audio.ctx) return;
  const track = null, level = 1; // no music: the engine, the road and the instructor are the sound
  const key = `${track}:${level}`;
  if (key !== musicKey) { musicKey = key; audio.music.play(track, level); }
  const p = car ? car.pos : player.pos;
  const kind = world.id === 'cabin' ? 'indoor'
    // Driving City: coastal ambience near Herne Bay's inlet or any shore around the island
    : world.id === 'city' ? (world.indoors?.(p.x, p.z) ? 'indoor' : world.nearSea?.(p.x, p.z) ? 'coast' : 'city')
    : ['uk', 'motorway', ...CITY_IDS].includes(world.id) ? 'city' : 'none';
  audio.ambience.set(kind, mode === 'car');
}

// ---------- camera ----------
let camYaw = 0;
// The eyesight check's fixed shot. Without it camRig pulls the camera back to the over-the-shoulder
// walking rig every frame, and the car you are being asked to read is not even on screen.
let eyeShot = null;
const desired = new THREE.Vector3();
const look = new THREE.Vector3();

function camRig() {
  if (eyeShot) { desired.copy(eyeShot.pos); look.copy(eyeShot.look); return { fov: eyeShot.fov, snap: true }; }
  // key off `car`, not `mode`: the jet picker can open while you're still in the car
  const target = car ? car.pos : player.pos;
  const f = new THREE.Vector3(Math.sin(camYaw), 0, Math.cos(camYaw));
  if (car) {
    const m = car.model;
    const v = Math.abs(car.vF);
    if (camMode === 2) {
      // clean bonnet view forward of the windscreen cowl, pitching with hills
      const hf = new THREE.Vector3(Math.sin(car.heading), 0, Math.cos(car.heading));
      const bonnetY = Math.max(1.02, m.height * 0.74);
      const grade = car.grade || 0;
      desired.copy(target).addScaledVector(hf, m.length * 0.24).setY(target.y + bonnetY);
      look.copy(target).addScaledVector(hf, 32).setY(target.y + bonnetY - 0.16 + grade * 32);
      return { fov: 72 + Math.min(14, v * 0.12), snap: true };
    }
    const far = camMode === 1;
    const dist = (far ? m.length * 2.6 + 5 : m.length * 1.0 + 2.3) + v * 0.012;
    const height = far ? m.height + 3.4 : m.height + 1.05;
    desired.copy(target).addScaledVector(f, -dist).setY(target.y + height); // the car's y: hills
    look.copy(target).addScaledVector(f, 4).setY(target.y + m.height * 0.6);
    return { fov: 58 + Math.min(12, v * 0.12) };
  }
  if (world.cameraRig) {
    const r = world.cameraRig;
    desired.copy(target).addScaledVector(f, -r.dist).setY(r.height);
    look.copy(target).addScaledVector(f, 3).setY(r.look);
    return { fov: r.fov };
  }
  const ty = car ? 0 : target.y; // upstairs at home
  if (world.indoors?.(target.x, target.z)) {
    // tighter camera inside so it stays within the rooms
    desired.copy(target).addScaledVector(f, -2.7).setY(ty + 2.2);
    look.copy(target).addScaledVector(f, 3).setY(ty + 1.5);
    return { fov: 68 };
  }
  desired.copy(target).addScaledVector(f, -4.6).setY(ty + 2.5);
  look.copy(target).addScaledVector(f, 2).setY(ty + 1.45);
  return { fov: 58 };
}

function snapCamera() {
  camYaw = car ? car.heading : player.heading;
  const r = camRig();
  camera.position.copy(desired);
  camera.fov = r.fov;
  camera.updateProjectionMatrix();
  camera.lookAt(look);
}

function updateCamera(dt) {
  const heading = car ? car.heading : player.heading;
  let diff = heading - camYaw;
  diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  camYaw += diff * Math.min(1, dt * (car ? 3.2 : 5));
  const r = camRig();
  if (r.snap) camera.position.copy(desired);
  else camera.position.lerp(desired, 1 - Math.exp(-dt * 9));
  if (camShake > 0.002) {
    const a = camShake * 0.28;
    camera.position.x += (Math.random() - 0.5) * a;
    camera.position.y += (Math.random() - 0.5) * a;
    camera.position.z += (Math.random() - 0.5) * a;
    camShake *= Math.exp(-dt * 7);
  }
  camera.fov += (r.fov - camera.fov) * Math.min(1, dt * 3);
  camera.updateProjectionMatrix();
  camera.lookAt(look);
}

// ---------- on foot ----------
function updateFoot(dt, input) {
  const turn = -input.steer;
  player.heading += turn * 2.6 * dt;
  // walk 1.9 m/s, Shift to run at 5.8 m/s (the speeds the animations were captured at)
  const target = (input.up ? 1 : 0) * (input.run ? 5.8 : 1.9) - (input.down ? 1.2 : 0);
  player.speed += (target - player.speed) * Math.min(1, dt * 8);
  player.pos.x += Math.sin(player.heading) * player.speed * dt;
  player.pos.z += Math.cos(player.heading) * player.speed * dt;
  world.colliders.resolve(player.pos, 0.45);
  for (const c of world.cars) {
    const dx = player.pos.x - c.pos.x, dz = player.pos.z - c.pos.z;
    const d = Math.hypot(dx, dz), r = c.model.radius * 0.75;
    if (d < r && d > 0) { player.pos.x += (dx / d) * (r - d); player.pos.z += (dz / d) * (r - d); }
  }
  const b = world.bounds;
  player.pos.x = THREE.MathUtils.clamp(player.pos.x, b.minX, b.maxX);
  player.pos.z = THREE.MathUtils.clamp(player.pos.z, b.minZ, b.maxZ);
  // stairs at home: follow the floor height
  if (world.floorY) player.pos.y += (world.floorY(player.pos.x, player.pos.z, player.pos.y) - player.pos.y) * Math.min(1, dt * 12);
  else player.pos.y = 0;
  player.mesh.position.copy(player.pos);
  player.mesh.rotation.y = player.heading;
  player.mesh.userData.animate(Math.abs(player.speed), dt);
}

// ---------- menu ----------
let menuT = 0;
function updateMenuCamera(dt) {
  menuT += dt * 0.05;
  camera.position.set(Math.sin(menuT) * 320, 70, 60 + Math.cos(menuT) * 260);
  camera.fov = 55;
  camera.updateProjectionMatrix();
  camera.lookAt(0, 10, -60);
  world.env.follow(new THREE.Vector3(0, 0, 0));
}

// The title button is a loading indicator first and the Enter button last. While it still says
// "Loading" - or "tap to try again" after a dropped download - a tap belongs to the retry below,
// not to this: entering with no world built would hide the title over a black screen.
let booted = false;
$('start').onclick = () => {
  if (!booted) return;
  audio.start();
  $('title').classList.add('hidden');
  enterWorld(HOMES.includes(state.world) ? state.world : 'city');
  hud.show(true);
  refreshHudExtras();
  if (!state.welcomed) {
    // a cold save: say what this is and where to start, once
    state.welcomed = true; save();
    hud.toast('Your learner car is outside. Get in with E and drive: the game shows you the controls as you go. Mock and real driving tests are on your phone (Tab).', 9000);
  } else {
    // HOMES is Driving City alone, so the old city-by-city greetings could never fire again
    const hello = world.id === 'city' ? 'Welcome home to Driving City.' : 'Welcome back.';
    const boxTip = state.uk.trans === 'auto'
      ? 'A/↑ gas, B/↓ brake, arrows to steer, D drive, P park.'
      : 'A/↑ gas, B/↓ brake, C/Shift clutch, 1–5 gears, arrows to steer.';
    hud.toast(`${hello} Press E by your learner car to drive (${boxTip}) Tab opens your phone for lessons and driving tests.`, 6500);
  }
};

// ---------- loop ----------
const clock = new THREE.Clock();
let elapsed = 0;
function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!gamePaused) step(dt);
  draw();
}

function step(dt) {
  if (mode === 'phone' || mode === 'result' || mode === 'quiz' || mode === 'guide' || controlsOpen) return; // the phone (and modals, the controls card) pause the world
  elapsed += dt;
  world.tick(elapsed);
  P.tick(dt);
  updateSoundscape();
  if (lesson && mode !== 'car') lesson.cancel('Lesson stopped: you got out of the car');
  if (mode !== 'car') { drive.indicator = null; hud.indicators(false); hud.mirror(false); hud.limit(null); }
  const obstacle = mode === 'car' ? { x: car.pos.x, z: car.pos.z, r: car.model.radius * 0.6, heading: car.heading, L: car.model.length, W: car.model.width, indicator: drive.indicator }
    : mode === 'foot' ? { x: player.pos.x, z: player.pos.z, r: 0.5 } : null;
  world.traffic?.update(dt, obstacle, camera.position);
  world.player = obstacle;
  const input = readInput();

  if (mode === 'menu') {
    updateMenuCamera(dt);
  } else if (mode === 'talk') {
    talkT += dt;
    const shot = world.talkCamera(talkT);
    camera.position.copy(shot.pos);
    camera.fov = shot.fov;
    camera.updateProjectionMatrix();
    camera.lookAt(shot.look);
    player.mesh.userData.animate(0, dt);
    hud.update({ world, x: player.pos.x, z: player.pos.z, car: null, balance: state.balance, prompt: currentPrompt(), mode, trans: state.uk.trans });
  } else if (mode === 'cutscene') {
    if (cutscene) {
      cutscene.t += dt;
      cutscene.update(Math.min(cutscene.t, cutscene.dur));
      if (cutscene.t >= cutscene.dur) {
        const cs = cutscene;
        cutscene = null;
        cs.end();
        cs.resolve();
      }
    }
  } else {
    if (mode === 'car') {
      if (import.meta.env.DEV && lesson && window.__game?.autoDrive) {
        const o = carefulDriver(lesson, car, autoState, window.__game.badDriver);
        Object.assign(input, o.input);
        drive.indicator = o.indicator;
        if (o.mirror) drive.mirrorPressed = true;
      }
      const prevHeading = car.heading;
      const res = car.update(dt, input, world);
      updateIndicators(dt, car.heading - prevHeading);
      car.setLights({
        braking: !!(input.down || input.brake),
        indicator: drive.indicator,
        blinkOn: Math.floor(drive.blink * 2.4) % 2 === 0,
        reverse: car.gear === 'R' || (!car.drive && car.vF < -0.4),
      });
      // a real hit: a crunch and a camera jolt, scaled by how hard you hit (with a short cooldown)
      crashCooldown = Math.max(0, crashCooldown - dt);
      if (res.impact > 3.5 && crashCooldown <= 0) { audio.sfx('crash'); camShake = Math.min(1.1, res.impact * 0.11); crashCooldown = 0.4; }
      // free-driving is always a test: mark the faults that don't need a route and keep the tally live
      if (!lesson && !lessonStarting) {
        const ectx = { indicator: drive.indicator, mirrorPressed: drive.mirrorPressed };
        freeExam.update(dt, car, world, res, ectx);
        freeExam.coach(dt, car, world, ectx);
        hud.exam(freeExam.counts, true, careerRating());
      } else {
        hud.exam(null, false);
      }
      // road-sign teaching cards: run during free driving and mocks/lessons, never the real test
      signTeach.update(dt, car, world, mode === 'car' && !lesson?.def?.real);
      // the motorway leg ends at the exit for your destination
      if (roadTrip && world.id === 'motorway' && car.pos.z > world.exitZ) arriveByRoad();
      if (lesson) {
        lesson.update(dt, car, { indicator: drive.indicator, mirrorPressed: drive.mirrorPressed, hit: res.hit || drive.trafficHit });
      }
      mirrorThisFrame = drive.mirrorPressed; // the HUD's guided first drive reads it after this reset
      drive.mirrorPressed = false;
      drive.trafficHit = false;
      P.emit('km', (Math.abs(car.vF) * dt) / 1000);
      P.emit('speed', car.speedKmh);
      // a traffic car that drives into the learner is its driver's fault, not a fault on the lesson
      const preSpeed = Math.abs(car.vF || 0); // speed going into a hit, for the repair bill
      const hitCar = world.traffic?.collide(car);
      if (hitCar) { car.sync(0); drive.trafficHit = world.traffic.lastHit?.blame !== 'other'; }
      // crash damage: a hit you cause into a car, or a hard hit into something solid, costs you money
      // (and totals the car above ~25 mph). Billed once per crash with a 1.5 s cooldown.
      damageCooldown = Math.max(0, damageCooldown - dt);
      if (damageCooldown <= 0) {
        const atFault = hitCar && world.traffic.lastHit?.blame === 'player';
        const sev = Math.max(atFault ? preSpeed : 0, res.impact > 8 ? res.impact : 0);
        if (sev > 5) { applyCrash(sev); damageCooldown = 1.5; }
      }
      if (!car) { updateCamera(dt); return; } // the car was just written off: it's gone, you're on foot
      audio.update(car, car.drive ? car.drive.throttle : input.up ? 1 : 0);
      if (car.drive) driveFeedback(car); else hud.drivetrain(null);
    } else {
      if (world.id === 'cabin') audio.jet(0.22); else audio.update(null, 0);
      hud.drivetrain(null);
      if (mode === 'foot') updateFoot(dt, input);
    }
    updateCamera(dt);
    const p = car ? car.pos : player.pos;
    world.env.follow(p);
    const hudMode = eyeShot || !$('quiz').classList.contains('hidden') || mode === 'guide' ? 'menu' : mode;
    hud.update({ world, x: p.x, z: p.z, car, balance: state.balance, prompt: mode === 'jets' ? '' : currentPrompt(), mode: hudMode, gas: input.up, trans: state.uk.trans, mirror: mirrorThisFrame });
    mirrorThisFrame = false;
    hud.minimap(world, p.x, p.z, car ? car.heading : player.heading, world.cars.filter((c) => c !== car), [], lesson?.path());
    const inLearner = mode === 'car' && !!car?.drive; // the rear-view mirror is the learner car's
    hud.limit(world.units === 'mph' ? world.speedLimitAt(p.x, p.z) : null, world.units === 'mph' && world.nslAt?.(p.x, p.z));
    hud.mirror(inLearner, drive.mirrorFlash > 0);
    // door mirrors: the side you signal, both on a mirror check (Q) or in reverse; they linger a moment after
    for (const side of ['left', 'right']) {
      const want = inLearner && (drive.indicator === side || drive.mirrorFlash > 0 || car.vF < -0.3);
      doors[side] = want ? 1.5 : Math.max(0, doors[side] - dt);
    }
    hud.doorMirrors(inLearner && doorsFit() && doors.left > 0, inLearner && doorsFit() && doors.right > 0, drive.mirrorFlash > 0);
    drive.mirrorFlash -= dt;
    const place = world.place(p.x, p.z);
    if (place !== lastPlace) { lastPlace = place; P.emit('place', place); }
    hudSlow -= dt;
    if (hudSlow <= 0) { hudSlow = 0.5; refreshHudExtras(); }
  }
}

// load every asset (skies, textures, models) before building any world
const startBtn = $('start');
startBtn.disabled = true;
startBtn.textContent = 'Loading 0%';
/**
 * Download, and when the connection drops say so and wait for a tap. Each file is already retried
 * three times inside assets.js; this is the last resort, so that a lost connection reads as
 * "tap to try again" instead of a percentage that sits there for ever looking like a broken game.
 * Whatever already arrived is in the browser's cache, so a retry only fetches what is missing.
 */
async function download(label, run) {
  for (;;) {
    try { return await run(); } catch (e) {
      console.error(e);
      startBtn.textContent = `${label} didn't download — tap to try again`;
      startBtn.disabled = false;
      await new Promise((r) => startBtn.addEventListener('click', r, { once: true }));
      startBtn.disabled = true;
      startBtn.textContent = 'Loading 0%';
    }
  }
}
await download('The game', () => loadAll(renderer, (p) => { startBtn.textContent = `Loading ${Math.round(p * 100)}%`; }));
player.mesh = buildPlayer(state.look);
const houseHooks = {
  toast: (t, ms) => hud.toast(t, ms),
  openPhone: (tab) => { if (mode !== 'phone') togglePhone(); phone.tab = tab; phone.render(); },
  quiz: (item) => quiz(item),
  sfx: (k) => audio.sfx(k),
};
setCityHooks(houseHooks);
// Driving City (Nov 2026): home moved from Herne Bay into the city, and the cars bought there went with it
if (!HOMES.includes(state.world)) state.world = 'city';
for (const c of state.owned.cars) if (c.world === 'kent') c.world = 'city';
startBtn.textContent = 'Loading the city'; // (the map is the biggest download: say so, not a stuck 100%)
await download('The city map', () => loadRegion('city'));
world = getWorld('city'); // home first; the other worlds build on demand
renderer.compile(world.scene, camera);
booted = true; // from here the button really is Enter
startBtn.disabled = false;
startBtn.textContent = 'Enter';
frame();

// Counts a page view on the admin dashboard (production host only, no cookies, skipped for DNT/GPC).
// Kept in the module bundle rather than an inline script so CSP requires no 'unsafe-inline' for scripts.
(function trackVisit() {
  const endpoint = 'https://admin.jesusintech.com/api/visit';
  let lastPath = '';
  const ping = () => {
    try {
      if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl) return;
      if (!/^driveuk\.jesusintech\.com$/.test(location.hostname)) return;
      const p = location.pathname;
      if (p === lastPath) return;
      const body = JSON.stringify({ p, r: lastPath ? '' : document.referrer });
      lastPath = p;
      fetch(endpoint, { method: 'POST', body, keepalive: true, mode: 'no-cors', credentials: 'omit' }).catch(() => {});
    } catch { /* ignore */ }
  };
  ping();
  const origPush = history.pushState;
  history.pushState = function (...args) { origPush.apply(this, args); ping(); };
  window.addEventListener('popstate', ping);
}());

// debug handle for local development and automated checks only (stripped from production builds)
if (import.meta.env.DEV) {
  window.__game = {
    get world() { return world; }, get car() { return car; }, get mode() { return mode; },
    get paused() { return gamePaused; }, set paused(v) { gamePaused = !!v; },
    player, keys, camera, pipeline, renderer,
    state, P, phone, audio, worlds, freeExam, togglePhone, interact, enterWorld, ensureWorldData, hud, startLesson, startTest, setLearnerTrans, setLessonCar, goHome,
    get lesson() { return lesson; }, drive, autoDrive: false,
    async shot(name = 'live', w = 1280, h = 800) {
      const prev = renderer.getSize(new THREE.Vector2());
      renderer.setSize(w, h, false);
      pipeline.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw();
      const url = renderer.domElement.toDataURL('image/jpeg', 0.88);
      renderer.setSize(prev.x, prev.y, false);
      pipeline.setSize(prev.x, prev.y);
      camera.aspect = prev.x / prev.y;
      camera.updateProjectionMatrix();
      await fetch(`/__shot?name=${encodeURIComponent(name)}`, { method: 'POST', body: url });
      return name;
    },
    advance(seconds) {
      for (let i = 0; i < Math.round(seconds * 60); i++) step(1 / 60);
      draw();
    },
  };
  import('./devtest.js');
}
