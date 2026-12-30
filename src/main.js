import { saveShot } from './save-shot.js';
import * as THREE from 'three';
import { buildRegion } from './worlds/region.js';
import { buildMotorway } from './worlds/motorway.js';
import { Car } from './vehicle.js';
import { buildPlayer } from './models.js';
import { EngineAudio } from './audio.js';
import { Hud } from './hud.js';
import { state, save, recordDrive, careerRating } from './state.js';
import { CITIES, CARS, COURTYARD_CARS, roadBetween, LEARNER } from './catalog.js';
import { REGIONS } from '../tools/regions.mjs';
import { CITY } from '../tools/driving-city.mjs';
import { buildCity, setCityHooks } from './worlds/city.js';
import * as P from './progress.js';
import { Launcher } from './launcher.js';
import { SITE, districtName } from './site-config.js';
// Whitmore (uk) is no longer a place you can go: it stays built only so tools/lesson-check.mjs can
// drive its fixture routes headless
import { buildUK, lPlateTex, MPH } from './worlds/uk.js';
import { LESSONS, LessonRun, carefulDriver, TELL_ME, SHOW_ME, randomPlate, plateOptions, testDef } from './lessons.js';
import { FreeExam } from './freedrive.js';
import { SignTeacher } from './signTeach.js';
import { KENT_ROUTES, KENT_AREAS, CENTRES, parkPracticeSpec, spaceKey } from './kent/lesson-routes.js';
import { generateTest, signsOnRoute, shiftedPool } from './kent/test-routes.js';
import { autoPool, wholeCityPool } from './kent/auto-pool.js';
import { signQuestion } from './sign-quiz.js';
import { showGuide, testEverything, cockpitCheck } from './guides.js';
import { DriverSeat, seatPose, seatFov, LOOK_SIDE, LOOK_BACK } from './driver-seat.js';
import { buildCar } from './models.js';
import { TRAFFIC } from './catalog.js';
import { loadAll, updateCulling, loadRegion, misc } from './assets.js';
import { createPipeline } from './render.js';
import { Traffic } from './traffic.js';
import { adviceFor } from './dl25.js';
import { nextStep, mockStreak, READY_STREAK } from './next-step.js';
import { correctionFor, whatToDoFor } from './coach.js';
import { initPwa } from './pwa.js';

initPwa();

// ---------- renderer ----------
const canvas = document.getElementById('game');
// the 3D game fills the top 90% of the screen; the controls dock sits in the bottom 10%
const viewW = () => window.innerWidth;
const viewH = () => {
  const dockPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dockh')) || 0;
  return Math.max(200, Math.round(window.innerHeight - dockPx));
};
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (err) {
  // no WebGL 2 (an old browser, or hardware acceleration switched off): say so, rather than "Loading..." for ever
  const b = document.getElementById('start'), hint = document.getElementById('title-hint');
  if (b) b.textContent = "Can't start 3D here";
  if (hint) hint.textContent = 'This browser cannot show 3D graphics (WebGL 2). Try the latest Chrome, Edge, Firefox or Safari, and check that hardware acceleration is switched on.';
  document.getElementById('load-bar')?.classList.add('hidden');
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(viewW(), viewH());
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const camera = new THREE.PerspectiveCamera(62, viewW() / viewH(), 0.3, 12000);
const pipeline = createPipeline(renderer, camera);
const syncViewport = () => {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr);
  const vw = viewW(), vh = viewH();
  camera.aspect = vw / vh;
  camera.updateProjectionMatrix();
  renderer.setSize(vw, vh);
  pipeline.setSize(vw, vh);
};
window.addEventListener('resize', () => {
  syncViewport();
  hud?.syncDockHeight?.();
});
// All three mirrors stay available in every driving view. Outside the cockpit, the HUD
// holds the live rear and side views. Inside, it fills in any mirror outside the driver's view.
// A mirror shows what is behind you on your left on its left. A camera looking backwards shows it on the
// right, so every mirror renders to a small target and is drawn back flipped on a quad (a flipped camera
// would turn every face in the scene inside out). Measured on screen: a door mirror shows the car's own
// flank on its inside edge, and a car overtaking on your right is on the right of the interior mirror.
// From the driver's seat the same pictures go on the cabin's own mirror glass (driver-seat.js), all
// three all the time, and a HUD frame shows only for a mirror that is off the screen.
const IN_W = 292, IN_H = 70, DOOR_W = 200, DOOR_H = 124;
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
const _rSize = new THREE.Vector2();
function mirrorView(w, h, fov) {
  const rt = new THREE.WebGLRenderTarget(w * 2, h * 2);
  const q = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({ map: rt.texture, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
  );
  q.scale.x = -1; // flipped left to right (three.js turns the winding round for a negative scale)
  q.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(q);
  return { rt, scene, cam: new THREE.PerspectiveCamera(fov, w / h, 0.3, 600) };
}
const mirrors = { inside: mirrorView(IN_W, IN_H, 22), left: mirrorView(DOOR_W, DOOR_H, 36), right: mirrorView(DOOR_W, DOOR_H, 36) };
const mirrorViews = { inside: mirrors.inside.rt.texture, left: mirrors.left.rt.texture, right: mirrors.right.rt.texture, flash: false };
let mirrorCar = null;
let nextDoor = 'left';
/** point the mirror cameras from where the car is now */
function aimMirrors() {
  // forward, and (cos h, -sin h): measured on screen, that is the car's left as you see it from behind
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), rx = Math.cos(car.heading), rz = -Math.sin(car.heading);
  const mi = mirrors.inside;
  const rearHeight = car.model.height * 0.9;
  mi.cam.position.set(car.pos.x + fx * 0.2, car.pos.y + rearHeight, car.pos.z + fz * 0.2);
  mi.cam.lookAt(car.pos.x - fx * 30, car.pos.y + rearHeight - 0.35, car.pos.z - fz * 30);
  // the door mirrors see the car's own flank, as real ones do
  for (const side of ['left', 'right']) {
    const m = mirrors[side], k = side === 'left' ? 1 : -1, half = (car.model.width || 1.75) / 2;
    const px = car.pos.x + rx * k * (half + 0.12) + fx * 0.55, pz = car.pos.z + rz * k * (half + 0.12) + fz * 0.55;
    const height = car.model.height * 0.7;
    m.cam.position.set(px, car.pos.y + height, pz);
    m.cam.lookAt(px - fx * 30 + rx * k * 6.3, car.pos.y + height - 0.25, pz - fz * 30 + rz * k * 6.3);
  }
}
/** render mirror m's camera into its target (the interior mirror leaves the car out) */
function renderMirror(m, hideCar) {
  const prevAutoClear = renderer.autoClear;
  const root = car.model.root;
  const wasVisible = root.visible;
  renderer.autoClear = true;
  renderer.setRenderTarget(m.rt);
  if (hideCar) root.visible = false;
  renderer.render(world.scene, m.cam);
  root.visible = wasVisible;
  renderer.setRenderTarget(null);
  renderer.autoClear = prevAutoClear;
}
/** Draw the same reflection as the cabin glass, flipped inside the HUD frame. */
function drawMirror(m, el) {
  if (!el || el.classList.contains('hidden')) return;
  const cr = canvas.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (cr.width <= 0 || cr.height <= 0 || r.width <= 6 || r.height <= 6) return;
  renderer.getSize(_rSize);
  const sx = _rSize.x / cr.width, sy = _rSize.y / cr.height;
  const x = Math.round((r.left - cr.left + 2) * sx);
  const yTop = Math.round((r.top - cr.top + 2) * sy);
  const w = Math.max(1, Math.round((r.width - 4) * sx));
  const h = Math.max(1, Math.round((r.height - 4) * sy));
  const y = _rSize.y - yTop - h;
  if (x + w <= 0 || x >= _rSize.x || y + h <= 0 || y >= _rSize.y) return;
  const prevAutoClear = renderer.autoClear;
  renderer.autoClear = true;
  renderer.setScissorTest(true);
  renderer.setScissor(x, y, w, h);
  renderer.setViewport(x, y, w, h);
  renderer.render(m.scene, quadCam);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, _rSize.x, _rSize.y);
  renderer.autoClear = prevAutoClear;
}
const draw = () => {
  const vw = viewW(), vh = viewH();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.getSize(_rSize);
  if (_rSize.x !== vw || _rSize.y !== vh || renderer.getPixelRatio() !== dpr) {
    syncViewport();
  }
  if (!renderer.domElement.width || !renderer.domElement.height) return; // minimised / zero-size window
  updateCulling(camera.position);
  // from the driver's seat, the cabin stands in for the car's body (only while the camera is really there:
  // the menu and the cutscenes have their own)
  const pausedOverlay = gamePaused || controlsOpen || faultsOpen;
  const cabin = inCabin(), live = !!car && mode === 'car' && !pausedOverlay && !hud.el.classList.contains('hidden');
  const auto = renderer.shadowMap.autoUpdate;
  if (live) {
    renderer.shadowMap.autoUpdate = false;
    aimMirrors();
    renderMirror(mirrors.inside, true);
    // Prime both views on entry, then alternate the side renders to limit the extra render cost.
    if (mirrorCar !== car) {
      renderMirror(mirrors.left, false);
      renderMirror(mirrors.right, false);
    } else {
      renderMirror(mirrors[nextDoor], false);
      nextDoor = nextDoor === 'left' ? 'right' : 'left';
    }
    mirrorViews.flash = drive.mirrorFlash > 0;
    renderer.shadowMap.autoUpdate = auto;
  }
  mirrorCar = live ? car : null;
  const outOfSeat = cabin ? driverSeat.show(car, live ? mirrorViews : null) : null;
  camera.updateMatrixWorld();
  const needsFrame = side => live && (!cabin || !driverSeat.inView(side, camera));
  hud.mirror(needsFrame('inside'), mirrorViews.flash);
  hud.doorMirrors(needsFrame('left'), needsFrame('right'), mirrorViews.flash);
  pipeline.render(world.scene);
  outOfSeat?.();
  if (live) {
    drawMirror(mirrors.inside, hud.mirrorEl);
    drawMirror(mirrors.left, hud.doorL);
    drawMirror(mirrors.right, hud.doorR);
  }
};

const hud = new Hud();
const audio = new EngineAudio();
const signTeach = new SignTeacher(hud);
// the examiner that's always on while you free-drive (route-based lessons use LessonRun instead)
const freeExam = new FreeExam({
  flash: (text, sev = 'minor', cat = null) => {
    hud.faultTip({ sev, cat: cat || text, tip: whatToDoFor(cat || text) }, sev === 'minor' ? 6500 : 8000);
    audio.sfx('spend');
  },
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
    if (w.learnerAt) rebuildLearner(w);
    // Home fleet parked at the house (garage + outdoor Motor Court bays) for Free Drive
    for (const g of w.garage || []) {
      if (CARS[g.id]) addHomeCar(w, g.id, g);
    }
    if (w.slots?.length) {
      COURTYARD_CARS.forEach((cid, i) => {
        if (CARS[cid] && w.slots[i]) addHomeCar(w, cid, w.slots[i]);
      });
    }
    if (w.parked) addEyesightCar(w, { x: w.parked.x, z: w.parked.z, heading: 0 });
    for (const spot of w.eyesight || []) addEyesightCar(w, spot); // Kent: one at each test centre
    for (const c of w.centres || []) if (c.parallel) addParkedCars(w, c.parallel.cars); // the parallel-parking space at Herne Bay's
    w.traffic = w.trafficSystem || new Traffic(w.scene, w.life || {});
    if (!w.trafficSystem && w.signalHeads) w.traffic.heads = w.signalHeads; // the cities' lights: traffic stops on red
    w.interactions = w.interactions || [];
    worlds[id] = w;
  }
  return worlds[id];
}

// ---------- player ----------
const player = { mesh: null, pos: new THREE.Vector3(), heading: 0, speed: 0 };
let world = null;
let mode = 'menu'; // menu | foot | car | cutscene
let car = null;
let camMode = state.cam;
const CAM_VIEWS = ['Chase', 'Wide', 'Bonnet', "Driver’s seat"];
const cameraPicker = $('camera-view');
const cameraControl = $('camera-control');
CAM_VIEWS.forEach((name, index) => cameraPicker.add(new Option(name, String(index))));
cameraPicker.value = String(camMode);
cameraPicker.addEventListener('change', () => {
  setCamera(Number(cameraPicker.value));
  cameraPicker.blur();
});
canvas.addEventListener('pointerdown', () => {
  if (document.activeElement === cameraPicker) cameraPicker.blur();
});
const SEAT = 3;
const driverSeat = new DriverSeat();
let seated = false; // the camera was last placed in the driver's seat
const inCabin = () => seated && !!car && camera.position.distanceToSquared(desired) < 0.5;
const glance = { yaw: 0, code: null, back: false, at: 0 }; // looking round with F / G: where the head is (+ = left), the key, and whether it was tapped twice (over the shoulder)
function setCamera(m) {
  const prev = camMode;
  camMode = state.cam = ((m % CAM_VIEWS.length) + CAM_VIEWS.length) % CAM_VIEWS.length;
  cameraPicker.value = String(camMode);
  save();
  // Glide smoothly between Chase (0) and Wide (1); cut cleanly into/out of Bonnet and Driver's seat.
  if (car && mode === 'car' && !eyeShot) {
    if (prev <= 1 && camMode <= 1) camGlide = 0.55;
    else snapCamera();
  }
}
let camShake = 0, crashCooldown = 0; // a jolt + a short mute so one bump doesn't spam the crash sound
let cutscene = null;
let controlsOpen = false; // the H card: the world waits while it's open
let controlsFromLauncher = false;
let gamePaused = false;
let launcherInGame = false;

function toggleControls() {
  const ctxCar = controlsFromLauncher ? { drive: { kind: state.uk.trans } } : (mode === 'car' ? car : null);
  controlsOpen = hud.controls(!controlsOpen, { car: ctxCar, trans: state.uk.trans });
  if (!controlsOpen && controlsFromLauncher) {
    controlsFromLauncher = false;
    launcher.show(true);
  }
}
// Esc pauses: the frame loop stops stepping the world while gamePaused is set (it still
// renders, so you see the frozen scene behind the overlay)
function togglePause() {
  if (lessonStarting) return;
  if (!gamePaused && (controlsOpen || launcher.open || !(mode === 'car' || mode === 'foot'))) return; // you can only pause while driving or on foot
  gamePaused = !gamePaused;
  if (gamePaused) keys.clear();
  document.getElementById('pausescreen')?.classList.toggle('hidden', !gamePaused);
  if (gamePaused) $('pause-resume').focus({ preventScroll: true });
}
document.getElementById('pause-resume')?.addEventListener('click', () => togglePause());
document.getElementById('pause-menu')?.addEventListener('click', () => {
  if (!gamePaused) return;
  gamePaused = false;
  document.getElementById('pausescreen')?.classList.add('hidden');
  openMenu();
});
function openMenu(view = 'home') {
  if (lessonStarting) return;
  if (mode !== 'foot' && mode !== 'car') return;
  keys.clear();
  launcherInGame = true;
  hud.clearFaultTip();
  hud.show(false);
  launcher.show(true, { inGame: true, view, notice: '' });
}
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
    `<button type="button" data-kind="${k}" aria-pressed="${k === faultsKind}" aria-controls="faults-body">${label}</button>`).join('');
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
  $('faults-close').focus({ preventScroll: true });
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
  if (t) {
    faultsKind = t.dataset.kind;
    renderFaults();
    faultsEl.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  }
});
hud.onGoals = () => openMenu('profile');
const muteBtn = $('mute-btn');
function syncMuteBtn(muted) {
  if (!muteBtn) return;
  muteBtn.classList.toggle('muted', muted);
  muteBtn.setAttribute('aria-pressed', String(muted));
  muteBtn.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
  muteBtn.title = muted ? 'Sound off · press M to unmute' : 'Sound on · press M to mute';
}
function toggleSound() {
  const m = audio.toggleMute();
  syncMuteBtn(m);
  hud.toast(m ? 'Sound off' : 'Sound on', 1200);
}
muteBtn?.addEventListener('click', (e) => { e.currentTarget.blur(); toggleSound(); });
hud.onSettings = () => openMenu('settings');
// the "stop and get my report" button on the lesson card: ends it now (asks twice so one misclick never wipes a drive)
let stopConfirmTimer = null;
const resetStopBtn = () => {
  clearTimeout(stopConfirmTimer);
  stopConfirmTimer = null;
  if (hud.lessonStopEl) {
    hud.lessonStopEl.textContent = 'Stop and get my report';
    hud.lessonStopEl.classList.remove('confirm');
  }
};
hud.onStopLesson = () => {
  if (!lesson || !car) return;
  if (!stopConfirmTimer) {
    if (hud.lessonStopEl) {
      hud.lessonStopEl.textContent = lesson.def.mock || lesson.def.real ? 'Click again to end test' : 'Click again to stop';
      hud.lessonStopEl.classList.add('confirm');
    }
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
  player.pos.set(s.x, world.heightAt ? world.heightAt(s.x, s.z) : 0, s.z);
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
let lastWasdNudge = 0;
function trapModalTab(e, el) {
  if (e.code !== 'Tab' || !el || el.classList.contains('hidden')) return false;
  const focusables = [...el.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), [href], input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
    .filter((n) => n.offsetParent !== null);
  if (!focusables.length) return false;
  const first = focusables[0], last = focusables[focusables.length - 1];
  const active = document.activeElement;
  const beforeFirst = active !== first && el.contains(active) && !!(active.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (e.shiftKey && (active === first || beforeFirst || !el.contains(active))) { e.preventDefault(); last.focus(); return true; }
  if (!e.shiftKey && (active === last || !el.contains(active))) { e.preventDefault(); first.focus(); return true; }
  return false;
}
const SELECT_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Space', 'Enter', 'Home', 'End', 'PageUp', 'PageDown', 'Tab']);
window.addEventListener('keydown', (e) => {
  if (launcher.open) {
    if (e.code === 'Escape' && !e.repeat) { e.preventDefault(); launcher.back(); }
    else if (e.code === 'Tab') trapModalTab(e, launcher.el);
    return; // let text fields, selects and tabs handle their native keys
  }
  if (e.target?.tagName === 'INPUT') return;
  if (e.target === cameraPicker) {
    if (e.code === 'Escape') { e.preventDefault(); cameraPicker.blur(); return; }
    if (SELECT_KEYS.has(e.code)) return;
    cameraPicker.blur();
  }
  if (lessonStarting && mode !== 'quiz') return;
  if (e.code === 'Tab') {
    if (mode === 'quiz' && trapModalTab(e, $('quiz'))) return;
    if (mode === 'result' && trapModalTab(e, $('result'))) return;
    if (controlsOpen && trapModalTab(e, $('controls'))) return;
    if (faultsOpen && trapModalTab(e, $('faultsscreen'))) return;
    if (gamePaused && trapModalTab(e, $('pausescreen'))) return;
  }
  if (e.target.closest?.('button, a, summary')) {
    if (e.code === 'Enter' && e.repeat) e.preventDefault();
    if (e.code === 'Space' || e.code === 'Enter') return;
  }
  if ((mode === 'foot' || mode === 'car') && !faultsOpen && !controlsOpen && !gamePaused
      && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.code === 'Tab' && !faultsOpen && !controlsOpen && !gamePaused && (mode === 'foot' || mode === 'car')) {
    e.preventDefault();
    if (!e.repeat) openMenu();
    return;
  }
  keys.add(e.code);
  if (e.repeat) return;
  // the fault review (click the tally top left): Esc closes it, nothing else reaches the car meanwhile
  if (faultsOpen) { if (e.code === 'Escape') { e.preventDefault(); closeFaults(); } return; }
  // H: the controls card (the world waits while it's open); H or Esc closes it
  if (e.code === 'KeyH' && (controlsOpen || (!launcher.open && (mode === 'foot' || mode === 'car')))) { toggleControls(); return; }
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
  if (mode === 'quiz') {
    const idx = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Numpad1: 0, Numpad2: 1, Numpad3: 2, Numpad4: 3 }[e.code];
    if (idx != null) { if (performance.now() - quizOpenedAt > 600) $('quiz-a')?.children[idx]?.click(); return; } // (1-4 are gears too: not in the first moment)
    if (e.code === 'Escape' && quizCancel) { e.preventDefault(); quizCancel(); }
    return;
  }
  if (mode === 'result') { if (e.code === 'Escape') closeResult(); return; }
  if (e.code === 'KeyE') interact();
  if (mode === 'car' && (e.code === 'KeyZ' || e.code === 'KeyX')) {
    const dir = e.code === 'KeyZ' ? 'left' : 'right';
    drive.indicator = drive.indicator === dir ? null : dir;
    drive.turned = 0;
  }
  if (mode === 'car' && e.code === 'KeyQ') { drive.mirrorPressed = true; drive.mirrorFlash = 0.6; }
  if (e.code === 'KeyV' && mode === 'car') {
    setCamera(camMode + 1); // (C is the clutch)
  }
  if (mode === 'car' && (e.code === 'KeyF' || e.code === 'KeyG')) {
    const now = performance.now();
    glance.back = glance.code === e.code && now - glance.at < 350;
    glance.code = e.code; glance.at = now;
  }
  if (e.code === 'KeyM') toggleSound();
  // Mental-model nudge: many first-time PC players instinctively press W / S expecting WASD driving
  if (!e.repeat && (e.code === 'KeyW' || e.code === 'KeyS') && (mode === 'car' || mode === 'foot')) {
    const now = performance.now();
    if (now - lastWasdNudge > 10000) {
      lastWasdNudge = now;
      hud.toast(mode === 'car'
        ? 'Use ↑ (or A) for gas, ↓ (or B) for brake, and ← → to steer · press H for controls'
        : 'Use ↑ / ↓ to walk and ← → to turn · press H for controls', 4200);
    }
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
// another window takes the keyboard: the pedals are let go, so pause as a hidden tab does (below). Left running, an
// automatic crept on and a test carried on with nobody at the wheel.
window.addEventListener('blur', () => {
  keys.clear();
  if (!gamePaused && !controlsOpen && !launcher.open && !faultsOpen && !lessonStarting && mode === 'car') togglePause();
});
// Auto-pause when the player switches tabs or minimizes the browser so the clock & faults don't keep running while away
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  keys.clear();
  if (!gamePaused && !controlsOpen && !launcher.open && !faultsOpen && !lessonStarting && (mode === 'car' || mode === 'foot')) {
    togglePause();
  }
});

function readInput() {
  const learner = learnerCar();
  const out = {
    // the pedals as they sit in the footwell, left to right: C clutch, B brake, A accelerator (the up and
    // down arrows are the accelerator and brake too); the left and right arrows steer, and walk you on foot
    keyboard: true,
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
  if (mode === 'foot') {
    if (nearestCar(3.0)) return list.find((it) => ok(it) && !it.car && nearIt(it, player.pos, 2));
    return list.find((it) => ok(it) && nearIt(it, player.pos, 2));
  }
  if (mode === 'car') return list.find((it) => ok(it) && it.car && nearIt(it, car.pos, 1.2));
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
  if (lessonStarting) return;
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
      snapCamera();
      c.setCondition?.(P.carCondition(c.id)); // pick the car up in the state the last crash left it
      if (c.drive) learnerHello(c);
      else { const cond = P.carCondition(c.id); hud.toast(`${c.spec.maker} ${c.spec.model} · ${c.spec.topSpeed} km/h top speed${cond < 100 ? ` · condition ${cond}%` : ''}`, 2600); }
      freeExam.reset(); // every drive is a fresh test
    }
  } else if (mode === 'car') {
    // In a lesson or test E is the Stop button: asked twice, then the report so far. Getting out used to cancel the
    // drive with no report and no question, and E sits between R and D on the keyboard.
    if (lesson) {
      const test = lesson.def.mock || lesson.def.real;
      hud.onStopLesson();
      if (stopConfirmTimer) hud.toast(`Press E again to ${test ? 'end the test' : 'stop the lesson'} and get your report`, 3800);
      return;
    }
    if (car.speedKmh > 20) return hud.toast('Slow down to get out', 1400);
    const side = new THREE.Vector3(Math.cos(car.heading), 0, -Math.sin(car.heading)); // driver's left
    player.pos.copy(car.pos).addScaledVector(side, car.model.width / 2 + 1.1);
    player.heading = car.heading;
    player.speed = 0;
    player.mesh.visible = true;
    car.park();
    if (car.drive) car.drive.prepare({ engineOn: false, parkingBrake: true }); // handbrake on, engine off, out of gear
    const drove = !lesson && freeExam.dist > 30;
    car = null;
    mode = 'foot';
    snapCamera();
    hud.clearFaultTip();
    hud.exam(null, false);
    if (drove) showDriveResult(freeExam.result()); // every drive gets its result
    return;
  }
}

// ---------- by road: a motorway leg to another city, marked by the examiner ----------
let roadTrip = null;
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

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fade = async (to) => { $('fade').style.opacity = to; await wait(850); };

let lastPlace = '';
let hudSlow = 0;
let prevMode = 'foot';

function ensureCityReady() {
  if (!player.mesh?.parent || world?.id !== 'city') {
    enterWorld(HOMES.includes(state.world) ? state.world : 'city');
  }
}

function resetHomeCars(w) {
  const groundAt = (x, z) => (w.heightAt ? w.heightAt(x, z) : 0);
  for (const c of w.cars || []) {
    const at = c.id === 'learner' ? w.learnerAt : c.homeAt;
    if (!at) continue;
    c.pos.set(at.x, groundAt(at.x, at.z), at.z);
    c.heading = at.heading ?? 0;
    c.park();
    if (c.drive) {
      c.setTrans(state.uk.trans);
      if (c.autoBadge) c.autoBadge.visible = c.trans === 'auto';
      c.drive.prepare({ engineOn: false, parkingBrake: true });
    }
    c.sync(0);
  }
}

function startFreeDrive(carPick = 'foot') {
  launcher.show(false);
  launcherInGame = false;
  if (lesson) lesson.cancel();
  enterWorld(HOMES.includes(state.world) ? state.world : 'city');
  resetHomeCars(world);
  world.house?.setGarage?.(true); // open the garage so every home car is visible and ready to drive
  hud.show(true);
  state.welcomed = true;
  save();

  if (carPick && carPick !== 'foot') {
    const chosen = world.cars.find((c) => c.id === carPick) || world.cars.find((c) => c.id === 'learner');
    if (chosen) {
      car = chosen;
      mode = 'car';
      player.mesh.visible = false;
      snapCamera();
      freeExam.reset();
      // The contextual hint already shows the next key to press.
      hud.toast(`${chosen.name} · ${state.uk.trans === 'manual' ? 'Manual' : 'Automatic'}`, 2400);
      return;
    }
  }
  hud.toast('Free drive from home. Walk up to any car outside the house and press E to drive — Esc opens the menu.', 6500);
}

let launcherQuizNotice = '';
async function runFromLauncher(fn) {
  const prevView = launcher.view;
  launcherQuizNotice = '';
  launcher.show(false);
  try {
    await fn();
  } finally {
    if (mode === 'menu' || launcherInGame) {
      launcher.show(true, { view: prevView, notice: launcherQuizNotice });
      launcherQuizNotice = '';
    }
  }
}

const launcher = new Launcher({
  inLesson: () => Boolean(lesson),
  getCamera: () => camMode,
  setCamera,
  isMuted: () => !!audio.muted,
  toggleSound: () => toggleSound(),
  isDockVisible: () => !hud.dockCollapsed,
  setDockVisible: (v) => hud.setDockCollapsed(!v),
  setPlate: (text) => setPlate(text),
  setName: (text) => { state.name = String(text || '').replace(/[<>]/g, '').trim().slice(0, 24); save(); hud.toast(state.name ? `Sarah will call you ${state.name}` : 'Sarah won\'t use a name', 2400); },
  myPlate: () => myPlate(),
  setTrans: (t) => {
    if (lesson) { state.uk.trans = t; save(); return; }
    setLearnerTrans(t);
  },
  resume: () => {
    launcher.show(false);
    launcherInGame = false;
    keys.clear();
    hud.show(true);
  },
  startFreeDrive: (carPick) => startFreeDrive(carPick),
  startTest: (centre, kind, seed = null) => {
    launcher.show(false);
    launcherInGame = false;
    ensureCityReady();
    state.welcomed = true;
    save();
    startTest(centre, seed, kind);
  },
  startLesson: (id) => {
    launcher.show(false);
    launcherInGame = false;
    ensureCityReady();
    state.welcomed = true;
    save();
    startLesson(id);
  },
  signDrill: () => runFromLauncher(() => signDrill(10)),
  testAll: () => runFromLauncher(() => testEverything(guideHooks, [...TELL_ME, ...SHOW_ME])),
  guide: (id) => runFromLauncher(() => showGuide(id, guideHooks)),
  controls: () => {
    launcher.show(false);
    controlsFromLauncher = true;
    toggleControls();
  },
  resetProgress: () => {
    state.uk.history = [];
    state.uk.lessons = {};
    state.uk.licence = false;
    state.uk.tests = 0;
    state.career = { drives: 0, passes: 0, fails: 0, minor: 0, serious: 0, dangerous: 0, km: 0, cleanDrives: 0, last10: [] };
    state.stats.km = 0;
    state.stats.topKmh = 0;
    // it sits under "Privacy & your data": the name and the number plate you typed go too, and the hint counts
    state.name = '';
    state.uk.plate = randomPlate(); // a fresh registration in place of the one you typed
    if (!lesson) for (const w of Object.values(worlds)) rebuildLearner(w);
    hud.resetHints();
    save();
  },
});

function closeResult() {
  if (mode !== 'result') return;
  clearTimeout(lessonClearTimer);
  if (!lesson) { hud.lesson(null); hud.satnav(null); }
  $('result').classList.add('hidden');
  mode = prevMode;
}
function openResult() {
  const result = $('result');
  result.dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
  result.classList.remove('hidden');
  result.querySelector('.modal').scrollTop = 0;
  $('res-name').focus({ preventScroll: true });
}
let lastResultSummary = '';
function setResultExtras(summaryText) {
  lastResultSummary = summaryText;
  $('res-status').classList.add('hidden');
  $('res-status').textContent = '';
  const sup = $('res-support');
  if (sup) {
    sup.innerHTML = `${esc(SITE.debriefPrefix)} <a href="${esc(SITE.supportUrl)}" target="_blank" rel="noopener noreferrer">${esc(SITE.supportLabel)} &rarr;</a>`;
    sup.classList.remove('hidden');
  }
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
  showNext(null);
  $('result').querySelector('.modal').classList.remove('sheet');
  setResultExtras(`${SITE.name} · ${title} (${state.uk.trans === 'manual' ? 'Manual' : 'Automatic'})\n${r.passed ? 'PASSED' : 'NOT PASSED'} · ${r.minor} driving fault${r.minor === 1 ? '' : 's'} · ${r.serious} serious · ${r.dangerous} dangerous · ${(r.dist / 1000).toFixed(1)} km\nPractice free (no sign-up): ${location.origin}`);
  prevMode = 'foot';
  mode = 'result';
  audio.sfx(r.passed ? 'medal' : 'spend');
  openResult();
}
$('res-ok').onclick = closeResult;
$('res-menu').onclick = () => {
  closeResult();
  openMenu();
};
// "What next" on the result card (next-step.js): a line under the fault count saying what to do and why,
// and the button in the footer that starts it. null (a free drive, an eyesight fail) hides both.
let nextAct = null;
function showNext(step) {
  let btn = $('res-next');
  if (!btn) {
    btn = document.createElement('button'); btn.id = 'res-next'; btn.type = 'button'; btn.className = 'btn-primary';
    btn.onclick = () => { const a = nextAct; if (!a) return; closeResult(); if (a.kind === 'lesson') startLesson(a.id); else startTest(a.centre, a.seed, a.kind); };
    $('res-ok').before(btn);
  }
  nextAct = step?.action || null;
  btn.textContent = step?.label || '';
  btn.classList.toggle('hidden', !nextAct);
  $('res-ok').className = nextAct ? 'btn-ghost' : 'btn-primary'; // one primary button: the next step when there is one
  if (!step?.why) return;
  const sub = $('res-sub'), box = document.createElement('div');
  box.className = 'res-next-why';
  box.innerHTML = `<b>What next</b>${esc(step.why)}`;
  const sheet = sub.querySelector(':scope > div, :scope > table'); // under the "driving faults · serious · dangerous" line, above the sheet
  if (sheet) sheet.before(box); else sub.append(box);
}
$('res-copy').onclick = async () => {
  if (!lastResultSummary) return;
  const status = $('res-status');
  status.classList.remove('hidden');
  try {
    await navigator.clipboard.writeText(lastResultSummary);
    status.textContent = 'Result copied.';
  } catch {
    status.textContent = 'Could not copy. You can select the report text or save it as a PDF.';
  }
};
$('res-print').onclick = () => window.print();

// ---------- driving lessons (Whitmore, England) ----------
let lesson = null;
const recentParkSpaces = [];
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
/** your registration: made up once, then yours to change in Settings */
function myPlate() {
  if (!state.uk.plate) { state.uk.plate = randomPlate(); save(); }
  return state.uk.plate;
}
/** the learner car: the L-plated VW Polo with calm handling */
function lessonSpecFor() {
  return { ...LEARNER, color: state.uk.paint ?? LEARNER.color };
}
/** build the learner car with gearbox, L plates, and your UK registration */
function addLearnerCar(w, carId, at) {
  const c = w.addCar(carId, at, { ...lessonSpecFor(), trans: state.uk.trans });
  c.homeAt = { x: at.x, z: at.z, heading: at.heading ?? 0 };
  addLPlates(c); addAutoBadge(c);
  addNumberPlates(c, carId === 'learner' ? myPlate() : randomPlate()); // your plate is on your test car
  return c;
}
/** build a free-drive home car parked at the house (full gearbox + UK registration, no L plates) */
function addHomeCar(w, carId, at) {
  const spec = CARS[carId];
  if (!spec) return null;
  const c = w.addCar(carId, at, { ...spec, trans: state.uk.trans });
  c.homeAt = { x: at.x, z: at.z, heading: at.heading ?? 0 };
  addNumberPlates(c, randomPlate());
  return c;
}
/** (re)build a world's learner car from the chosen plate and gearbox.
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
/** the gearbox choice: every learner car already built changes gearbox (and badge) */
function setLearnerTrans(t) {
  if (lesson && !(import.meta.env.DEV && window.__game?.autoQuiz)) { hud.toast('Finish (or stop) this lesson before you change gearbox', 2600); return; }
  state.uk.trans = t; save();
  for (const w of Object.values(worlds)) for (const c of w.cars) if (c.drive) { c.setTrans(t); if (c.autoBadge) c.autoBadge.visible = t === 'auto'; }
}
function setPlate(text) {
  const t = String(text || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 8);
  if (t.replace(/ /g, '').length < 2) return 'A plate needs at least two letters or numbers.';
  if (lesson && !(import.meta.env.DEV && window.__game?.autoQuiz)) return 'Finish or stop this test before changing the plate.';
  if (car?.id === 'learner' && car.speedKmh > 5) return 'Pull over and stop before changing the plate.';
  state.uk.plate = t; save();
  for (const w of Object.values(worlds)) rebuildLearner(w);
  hud.toast(`Your plate is now ${t}`, 2400);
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
    if (drive.turned > 0.72 && way * car.steer > -0.04) drive.indicator = null;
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
    // a voice that runs on this device first: a "network" voice sends what it reads, which can include the
    // name the player typed, to the browser maker's speech service (the About tab's privacy note says so)
    if (!voice) {
      const all = synth.getVoices(), gb = (v) => /en[-_]GB/i.test(v.lang);
      voice = all.find((v) => gb(v) && v.localService) || all.find((v) => /^en/i.test(v.lang) && v.localService) || all.find(gb) || null;
    }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = 'en-GB';
    u.rate = 1.08;
    synth.speak(u);
  } catch { /* no speech: the text panel is enough */ }
}

// a UK number plate: 520 x 111 mm, with characters 79 mm tall. The eyesight check sizes its
// camera from these, so they live here rather than as bare numbers inside the builder.
const PLATE_W = 0.52, PLATE_H = 0.111, PLATE_CHAR = 79 / 111;

/** the two cars either side of the parallel-parking space in the test centre car park (lesson-routes.js testCentreLayout) */
function addParkedCars(w, cars) {
  const colours = [0x8a8f96, 0x6e2a2a];
  cars.forEach((p, i) => {
    const m = buildCar({ ...TRAFFIC[i % TRAFFIC.length], color: colours[i % colours.length] });
    m.root.position.set(p.x, w.heightAt ? w.heightAt(p.x, p.z) : 0, p.z);
    m.root.rotation.y = p.heading;
    w.scene.add(m.root);
    w.colliders.obb(p.x, p.z, 2.0, 4.8, p.heading);
  });
}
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
let quizOpenedAt = 0; // a number key pressed as a question appears is a gear change, not an answer (keydown below)
// reveal: shows green/red feedback before closing (everywhere except the real test, where the examiner stays silent)
// Practice questions with autoAdvance disabled wait for the learner to read the feedback.
function quiz({ title, q, a, plate = false, img = null, cancelable = false, reveal = false, autoAdvance = true, keepMode = false }) {
  return new Promise((resolve) => {
    // (the held keys are left alone, here and when the card closes: keyup and blur keep the set honest, and a brake held
    // through a question asked at a red light has to still be held when the world starts again)
    if (document.activeElement?.blur) document.activeElement.blur();
    quizOpenedAt = performance.now();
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
    const feedback = $('quiz-feedback');
    const message = $('quiz-message');
    const next = $('quiz-next');
    feedback.classList.add('hidden');
    message.textContent = '';
    let shown = false, revealTimer = null, closed = false, pickedOk = false;
    for (const i of order) {
      const b = document.createElement('button');
      b.textContent = a[i];
      if (plate) b.className = 'plate';
      if (i === 0) b.dataset.right = '1';
      b.onclick = () => {
        if (shown) return;
        if (!reveal) { done(i === 0); return; }
        shown = true;
        pickedOk = i === 0;
        box.classList.add('reveal');
        audio.sfx(pickedOk ? 'cp' : 'spend');
        b.classList.toggle('wrong', !pickedOk);
        box.querySelector('[data-right]').classList.add('right');
        for (const answer of box.children) answer.disabled = true;
        message.classList.toggle('ok', pickedOk);
        feedback.classList.remove('hidden');
        message.textContent = pickedOk ? 'Correct.' : `Correct answer: ${a[0]}`;
        next.onclick = () => done(pickedOk);
        next.focus();
        if (autoAdvance) revealTimer = setTimeout(() => done(pickedOk), pickedOk ? 1000 : 7000);
      };
      box.appendChild(b);
    }
    const back = mode;
    mode = 'quiz';
    $('quiz').classList.remove('hidden');
    $('quiz-q').focus({ preventScroll: true });
    box.closest('.modal').scrollTop = 0;
    quizCancel = cancelable ? () => done(null) : null;
    function done(ok) {
      clearTimeout(revealTimer);
      if (closed) return; // the reveal's timer and a click can both arrive
      closed = true;
      quizCancel = null;
      next.onclick = null;
      if (closeBtn) closeBtn.onclick = null;
      if (!keepMode) {
        $('quiz').classList.add('hidden');
        $('quiz').classList.remove('eyes');
        mode = back;
      }
      if (ok != null && !shown) audio.sfx(ok ? 'cp' : 'spend'); // (a revealed answer already sounded)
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
  toast: (t, ms) => { launcherQuizNotice = t; hud.toast(t, ms); },
  sfx: (k) => audio.sfx(k),
  theme: () => (state.theme === 'dark' ? 'dark' : 'light'),
};
/** ten road signs to name, from the main menu (study at home; not marked) */
let signDrillActive = false;
async function signDrill(n = 10) {
  if (signDrillActive) return;
  signDrillActive = true;
  const returnMode = mode;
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
  if (seen > 0) {
    const msg = `Road signs: ${right} of ${seen} right`;
    launcherQuizNotice = msg;
    hud.toast(msg, 3800);
  }
}
let lessonClearTimer = null;
// After a question asked while driving (the examiner's show me question, a lesson's sign question at the lights) the
// world waits until a pedal or the wheel is touched. It used to start again the instant the card closed, with whatever
// the player had let go of to answer: an automatic held on the brake at a red light crept over the line and was marked.
let resumeHold = false, holdToastAt = 0;
const DRIVE_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyA', 'KeyB', 'KeyC', 'ShiftLeft', 'ShiftRight'];
const holdForPedal = (asked) => asked.then((ok) => {
  if (mode === 'car' && lesson && car && !(import.meta.env.DEV && window.__game?.autoDrive)) {
    resumeHold = true; holdToastAt = 0;
    // the HUD was last drawn for the question (dock and dials away): put it back once, since no frame steps while we wait
    hud.update({ world, x: car.pos.x, z: car.pos.z, car, prompt: '', mode: 'car', gas: false, trans: state.uk.trans, mirror: false });
  }
  return ok;
});
const lessonHooks = {
  playerName: () => state.name || '',
  quiz: (item) => holdForPedal(quiz(item)),
  // at a red light in a lesson the instructor sometimes asks you to name a sign (not marked)
  signQuiz: () => holdForPedal(quiz({ ...signQuestion(), title: 'While we wait at the lights · not marked', reveal: true }).then((ok) => { if (ok) hud.toast('Right!', 1800); return ok; })),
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
  flash(text, sev = 'minor', cat = null) {
    if (lesson?.def?.real) return; // main exam stays silent until debrief
    hud.faultTip({ sev, cat: cat || text, tip: whatToDoFor(cat || text) }, sev === 'minor' ? 6500 : 8000);
    audio.sfx('spend');
  },
  cancelled(why) {
    clearTimeout(lessonClearTimer);
    resetStopBtn();
    lesson = null;
    freeExam.reset();
    hud.clearFaultTip();
    hud.exam(null, false);
    hud.lesson(null);
    hud.satnav(null);
    $('estop').classList.add('hidden');
    if (why) hud.toast(why, 2600);
  },
  result(r) {
    $('estop').classList.add('hidden'); // a run that ends during the emergency stop (a dangerous fault, the Stop button) left STOP! up for good
    resetStopBtn();
    const run = lesson;
    lesson = null;
    freeExam.reset();
    hud.clearFaultTip();
    hud.exam(null, false);
    clearTimeout(lessonClearTimer);
    hud.lesson(null);
    hud.satnav(null);
    const uk = state.uk;
    const rec = (uk.lessons[r.id] = uk.lessons[r.id] || { tries: 0, passed: false, best: null });
    const firstPass = r.passed && !rec.passed;
    rec.tries += 1;
    if (r.passed) { rec.passed = true; rec.best = rec.best == null ? r.counts.minor : Math.min(rec.best, r.counts.minor); }
    // only the real test counts for the licence and the tally. A mock is practice of the same
    // format, and it goes in the history so you can see yourself improve
    // (a test you stopped yourself has no result, so it isn't a test taken and stays out of the history)
    const stopped = r.terminated === 'player';
    if (r.real && !stopped) uk.tests += 1;
    // the real UK rule: pass in an automatic, drive automatics only; pass in a manual, drive both
    let licenceNews = null;
    if (r.passed && r.real) {
      if (r.trans === 'manual' && uk.licence !== 'full') { uk.licence = 'full'; licenceNews = 'Full UK driving licence (manual and automatic). Well done.'; }
      else if (r.trans === 'auto' && !uk.licence) { uk.licence = 'auto'; licenceNews = 'UK driving licence: automatic cars only. Pass in a manual to upgrade it.'; }
    }
    if (licenceNews) setTimeout(() => hud.reward({ kind: 'level', badge: 'Passed', title: licenceNews }), 1500);
    // the test history (Kent tests only): what you need to see yourself improve
    if (r.mock && !r.practice && r.sheet && !stopped) {
      const rows = {};
      for (const R of r.sheet.rows) if (R.d || R.s || R.x) rows[R.key] = [R.d, R.s, R.x];
      uk.history.push({ at: new Date().toISOString(), id: r.id, title: r.title, kind: r.real ? 'real' : 'mock', centre: r.generated?.centre || (r.id === 'mock-canterbury' ? 'canterbury' : 'herne'), centreName: r.generated?.centreName || null,
        trans: r.trans, seed: r.generated?.seed ?? null, passed: r.passed, minor: r.counts.minor, serious: r.counts.serious, dangerous: r.counts.dangerous, rows, main: r.brief?.main || '', minutes: +(r.time / 60).toFixed(1) });
      if (uk.history.length > 60) uk.history.splice(0, uk.history.length - 60);
    }
    save();
    if (r.passed) P.emit('lesson');
    $('res-name').textContent = r.mock ? `${r.title} · ${r.trans === 'manual' ? 'manual' : 'automatic'}` : `Lesson · ${r.title}`;
    $('res-medal').textContent = r.terminated === 'danger' ? (r.mock ? 'TEST STOPPED · DANGEROUS FAULT' : 'STOPPED · DANGEROUS FAULT')
      : r.terminated === 'serious' ? (r.mock ? 'TEST STOPPED · SERIOUS FAULT' : 'STOPPED · SERIOUS FAULT')
      : r.terminated === 'player' ? 'STOPPED EARLY · REPORT SO FAR'
      : !r.passed ? 'NOT PASSED'
      : r.real ? (uk.licence === 'full' ? 'PASSED · FULL UK LICENCE' : 'PASSED · AUTOMATIC LICENCE')
      : r.mock ? (mockStreak(uk.history) >= READY_STREAK ? 'MOCK PASSED · READY FOR THE REAL TEST' : 'MOCK PASSED') : 'PASSED'; // (this read uk.streak, which no save has, so the first banner never showed)
    $('res-medal').style.color = r.passed ? 'var(--green-soft)' : 'var(--red-soft)';
    // a generated test can be driven again on the same seed; a parallel park offers another spot
    const retry = $('res-retry');
    if (r.generated) {
      retry.textContent = 'Retry this route';
      retry.dataset.retest = `${r.generated.centre}:${r.generated.seed}`;
      delete retry.dataset.repark;
      retry.classList.remove('hidden');
    } else if (r.park) {
      retry.textContent = 'Another parking spot';
      retry.dataset.repark = r.id;
      delete retry.dataset.retest;
      retry.classList.remove('hidden');
    } else {
      delete retry.dataset.retest;
      delete retry.dataset.repark;
      retry.classList.add('hidden');
    }
    $('res-time').textContent = `${r.counts.minor}`;
    $('res-sub').innerHTML = `driving fault${r.counts.minor === 1 ? '' : 's'} · ${r.counts.serious} serious · ${r.counts.dangerous} dangerous${sheetHtml(r)}`;
    showNext(nextStep(r, uk));
    $('result').querySelector('.modal').classList.toggle('sheet', !!(r.sheet && r.mock));
    const resKind = r.real ? 'Driving test' : r.mock ? 'Mock test' : 'Lesson';
    const resPlace = r.generated?.centreName ? `${resKind} (${r.generated.centreName})` : `${resKind}: ${r.title}`;
    const verdictWord = stopped ? 'STOPPED EARLY' : r.passed ? 'PASSED' : 'NOT PASSED';
    const topIssue = r.brief?.main ? `\nMain focus: ${r.brief.main}` : '';
    setResultExtras(`${SITE.name} · ${resPlace} · ${r.trans === 'manual' ? 'Manual' : 'Automatic'}\n${verdictWord} · ${r.counts.minor} driving fault${r.counts.minor === 1 ? '' : 's'} · ${r.counts.serious} serious · ${r.counts.dangerous} dangerous${topIssue}\nPractice free (no sign-up): ${location.origin}`);
    drawResultMap(r.map);
    prevMode = mode;
    mode = 'result';
    if (car) car.park();
    audio.sfx(r.passed ? 'medal' : 'spend');
    openResult();
    return run;
  },
};
// ---------- the examiner's marking sheet (DL25) on the result screen ----------
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** tally strokes, the way an examiner marks driving faults: |||| then a fifth across them */
const tally = (n) => (n ? '<span class="tally">' + '<s>||||</s> '.repeat(Math.floor(n / 5)) + '|'.repeat(n % 5) + '</span>' : '');
function sheetHtml(r) {
  if (!r.sheet || !r.mock) { // lessons: the faults and the lesson's tasks; tests get the whole DL25
    const lines = r.lines.length ? r.lines.map((l) => `<div class="${l.sev}">${l.sev === 'minor' ? 'Driving fault' : l.sev === 'serious' ? 'Serious' : 'Dangerous'} · ${esc(l.cat)}${l.n > 1 ? ` ×${l.n}` : ''}</div>`).join('') : '';
    const tasks = r.tasks ? `<div class="tasks">${Object.entries(r.tasks).map(([k, v]) => `<span class="${v ? 'done' : ''}">${v ? '✓' : '·'} ${{ up4: 'Up to fourth', down: 'Changed down for a junction', block: 'Block change', start: 'Started the engine', bite: 'Found the bite', biteDown: 'Clutch down at the bite', stall: 'Stalled on purpose', recover: 'Recovered the stall', astart: 'Started the engine', select: 'Selected D', creep: 'Creep control', handbrake: 'Handbrake at stop', reverse: 'Reversed in R', select2: 'Back into D', secureP: 'Parked: handbrake and P' }[k] || k}</span>`).join('')}</div>` : '';
    // the instructor's debrief by skill (coach.js): how many, how many cleanly, and each step
    const k = r.skill;
    const skill = k ? `<div class="skill"><h4>Today's skill: ${esc(k.name)}</h4>
        <div class="skill-head"><b>${k.clean}</b> of <b>${k.done}</b> done cleanly</div>
        <div class="skill-steps">${k.steps.map((x) => `<div class="${x.ok === x.of ? 'ok' : 'miss'}"><span>${esc(x.name)}</span><b>${x.ok}/${x.of}</b></div>`).join('')}</div>
        ${k.issues.length ? `<div class="skill-issues">${k.issues.map((t) => `<div>${esc(t)}</div>`).join('')}</div>` : ''}</div>` : '';
    const parkLog = r.parkLog?.length ? `<div class="skill"><h4>Parallel park accuracy</h4>
        <div class="skill-steps">${r.parkLog.map((p) => `<div class="${p.ok ? 'ok' : 'miss'}"><span>${p.rep ? `#${p.rep} ` : ''}${esc(p.street)} (${p.len.toFixed(1)} m${p.tight ? ' tight' : ''})</span><b>${p.ok ? '✓' : '✗'} ${p.offCm} cm · ${p.deg}°</b></div>`).join('')}</div></div>` : '';
    return `${parkLog}${skill}${lines ? `<div class="faults">${lines}</div>` : ''}${tasks}${checklistHtml(r.checks, r.mock)}`;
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
function checklistHtml(checks, isTest = true) {
  if (!checks?.length) return '';
  const ok = checks.filter((c) => c.st === 'ok').length;
  const mark = { ok: '✓', bad: '✗', cut: '·', now: '·' };
  const heading = isTest ? 'Examiner instructions' : 'Lesson tasks';
  return `<h4>${heading} · ${ok} of ${checks.length} completed cleanly</h4><ol class="checks">${checks.map((c) => `<li class="${c.st}${c.sev ? ' ' + c.sev : ''}"><i>${mark[c.st] || '·'}</i><span>${esc(c.text)}${c.st === 'bad' && c.why ? `<em>${esc(c.why)}</em>` : c.st === 'cut' ? '<em>Unfinished when the drive ended</em>' : ''}</span></li>`).join('')}</ol>`;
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
  else if (b.dataset.repark) { const id = b.dataset.repark; closeResult(); startLesson(id); }
});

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
  if (!whole && !areas.includes(centre)) { hud.show(true); hud.toast("That test centre isn't in Driving City any more. Start a new test from the main menu.", 4000); return; }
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
      { idA: ia, idB: ib, boundsA: A.box, boundsB: B.box, timeK: REGIONS[ia]?.timeK, nameA: districtName(ia, A.name), nameB: districtName(ib, B.name) });
    const gen = planTest(w, pool, linked ? seed : null);
    if (!gen.route) { hud.show(true); hud.toast(`Couldn't plan a drive across the city (${gen.why}). Try again.`, 4000); return; }
    gen.meta.area = ia; // the town it starts in: where the eyesight car is parked, and where the car starts
    gen.signs = signsOnRoute(w.net, gen.route);
    return startLesson(testDef(gen, 'mock'));
  }
  const tc = w.net.testCentres.find((t) => t.area === centre), area = w.areas.find((a) => a.id === centre);
  // The two areas off the Kent sheet keep their hand-made, measured pools (moved to where they sit in
  // the city); the rest are read off the map
  const pool = KENT_AREAS[centre] ? shiftedPool(KENT_AREAS[centre], [area.x, area.z], { key: centre, world: 'city', tc })
    : autoPool(w.net, tc, { key: centre, world: 'city', bounds: area.box, timeK: REGIONS[centre]?.timeK });
  pool.name = districtName(centre, area.name);
  const gen = planTest(w, pool, seed);
  if (!gen.route) { hud.show(true); hud.toast(`Couldn't plan a test route there (${gen.why}). Try again.`, 4000); return; }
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
  if (lessonStarting) return;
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
  hud.clearFaultTip();
  if (lesson) lesson.cancel();
  hud.exam(null, false); // a set lesson marks its own route; hide the free-drive tally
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
      showNext(null);
      setResultExtras(`${SITE.name} · ${def.real ? 'Driving test' : 'Mock test'}\nNOT PASSED · the eyesight check (reading a number plate from 20 metres)`); // (Copy result kept the last drive's text)
      $('result').querySelector('.modal').classList.remove('sheet');
      mode = 'result';
      openResult();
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
    // parking practice: the nearest marked space to the car that a route reaches travelling the way
    // its side's traffic flows, ending alongside the car in front (lesson-routes.js parkPracticeSpec),
    // setting off the way the car faces (or, facing up a dead end, either way)
    const parkOpts = { exclude: new Set(recentParkSpaces), tight: def.parkTight === true ? true : def.parkTight === false ? false : null };
    const spec = parkPracticeSpec(world.net, { x: car.pos.x, z: car.pos.z, fx: Math.sin(car.heading), fz: Math.cos(car.heading) }, 3000, parkOpts)
      || parkPracticeSpec(world.net, car.pos, 3000, parkOpts);
    // (the screen is faded out by now: bring it back before saying so, or the player is left in the dark)
    if (!spec) { lesson = null; mode = 'car'; if (tiled && !autoQuiz) { hud.show(true); await fade(0); } hud.toast('No marked parking space within 3 km of here. Drive into town and try again.', 4500); return; }
    const sk = spaceKey(spec.space);
    if (sk) { recentParkSpaces.push(sk); if (recentParkSpaces.length > 10) recentParkSpaces.shift(); }
    def = { ...def, spec };
  }
  lesson = new LessonRun(world, def, lessonHooks);
  pre.forEach((cat) => lesson.fault('minor', cat));
  const st = lesson.route.start;
  car.pos.set(st.x, world.heightAt ? world.heightAt(st.x, st.z) : 0, st.z);
  car.heading = st.heading;
  car.park();
  car.prepare({ engineOn: !def.engineOff, parkingBrake: true }); // handbrake on, out of gear (the clutch lessons start with the engine off)
  snapCamera();
  if (tiled) {
    lesson.waiting = true; // the lesson clock doesn't run while the tiles fill in behind the fade
    await warmTiles(st.x, st.z, autoQuiz ? 0 : 1500);
    lesson.waiting = false;
    if (!autoQuiz) { hud.show(true); await fade(0); }
    if (def.mock) {
      const centreName = def.generated?.centreName || districtName(centre, 'Driving City');
      hud.toast(`${centreName} driving test centre · ${car.trans}`, 4000);
    }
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
let camYaw = 0, followSpeed = 0, followPitch = 0, followY = 0, followSteer = 0, camGlide = 0;
const forward = new THREE.Vector3();
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
// The eyesight check's fixed shot. Without it camRig pulls the camera back to the over-the-shoulder
// walking rig every frame, and the car you are being asked to read is not even on screen.
let eyeShot = null;
const desired = new THREE.Vector3();
const look = new THREE.Vector3();
const camLook = new THREE.Vector3();
const seatQuat = new THREE.Quaternion();

function camRig() {
  if (eyeShot) { desired.copy(eyeShot.pos); look.copy(eyeShot.look); return { fov: eyeShot.fov, snap: true }; }
  // key off `car`, not `mode`: the jet picker can open while you're still in the car
  const target = car ? car.pos : player.pos;
  const aim = camYaw + (car ? glance.yaw : 0); // (+ = to the left, as headings go)
  const f = forward.set(Math.sin(aim), 0, Math.cos(aim));
  if (car) {
    const m = car.model;
    if (camMode === SEAT) {
      seatPose(m, glance.yaw, desired, seatQuat);
      look.set(0, 0, -1).applyQuaternion(seatQuat).add(desired);
      return { fov: seatFov(camera.aspect), snap: true, quat: seatQuat };
    }
    if (camMode === 2) {
      // Mount on the sprung car frame. Raw grade samples made the horizon jump at seams.
      desired.set(0, Math.max(1.12, m.height * 0.8), m.length * 0.27)
        .applyQuaternion(m.root.quaternion).add(target);
      look.set(Math.sin(glance.yaw), -0.065, Math.cos(glance.yaw))
        .applyQuaternion(m.root.quaternion).add(desired);
      return { fov: 66, snap: true };
    }
    // Gimbal-damped orbit around the car: vertical height and steering lead are smoothed so humps
    // and steering taps glide cleanly while rear-bumper framing keeps distance rock-steady under braking.
    const far = camMode === 1;
    const speed = Math.min(1, followSpeed / 32);
    const baseY = followY;
    // Frame from the rear bumper; Wide rises into an elevated 3/4 tactical view over junctions & roundabouts.
    const dist = m.length * 0.5 + (far ? 9.2 : 5.3) + speed * (far ? 0.6 : 0.7);
    const height = m.height + (far ? 6.4 : 1.72);
    const slope = followPitch * Math.cos(aim - car.heading);
    const lead = -followSteer * 0.9 * Math.min(1, followSpeed / 8); // gentle look-ahead into turns
    const rx = Math.cos(aim), rz = -Math.sin(aim);
    desired.set(target.x - f.x * dist, baseY + height - slope * dist, target.z - f.z * dist);
    const ahead = (far ? 3.2 : 3.6) + speed * 0.8;
    look.set(target.x + f.x * ahead + rx * lead, baseY + m.height * 0.58 + slope * ahead, target.z + f.z * ahead + rz * lead);
    return { fov: (far ? 56 : 56.5) + 2.8 * speed, snap: camGlide <= 0 };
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

/** after camRig: the driver's head turns with the car, hills and all, and the cabin is close enough to need a nearer clipping plane */
function sit(r) {
  seated = !!r.quat;
  const view = eyeShot || !car ? 'foot' : ['chase', 'wide', 'bonnet', 'seat'][camMode];
  if (hud.el.dataset.view !== view) {
    hud.el.dataset.view = view;
    cameraControl.classList.toggle('hidden', view === 'foot');
  }
  if (r.quat) camera.quaternion.copy(r.quat); else camera.lookAt(camLook);
  const near = Math.min(world.near ?? 0.3, seated ? 0.2 : Infinity);
  if (camera.near !== near) { camera.near = near; camera.updateProjectionMatrix(); }
}
function snapCamera() {
  camYaw = car ? car.heading : player.heading;
  followSpeed = Math.abs(car?.vF || 0);
  followPitch = 0;
  followY = car ? car.pos.y : player.pos.y;
  followSteer = 0;
  camGlide = 0;
  camShake = 0;
  glance.yaw = 0;
  const r = camRig();
  camera.position.copy(desired);
  camLook.copy(look);
  camera.fov = r.fov;
  camera.updateProjectionMatrix();
  sit(r);
}

function updateCamera(dt) {
  const side = mode === 'car' ? (down('KeyF') ? 'left' : '') || (down('KeyG') ? 'right' : '') : '';
  const turnTo = !side ? 0 : (side === 'left' ? 1 : -1) * (glance.back && glance.code === (side === 'left' ? 'KeyF' : 'KeyG') ? LOOK_BACK[side] : LOOK_SIDE);
  glance.yaw += (turnTo - glance.yaw) * damp(10, dt);
  const heading = car ? car.heading : player.heading;
  let diff = heading - camYaw;
  diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  const yawRate = !car ? 5 : camMode === 1 ? 4.6 : 5.6;
  camYaw += diff * damp(yawRate, dt);
  if (car) {
    followSpeed += (Math.abs(car.vF) - followSpeed) * damp(3, dt);
    const grade = THREE.MathUtils.clamp(car.grade || 0, -0.22, 0.22);
    followPitch += (grade - followPitch) * damp(4, dt);
    followY += (car.pos.y - followY) * damp(10, dt);
    followSteer += (car.steer - followSteer) * damp(4.5, dt);
  }
  if (camGlide > 0) camGlide = Math.max(0, camGlide - dt);
  const r = camRig();
  if (r.snap) { camera.position.copy(desired); camLook.copy(look); }
  else { camera.position.lerp(desired, damp(8.5, dt)); camLook.lerp(look, damp(11, dt)); }
  if (camShake > 0.002) {
    // A short settling motion instead of random per-frame displacement.
    if (!r.quat && !eyeShot) camera.position.y += 0.065 * camShake * Math.sin(30 * crashCooldown);
    camShake *= Math.exp(-dt * 9);
  }
  camera.fov += (r.fov - camera.fov) * damp(r.quat || seated ? 20 : 5, dt);
  camera.updateProjectionMatrix();
  sit(r);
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
  launcherInGame = false;
  launcher.show(true, { inGame: false, view: 'home' });
};

// ---------- loop ----------
const clock = new THREE.Clock();
let elapsed = 0;
let lastAudioPaused = false;
function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.05);
  const worldPaused = gamePaused || mode === 'result' || mode === 'quiz' || mode === 'guide' || controlsOpen || (launcher.open && launcherInGame);
  if (worldPaused !== lastAudioPaused) { lastAudioPaused = worldPaused; audio.setPaused(worldPaused); }
  if (!gamePaused) step(dt);
  draw();
}

function step(dt) {
  if (mode === 'result' || mode === 'quiz' || mode === 'guide' || controlsOpen || (launcher.open && launcherInGame)) return; // pause the world behind dialogs
  if (resumeHold) { // a question was just answered at the wheel: wait for a pedal (holdForPedal)
    if (mode !== 'car' || !lesson || DRIVE_KEYS.some((k) => keys.has(k))) resumeHold = false;
    else { const now = performance.now(); if (now > holdToastAt) { holdToastAt = now + 4000; hud.toast('Paused for the question: press a pedal to drive on', 3800); } return; }
  }
  elapsed += dt;
  world.tick(elapsed);
  P.tick(dt);
  updateSoundscape();
  if (lesson && mode !== 'car') lesson.cancel('Lesson stopped: you got out of the car');
  if (mode !== 'car') { drive.indicator = null; hud.indicators(false); hud.mirror(false); hud.limit(null); }
  const reversing = mode === 'car' && (car.gear === 'R' || (!car.drive && car.vF < -0.2) || lesson?.drill === 'reverse' || !!lesson?.drillQ?.some((d) => d.k === 'reverse'));
  const obstacle = mode === 'car' ? { x: car.pos.x, z: car.pos.z, y: car.pos.y, r: car.model.radius * 0.6, heading: car.heading, L: car.model.length, W: car.model.width, indicator: drive.indicator, reversing }
    : mode === 'foot' ? { x: player.pos.x, z: player.pos.z, y: player.pos.y, r: 0.5 } : null;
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
    hud.update({ world, x: player.pos.x, z: player.pos.z, car: null, prompt: currentPrompt(), mode, trans: state.uk.trans });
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
        Object.assign(input, o.input, { keyboard: false });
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
      // a traffic car that drives into the learner is its driver's fault, not a fault on the lesson
      const hitCar = world.traffic?.collide(car);
      if (hitCar) { car.sync(0); drive.trafficHit = world.traffic.lastHit?.blame !== 'other'; }
      // a real hit: a crunch and a camera jolt, scaled by how hard you hit (with a short cooldown)
      crashCooldown = Math.max(0, crashCooldown - dt);
      const impact = Math.max(res.impact, drive.trafficHit ? Math.max(4, Math.abs(car.vF)) : 0);
      if (impact > 3.5 && crashCooldown <= 0) { audio.sfx('crash'); camShake = Math.min(1.1, impact * 0.11); crashCooldown = 0.4; }
      // free-driving is always a test: mark the faults that don't need a route and keep the tally live
      if (!lesson && !lessonStarting) {
        const ectx = { indicator: drive.indicator, mirrorPressed: drive.mirrorPressed };
        const freeRes = { hit: res.hit || drive.trafficHit, impact };
        freeExam.update(dt, car, world, freeRes, ectx);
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
      audio.update(car, car.drive ? car.drive.throttle : input.up ? 1 : 0);
      if (car.drive) driveFeedback(car); else hud.drivetrain(null);
    } else {
      audio.update(null, 0);
      hud.drivetrain(null);
      if (mode === 'foot') updateFoot(dt, input);
    }
    updateCamera(dt);
    const p = car ? car.pos : player.pos;
    world.env.follow(p);
    const hudMode = eyeShot || !$('quiz').classList.contains('hidden') || mode === 'guide' ? 'menu' : mode;
    hud.update({ world, x: p.x, z: p.z, car, prompt: currentPrompt(), mode: hudMode, gas: input.up, trans: state.uk.trans, mirror: mirrorThisFrame });
    mirrorThisFrame = false;
    hud.minimap(world, p.x, p.z, car ? car.heading : player.heading, world.cars.filter((c) => c !== car), [], lesson?.path());
    hud.limit(world.units === 'mph' ? world.speedLimitAt(p.x, p.z) : null, world.units === 'mph' && world.nslAt?.(p.x, p.z));
    drive.mirrorFlash -= dt;
    const place = world.place(p.x, p.z);
    if (place !== lastPlace) { lastPlace = place; P.emit('place', place); }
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
// Mobile visitor guard: avoid downloading ~100 MB of 3D assets on touch-only phones unless they choose to
const isPhoneVisitor = () => window.matchMedia('(pointer: coarse)').matches
  && Math.min(window.innerWidth, window.innerHeight) <= 500
  && !new URLSearchParams(location.search).has('desktop');
if (isPhoneVisitor()) {
  $('title-actions').classList.add('hidden');
  $('title-hint').classList.add('hidden');
  $('mobile-guard').classList.remove('hidden');
  const signsBtn = $('mobile-signs');
  const scoreEl = $('mobile-score');
  if (signsBtn) {
    signsBtn.onclick = async () => {
      launcherQuizNotice = '';
      await signDrill(10);
      if (launcherQuizNotice && scoreEl) {
        scoreEl.textContent = launcherQuizNotice;
        scoreEl.classList.remove('hidden');
      }
    };
  }
  const copyBtn = $('mobile-copy');
  copyBtn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      copyBtn.textContent = 'Link copied!';
      setTimeout(() => { copyBtn.textContent = 'Copy link'; }, 2200);
    } catch {
      copyBtn.textContent = location.host;
    }
  };
  await new Promise((resolve) => {
    $('mobile-anyway').addEventListener('click', () => {
      $('mobile-guard').classList.add('hidden');
      $('title-actions').classList.remove('hidden');
      $('title-hint').classList.remove('hidden');
      resolve();
    }, { once: true });
  });
}

const loadBar = $('load-bar');
const setLoadProgress = (pct, indeterminate = false) => {
  if (!loadBar) return;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  loadBar.setAttribute('aria-valuenow', String(clamped));
  loadBar.classList.toggle('indeterminate', indeterminate);
  if (loadBar.firstElementChild) loadBar.firstElementChild.style.width = `${Math.max(6, clamped)}%`;
};
// Start the map alongside the textures. loadRegion clears a failed job for the retry below.
loadRegion('city').catch(() => {});
await download('The game', () => loadAll(renderer, (p) => {
  const pct = Math.round(p * 100);
  startBtn.textContent = `Loading ${pct}%`;
  setLoadProgress(p * 72);
}));
player.mesh = buildPlayer(state.look);
const houseHooks = {
  toast: (t, ms) => hud.toast(t, ms),
  openMenu,
  quiz: (item) => quiz(item),
  sfx: (k) => audio.sfx(k),
};
setCityHooks(houseHooks);
// Driving City (Nov 2026): home moved from Herne Bay into the city, and the cars bought there went with it
if (!HOMES.includes(state.world)) state.world = 'city';
for (const c of state.owned.cars) if (c.world === 'kent') c.world = 'city';
startBtn.textContent = 'Loading the city…'; // (the map is the biggest download: say so, not a stuck 100%)
setLoadProgress(84, true);
await download('The city map', () => loadRegion('city'));
world = getWorld('city'); // home first; the other worlds build on demand
renderer.compile(world.scene, camera);
setLoadProgress(100, false);
loadBar?.classList.add('done');
booted = true; // from here the button really is Start
startBtn.disabled = false;
startBtn.textContent = 'Start';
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
      const referrer = !lastPath && document.referrer ? new URL(document.referrer).origin : '';
      const body = JSON.stringify({ p, r: referrer });
      lastPath = p;
      fetch(endpoint, { method: 'POST', body, keepalive: true, referrerPolicy: 'no-referrer', mode: 'no-cors', credentials: 'omit' }).catch(() => {});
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
    state, P, launcher, audio, worlds, freeExam, openMenu, interact, enterWorld, ensureWorldData, hud, startLesson, startTest, setLearnerTrans, goHome,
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
      await saveShot(name, url);
      return name;
    },
    advance(seconds) {
      for (let i = 0; i < Math.round(seconds * 60); i++) step(1 / 60);
      draw();
    },
  };
  import('./devtest.js');
}
