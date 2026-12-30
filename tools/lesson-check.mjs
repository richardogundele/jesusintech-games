#!/usr/bin/env node
// Drives the driving lessons headless with the careful autopilot, the way src/devtest.js does in the
// browser: the real LessonRun, carefulDriver and Car physics, with KentTraffic, SignalSystem and the
// RoadNet for Kent, and a stand-in Whitmore (its lights, zebra and puffin crossers). esbuild bundles
// the game modules with the Vite-only ones (assets, materials, models) stubbed out, so three.js runs
// without a GPU. Each run steps at 60 Hz in the same order as main.js step().
//
//   node tools/lesson-check.mjs [ids...] [--seeds 1,2,3] [--bad noSignals|noMirrors|speed|runReds|noStops|wrongLane]
//                               [--max 3600] [--lessons path/to/lessons.js] [--colliders] [--quiet] [--json out.json]
//                               [--trace] [--events] [--watch s0,s1] [--detour s] [--hash] [--said]
//                               [--trans manual|auto|none]   the learner car's gearbox (default manual; none = the old arcade car)
//                               [--peds]    how many people crossed, and how many gave up waiting
//                               [--bikes N] how many cyclists to keep on the streets (default 10, as the game; 0 for none)
//                               [--cyclists] how many the learner and the traffic passed, and how close
//                               [--clock]   a generated test: when the examiner expects it to end, at each look at the clock
//   bad variants for the gearbox: stall, wrongGear, coast (manual only) and handbrake
//   --gen herne|canterbury|both [--gseeds 1-20]   generated 15-minute tests (src/kent/test-routes.js), one per
//                               route seed (the traffic uses the same seed); reports sim minutes against the 13-17 target
//   --gen auto --region london   the same, for a city: the pool comes from its baked map (auto-pool.js)
//                               rather than Kent's two authored ones, so a city's roads get driven
//   --gen auto --region city --centre coventry   Driving City: one area's test centre (default the first)
//   --gen auto --region city --centre whole      the whole-city mock: a drive from one town's test centre
//                               to a neighbour's over the link road between them (tools/whole-city-check.mjs
//                               plans every pair; this drives one). --centre whole:liverpool:warrington for a
//                               given pair. Judged against its own window, not the 13-17 of a town's test.
//   --city                      Kent's lessons in Driving City: Herne Bay's, and mock-canterbury in the
//                               Canterbury area
//   --colliders builds the Kent tiles along the route (scenery, roads, signs) and adds their colliders,
//   so the car can hit buildings, posts and barriers as in the browser (slower: tiles take a while)
//   ids: lesson ids (moveoff, junctions, ... mock, mock-canterbury, wm-moveoff ...), 'kent', 'whitmore' or 'all'
//
// Exits 1 if a careful run has a serious or dangerous fault or doesn't finish, or a bad run misses its fault.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { CITY } from './driving-city.mjs'; // the city's areas and the link roads between them (--centre whole)

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(`--${k}`);
const BOOL = ['--colliders', '--quiet', '--events', '--trace', '--hash', '--said', '--stalls', '--roads', '--talk', '--genwhy', '--peds', '--city', '--waits', '--clock', '--cyclists'];
// --dump s0,s1: print the route's points between those arc lengths (x, z, s, way, lane, park, manoeuvre offset)
if (args.includes('--watch')) BOOL.push();
const ids = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && !BOOL.includes(args[i - 1])));
const BIKES = Number(opt('bikes', '10'));
if (!Number.isFinite(BIKES) || BIKES < 0) { console.error(`--bikes expects a non-negative number (got ${JSON.stringify(opt('bikes'))})`); process.exit(2); }

// ---------- bundle ----------
const STUB_NAMES = {
  'assets.js': ['MODEL_NAMES', 'REAL_FERRARI', 'loadAll', 'hdri', 'pbr', 'texSet', 'model', 'updateCulling', 'instanced', 'modelMaterial', 'modelSize', 'gltf', 'misc'],
  'materials.js': ['facadeMaterial', 'waterMaterial', 'worldMappedMaterial', 'roadTexture', 'groundTexture', 'curbTexture', 'label', 'M'],
  'models.js': ['blobShadow', 'buildCar', 'buildJet', 'buildYacht', 'buildPerson', 'palms', 'planExtrude', 'sideExtrude', 'mesh', 'rocks', 'stonePines', 'buildCasual', 'buildPlayer', 'buildPedestrian', 'buildCyclist'],
};
const stubSource = (file) => `import * as THREE from 'three';
const any = () => { const g = new THREE.Group(); g.userData.animate = () => {}; return g; };
const mat = () => new THREE.MeshBasicMaterial();
${STUB_NAMES[file].map((n) => {
    if (n === 'buildCar') return `export function buildCar(spec = {}) { const L = spec.dims?.L ?? 4.6, W = spec.dims?.W ?? 1.85; const root = new THREE.Group(), body = new THREE.Group(); root.add(body); return { root, body, wheels: [], wheelR: 0.33, length: L, width: W, height: 1.5, radius: Math.hypot(L, W) / 2 }; }`;
    if (n === 'M') return 'export const M = new Proxy({}, { get: () => mat() });';
    if (n === 'MODEL_NAMES') return 'export const MODEL_NAMES = [];';
    if (n === 'REAL_FERRARI') return 'export const REAL_FERRARI = false;';
    if (n === 'misc' || n === 'hdri' || n === 'texSet' || n === 'gltf') return `export const ${n} = () => null;`;
    if (/Material|pbr|Texture|label/.test(n)) return `export const ${n} = () => mat();`;
    return `export const ${n} = (...a) => any(...a);`;
  }).join('\n')}`;
const swapLessons = opt('lessons') ? path.resolve(opt('lessons')) : null;
const entry = `
export * as lessons from './src/lessons.js';
export { Car } from './src/vehicle.js';
export { LEARNER, TRAFFIC } from './src/catalog.js';
export { RoadNet } from './src/kent/net.js';
export { KentTraffic } from './src/kent/traffic.js';
export { SignalSystem } from './src/kent/signals.js';
export { Colliders } from './src/worlds/common.js';
export { makeSceneryBuilder } from './src/kent/scenery.js';
export { makeRoadBuilder, makeRoadMaterials } from './src/kent/roads.js';
export { makeSignBuilder } from './src/kent/signs-place.js';
export * as uk from './src/worlds/uk.js';
export { CENTRES, centreOf, testCentreLayout, KENT_AREAS, parkPracticeSpec } from './src/kent/lesson-routes.js';
export * as THREE from 'three';
export * as testRoutes from './src/kent/test-routes.js';
export { autoPool, wholeCityPool } from './src/kent/auto-pool.js';
export { REGIONS } from './tools/regions.mjs';
export { makeTerrain } from './src/worlds/terrain.js';
export * as dl25 from './src/dl25.js';
`;
const outDir = path.join(REPO, 'node_modules/.cache/lesson-check');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `bundle-${process.pid}.mjs`);
await build({
  stdin: { contents: entry, resolveDir: REPO, loader: 'js' },
  bundle: true, format: 'esm', platform: 'node', outfile: outFile, logLevel: 'error',
  external: ['three', 'three/*'],
  define: { 'import.meta.env': '{"BASE_URL":"/","DEV":true,"PROD":false,"MODE":"development"}' },
  plugins: [{
    name: 'stubs',
    setup(b) {
      b.onResolve({ filter: /(assets|materials|models)\.js$/ }, (a) => ({ path: path.basename(a.path), namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubSource(a.path), resolveDir: REPO, loader: 'js' }));
      if (swapLessons) {
        b.onResolve({ filter: /lessons\.js$/ }, (a) => (a.importer.endsWith('<stdin>') || a.resolveDir === REPO ? { path: swapLessons } : undefined));
        // the swapped file's own relative imports resolve against src/ (it is a copy of src/lessons.js)
        b.onResolve({ filter: /^\.\.?\// }, (a) => (a.importer === swapLessons ? { path: path.resolve(REPO, 'src', a.path) } : undefined));
      }
    },
  }],
});
const G = await import(pathToFileURL(outFile).href);
fs.unlinkSync(outFile);
const { THREE, lessons: Lmod, Car, LEARNER } = G;
const { LESSONS, LessonRun, carefulDriver } = Lmod;

// ---------- deterministic randomness ----------
let seed = 1;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
Math.random = rnd;

// ---------- worlds ----------
const MPH = 2.23694;
// Kent and the cities are the same world, built from the same region.json: only the file differs, so
// a city can be DRIVEN here and not merely planned by testgen-check.
const nets = {};
const regionFile = (id) => path.join(REPO, `public/assets/${id}/region.json`);
const hasRegion = (id) => !!id && fs.existsSync(regionFile(id));
function regionData(id) { return JSON.parse(fs.readFileSync(regionFile(id), 'utf8')); }
function regionNet(id) { if (!nets[id]) nets[id] = new G.RoadNet(regionData(id)); return nets[id]; }
function makeRegion(id) {
  const net = regionNet(id);
  const scene = new THREE.Scene();
  const signals = new G.SignalSystem({ net, rnd });
  // stand-in meshes: KentTraffic.collide only bumps cars whose mesh is showing
  const stubCar = (spec) => ({ root: new THREE.Group(), wheels: [], wheelR: 0.35, radius: Math.hypot(spec.dims?.L ?? 4.6, spec.dims?.W ?? 1.85) / 2 });
  const stubPed = () => { const g = new THREE.Group(); g.userData.animate = () => {}; return g; };
  // the same terrain and the same traffic settings the game builds (worlds/region.js, worlds/kent.js):
  // the hills change what a careful driver can do on them, and a thinner stream of traffic would be a
  // different test from the one the player drives
  const terrain = G.makeTerrain(regionData(id));
  const heightAt = (x, z, prevY = null) => { const t = terrain.heightAt(x, z); return t + net.deckNear(x, z, prevY, t); };
  const gradeAt = (x, z, heading, prevY = null) => {
    const dx = Math.sin(heading) * 3, dz = Math.cos(heading) * 3;
    return (heightAt(x + dx, z + dz, prevY) - heightAt(x - dx, z - dz, prevY)) / 2;
  };
  const traffic = new G.KentTraffic({ net, scene, signals, bodies: G.TRAFFIC, buildCar: stubCar, buildPedestrian: stubPed, rnd, maxCars: 80, maxPeds: 55, maxBikes: BIKES, buildCyclist: () => ({ ...stubCar({ dims: { L: 1.8, W: 0.6 } }), length: 1.8, width: 0.6 }), groundY: heightAt, gradeAt });
  const rbs = [...net.roundabouts.values()].map((rb) => ({ name: rb.id, x: rb.x, z: rb.z, lane: rb.laneRadius(1), outer: rb.r, sense: rb.sense }));
  const colliders = new G.Colliders();
  let last = 0;
  const w = {
    id, name: id.toUpperCase(), units: 'mph', scene, net, signals, trafficSystem: traffic, traffic, rbs, colliders,
    heightAt, groundY: terrain.has ? terrain.heightAt : null,
    rbSenseSign: rbs.every((r) => r.sense === rbs[0]?.sense) ? rbs[0]?.sense ?? 1 : 1,
    bounds: net.bounds, cars: [],
    tick(t) { const dt = last ? Math.min(0.1, t - last) : 0; last = t; signals.update(dt); },
    speedLimitAt: (x, z) => net.limitAt(x, z), nslAt: (x, z) => net.nslAt(x, z),
    testCentres: net.testCentres,
  };
  return w;
}
function makeWhitmore() {
  const uk = G.uk, scene = new THREE.Scene();
  const ROAD_W = uk.ROAD_W, ZEBRA = uk.ZEBRA, LIGHTS = uk.LIGHTS;
  const lights = { state: 'green', t: 0 };
  const CYCLE = [['green', 16], ['amber', 3], ['red', 9], ['redamber', 2]];
  let ci = 0;
  const zebra = { busy: false, peds: [] };
  const crosser = (x, phase) => ({ mesh: new THREE.Object3D(), x, state: 'idle', t: phase, z: -(ROAD_W / 2 + 1.2), dir: 1 });
  const zp = crosser(ZEBRA.x, 6), lp = crosser(LIGHTS.x + 1, 0);
  const step = (c, dt, canGo) => {
    c.t -= dt;
    if (c.state === 'idle' && c.t <= 0) { c.state = 'waiting'; c.t = 2.2; }
    else if (c.state === 'waiting' && c.t <= 0 && canGo()) c.state = 'crossing';
    else if (c.state === 'crossing') { c.z += c.dir * 1.35 * dt; if (Math.abs(c.z) > ROAD_W / 2 + 1.2) { c.z = Math.sign(c.z) * (ROAD_W / 2 + 1.2); c.dir *= -1; c.state = 'idle'; c.t = 14 + Math.random() * 14; } }
    c.mesh.position.set(c.x + (c.state === 'idle' ? 2.5 : 0), 0.13, c.z);
  };
  let lastT = 0;
  const w = {
    id: 'uk', units: 'mph', scene, lights, zebra, crossers: [zp, lp], rb: uk.RBS.find((r) => r.town), rbs: uk.RBS, rbSenseSign: uk.rbSense(),
    traffic: { cars: [], peds: [], update() {}, collide() { return false; } },
    colliders: { resolve: () => new THREE.Vector3() }, bounds: { minX: -470, maxX: 1030, minZ: -470, maxZ: 290 }, cars: [],
    tick(t) {
      const dt = Math.min(0.1, Math.max(0, t - (lights.lastT ?? t))); lights.lastT = t; lights.t += dt;
      const holding = lights.state === 'red' && lp.state === 'crossing';
      if (lights.t > CYCLE[ci][1] && !holding) { lights.t = 0; ci = (ci + 1) % CYCLE.length; lights.state = CYCLE[ci][0]; }
      const dt2 = Math.min(0.1, Math.max(0, t - lastT)); lastT = t;
      const P = w.player;
      const carStopped = !w.cars[0] || Math.abs(w.cars[0].vF) < 0.5;
      step(zp, dt2, () => carStopped || !(P && Math.abs(P.x - ZEBRA.x) < 14 && Math.abs(P.z - ZEBRA.z) < 6));
      step(lp, dt2, () => lights.state === 'red' && lights.t < 3);
      zebra.busy = zp.state !== 'idle';
    },
    speedLimitAt: uk.speedLimitAt, nslAt: uk.nslAt,
    learnerAt: { x: -275, z: -uk.LANE, heading: Math.PI / 2 },
  };
  return w;
}

// ---------- --colliders: the buildings, kerbs, posts and barriers the tiles add, along the route ----------
let tileBuilders = null;
const tileParts = new Map(); // tile key -> collider boxes
/**
 * What is the head of this queue actually waiting for? A jam stops each car where it happened to
 * queue, so bucketing a stall by the player's own position smears one blocked junction into a line
 * of separate sites along the approach. The honest unit is the thing the LEAD car is held at.
 *
 * `walked` is the blockId chain ahead of the player, nearest first; `looped` if it closed on itself.
 * Four outcomes, deliberately distinguishable rather than forced into one shape:
 *   junction  the lead car is held at a give-way line: traffic.js sets A.minorNode to that node
 *             while it is within 30 m of the line, and A.held only on the branch that stops.
 *   lights    lights and zebras never set minorNode, so read the line it is at, ev[evI]. For lights
 *             take the GROUP, not the node: OSM splits one junction's signals over several nodes,
 *             and bucketing by node would split one junction into three or four sites -- the same
 *             smear, one layer down.
 *   zebra     a crossing has no node at all, so it is labelled by position and says so.
 *   ring      a closed loop has no lead car by construction, so there is nothing held at a line.
 *             Report the deduped set of nodes its members are answering for: where they collapse to
 *             one, that collapse IS the finding; where they do not, "across nodes A, B" is true and
 *             a single invented node is not.
 *   deadlock  a car in the chain is stopped FOR THE LEARNER while the learner is stopped for it.
 *             traffic.js's obstacle branch sets blockedByMe but, unlike the car-vs-car branch, no
 *             blockId -- so before that flag existed this was invisible to every consumer. It is
 *             self-sustaining: the player's closeness causes the stop AND blocks the stuck despawn,
 *             which needs d > UNSEEN, so no value of STUCK can ever clear it.
 *   frozen    a car in the chain has NOTHING ahead of it (blockId 0), nothing holding it, and has
 *             been stopped past STUCK. The model has no account of why it is stopped, and
 *             #housekeep will not remove it while the player can see it (traffic.js:594 gates the
 *             stuck despawn on d > UNSEEN). A different defect from every line stall and from a
 *             ring, so it gets its own class rather than hiding inside `none`.
 *   none      the chain ends at a car that is not held but is not frozen either -- someone ahead of
 *             it, or not yet stuck. An ordinary queue with no line at its head. Not a line stall at
 *             all, and not attributed to a junction it has nothing to do with.
 */
function blockerOf(walked, looped, world) {
  const nodesOf = (c) => [c.minorNode, c.minorNode2].filter((n) => n);
  if (looped) {
    const nodes = [...new Set(walked.flatMap(nodesOf))];
    return { kind: 'ring', nodes, cars: walked.length };
  }
  const lead = walked.find((c) => c.held);
  if (!lead) {
    if (!walked.length) return { kind: 'none', why: 'nothing ahead' };
    // Deadlock beats frozen, because it is the better explanation of the same symptom: the car is
    // stopped FOR THE LEARNER (traffic.js sets blockedByMe in the obstacle branch) while the
    // learner is stopped for the car. The player's closeness is both the cause of the stop and the
    // reason the stuck despawn cannot fire, so no value of STUCK will ever clear it.
    const stuck = walked.filter((c) => c.blockedByMe && c.stopT > 25);
    if (stuck.length) return {
      kind: 'deadlock', cars: stuck.length, stopT: Math.round(Math.max(...stuck.map((c) => c.stopT))),
      at: [+stuck[0].x.toFixed(1), +stuck[0].z.toFixed(1)],
    };
    const frozen = walked.filter((c) => !c.blockId && !c.blockedByMe && c.stopT > 120);
    if (frozen.length) return {
      kind: 'frozen', cars: frozen.length, stopT: Math.round(Math.max(...frozen.map((c) => c.stopT))),
      at: [+frozen[0].x.toFixed(1), +frozen[0].z.toFixed(1)],
    };
    const c = walked[0];
    return { kind: 'none', why: `chain ends at a car that is not held (block ${c.blockId || 0}, stopped ${Math.round(c.stopT)} s)`, at: [+c.x.toFixed(1), +c.z.toFixed(1)] };
  }
  const nodes = nodesOf(lead);
  if (nodes.length) {
    // and the car it is giving way to, followed on through whoever THAT one is waiting for: a car
    // that never comes is the whole stall, and it is usually out of sight of the learner
    const byId = new Map(world.traffic.cars.map((c) => [c.id, c])), giving = [];
    for (let c = byId.get(lead.busyBy), k = 0; c && k < 6; k++) { giving.push(`#${c.id}(${c.x.toFixed(0)},${c.z.toFixed(0)}) v${c.v.toFixed(1)} h${Math.round(c.heading * 57.3)} held ${c.held}${c.busyBy ? ' for ' + c.busyBy : ''} block ${c.blockId}${c.blockedByMe ? ' byMe' : ''} stopT ${c.stopT.toFixed(0)} ev ${c.ev[c.evI]?.kind}@${((c.ev[c.evI]?.s ?? 0) - c.s).toFixed(0)}`); const nx = byId.get(c.held && c.busyBy ? c.busyBy : c.blockId); if (!nx || giving.some((g) => g.startsWith(`#${nx.id}(`))) { if (nx) giving.push(`(back to #${nx.id})`); break; } c = nx; }
    return { kind: 'junction', nodes, at: [+lead.x.toFixed(1), +lead.z.toFixed(1)], givingWayTo: lead.busyBy === 'me' ? ['the learner'] : giving };
  }
  const ev = lead.ev?.[lead.evI];
  if (!ev) return { kind: 'none', why: 'lead car is held past its last event', at: [+lead.x.toFixed(1), +lead.z.toFixed(1)] };
  if (ev.kind === 'lights') return { kind: 'lights', group: ev.group ?? null, node: ev.node ?? null, at: [+lead.x.toFixed(1), +lead.z.toFixed(1)] };
  if (ev.kind === 'zebra') {
    // who the queue is waiting for: the people at this crossing, and any car standing on its
    // stripes (the thing that stops a waiting pedestrian stepping out, traffic.js #zebraClear)
    const rec = ev.rec, peds = !rec ? [] : (world.traffic.peds || []).filter((p) => p.rec === rec).map((p) => `${p.state} ${p.t.toFixed(0)} s lat ${p.lat.toFixed(1)}`);
    const on = !rec ? [] : world.traffic.cars.filter((B) => { const dx = rec.x - B.x, dz = rec.z - B.z; return Math.abs(dx * B.fz - dz * B.fx) < 4 && Math.abs(dx * B.fx + dz * B.fz) < B.L / 2 + 1.6; }).map((B) => `#${B.id} v${B.v.toFixed(1)} held ${B.held} block ${B.blockId} stopT ${B.stopT.toFixed(0)} ev ${B.ev[B.evI]?.kind}`);
    return { kind: 'zebra', at: [+lead.x.toFixed(1), +lead.z.toFixed(1)], crossing: rec ? [+rec.x.toFixed(1), +rec.z.toFixed(1)] : null, busy: rec?.busy ?? null, peds, onStripes: on };
  }
  return { kind: ev.kind, at: [+lead.x.toFixed(1), +lead.z.toFixed(1)] };
}

function addWorldColliders(world, pts) {
  const net = world.net;
  if (!tileBuilders) {
    tileBuilders = [];
    const quiet = console.error; console.error = () => {}; // the sign builder can't draw its textures without a DOM; the posts still come
    try { tileBuilders.push(G.makeSceneryBuilder({ net, tickers: [], colliders: null, groundY: world.groundY })); } catch {}
    try { tileBuilders.push(G.makeRoadBuilder({ net, colliders: null, groundY: world.groundY, mats: G.makeRoadMaterials({ pbr: () => new THREE.MeshBasicMaterial(), decal: () => new THREE.MeshBasicMaterial(), planting: () => null }) })); } catch {}
    try { tileBuilders.push(G.makeSignBuilder({ net, colliders: null, groundY: world.groundY })); } catch {}
    console.error = quiet;
  }
  const want = new Set();
  for (let i = 0; i < pts.length; i += 20) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) want.add(`${Math.floor(pts[i].x / 500) + a},${Math.floor(pts[i].z / 500) + b}`);
  const quiet = [console.error, console.warn, console.log]; console.error = console.warn = console.log = () => {};
  for (const k of want) {
    if (!tileParts.has(k)) {
      const [tx, tz] = k.split(',').map(Number), tile = { tx, tz, x0: tx * 500, z0: tz * 500, x1: (tx + 1) * 500, z1: (tz + 1) * 500, key: k }, list = [];
      for (const b of tileBuilders) { try { const part = b.build(tile, 'near'); list.push(...(part?.colliders || part?.obbs || [])); part?.dispose?.(); } catch {} }
      tileParts.set(k, list);
    }
    for (const c of tileParts.get(k)) world.colliders.obb(c.cx, c.cz, c.w, c.d, c.yaw || 0, c.carOnly !== false, c.minY, c.maxY);
  }
  [console.error, console.warn, console.log] = quiet;
  // and the eyesight cars main.js parks at the test centres
  for (const key of Object.keys(G.CENTRES)) {
    const L = G.testCentreLayout(net, G.centreOf(net, key));
    if (L.bays.length) { const b = L.bays[L.bays.length - 1]; world.colliders.obb(b.x, b.z, 2.0, 4.8, b.heading); }
    else { const h = L.hit, off = h.way.halfW + 6; world.colliders.obb(h.px - L.n[0] * off, h.pz - L.n[1] * off, 2.0, 4.8, Math.atan2(h.dir[0], h.dir[1])); }
  }
}

// ---------- one run ----------
const BAD = { noSignals: { noSignals: true }, noMirrors: { noMirrors: true }, speed: { speed: 1.3 }, runReds: { runReds: true }, noStops: { noStops: true }, wrongLane: { wrongLane: true },
  stall: { stall: true }, wrongGear: { wrongGear: true }, coast: { coast: true }, handbrake: { handbrake: true }, rbRush: { rbRush: true }, closePass: { closePass: true } };
const TRANS = opt('trans', 'manual');
// the fault each bad driver must be given
const WANT = { noSignals: /^Signals: necessary/, noMirrors: /^Mirrors|^Move off: safety/, speed: /^Speed/, runReds: /traffic lights|^Pedestrian crossings/, noStops: /emerged without slowing/, wrongLane: /lane discipline|wrong lane/,
  stall: /stalled/, wrongGear: /^Control: gears/, coast: /coasting/, handbrake: /parking brake/, rbRush: /give way|collision/, closePass: /passing a cyclist/ };
async function runLesson(def, s0, bad = null, maxSec = 3600) {
  seed = s0;
  // --city: Kent's lessons in Driving City, as the game now runs them. Both its Kent towns are areas of
  // the city -- Herne Bay and, since Canterbury joined it, the Canterbury mock -- and each route moves
  // to the area its own centre is in, which is what world.areas is for (src/lessons.js).
  const inCity = flag('city') && def.world === 'kent';
  const regionId = inCity ? 'city' : def.world && hasRegion(def.world) ? def.world : !def.world && !def.stops ? 'kent' : null;
  const kent = !!regionId; // a real baked map (Kent or a city), not the stand-in Whitmore
  const world = kent ? makeRegion(regionId) : makeWhitmore();
  if (inCity) world.areas = regionData('city').areas;
  const trans = def.trans || (TRANS === 'none' ? null : TRANS);
  const car = new Car('learner', world.learnerAt || { x: 0, z: 0, heading: 0 }, trans ? { ...LEARNER, trans } : LEARNER);
  world.cars.push(car);
  const drive = { indicator: null, lastInd: null, turned: 0, mirrorPressed: false, trafficHit: false };
  let result = null, cancelled = null;
  const said = [], runRef = {}; // runRef: the run, for the arc length at each line said (--talk)
  const hooks = {
    say: (t) => said.push(`[s ${Math.round(runRef.run?.s ?? 0)}] ${t}`), hud: () => {}, flash: () => {}, estop: () => {}, satnav: () => {},
    quiz: () => Promise.resolve(true), result: (r) => { result = r; }, cancelled: (why) => { cancelled = why || 'cancelled'; },
    parkedCar: (p) => world.colliders.obb?.(p.x, p.z, 1.9, 4.5, p.heading), // a body like the eyesight car's
    removeParked: (b) => b && world.colliders.remove?.(b),
    ...(flag('clock') ? { clock: (c) => console.log(`   clock ${(c.t / 60).toFixed(2)} min, s ${Math.round(c.s)}: to end at ${c.end.toFixed(2)}`) } : {}),
  };
  const t0 = Date.now();
  if (def.park) {
    const tcs = world.net.testCentres || [], tc = tcs[(s0 - 1) % Math.max(1, tcs.length)], h = tc && world.net.nearest(tc.x, tc.z, 300);
    const parkOpts = { tight: def.parkTight === true ? true : def.parkTight === false ? false : null };
    const spec = h && G.parkPracticeSpec(world.net, { x: h.px, z: h.pz }, 3000, parkOpts);
    if (!spec) return { id: def.id, trans: trans || 'arcade', bad: null, done: false, passed: false, cancelled: 'no marked space near the start', counts: { minor: 0, serious: 0, dangerous: 0 }, faults: [], said: [], waits: [] };
    def = { ...def, spec };
  }
  const run = new LessonRun(world, def, hooks);
  runRef.run = run;
  if (kent && flag('colliders')) addWorldColliders(world, run.route.pts);
  if (bad?.runReds && kent) {
    const first = run.events.find((e) => e.kind === 'lights'), sig = world.signals, orig = sig.stateFor.bind(sig);
    if (first) sig.stateFor = (id, yaw) => (id === first.group && Math.abs(run.s - first.lineS) < 60 ? 'red' : orig(id, yaw));
  }
  if (flag('roads')) { // --roads: the roads the route uses, in order, with the length on each
    const out = []; let last = null;
    for (const p of run.route.pts) { const w = world.net.ways.get(p.way), n = p.rb ? `(rb ${p.rb})` : w ? [w.ref, w.name].filter(Boolean).join(' ') || `way ${w.id}` : '?'; if (n !== last?.n) { last = { n, s0: p.s, lim: p.road?.limit }; out.push(last); } last.s1 = p.s; }
    console.log('   ' + out.map((r) => `${r.n} ${Math.round(r.s1 - r.s0)}m@${r.lim}`).join(' > '));
  }
  if (flag('events')) for (const e of run.events) console.log(`   ${e.s.toFixed(0).padStart(6)} ${e.kind.padEnd(10)} ${(e.dir || '').padEnd(5)}${e.exit != null ? ` exit ${e.exit} lanes ${e.approachLane}/${e.ringLane}/${e.exitLane} ${e.rb} exitS ${e.exitS?.toFixed(0)} sigL ${e.signalLeftS?.toFixed(0)}` : ''}${e.lineS != null ? ` line ${e.lineS.toFixed(0)}` : ''}${e.group ? ' ' + e.group : ''}${e.stopS ? ' stopS ' + e.stopS.toFixed(0) : ''}${e.angled ? ' angled' : ''} ${e.text || ''}`);
  const nFault = { n: 0 };
  const st = run.route.start;
  car.pos.set(st.x, 0, st.z); car.heading = st.heading; car.park();
  car.prepare({ engineOn: !def.engineOff, parkingBrake: true }); // as main.js startLesson
  if (kent) { world.traffic.P.x = st.x; world.traffic.P.z = st.z; }
  const autoState = { debug: true };
  let prog = { s: -1, t: 0 }, stall = null;
  const cyc = { behind: 0, stuck: 0, over: 0 }; // --cyclists
  const waits = []; let waitAt = null; // --waits: every stop of 15 s or more, where and what for
  const stall0 = {};
  const watch = opt('watch') ? opt('watch').split(',').map(Number) : null;
  let lastWatch = -1;
  const dt = 1 / 60;
  const detourAt = opt('detour') ? +opt('detour') : null;
  let otherHits = 0; // frames a traffic car was driving into us (not marked)
  let enterHits = 0; // of those, frames of a car still coming through a junction where it gives way (it failed to)
  let detoured = null;
  let elapsed = 0, f = 0, maxLat = 0, trace = 7; // trace: a hash of the drive, to compare two versions of the code
  for (; f < maxSec * 60 && !result && !cancelled; f++) {
    if (run.waiting) { await null; await null; }
    elapsed += dt;
    world.tick(elapsed);
    const reversing = car.gear === 'R' || (!car.drive && car.vF < -0.2) || run?.drill === 'reverse' || !!run?.drillQ?.some((d) => d.k === 'reverse');
    const obstacle = { x: car.pos.x, z: car.pos.z, y: car.pos.y, r: car.model.radius * 0.6, heading: car.heading, L: car.model.length, W: car.model.width, indicator: drive.indicator, reversing };
    world.traffic.update(dt, obstacle, { x: car.pos.x, z: car.pos.z });
    world.player = obstacle;
    // --detour s: at s, put the car on a road off the route (as if it took a wrong turn) to test rerouting
    if (detourAt != null && !detoured && run.s > detourAt && run.moved && kent) {
      const used = new Set(run.route.route.ways.map((w) => w.way.id)), net = world.net;
      let pick = null;
      for (const { way } of net.grid.near(car.pos.x, car.pos.z, 120)) if (!used.has(way.id) && !way.rb && way.len > 80 && way.cls !== 'service' && !way.oneway) { pick = way; break; }
      if (pick) {
        const p = net.pointAt(pick, pick.len / 2), d = net.dirAt(pick, pick.len / 2);
        car.pos.set(p[0] + d[1] * 1.6, 0, p[1] - d[0] * 1.6); car.heading = Math.atan2(d[0], d[1]); car.park();
        detoured = { way: pick.name || pick.id, at: Math.round(run.s), len: Math.round(run.route.length) };
      }
    }
    const o = carefulDriver(run, car, autoState, bad);
    drive.indicator = o.indicator;
    if (o.mirror) drive.mirrorPressed = true;
    const prevHeading = car.heading;
    const res = car.update(dt, o.input, world);
    // main.js updateIndicators: self-cancel once a real turn is done
    if (drive.indicator !== drive.lastInd) { drive.lastInd = drive.indicator; drive.turned = 0; }
    if (drive.indicator) { const dh = car.heading - prevHeading; drive.turned += Math.atan2(Math.sin(dh), Math.cos(dh)); if (Math.abs(drive.turned) > 1.05 && Math.abs(car.steer) < 0.04) drive.indicator = null; }
    run.update(dt, car, { indicator: drive.indicator, mirrorPressed: drive.mirrorPressed, hit: res.hit || drive.trafficHit });
    drive.mirrorPressed = false; drive.trafficHit = false;
    if (car.drive && flag('stalls')) { // --stalls: say what the feet were doing when the engine died or a gear crunched
      const k = `${car.drive.stalls}/${car.drive.grinds}`;
      if (k !== (stall0.k ?? '0/0')) console.log(`   STALL/GRIND ${k} t ${elapsed.toFixed(1)} s ${run.s.toFixed(0)} gear ${car.gear} mph ${(car.vF * MPH).toFixed(1)} rpm ${car.rpm.toFixed(0)} pedal ${car.clutch.toFixed(2)} want ${((o.want ?? 0) * MPH).toFixed(1)} rev ${!!o.reverse} pb ${car.parkingBrake} moved ${run.moved} in ${JSON.stringify(o.input)}`);
      stall0.k = k;
    }
    if (opt('dump') && !run.__dumped) { run.__dumped = true; const [a, b] = opt('dump').split(',').map(Number); for (const p of run.route.pts) if (p.s >= a && p.s <= b) console.log(`   PT s ${p.s.toFixed(1)} (${p.x.toFixed(2)}, ${p.z.toFixed(2)}) way ${p.way} lane ${p.lane}/${p.road?.lanes ?? "?"} parked ${p.parked ? 1 : 0}${p.off != null ? ' off ' + p.off.toFixed(2) : ''}${p.man ? ' man' : ''}${p.rb ? ' rb' : ''}`); }
    if (flag('cyclists')) for (const c of world.traffic.cars) {
      if (!c.bike) continue;
      cyc.stuck = Math.max(cyc.stuck, c.stopT);
      const fx = Math.sin(car.heading), fz = Math.cos(car.heading), dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz;
      if (al > 0 && al < 25 && Math.abs(dx * fz - dz * fx) < 3 && c.fx * fx + c.fz * fz > 0.7) cyc.behind += dt;
      for (const o of world.traffic.cars) if (o !== c && Math.abs(o.x - c.x) < 4 && Math.abs(o.z - c.z) < 4 && Math.abs((o.deck || 0) - (c.deck || 0)) < 2) { const x = c.x - o.x, z = c.z - o.z; if (Math.abs(x * o.fx + z * o.fz) < o.L / 2 && Math.abs(x * o.fz - z * o.fx) < o.W / 2 + 0.1) { cyc.over++; if (cyc.last !== o.id + c.id * 1e5 && flag('trace')) console.log(`   OVERBIKE t ${elapsed.toFixed(1)} car #${o.id} v ${o.v.toFixed(1)} ghost ${o.ghost.toFixed(1)} h${Math.round(o.heading * 57.3)} nudge ${o.nudge.toFixed(1)} passing ${o.bkId} stop ${o.stopT.toFixed(0)}, bike #${c.id} v ${c.v.toFixed(1)} h${Math.round(c.heading * 57.3)} nudge ${c.nudge.toFixed(1)} age ${(c.s).toFixed(0)} at (${c.x.toFixed(0)}, ${c.z.toFixed(0)}) al ${(x * o.fx + z * o.fz).toFixed(1)} lat ${(x * o.fz - z * o.fx).toFixed(1)}`); cyc.last = o.id + c.id * 1e5; } }
    }
    const before = flag('trace') ? world.traffic.cars.map((c) => ({ c, x: c.x, z: c.z, v: c.v, held: c.held, ghost: c.ghost, block: c.blockId, ev: `${c.ev[c.evI]?.kind}@${((c.ev[c.evI]?.s ?? 0) - c.s).toFixed(0)}` })) : null;
    if (world.traffic.collide(car)) {
      car.sync(0); drive.trafficHit = world.traffic.lastHit?.blame !== 'other';
      if (!drive.trafficHit) otherHits++;
      if (world.traffic.lastHit?.entering) enterHits++;
      if (!drive.trafficHit && flag('trace')) { const c = world.traffic.cars.find((q) => q.id === world.traffic.lastHit?.id), fx = Math.sin(car.heading), fz = Math.cos(car.heading); if (c) console.log(`   HITBY t ${elapsed.toFixed(1)} s ${run.s.toFixed(0)} me (${car.pos.x.toFixed(1)},${car.pos.z.toFixed(1)}) h${Math.round(car.heading * 57.3)} mph ${(car.vF * MPH).toFixed(1)} | #${c.id} ahead ${((c.x - car.pos.x) * fx + (c.z - car.pos.z) * fz).toFixed(1)} side ${((c.x - car.pos.x) * fz - (c.z - car.pos.z) * fx).toFixed(1)} h${Math.round(c.heading * 57.3)} v${c.v.toFixed(1)} held ${c.held} ghost ${(c.ghost || 0).toFixed(1)} block ${c.blockId} ev ${c.ev[c.evI]?.kind}@${((c.ev[c.evI]?.s ?? 0) - c.s).toFixed(0)} rb ${c.lane?.rb} bot ${JSON.stringify(autoState.dbg && Object.fromEntries(Object.entries(autoState.dbg).map(([k, v]) => [k, typeof v === 'number' ? +(v * MPH).toFixed(1) : v])))}`); }
      if (before) for (const b of before) if (b.c.stun === 2.5) { const fx = Math.sin(car.heading), fz = Math.cos(car.heading), dx = b.x - car.pos.x, dz = b.z - car.pos.z; console.log(`   HIT t ${elapsed.toFixed(1)} s ${run.s.toFixed(0)} me (${car.pos.x.toFixed(1)},${car.pos.z.toFixed(1)}) h${Math.round(car.heading * 57.3)} mph ${(car.vF * MPH).toFixed(1)} | #${b.c.id} ahead ${(dx * fx + dz * fz).toFixed(1)} side ${(dx * fz - dz * fx).toFixed(1)} h${Math.round(b.c.heading * 57.3)} v${b.v.toFixed(1)} held ${b.held} ghost ${(b.ghost || 0).toFixed(1)} block ${b.block} ev ${b.ev} rb ${b.c.lane.rb} blame ${world.traffic.lastHit?.blame}${world.traffic.lastHit?.entering ? ' ENTERING' : ''} nudge ${(b.c.nudge||0).toFixed(2)} at (${b.c.x.toFixed(1)},${b.c.z.toFixed(1)}) bot ${JSON.stringify(autoState.dbg && Object.fromEntries(Object.entries(autoState.dbg).map(([k, v]) => [k, typeof v === 'number' ? +(v * MPH).toFixed(1) : v])))}`); }
    }
    if (run.moved) maxLat = Math.max(maxLat, run.dist);
    if (flag('waits') && run.moved) {
      if (Math.abs(car.vF) < 0.5) {
        if (!waitAt) {
          const e = run.events.find((q) => (q.lineS ?? q.entryS ?? q.s) > run.s - 5 && (q.lineS ?? q.entryS ?? q.s) < run.s + 80 && q.kind !== 'bend');
          const ahead = world.traffic.cars.filter((c) => { const fx = Math.sin(car.heading), fz = Math.cos(car.heading), al = (c.x - car.pos.x) * fx + (c.z - car.pos.z) * fz; return al > 0 && al < 60 && Math.abs((c.x - car.pos.x) * fz - (c.z - car.pos.z) * fx) < 4; }).length;
          waitAt = { t: elapsed, s: Math.round(run.s), at: [Math.round(car.pos.x), Math.round(car.pos.z)], ev: e ? `${e.kind}${e.group ? ' ' + e.group : e.node ? ' n' + e.node : ''}@${Math.round((e.lineS ?? e.entryS ?? e.s) - run.s)}` : 'none', ahead, way: run.world?.net?.ways.get(run.route.pts[run.idx].way)?.name || run.route.pts[run.idx].way };
        }
      } else if (waitAt) { const dur = elapsed - waitAt.t; if (dur >= 15) waits.push({ ...waitAt, dur: Math.round(dur) }); waitAt = null; }
    }
    if (f % 30 === 0) trace = (trace * 31 + Math.round(car.pos.x * 100) * 7 + Math.round(car.pos.z * 100) + (drive.indicator ? 3 : 0) + run.faults.length * 11) >>> 0;
    // stuck for two minutes: say why and stop the run
    if (Math.abs(run.s - prog.s) > 3) prog = { s: run.s, t: elapsed };
    else if (elapsed - prog.t > 120) {
      const d = autoState.dbg || {}, fx = Math.sin(car.heading), fz = Math.cos(car.heading);
      const near = world.traffic.cars.map((c) => ({ c, d: Math.hypot(c.x - car.pos.x, c.z - car.pos.z) })).filter((q) => q.d < 30).sort((a, b) => a.d - b.d).slice(0, 12)
        .map(({ c, d: dd }) => `#${c.id} ${dd.toFixed(1)}m ahead ${((c.x - car.pos.x) * fx + (c.z - car.pos.z) * fz).toFixed(1)} v${c.v.toFixed(1)} h${Math.round(c.heading * 57.3)} held ${c.held}${c.busyBy ? ' for ' + c.busyBy : ''} block ${c.blockId}${c.bumpId ? ' bump ' + c.bumpId : ''}${c.blockedByMe ? ' byMe' : ''} stopT ${c.stopT.toFixed(0)} ev ${c.ev[c.evI]?.kind}@${((c.ev[c.evI]?.s ?? 0) - c.s).toFixed(0)}${c.ev[c.evI]?.node ? ' n' + c.ev[c.evI].node : ''}${c.ev[c.evI]?.go ? ' go' : ''}`);
      const evs = run.events.filter((e) => (e.lineS ?? e.entryS ?? e.s) > run.s - 30 && (e.lineS ?? e.entryS ?? e.s) < run.s + 60).map((e) => `${e.kind}@${((e.lineS ?? e.entryS ?? e.s) - run.s).toFixed(0)}${e.group ? ' ' + e.group + ':' + world.signals?.stateFor(e.group, car.heading) : ''}${e.phase ? ' ' + e.phase : ''}${e.botGo ? ' go' : ''}`);
      // follow the queue ahead to whatever it is waiting for
      const byId = new Map(world.traffic.cars.map((c) => [c.id, c])), chain = [];
      let head = world.traffic.cars.filter((c) => (c.x - car.pos.x) * fx + (c.z - car.pos.z) * fz > 0).sort((a, b) => Math.hypot(a.x - car.pos.x, a.z - car.pos.z) - Math.hypot(b.x - car.pos.x, b.z - car.pos.z))[0];
      const walked = []; let looped = false;
      for (let k = 0; head && k < 60; k++) { chain.push(`#${head.id}(${head.x.toFixed(0)},${head.z.toFixed(0)}) v${head.v.toFixed(1)} held ${head.held}${head.busyBy ? " for " + head.busyBy : ""} ghost ${(head.ghost || 0).toFixed(1)} ev ${head.ev[head.evI]?.kind}@${((head.ev[head.evI]?.s ?? 0) - head.s).toFixed(0)} end ${(head.ps[head.n - 1] - head.s).toFixed(0)}`); walked.push(head); head = head.blockId > 0 ? byId.get(head.blockId) : null; if (head && chain.some((c) => c.startsWith(`#${head.id}(`))) { chain.push('(loop)'); looped = true; break; } }
      stall = { chain, at: [+car.pos.x.toFixed(1), +car.pos.z.toFixed(1)], s: Math.round(run.s), moved: run.moved, want: { plan: +((d.plan ?? 0) * MPH).toFixed(1), events: +((d.events ?? 0) * MPH).toFixed(1), traffic: +((d.traffic ?? 0) * MPH).toFixed(1) }, events: evs, cars: near, blocker: blockerOf(walked, looped, world) };
      break;
    }
    if (watch && run.s >= watch[0] && run.s <= watch[1] && Math.floor(elapsed * 2) !== lastWatch) {
      lastWatch = Math.floor(elapsed * 2);
      const d = autoState.dbg || {};
      const fx = Math.sin(car.heading), fz = Math.cos(car.heading), here = run.route.pts[run.idx];
      const near = world.traffic.cars.map((c) => ({ id: c.id, d: Math.hypot(c.x - car.pos.x, c.z - car.pos.z), al: (c.x - car.pos.x) * fx + (c.z - car.pos.z) * fz, sd: (c.x - car.pos.x) * fz - (c.z - car.pos.z) * fx, v: c.v, h: Math.round(c.heading * 57.3), held: c.held, block: c.blockId, by: c.busyBy, me: c.blockedByMe })).filter((c) => c.d < 40).map((c) => `#${c.id} ${c.d.toFixed(0)}m (${c.al.toFixed(1)},${c.sd.toFixed(1)}) v${c.v.toFixed(1)} h${c.h}${c.held ? ' held' : ''}${c.by ? ' for ' + c.by : ''}${c.block ? ' b' + c.block : ''}${c.me ? ' byMe' : ''}`);
      // and anyone on foot within 30 m: where they are from the car (ahead, left), what they are doing and which way's pavement they are on
      const peds = (world.traffic.peds || []).map((p) => ({ p, d: Math.hypot(p.x - car.pos.x, p.z - car.pos.z) })).filter((q) => q.d < 30).sort((a, b) => a.d - b.d).slice(0, 4).map(({ p, d: dd }) => `${dd.toFixed(0)}m (${((p.x - car.pos.x) * fx + (p.z - car.pos.z) * fz).toFixed(1)},${((p.x - car.pos.x) * fz - (p.z - car.pos.z) * fx).toFixed(1)}) ${p.state}${p.inRoad ? ' in road' : ''} v${(p.speed || 0).toFixed(1)} h${Math.round((p.heading || 0) * 57.3)} way ${p.way?.id}`);
      console.log(`   t ${elapsed.toFixed(1)} s ${run.s.toFixed(1)} mph ${(car.vF * MPH).toFixed(1)} lat ${run.lat.toFixed(2)} lane ${run.carLane(here)}/${here.lane} h${Math.round(car.heading * 57.3)} plan ${((d.plan ?? 0) * MPH).toFixed(1)} ev ${((d.events ?? 0) * MPH).toFixed(1)} tr ${((d.traffic ?? 0) * MPH).toFixed(1)} ind ${drive.indicator} moved ${run.moved}${car.drive ? ` gear ${car.gear} rpm ${car.rpm.toFixed(0)} clutch ${car.clutch.toFixed(2)} thr ${car.drive.throttle.toFixed(2)}` : ''} | ${near.join(', ')}${peds.length ? ' | people: ' + peds.join(', ') : ''}`);
    }
    if (flag('trace') && run.faults.length > nFault.n) {
      for (const x of run.faults.slice(nFault.n)) if (x.extra?.ped) { const ps = (world.traffic.peds || []).map((q) => ({ d: Math.hypot(q.x - car.pos.x, q.z - car.pos.z), st: q.state, inRoad: q.inRoad, way: q.way?.id, lat: q.lat?.toFixed?.(2), x: q.x.toFixed(1), z: q.z.toFixed(1) })).sort((a, b) => a.d - b.d).slice(0, 2); console.log('   ped', JSON.stringify(ps), 'car heading', (car.heading * 57.3).toFixed(0), 'way', run.route.pts[run.idx].way); }
      for (const x of run.faults.slice(nFault.n)) console.log(`   FAULT t ${elapsed.toFixed(1)} s ${run.s.toFixed(0)} ${x.sev}:${x.cat} at (${car.pos.x.toFixed(1)}, ${car.pos.z.toFixed(1)}) mph ${(Math.abs(car.vF) * MPH).toFixed(1)} lat ${run.lat.toFixed(2)} lane ${run.route.pts[run.idx].lane} sigs ${JSON.stringify(run.sig.filter((q) => q.s > run.s - 120).map((q) => q.dir[0] + Math.round(q.s)).filter((q, i, a) => i === 0 || q[0] !== a[i - 1][0] || i === a.length - 1))} mirrors ${JSON.stringify(run.mirror.filter((m) => m.s > run.s - 150).map((m) => Math.round(m.s)))}`);
      nFault.n = run.faults.length;
    }
  }
  return {
    id: def.id, seed: s0, trans: car.trans + (car.drive ? '' : ' (arcade)'), stalls: car.drive?.stalls ?? 0, grinds: car.drive?.grinds ?? 0, bad: bad ? Object.keys(bad)[0] : null, done: !!result, cancelled, passed: result?.passed ?? false,
    // 'danger' when a dangerous fault stopped the test (lessons.js:302), 'player' when it asked to
    // stop early. Either way the clock stopped with route left to drive, so simMin is not this
    // route's duration -- which is the whole reason the window check below has to know.
    terminated: result?.terminated || null,
    counts: result?.counts || run.counts(), faults: run.faults.map((x) => `${x.sev[0]}:${x.cat}@${Math.round(x.s)}${x.at ? ` (${x.at.x},${x.at.z})` : ''}`),
    trace, frames: f, otherHits, enterHits, colliders: world.colliders.boxes?.length ?? 0, detoured, rerouted: said.filter((t) => /recalculated|take you back/.test(t)).length, satnav: said.filter((t) => t.startsWith('Sat nav')).length, simMin: +(elapsed / 60).toFixed(1), wallS: +((Date.now() - t0) / 1000).toFixed(1), length: Math.round(run.route.length), s: Math.round(run.s),
    said, tasks: result?.tasks, waits, cut: run.cut || null, // cut: the examiner brought a late test back by a shorter way, or took an early one a longer way round (lessons.js watchClock)
    peds: world.traffic.stats, cyclists: { passed: run.cyclistsPassed || [], ...cyc }, estop: run.estop?.state || 'none', maxDist: +maxLat.toFixed(1), stuckAt: result ? null : { x: +car.pos.x.toFixed(1), z: +car.pos.z.toFixed(1), text: run.text }, stall,
  };
}

// ---------- which ---------
const all = LESSONS;
let list = [];
for (const id of ids.length ? ids : ['all']) {
  if (id === 'all') list.push(...all);
  else if (id === 'kent') list.push(...all.filter((l) => l.world === 'kent'));
  else if (id === 'whitmore') list.push(...all.filter((l) => l.world !== 'kent'));
  else { const l = all.find((x) => x.id === id); if (!l) { console.error(`no lesson ${id}`); process.exit(2); } list.push(l); }
}
// a lesson for the other gearbox (clutch control in an automatic) is skipped
if (TRANS !== 'none') list = list.filter((l) => !l.trans || l.trans === TRANS);
// Parking practice has no fixed route: the game takes the marked space nearest the car and writes
// the spec at the time (main.js, lesson-routes.js parkPracticeSpec). Here each seed starts on the road
// nearest one of the city's test centres, in turn, and drives to the space nearest that. It needs
// the city (--city): the parked cars are on its streets.
if (list.some((l) => l.park) && !flag('city')) {
  if (ids.includes('park')) console.log('skip park: parking practice needs --city (the parked cars, and the marked spaces between them, are on its streets)');
  list = list.filter((l) => !l.park);
}
const range = (t) => t.split(',').flatMap((x) => { const [a, b] = x.split('-').map(Number); return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a]; });
const seeds = range(opt('seeds', '1'));
// generated tests: one def per route seed
const genRuns = [];
if (opt('gen')) {
  // --region <id> drives a city instead of Kent: the pool is read off its map by autoPool, exactly as
  // the game does on the way to a city test, so these runs exercise the city's own roads and traffic.
  const REG = opt('region') || null;
  if (REG && !hasRegion(REG)) { console.error(`no baked map at ${regionFile(REG)}`); process.exit(2); }
  const genNet = regionNet(REG || 'kent');
  // --centre <area|name|index>: which test centre (Driving City has one per area); a city area's pool
  // reads its own box and timeK, not the whole city's
  const pickCentre = () => {
    const c = opt('centre'), tcs = genNet.testCentres;
    if (c == null) return tcs[0];
    const t = /^\d+$/.test(c) ? tcs[+c] : tcs.find((x) => x.area === c || x.name.toLowerCase().includes(c.toLowerCase()));
    if (!t) { console.error(`no test centre ${c}: ${tcs.map((x) => x.area || x.name).join(', ')}`); process.exit(2); }
    return t;
  };
  const autoFor = (tc) => {
    const a = (genNet.data.areas || []).find((x) => x.id === tc.area);
    // the city's two Kent towns keep their hand-made pools, as the game does (main.js startTest), so a
    // run here drives the routes a player is actually given
    if (a && G.KENT_AREAS[a.id]) return G.testRoutes.shiftedPool(G.KENT_AREAS[a.id], [a.x, a.z], { key: a.id, world: REG, tc });
    return G.autoPool(genNet, tc, a ? { key: a.id, world: REG, bounds: a.box, timeK: G.REGIONS[a.id]?.timeK } : { key: REG, world: REG });
  };
  // --centre whole[:<from>:<to>]: the whole-city mock, two towns' pools in one (auto-pool.js wholeCityPool)
  const wholePool = () => {
    const areas = genNet.data.areas || [];
    const asked = String(opt('centre')).split(':').slice(1);
    const pairs = CITY.links.filter((l) => areas.some((a) => a.id === l.a) && areas.some((a) => a.id === l.b));
    const linked = asked.length === 2 && pairs.some((l) => (l.a === asked[0] && l.b === asked[1]) || (l.a === asked[1] && l.b === asked[0]));
    if (asked.length && !linked) {
      console.error(`no direct link road between ${asked.join(':')}; linked pairs: ${pairs.map((l) => `${l.a}:${l.b}`).join(', ')}`);
      process.exit(2);
    }
    const [ia, ib] = linked ? asked : [pairs[0].a, pairs[0].b];
    const A = areas.find((a) => a.id === ia), B = areas.find((a) => a.id === ib);
    if (!A || !B) { console.error(`no such pair of towns: ${ia}, ${ib}`); process.exit(2); }
    return G.wholeCityPool(genNet, genNet.testCentres.find((t) => t.area === ia), genNet.testCentres.find((t) => t.area === ib),
      { idA: ia, idB: ib, boundsA: A.box, boundsB: B.box, timeK: G.REGIONS[ia]?.timeK, nameA: A.name, nameB: B.name });
  };
  const pools = REG ? [String(opt('centre') || '').startsWith('whole') ? wholePool() : autoFor(pickCentre())]
    : opt('gen') === 'both' ? ['herne', 'canterbury'] : [opt('gen')];
  for (const centre of pools) for (const gs of range(opt('gseeds', '1-5'))) {
    try { const win = opt('genwin') ? opt('genwin').split(',').map(Number) : null;
    const gen = G.testRoutes.generateTest(genNet, centre, gs, flag('genwhy') || win || opt('signs') ? { ...(win ? { minMin: win[0], maxMin: win[1] } : {}), ...(opt('signs') ? { signsRate: +opt('signs') } : {}), log: !flag('genwhy') ? null : (k, used, why, mins, rt) => console.log(`   try ${k}: ${used.join(',')} ${mins.toFixed(1)} min ${(rt.length / 1000).toFixed(1)} km: ${why.join(', ') || 'OK'} | ${rt.events.filter((e) => ['turn', 'emerge', 'cross'].includes(e.kind)).map((e) => e.kind[0] + (e.dir || '')[0]).join('')}`) } : {}); gen.signs = G.testRoutes.signsOnRoute(genNet, gen.route); gen.pool = typeof centre === 'object' ? centre : null; genRuns.push({ def: Lmod.testDef(gen), seed: gs, gen }); }
    catch (err) { console.log(`FAIL generate ${centre.key || centre} seed ${gs}: ${err.message}`); genRuns.push({ fail: true }); }
  }
  list = [];
}
const bad = opt('bad') ? BAD[opt('bad')] : null;
if (opt('bad') && !bad) { console.error(`bad variants: ${Object.keys(BAD).join(', ')}`); process.exit(2); }
const maxSec = +opt('max', 3600);
const out = [];
let failed = 0;
const jobs = genRuns.length ? genRuns.filter((g) => !g.fail).map((g) => [g.def, g.seed, g]) : list.flatMap((def) => seeds.map((s) => [def, s, null]));
failed += genRuns.filter((g) => g.fail).length;
for (const [def, s, gen] of jobs) {
  const r = await runLesson(def, s, bad, maxSec);
  if (gen) { const m = gen.gen.meta; r.id = `${m.centre}#${m.seed}`; console.log(`   route ${m.centreName} seed ${m.seed}: ${(m.length / 1000).toFixed(2)} km, est ${m.minutes} min, ${m.manoeuvre}, ${m.stops} pull-up(s), independent ${m.indep.mode}${m.indep.target ? ` (signs for ${m.indep.target})` : ''}, ${m.attempts} tr${m.attempts === 1 ? 'y' : 'ies'}; ${m.stretches.join(' / ')}`); if (!flag('quiet')) console.log(`   signs: ${gen.gen.signs.map((x) => `${x.sign}${x.n > 1 ? ' x' + x.n : ''}`).join(', ')}`); }
  out.push(r);
  const serious = r.counts.serious + r.counts.dangerous;
  const badKey = opt('bad'), hits = bad ? r.faults.filter((x) => WANT[badKey].test(x.replace(/^[a-z]:/, ''))).length : 0;
  let ok = bad ? hits > 0 : r.done && serious === 0;
  // The window judges how long the ROUTE takes, so it only applies to a run that drove all of it.
  // Applied to a run whose clock was cut short it just counts the same defect twice: a run that
  // died at 153 m, or that a dangerous fault ended at 1.4 min, is of course under 13 minutes, and
  // that says nothing about the route. Over the seven baked cities 14 of 25 window failures -- 56%,
  // and 5 of 5 on Leeds, 2 of 2 on Liverpool -- were this double count, which made the column look
  // like the biggest problem on every map while telling us nothing new about any of them.
  const cutShort = !r.done || r.cancelled || r.terminated;
  // A town's test is judged on 13-17 whatever its pool aims for (autoPool plans to 13.8-16.2, and
  // widening the gate to match would let a 17.1-minute Leeds test through). Only the whole-city mock,
  // which plans to half an hour, is judged on its own window, widened the same 1 min either side.
  const win = gen?.gen?.pool?.wholeCity ? gen.gen.pool.window : [14, 16];
  if (gen && !bad && !cutShort && (r.simMin < win[0] - 1 || r.simMin > win[1] + 1)) { ok = false; r.timeFail = true; }
  if (bad) r.matching = hits;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.id.padEnd(16)} ${r.trans.padEnd(6)} seed ${s}${r.bad ? ` bad ${r.bad}` : ''}: ${r.done ? (r.passed ? 'passed' : 'not passed') : r.cancelled ? `cancelled (${r.cancelled})` : `did not finish (s ${r.s} of ${r.length} m at ${JSON.stringify(r.stuckAt)})`}, ${r.counts.minor} minor ${r.counts.serious} serious ${r.counts.dangerous} dangerous, route ${(r.length / 1000).toFixed(2)} km, ${r.simMin} sim min${r.terminated === 'danger' || r.terminated === 'serious' ? ` (STOPPED on the ${r.terminated === 'danger' ? 'dangerous' : 'serious'} fault, so not the route's own duration)` : r.terminated ? ` (stopped early: ${r.terminated})` : ''}, ${r.wallS} s wall, estop ${r.estop}${r.cut ? (r.cut.longer ? `, taken a longer way at ${(r.cut.t / 60).toFixed(1)} min (${r.cut.added} min added, to end at ${r.cut.end})` : `, brought back early at ${(r.cut.t / 60).toFixed(1)} min (${r.cut.saved} min saved, to end at ${r.cut.end})`) : ''}${r.stalls || r.grinds ? `, STALLS ${r.stalls} grinds ${r.grinds}` : ''}${r.otherHits ? `, hit by traffic (${r.otherHits} frames)` : ''}${r.enterHits ? `, by a car not giving way (${r.enterHits} frames)` : ''}${flag('colliders') ? `, ${r.colliders} colliders` : ''}${bad ? `, ${r.matching} matching ${opt('bad')} fault(s)` : ''}${flag('hash') ? `, trace ${r.trace} frames ${r.frames}` : ''}${r.timeFail ? ` (OUTSIDE ${win[0] - 1}-${win[1] + 1} min)` : ''}`);
  if (!flag('quiet') && r.faults.length) console.log('      ' + r.faults.join('\n      '));
  if (flag('peds') && r.peds) { const p = r.peds; console.log(`      crossed: zebra ${p.zebraCrossings} (gave up ${p.zebraGaveUp}), signals ${p.signalCrossings} (gave up ${p.signalGaveUp}); squeezed ${p.squeezed || 0} (past the learner ${p.squeezedMe || 0}), watchdog ${p.watchdog}${p.meJoining || p.ringAbort || p.ringCurve ? `; waited for the learner joining ${p.meJoining || 0}, stopped short ${p.ringAbort || 0}, saw it coming round ${p.ringCurve || 0}` : ''}`); }
  if (flag('cyclists') && r.peds) { const c = r.cyclists, p = r.peds; console.log(`      CYCLISTS learner passed ${c.passed.length}${c.passed.length ? ' (' + c.passed.map((q) => `${q.gap} m at ${q.mph} mph, s ${q.s}`).join('; ') + ')' : ''}, behind one ${Math.round(c.behind)} s; traffic passed ${p.bikePasses || 0}, closest ${(p.bikePassMin ?? 0).toFixed(2)} m; longest stuck ${Math.round(c.stuck)} s; car over bike ${c.over} frames`); }
  if (r.stall) console.log('      STALL ' + JSON.stringify(r.stall, null, 0));
  if (flag('waits') && r.waits.length) console.log(`      WAITS ${r.waits.reduce((a, w) => a + w.dur, 0)} s: ` + r.waits.map((w) => `${w.dur}s ${w.way} (${w.at}) ${w.ev} ${w.ahead} ahead`).join(' | '));
  if (flag('talk')) console.log('      SAID ' + r.said.map((t, i) => `${i}: ${t}`).join('\n      SAID ') + (r.tasks ? `\n      TASKS ${JSON.stringify(r.tasks)}` : ''));
  if (r.detoured || flag('said')) console.log(`      detour ${JSON.stringify(r.detoured)}, reroutes ${r.rerouted}, sat nav callouts ${r.satnav}`);
}
if (opt('json')) fs.writeFileSync(opt('json'), JSON.stringify(out, null, 1));
console.log(failed ? `\n${failed} run(s) FAILED` : '\nall runs ok');
process.exit(failed ? 1 : 0);
