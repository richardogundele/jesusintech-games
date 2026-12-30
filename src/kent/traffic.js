import * as THREE from 'three';
import { PAVE_W, KERB_W, Y_PAVE, frameAt } from './markings.js';
import { netView, _internals } from './roads.js';

const { nodeInfo } = _internals;

// Live traffic for the Kent world: cars that drive real routes over the RoadNet and people on the
// pavements. A car spawns on a lane 150-700 m from the player (never in sight), takes net.route to
// a junction 1-3 km away and drives net.lanePath's lane-centre polyline: its position rides the
// polyline (eased up to half a metre towards the kerb to pass oncoming traffic in a squeeze) and it
// faces a pursuit point 1.5 m + 0.1 s ahead, so it can't leave its lane. Speed is the road's limit
// less 0-5 mph (capped by the class of road, as net.js routes), slowed for bends and rings and for
// whatever is ahead:
//   - the car in front, the player, anyone on the carriageway: anything whose body reaches into the
//     strip mine sweeps along my path (follow the leader),
//   - a car whose path crosses or pinches mine and gets there first (crossing traffic at junctions),
//   - lights (SignalSystem.isStop at the stop line), roundabout entries (a gap on the ring to the
//     right, the same arc test as LessonRun.rbConflict), give-way lines when something on the main
//     road is within 30 m (or 5.5 s) of the junction, and zebras with someone on or waiting at them.
//     The player's car counts at ring entries and give-way lines too (its speed and heading come
//     from the obstacle main.js passes each frame: { x, z, r, heading, L, W }), and is a box, not a
//     circle, when a car checks its path.
// Two cars that still end up nose to nose sort it out like drivers do: whoever can get past goes,
// else one backs off a couple of metres; a car nose to nose with the player's stopped car backs off
// too. No car moves deeper into another, except one caught in a gridlock (a ring of cars each waiting
// for the next) for 25 s: it squeezes past at walking pace for 5 s, which can show as two bodies
// overlapping for a moment. Cars past 900 m, at the end of their route or stuck (not waiting at a
// line) for 120 s are recycled once out of sight; one parked at the end of its route for 20 s goes
// even in sight. Pedestrians stroll the pavements of the streets round the player and sometimes cross
// at zebras and signal-controlled crossings (pressing the button, waiting for red).
//
// Same face as src/traffic.js's Traffic, so main.js treats them alike: update(dt, obstacle, camPos),
// collide(car) (boxes; lastHit.blame says whether the player drove into the car or it into them),
// `cars` and `peds`. A car: { pos, x, z, v, heading, r, radius, lane: { rb }, u, mesh,
// model, stunned }; lane.rb is the roundabout id once the car is past the give-way line onto the
// ring and u is then its ring angle as a fraction of a turn in circulation order (u = s, metres
// along its path, elsewhere). Meshes come from the bodies / buildCar / buildPedestrian the world
// passes in (models.js needs Vite, so node tests pass stand-ins). The per-frame code creates no objects; spawning
// (a route and its lane path) is the only heavy work and is rate limited.
//
// Cyclists are entries in `cars` too, with `bike: true`, so that every give-way rule here and in
// lessons.js sees them as it sees a car. What is different about one: it rides near the kerb (its path
// is moved over in #setPath, and back to the lane's centre for junctions and parked cars), at 10-13
// mph, on 20 and 30 mph streets only (bikeAvoid), and never eases left for anyone. Cars wait behind it
// and pass with a metre and a half to spare when the other side is clear for long enough (#passBike).
//
// Conventions: x east, z south, a heading h travels along (sin h, cos h), left-hand traffic.

const MPH = 0.44704;
const TAU = Math.PI * 2;
// realistic cruising speeds by class (mph), as net.js routes with: a 60 mph lane is not a 60 mph road
const CRUISE = { trunk: 70, trunk_link: 50, primary: 50, primary_link: 40, secondary: 45, secondary_link: 40, tertiary: 35, unclassified: 28, residential: 22, living_street: 10, service: 10 };
const A_LAT = 2.6;        // m/s2 sideways in bends and on rings
const PLAN_BRAKE = 2.0;   // m/s2 to slow for bends and lower limits ahead
const STOP_BRAKE = 3.5;   // m/s2 to stop at a line
const FOLLOW_BRAKE = 5;   // m/s2 at most behind a car
const ACCEL = 2.4, MAX_BRAKE = 9;
const GAP = 1.6;          // bumper to bumper in a queue (m)
const MANOEUVRE_GAP = 10; // extra room left behind a learner reversing or in a reverse drill (m)
const EXIT_CLEAR = false;  // traffic waits at a junction line unless there is room to come out the other side (see #exitBlocked)
const GIVE_WAY_AT_PARKED = true; // traffic waits short of a run of parked cars for oncoming traffic (see #plan)
const QUEUE_V = 2;       // slower than this beside a run of parked cars is a queue shuffling forward, not a car coming through (m/s)
const NUDGE = 0.7;        // how far a driver eases left to pass oncoming traffic in a squeeze (m): a car out round parked cars sits on the centre line, and 0.5 did not clear it
const SPAWN_MIN = 150, SPAWN_MAX = 700, DESPAWN = 900, UNSEEN = 120, HIDE = 420, STUCK = 120;
const PED_MIN = 60, PED_MAX = 350, PED_DROP = 450, PED_HIDE = 160;
const SIGNAL_CROSSINGS = new Set(['pelican', 'puffin', 'toucan', 'signals']);
const BIKE_KERB = 0.75;   // a cyclist's line, in from the edge of the road (m)
const BIKE_GAP = 1.5;     // the room a car leaves a cyclist it passes, body to body (Highway Code 163)
const BIKE_FEEL = 1.25;   // and with less than this beside one, it is still behind it, not passing
const BIKE_MIN = 4.4, BIKE_MAX = 6; // cruising speed, 10 to 13 mph (m/s)
const BIKE_SPAWN_MAX = 450, BIKE_DESPAWN = 600; // nearer than the cars': there are few of them, and they are slow
const PAVE_OFF = KERB_W + PAVE_W / 2; // pavement centre beyond the carriageway edge
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
// not Math.hypot: V8 allocates for its arguments on every call, and this runs hundreds of times a frame
const len = (x, z) => Math.sqrt(x * x + z * z);
const paveOk = (w) => !!w.pave && !w.rb && !w.hasDeck && w.cls !== 'service' && !w.link && w.limit < 50;

// A walker's skinned meshes come with culling off (their bind-pose bounds are no use once the bones
// move), so every walker within PED_HIDE was drawn, behind the camera too: some fifty detailed
// figures, a sixth of a frame on a laptop. A fixed ball round the body (1.4 m about the chest, wide
// enough for a stride) lets three.js cull them like anything else.
function cullAsPerson(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4(), rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  root.traverse((o) => {
    if (!o.isSkinnedMesh || o.frustumCulled) return;
    const toMesh = inv.copy(o.matrixWorld).invert().multiply(root.matrixWorld);
    const scale = new THREE.Matrix4().multiplyMatrices(rootInv, o.matrixWorld).getMaxScaleOnAxis() || 1;
    o.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0).applyMatrix4(toMesh), 1.4 / scale);
    o.frustumCulled = true;
  });
}

// scratch frame for a point on a way (no allocation)
const F = { x: 0, z: 0, dx: 1, dz: 0, i: 0 };
function wayFrame(way, s, hint) {
  const cum = way.cum, pts = way.pts, last = cum.length - 2;
  let i = hint < 0 ? 0 : hint > last ? last : hint;
  while (i < last && cum[i + 1] < s) i++;
  while (i > 0 && cum[i] > s) i--;
  const a = pts[i], b = pts[i + 1], L = cum[i + 1] - cum[i];
  const t = L > 0 ? Math.max(0, Math.min(1, (s - cum[i]) / L)) : 0;
  F.dx = L > 0 ? (b[0] - a[0]) / L : 1; F.dz = L > 0 ? (b[1] - a[1]) / L : 0;
  F.x = a[0] + (b[0] - a[0]) * t; F.z = a[1] + (b[1] - a[1]) * t; F.i = i;
  return F;
}

export class KentTraffic {
  /**
   * net: RoadNet, scene: THREE.Scene, signals: SignalSystem (or null), bodies: catalog TRAFFIC,
   * buildCar(spec) -> { root, wheels, wheelR, radius }, buildPedestrian(i) -> Object3D with
   * userData.animate(speed, dt). onEvent(kind, car, e) is a test hook ('line' when a car's front
   * crosses an event line, 'spawn' / 'despawn').
   */
  constructor({ net, scene, signals = null, maxCars = 45, maxPeds = 40, maxBikes = 0, buildCyclist = null, bodies = [], buildCar = null, buildPedestrian = null, rnd = Math.random, onEvent = null, groundY = null, gradeAt = null } = {}) {
    this.net = net; this.scene = scene; this.signals = signals;
    // on a region with hills the other traffic rides the slope too, or 45 cars hang in the air
    this.groundY = groundY; this.gradeAt = gradeAt;
    this.maxCars = maxCars; this.maxPeds = maxPeds; this.maxBikes = maxBikes; this.buildCyclist = buildCyclist;
    this.bodies = bodies; this.buildCar = buildCar; this.buildPedestrian = buildPedestrian;
    this.rnd = rnd; this.onEvent = onEvent;
    this.cars = []; this.peds = [];
    this.pool = []; this.pedPool = []; this.bikePool = []; this.nBikes = 0; this.bikeT = 0;
    this.nextId = 1;
    this.P = { x: net.home?.x ?? 0, z: net.home?.z ?? 0 };
    this.spawnT = 0; this.pedT = 0;
    this.stats = { spawned: 0, despawned: 0, failed: 0, watchdog: 0, extended: 0, zebraCrossings: 0, signalCrossings: 0, zebraGaveUp: 0, signalGaveUp: 0, updateMs: 0, houseMs: 0 };
    // where a route may end: junctions off the rings (lanePath needs a ring's exit to draw it), and in Driving
    // City not on a ring road round an area (traffic drives them, but heads for the streets: and a car's
    // destination is picked by its place in this list, so the ring roads leave every other pick as it was)
    this.destNodes = [...net.nodes.values()].filter((n) => n.kind === 'junction' && !n.rb && n.ways.some((r) => !r.way.rb && r.way.cls !== 'service') && !n.ways.some((r) => r.way.outer));
    // and the traffic keeps to the towns: a ring road is a quick way round, and routed along it the cars
    // left the streets inside (Birmingham's tests all ran faster, one under 13 minutes). Nor does a car
    // start out on one: they are quiet roads round the outside, and the traffic in the areas is as it was.
    this.outerIds = [...net.ways.values()].filter((w) => w.outer).map((w) => w.id);
    // where a cyclist does not ride: anything faster than 30, carriageways with lanes to change between, big rings
    this.bikeAvoid = [...net.ways.values()].filter((w) => w.outer || w.limit > 30 || w.cls === 'trunk' || w.link || (w.oneway && !w.rb && (w.lanesF || 1) >= 2) || (w.rb && (net.roundabouts.get(w.rb)?.r ?? 0) > 16)).map((w) => w.id);
    this.bikeNo = new Set(this.bikeAvoid);
    // zebras and signal-controlled crossings, by the key lanePath names them with and by way
    this.crossings = new Map(); this.crossByWay = new Map();
    for (const c of net.data.crossings || []) {
      const zebra = c.type === 'zebra';
      if (!zebra && !SIGNAL_CROSSINGS.has(c.type)) continue;
      const way = net.ways.get(c.way); if (!way || way.rb) continue;
      const key = String(c.node || Math.round(c.x) + ':' + Math.round(c.z));
      const rec = { key, zebra, group: zebra ? null : `x-${key}`, x: c.x, z: c.z, way, s: c.s, busy: 0 };
      this.crossings.set(key, rec);
      let a = this.crossByWay.get(way.id); if (!a) this.crossByWay.set(way.id, (a = [])); a.push(rec);
    }
    this.touched = []; // crossings someone was at this frame
    this.me = { x: null, z: null, fx: 0, fz: 1, v: 0 }; // the player's car, for the give-way rules
    this.ext = 0;      // scratch: #onPath's along-path half-extent of what it found
    this.view = netView(net); // roads.js's junction geometry (where it paints the stop lines)
    this.cache = { kx: NaN, kz: NaN, bikes: [], bikeCum: null, cars: [], carCum: null, peds: [], pedCum: null };
    this.boxes = [...net.ways.values()].map((way) => {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const p of way.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
      return { way, x0, z0, x1, z1 };
    });
  }

  // ---------- the frame ----------
  /** obstacle: { x, z, r } for the player (on foot or in a car) or null; camPos: where the camera is */
  update(dt, obstacle, camPos) {
    const t0 = now();
    this.clock = (this.clock || 0) + dt; // simulation seconds, for collide()'s meetings
    const P = obstacle || camPos;
    if (P) { this.P.x = P.x; this.P.z = P.z; }
    this.cam = camPos ? { x: camPos.x, z: camPos.z } : null; // where the player looks from, for #unseen
    // the player's car as the give-way rules see it: where it is going and how fast (from the last frame)
    const me = this.me;
    if (obstacle && dt > 0 && me.x != null) {
      const vx = (obstacle.x - me.x) / dt, vz = (obstacle.z - me.z) / dt, v = len(vx, vz);
      me.v += (v - me.v) * Math.min(1, dt * 10);
      if (v > 0.3) { me.fx = vx / v; me.fz = vz / v; }
      me.stillT = me.v < 0.3 ? (me.stillT || 0) + dt : 0; // how long the player has stood: parked, not waiting at a junction
      // and how long since it last moved backwards (reversing into a parking space: give it room)
      me.revT = obstacle.reversing || (v > 0.3 && obstacle.heading != null && vx * Math.sin(obstacle.heading) + vz * Math.cos(obstacle.heading) < 0) ? 0 : (me.revT ?? 99) + dt;
    } else if (!obstacle) me.v = 0;
    me.x = obstacle ? obstacle.x : null; me.z = obstacle ? obstacle.z : null;
    if (obstacle && obstacle.y != null) {
      const terr = this.groundY ? this.groundY(obstacle.x, obstacle.z, null) : 0;
      me.deck = Math.max(0, obstacle.y - terr);
    } else me.deck = 0;
    me.ind = obstacle?.indicator ?? null; // what the player is signalling (read on a roundabout: leaving at the next exit)
    if (obstacle?.L) { me.L = obstacle.L; me.W = obstacle.W; me.hx = Math.sin(obstacle.heading); me.hz = Math.cos(obstacle.heading); }
    if (dt > 0) {
      this.#peds(dt);
      for (let i = 0; i < this.cars.length; i++) this.cars[i].deck = this.#carDeck(this.cars[i]);
      for (let i = 0; i < this.cars.length; i++) this.cars[i].want = this.#plan(this.cars[i], obstacle);
      for (let i = 0; i < this.cars.length; i++) this.#move(this.cars[i], dt);
    }
    this.#meshes(dt, camPos || this.P);
    const t1 = now();
    this.stats.updateMs = t1 - t0;
    if (dt > 0) this.#housekeep(dt);
    this.stats.houseMs = now() - t1;
  }

  /** is anyone on, or waiting at, this crossing? (a node id or the crossing key) */
  crossingBusy(node) { const r = this.crossings.get(String(node)); return !!r && r.busy > 0; }

  /**
   * Bump the player's car out of any traffic car and stop that car briefly. Returns true on impact.
   * Boxes, not circles: two cars passing in neighbouring lanes 2.7 m apart are not touching.
   */
  collide(car) {
    let hit = false;
    const clock = this.clock || 0;
    this.lastHit = null; // { blame: 'player' | 'other' }: who drove into whom, for the driving lessons
    const L = car.model.length ?? 4.4, W = car.model.width ?? 1.8, fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    for (const c of this.cars) {
      if (!c.mesh || !c.mesh.visible || c.ghost > 0) continue; // a car squeezing out of a gridlock passes through
      const dx = car.pos.x - c.x, dz = car.pos.z - c.z;
      if (dx * dx + dz * dz > 49) continue;
      // separating axes of the two boxes: the least overlap and the axis it's on
      let depth = Infinity, ax = 0, az = 0;
      for (let a = 0; a < 4; a++) {
        const ux = a === 0 ? fx : a === 1 ? fz : a === 2 ? c.fx : c.fz, uz = a === 0 ? fz : a === 1 ? -fx : a === 2 ? c.fz : -c.fx;
        const ra = (L / 2) * Math.abs(fx * ux + fz * uz) + (W / 2) * Math.abs(fz * ux - fx * uz);
        const rb = (c.L / 2) * Math.abs(c.fx * ux + c.fz * uz) + (c.W / 2) * Math.abs(c.fz * ux - c.fx * uz);
        const o = ra + rb - Math.abs(dx * ux + dz * uz);
        if (o <= 0) { depth = 0; break; }
        if (o < depth) { depth = o; const sg = dx * ux + dz * uz >= 0 ? 1 : -1; ax = ux * sg; az = uz * sg; }
      }
      if (depth <= 0) continue;
      if (Math.abs((car.pos.y || 0) - (c.mesh.position.y || 0)) > 2.5) continue; // vertically separated on bridge/flyover
      if (this.#layerAt(car.pos.x, car.pos.z, fx, fz) !== this.#layerAt(c.x, c.z, c.fx, c.fz)) continue; // one of us is on a bridge over the other
      // who drove into whom: the player, if it was moving and ran into something in front of it, or
      // closed on it faster than it closed on the player; a faster car coming from beside or behind
      // (an overtaker cutting in, a merge) or anything hitting a car standing still is the other driver
      const d = Math.hypot(dx, dz) || 1, ux = -dx / d, uz = -dz / d; // from the player to the traffic car
      const mine = car.vel.x * ux + car.vel.y * uz, theirs = -c.v * (c.fx * ux + c.fz * uz), ahead = -(dx * fx + dz * fz);
      const vMe = Math.hypot(car.vel.x, car.vel.y);
      // A car still coming through a junction where it had to give way -- onto a ring, out of a
      // side road, turning right across the learner -- is the one at fault, however fast the learner
      // was: judged by closing speeds alone, a car joining a roundabout into the side of a learner
      // going round it gave the learner the dangerous fault. (Not a learner running into its tail
      // once it is out and going the learner's way; and on a ring only a learner already going round
      // it, not one joining from the next arm on into a car that was on first.)
      let entering = c.yieldS != null && c.s - c.yieldS < (c.yieldRing ? 8 : 15) && !(fx * c.fx + fz * c.fz > 0.8 && dx * c.fx + dz * c.fz < -c.L / 2);
      if (entering && c.yieldRb) entering = this.#circulating(c.yieldRb, car.pos.x, car.pos.z, fx, fz);
      let player = !entering && vMe > 0.3 && (ahead > L / 2 || c.v < vMe + 1) && mine > 0.3 && mine >= theirs - 0.5;
      // One meeting, one verdict, taken as it starts. Judged again every frame, the car the hit had
      // stopped dead was "standing still" from the second frame on, the learner still rolling forward
      // "drove into it", and one frame of that was a dangerous fault for being hit.
      if (c.touchT != null && clock - c.touchT < 0.35) player = c.touchPlayer; else c.touchPlayer = player;
      c.touchT = clock;
      if (!this.lastHit || this.lastHit.blame !== 'player') this.lastHit = { blame: player ? 'player' : 'other', id: c.id, entering, bike: c.bike };
      car.pos.x += ax * depth;
      car.pos.z += az * depth;
      const into = car.vel.x * ax + car.vel.y * az;
      // An impact scrubs speed; a slow scrape only stops the push into the other car. Scrubbing a
      // third of the speed on every frame of contact glued the learner to a car that had nosed into
      // its rear corner: each move off swung the tail onto it again, and it crawled at under 1 mph
      // for half a minute (Herne Bay seeds 20 and 28).
      if (into < 0) { car.vel.x -= ax * into * 1.3; car.vel.y -= az * into * 1.3; if (into < -1) car.vel.multiplyScalar(0.7); }
      // A car with the player behind its tail drives on and the touch ends, unless the two met with
      // a real impact (rear-ended, it stops). Stunned on every frame of contact, it stood glued to
      // the learner it had brushed: cutting in ahead at the lights, or eased sideways in a queue
      // onto a learner's corner (Stoke seed 6, Driveuk seed 12).
      const closing = c.v * (c.fx * ax + c.fz * az) - into;
      if (dx * c.fx + dz * c.fz > -c.L / 2 || closing > 1) { c.v = 0; c.stun = 2.5; }
      hit = true;
    }
    return hit;
  }

  // ---------- cars: what speed do I want? ----------
  #plan(A, obstacle) {
    const v = A.v, s = A.s, n = A.n;
    let want = Math.min(A.vcap[A.idx], A.vcap[Math.min(n - 1, A.idx + 1)]);
    const look = Math.min(130, 18 + (v * v) / 6 + A.L);
    const front = s + A.L / 2;
    let freeD = Infinity, freeId = 0, held = false, blockId = 0, nudge = 0, firstGroup = null, byMe = false, gMe = Infinity, ringE = null;
    A.minorNode = 0; A.minorNode2 = 0; A.busyBy = 0;
    // the route's lines: lights, ring entries, give-ways, zebras
    for (let k = A.evI; k < A.ev.length; k++) {
      const e = A.ev[k];
      if (e.s > s + look) break;
      const d = e.s - front;
      let stop = false;
      switch (e.kind) {
        case 'lights': {
          if (!this.signals) break;
          // one junction, one decision: only the first stop line of a group counts (OSM splits big
          // junctions over several signal nodes, each with a line for the same lights)
          if (A.lastGroup === e.group && e.s - A.lastGroupS < 90) break; // already through its first line
          if (e.group === firstGroup) break;
          firstGroup = e.group;
          if (e.go) break; // committed on amber
          if (!this.signals.isStop(e.group, e.yaw, d, v)) { // green, or amber and too close to stop: go
            if (this.signals.stateFor(e.group, e.yaw) === 'amber') e.go = true; // and keep going
            if (!e.go && d > -0.5 && this.#exitBlocked(A, d)) { stop = true; break; } // green, but no room to come out the other side: wait at the line
            break;
          }
          if ((v * v) / 16 > d + 0.5 && this.signals.stateFor(e.group, e.yaw) === 'red') break; // already at the line when it went red
          stop = true;
          break;
        }
        case 'rb': {
          want = Math.min(want, Math.sqrt(36 + 5 * Math.max(0, d))); // about 13 mph at the line
          if (d < 30) {
            A.minorNode = e.node; A.minorNode2 = e.node2 || 0; ringE = e;
            // and not onto a small ring with no room to come off it (Highway Code 185): Guildford's Slyfield
            // ring, 100 m above the A320 lights, filled with cars queued for the exit to them, each one sitting
            // across the next entry, and the ring locked solid on test after test from the centre
            if (!e.go) { if (this.#ringBusy(A, e) || (e.rb.r < 20 && this.#exitBlocked(A, d, Math.PI * e.rb.r))) stop = true; else if (d < 1.5 && v > 1) e.go = true; }
            // moving off, but not yet over the line: the learner close now stops me after all, as it
            // would stop a driver who had only just started to roll
            else if (d > 0.3 && this.#meComing(A, e, 2.5)) { e.go = false; stop = true; this.stats.ringAbort = (this.stats.ringAbort || 0) + 1; }
          }
          break;
        }
        case 'emerge': case 'cross': case 'mini': {
          if (e.signalled) { // the lights decide -- except a right turn, which they leave to the driver
            if (e.kind === 'emerge' && e.dir === 'right' && d < 25) { A.minorNode = e.node; if (!e.go) { if (this.#busyAt(A, e, e.nx, e.nz, e.node, 30, e.yaw, true)) stop = true; else if (d < 1 && v > 0.5) e.go = true; } }
            break;
          }
          want = Math.min(want, Math.sqrt(16 + 4 * Math.max(0, d))); // creep up to the line
          if (d < 30) {
            A.minorNode = e.node; A.minorNode2 = e.node2 || 0;
            // and not into the junction without room to come out of it (Highway Code 151): a queue
            // on the far side -- behind a car waiting at a run of parked cars, say -- had cars stop
            // in the box, and Driveuk's crossroads locked up round them
            if (!e.go) { if (this.#majorBusy(A, e, e.kind === 'mini' ? 15 : 30) || this.#exitBlocked(A, d)) stop = true; else if (d < 1 && v > 0.5) e.go = true; }
          }
          break;
        }
        case 'right': { // wait in the junction for a gap in the oncoming traffic (Highway Code 180)
          // At lights too: the road coming the other way has the same green (signals.js runs the two
          // directions of a road together), so the turn is across live traffic. Not across a car
          // standing at its own red, which is not coming.
          if (e.signalled) {
            if (d < 25) { want = Math.min(want, Math.sqrt(25 + 4 * Math.max(0, d))); A.minorNode = e.node; if (!e.go) { if (this.#busyAt(A, e, e.nx, e.nz, e.node, 30, e.yaw, true)) stop = true; else if (d < 1 && v > 0.5) e.go = true; } }
            break;
          }
          if (d < 25) {
            want = Math.min(want, Math.sqrt(25 + 4 * Math.max(0, d)));
            A.minorNode = e.node; A.minorNode2 = e.node2 || 0;
            if (!e.go) { if (this.#majorBusy(A, e, 30, e.yaw) || this.#exitBlocked(A, d)) stop = true; else if (d < 1 && v > 0.5) e.go = true; }
          }
          break;
        }
        case 'zebra':
          if (e.rec && e.rec.busy > 0 && (v * v) / 12 < d + 0.5) stop = true;
          break;
      }
      if (stop) {
        want = Math.min(want, Math.sqrt(2 * STOP_BRAKE * Math.max(0, d - 0.3)));
        held = true;
        if (d < freeD) { freeD = d; freeId = 0; }
      }
    }
    // other cars: on my path ahead (follow), or crossing it ahead and getting there first (yield).
    // A ring of cars all waiting for each other for 25 s (a gridlock the rules above can't untie) is
    // broken by taking one of them away where the player can't see it go (#unseen), or, after half a
    // minute with all of them in sight, the one furthest from the camera. They used to squeeze
    // through each other for five seconds instead: cars driving through cars, in plain view.
    const cars = this.cars, reach = (look + 6) * (look + 6);
    if (A.stopT > 25 && !A.held && A.blockId > 0) {
      const ring = this.#ring(A);
      const out = ring && (ring.find((C) => this.#unseen(C)) || (A.stopT > 30 ? ring.reduce((a, b) => (this.#camD(b) > this.#camD(a) ? b : a)) : null));
      if (out && !out.drop) { out.drop = true; this.stats.squeezed = (this.stats.squeezed || 0) + 1; }
    }
    for (let b = 0; b < cars.length && !(A.ghost > 0); b++) {
      const B = cars[b]; if (B === A || Math.abs((A.deck || 0) - (B.deck || 0)) > 2.5) continue;
      const dx = B.x - A.x, dz = B.z - A.z, d2 = dx * dx + dz * dz;
      if (d2 > reach) continue;
      if (dx * A.fx + dz * A.fz < -3) continue; // behind me: it's their job to look
      const cosR = A.fx * B.fx + A.fz * B.fz;
      // oncoming and close on my right (a narrow road, a bend): ease over towards the kerb to pass
      if (cosR < -0.5 && d2 < 196) {
        const lat = dx * A.fz - dz * A.fx, room = (A.W + B.W) / 2 + 0.9; // lat > 0: on my left
        if (lat < 0 && -lat < room && !(A.park && A.park[A.idx])) nudge = Math.max(nudge, Math.min(NUDGE, room + lat)); // (not while out round parked cars: the ease left would be into them)
      }
      // in my way if its body reaches into the strip my body sweeps along my path (a car alongside
      // in the next lane is not)
      const chord = Math.sqrt(d2);
      // A car and a cyclist going the same way: the car is behind it until it has properly moved out, and
      // the cyclist does not ride up the inside of a queue.
      const sameBike = cosR > 0.8 && !!A.bike !== !!B.bike;
      // A cyclist about to take the lane, with a car level with it or half past (held up by a queue, say):
      // it waits by the kerb until the car has gone on. (The car does the same for one half ahead of it.)
      if (sameBike && A.bike) {
        const al = dx * A.fx + dz * A.fz, gap = Math.abs(dx * A.fz - dz * A.fx) - (A.W + B.W) / 2;
        if (al > 0 && al < (A.L + B.L) / 2 && gap < 1.2 && this.#movingOut(A)) { want = Math.min(want, A.v > 2 ? A.v - 1 : 0); blockId = B.id; freeD = Math.min(freeD, 0); freeId = B.id; continue; }
      }
      // (measured from where my nudge has put me, not from my path's line: a car out on the centre line
      // round parked cars is in my path's way and not in mine once I have eased left, and measured from
      // the line I stopped behind it for good)
      const arc = this.#onPath(A, B.x - A.fz * A.nudge, B.z + A.fx * A.nudge, B.fx, B.fz, B.L / 2, B.W / 2, sameBike ? (A.bike ? (B.v < 3 ? 0.9 : 0.15) : this.#movingOut(B) ? 2 : BIKE_FEEL) : 0.15, chord, s + look + 3);
      if (arc >= 0) {
        // two cars each waiting for the other (a squeeze on a bend, a turn across a junction mouth):
        // whoever can actually get past the other's body without touching it goes; both can, lower id
        if (B.blockId === A.id && A.blockId === B.id && v < 0.3 && B.v < 0.3 && A.stopT > 1.5) {
          if (this.#clearPast(A, B) && (A.id < B.id || !this.#clearPast(B, A))) continue;
          // neither can: after a few seconds the higher id backs off a couple of metres to let the other by
          // (or the lower id, if the other has someone right behind it)
          if (A.stopT > 4 && (A.id > B.id || B.noRoom) && !A.noRoom && A.backUp <= 0 && !this.#clearPast(B, A)) A.backUp = 2.5;
        }
        const g = arc - s - A.L / 2 - this.ext - GAP;
        const was = want;
        want = follow(want, g, Math.max(0, B.v * cosR), v);
        if (want < was) blockId = B.id;
        if (g < freeD) { freeD = g; freeId = B.id; }
        continue;
      }
      if (chord < 70 && !sameBike) { // (the two paths run a metre apart all along the street: that is not a crossing)
        const dA = this.#yieldTo(A, B, look);
        if (dA >= 0) {
          const g = dA - A.L / 2 - 2.5, was = want;
          want = Math.min(want, Math.sqrt(2 * FOLLOW_BRAKE * Math.max(0, g)));
          if (want < was) blockId = B.id;
          if (g < freeD) { freeD = g; freeId = B.id; }
        }
      }
    }
    // Meeting oncoming traffic at parked cars: the path ahead moves out round them (A.park), and the
    // side with the obstruction gives way (Highway Code 155). Wait short of the run while anyone is
    // coming the other way through it or towards it; once in it, carry on through.
    // (A first version held cars for oncoming traffic only, and a car that entered a run behind a
    // queue stopped out on the centre line, blocking the road both ways.)
    if (GIVE_WAY_AT_PARKED && A.park && !A.park[A.idx]) {
      const ps = A.ps, n = A.n;
      let j = A.idx + 1;
      while (j < n && ps[j] - s < 14 && !A.park[j]) j++;
      if (j < n && A.park[j] && ps[j] - s < 14) {
        let k = j;
        while (k < n && A.park[k]) k++;
        // and not into a run I would have to stop in: a car that stops out on the centre line blocks
        // the road both ways (the learner wedged against one for the whole watchdog), so the car
        // ahead has to be past the far end, or moving
        const dEnd = ps[Math.min(k, n - 1)] - s;
        const B = freeId ? this.#byId(freeId) : null;
        // Hold short if a standing queue blocks the run ahead, but follow a moving queue once
        // there is a clear car-length+ gap and don't freeze a 100 m+ street forever on slow lights traffic.
        const exitBlocked = freeD < Math.min(dEnd, 45) + A.L + 2 && (!B || (B.v < 2 && !(freeD > A.L + 8 && B.v > 0.3)));
        // Patience: after 25 s of waiting for a stream that never breaks (or a slow queue with
        // nothing coming the other way) the car goes (20 s window), and oncoming cars ease left.
        const now = this.clock || 0;
        const oncoming = !(A.pkGo > now) && this.#oncomingThrough(A, obstacle, ps[j] - s, dEnd);
        const waitExit = exitBlocked && (!(A.pkGo > now) || freeD < A.L + 2);
        if (waitExit || oncoming) {
          if (v < 1 && (!exitBlocked || !oncoming)) { A.pkT ||= now; if (now - A.pkT > 25) { A.pkT = 0; A.pkGo = now + 20; } }
          const d = ps[j] - front - 1.5;
          want = Math.min(want, Math.sqrt(2 * STOP_BRAKE * Math.max(0, d)));
          // Waiting for oncoming traffic is held (pkT releases it after 25 s); waiting because a
          // stopped car ahead blocks the exit is a queue behind that car, so record its blockId and
          // leave held false so stopT ticks and the ring-breaker / watchdog can clear a jam.
          if (waitExit && freeId) { if (!blockId) blockId = freeId; } else held = true;
          if (d < freeD) { freeD = d; if (!waitExit) freeId = 0; }
        } else A.pkT = 0;
      }
    }
    // The other side of the same squeeze: beside cars parked on the far kerb (A.opp), and for the
    // 12 m before them, keep well in to the left, as a driver does where someone may be coming
    // round them. A queue standing at its lane's centre beside the cars left no room for the head
    // of the other queue to get out round them, the tail of that one stood across the junction this
    // one was waiting for, and sixty cars locked solid where Woodthorpe Road meets Alcester Road
    // South (Birmingham seed 6). A standing car cannot move over, so it is done on the way in.
    if (GIVE_WAY_AT_PARKED && A.opp) {
      let near = !!A.opp[A.idx];
      for (let j = A.idx + 1; !near && j < A.n && A.ps[j] - s < 12; j++) near = !!A.opp[j];
      if (near) nudge = Math.max(nudge, NUDGE);
    }
    // A cyclist keeps its own line: it is at the kerb already. A car going round one is out by the room it
    // needs, whatever else would have it ease left.
    if (A.bike) nudge = 0;
    else if (this.nBikes) { const off = this.#passBike(A); if (off) nudge = off; }
    // the player, and anyone walking on the carriageway
    if (obstacle && !(A.ghost > 0) && Math.abs((A.deck || 0) - (this.me.deck || 0)) <= 2.5) {
      const dx = obstacle.x - A.x, dz = obstacle.z - A.z, d2 = dx * dx + dz * dz;
      if (d2 < reach) {
        // the player's car as its box when main.js says which way it faces (a circle is too fat side-on)
        const box = obstacle.heading != null && obstacle.L, ofx = box ? Math.sin(obstacle.heading) : 1, ofz = box ? Math.cos(obstacle.heading) : 0;
        // oncoming and on my right, close: ease over to pass it, as with another car (and squeeze by with less room)
        const oncoming = box && A.fx * ofx + A.fz * ofz < -0.5;
        // the thin margin is for passing a car coming the other way in a narrow street. Head-on only:
        // a car at an angle -- the learner stopped mid-turn across a junction mouth -- is an obstacle
        // to clear by the usual margin; #onPath is an estimate from the path's points, and with 0.1 m
        // a car turning past such a learner clipped its corner (Driveuk, every run).
        const headOn = oncoming && A.fx * ofx + A.fz * ofz < -0.85;
        // A stopped car facing me on MY side of the road -- the learner pulled up on the right for
        // the exercise, which is my kerb -- is passed on the right, as a driver passes a parked car,
        // when the other lane is clear of oncoming traffic for a while; otherwise I wait behind it.
        // Without this an oncoming queue sat nose to nose with the parked learner, which backed
        // off from it and crept up again and never moved off (Driveuk seed 2).
        let passing = false, passOn = false;
        {
          const al = dx * A.fx + dz * A.fz, room = (A.W + obstacle.W) / 2 + 0.9;
          // Once out, stay out until the learner is behind me, whatever it does: it moving off (or
          // pulling in to the kerb at walking pace) ended the pass, and the car eased back into its side.
          const committed = A.passT > 0 && A.passOff < 0 && al > -(A.L + obstacle.L) / 2 - 6; // (a car length past it before easing back in: the tail swung into the learner's rear corner on the way back)
          // Only a learner PARKED in my lane: stood a few seconds, well over on my side, on a stretch
          // with no junction or line close ahead. A learner simply waiting at a mini roundabout or a
          // slip road, facing me at an angle, read as "parked on my side", and the car swung out to
          // pass it straight into it (London, Manchester: hundreds of frames in contact).
          // Not with a car standing ahead of me in my own lane: it is waiting to pass too, and a car
          // that moved out behind one sat in the other lane, holding the queue the first was waiting on.
          // (over on my side means 0.3 m kerbwards of my lane's centre: a learner tight against the kerb
          // of a 6.5 m street is only about half a metre over, and asking 0.8 never passed it -- the
          // oncoming queue stopped in front of it for good, London seed 5)
          // Measured across my PATH where the learner is: not from where the nudge has already put me
          // (measured from the car it shrinks as the car moves out, and the move settled at half what
          // was needed), and not across my heading -- turning out of a side road, a learner waiting in
          // its own lane to turn into it lay on my left by my heading, and I pulled out to pass it,
          // across the road into it (Kent mock, Mickleburgh Hill: seeds 1, 8 and 11, a thousand frames each).
          const nextEv = A.ev[A.evI], clearAhead = !nextEv || nextEv.s - s > 40;
          // And a learner stopped AHEAD of me facing my way and pulled in towards the kerb (half a metre or
          // more off my line: a learner waiting in the lane at lights or a junction is queued behind, not passed)
          // is overtaken the same way once it has stood a while, where the road has a lane to pass in
          // (two-way, or a one-way street with two lanes). Without this the car queued behind it and,
          // after 25 s, drove through it.
          // Never one signalling right: it is waiting to turn across the oncoming lane, not parked, and
          // the car that went out round it on the right stood nose to nose with the very queue the
          // learner was waiting for, and nobody moved again (Moving off, the automatic, seed 2).
          const sameWay = box && A.fx * ofx + A.fz * ofz > 0.85 && al > (A.L + obstacle.L) / 2 - 1 && (this.me.stillT || 0) > 5 && this.me.ind !== 'right' && this.#roomToPass();
          const lat = (headOn || sameWay) && this.me.v < 0.3 && (this.me.stillT || 0) > 3 && clearAhead && d2 < 400 ? this.#pathLat(A, obstacle.x, obstacle.z, s, 25) : 0;
          // A learner stopped alongside parked cars and signalling left -- about to reverse into a space
          // between them (the parking practice) -- is on my line, not pulled in: it has nowhere to pull in
          // to. Go round it as round the parked cars; queued behind it, it could not back in, and it waited
          // for me while I waited for it (Manchester seed 15).
          const beside = sameWay && this.me.ind === 'left' && this.#parkedAround(A, s, al);
          // When overtaking a stopped player facing my way, check past the player too so we never
          // pull out round a player who is merely stopped behind a queue ahead of them.
          // (a cyclist's path is by the kerb, so the learner is judged against its lane's centre)
          const start = lat + (A.bike && lat ? A.kerb[A.idx] : 0) > (sameWay ? (beside ? -0.6 : 0.5) : 0.3) && lat < room && !this.#queueAhead(A, sameWay ? Math.max(15, al + 20) : 15) && this.#oppositeClear(A, 55);
          // The move out is decided once, at the start, and held: recomputed from the live offset as
          // the cars moved, it ran away to three metres and more.
          if (start && !(A.passT > 0)) A.passOff = Math.max(-2.8, -(room - lat));
          // (passing only counts once the car has actually moved out: the nudge takes a second or two,
          // and dropping the far test the moment it was decided drove the car into the learner's corner)
          if (committed || start) { nudge = Math.min(nudge, A.passOff); A.passT = 3; passing = A.nudge <= A.passOff + 0.4; passOn = true; }
        }
        // Easing left for it only while it is on my right of my own lane's line, and never once I am
        // passing it: a learner crossing to pull up on the right came onto my side, my ease left took
        // me kerbwards with it, measured from where the ease had put me it still looked on my right,
        // and the ease (applied after the pass) cancelled every pass -- each oncoming car sat nose to
        // nose with it until the gridlock squeeze (London seed 11: 30 cars ghosted past the learner).
        if (oncoming && d2 < 196 && !passOn && !A.bike && !A.bkId) {
          const lat = dx * A.fz - dz * A.fx, room = (A.W + obstacle.W) / 2 + 0.9;
          if (lat < 0 && lat + A.nudge < 0 && -lat < room && !(A.park && A.park[A.idx])) nudge = Math.max(nudge, Math.min(NUDGE, room + lat)); // (not while out round parked cars: the ease left would be into them)
        }
        const arc = passing ? -1 : this.#onPath(A, obstacle.x - A.fz * A.nudge, obstacle.z + A.fx * A.nudge, ofx, ofz, box ? obstacle.L / 2 : obstacle.r, box ? obstacle.W / 2 : obstacle.r, headOn ? 0.1 : 0.4, Math.sqrt(d2), s + look + 3);
        if (arc >= 0) {
          // Record that it is the PLAYER slowing this car, the way the car-vs-car branch records
          // blockId. Without it a car stopped for the learner is indistinguishable from a car
          // stopped for no reason at all: blockId 0, held false, v 0, stopT climbing. Nothing
          // downstream could tell the difference -- not #gridlocked, which walks blockId, nor the
          // watchdog, which cannot fire anyway because the stuck despawn needs d > UNSEEN and the
          // player's closeness is the very cause of the stop. Diagnostic only; no behaviour reads it.
          // Behind a learner backing into a parking space (it reversed in the last 20 s, facing my way):
          // stop a few car lengths short, as a driver would, not at the queue gap. At the queue gap the
          // swing of its nose and tail took it into my front, so it waited for me, and I for it.
          const manoeuvring = box && (this.me.revT ?? 99) < 20 && A.fx * ofx + A.fz * ofz > 0.5;
          const g = arc - s - A.L / 2 - (box ? this.ext : obstacle.r) - GAP - (manoeuvring ? MANOEUVRE_GAP : 0), wasMe = want;
          want = follow(want, g, 0, v); if (want < wasMe) byMe = true; if (g < freeD) freeD = g; if (g < gMe) gMe = g;
          // nose to nose with the player's stopped car (it's pulling out, or we've met in a narrow
          // place): after a few seconds back off a couple of metres to give it room, as a driver would
          const me = this.me;
          if (v < 0.3 && A.stopT > 4 && me.v < 0.3 && obstacle.heading != null && A.fx * Math.sin(obstacle.heading) + A.fz * Math.cos(obstacle.heading) < -0.5 && g < 8 && A.backUp <= 0 && !A.noRoom) A.backUp = 2.5;
          if (manoeuvring && v < 1.5 && g < 0 && !A.noRoom && A.backUp <= 0) A.backUp = Math.min(8, Math.max(2.5, -g + 1.5));
        }
      }
      // Near field, exactly. The test above measures the path's points against the player's centre,
      // which misses the body of a TURNING car sweeping into a player beside it: the learner stopped
      // mid-turn across a junction mouth, a car turning past it 3.3 m away -- never "on path", and
      // hit on every run (Driveuk seed 6). Within 8 m, put my box at each of the next few path
      // points, facing along the path, and stop short of the first that overlaps the player's.
      // Not when following it: the queue gap is the far test's business.
      const ofx0 = Math.sin(obstacle.heading ?? 0), ofz0 = Math.cos(obstacle.heading ?? 0);
      if (obstacle.heading != null && obstacle.L && d2 < 64 && A.fx * ofx0 + A.fz * ofz0 < 0.7) {
        // Real bodies, as collide() measures them (boxDepth forgives 0.1 m a side on each box, so
        // +0.4 on a dimension cancels that and the rest is real clearance). The old pads were thinner
        // than contact: 0.05 m of overlap allowed alongside and 0.2 m nose to nose, and a car that
        // stopped that close was hit, stunned by the hit every frame, and sat against the learner
        // until the gridlock squeeze (London seed 5: car after car, 11,000 frames).
        // Head-on, 0.05 m: a van passing the learner in a narrow street with a hand's width to spare
        // is meant to, and a fat margin stopped the pair nose to nose for good. At an angle, 0.25 m
        // alongside: the tail of a car turning across the learner's nose swings wider than its path.
        // The hand's width is for a learner standing still: one still driving towards the car closes
        // the gap while they pass, and round a sharp bend the two met corner to corner (Leeds seed 2,
        // Fillingfir Drive), so then it is the 0.25 m too.
        const closing = this.me.v > 1.5 && (A.x - obstacle.x) * this.me.fx + (A.z - obstacle.z) * this.me.fz > 0;
        const clr = A.fx * ofx0 + A.fz * ofz0 < -0.85 && !closing ? 0.05 : 0.25;
        const padL = 0.4 + 0.1, padW = 0.4 + 2 * clr;
        const pb = { x: obstacle.x, z: obstacle.z, fx: ofx0, fz: ofz0, L: obstacle.L, W: obstacle.W }, px = A.px, pz = A.pz, ps = A.ps;
        // every 0.25 m along the next 8 m of path, not only at the path's points (up to 2 m apart):
        // stopping half a metre short of the first POINT that touched let the body run on into the
        // learner when the touch began between points
        let j = A.idx, clear = -1;
        for (let d = 0; d <= 8; d += 0.25) {
          const at = s + d;
          while (j < n - 2 && ps[j + 1] <= at) j++;
          const j1 = j + 1 < n ? j + 1 : j, j0 = j1 > j ? j : Math.max(0, j - 1);
          const sl = ps[j1] - ps[j], t = sl > 0 ? Math.min(1, Math.max(0, (at - ps[j]) / sl)) : 0;
          let tx = px[j1] - px[j0], tz = pz[j1] - pz[j0]; const tl = len(tx, tz);
          if (tl > 1e-6) { tx /= tl; tz /= tl; } else { tx = A.fx; tz = A.fz; }
          // facing along the path, and facing as I do now: on a turn the body lags the path, and it
          // is the body that hits
          // (the box where the nudge has actually put it: moving out to pass a learner parked on the
          // right, it is checked as it is, so it stops if the move has not yet made room -- switched
          // off for a pass, the car drove into the learner it was passing, London)
          const nx = px[j] + (px[j1] - px[j]) * t + tz * A.nudge, nz = pz[j] + (pz[j1] - pz[j]) * t - tx * A.nudge;
          if (boxDepth(nx, nz, tx, tz, A.L + padL, A.W + padW, pb) <= 0 && boxDepth(nx, nz, A.fx, A.fz, A.L + padL, A.W + padW, pb) <= 0) { clear = d; continue; }
          const g = clear - 0.1, was = want; // stop at the last clear place, not at the first touching one
          want = follow(want, Math.max(0, g), 0, v); if (want < was) byMe = true; if (g < freeD) freeD = g; if (g < gMe) gMe = g;
          break;
        }
      }
      // The player crossing my path: where it will be in a moment, not only where it is now. A car
      // moving off across a junction mouth (out of a side road, or on again after being held up past
      // its line) judged the player by where it was, set off, and met it side-on a second later --
      // in the city runs the learner was struck like this at junction after junction.
      const me = this.me, ofx = Math.sin(obstacle.heading ?? 0), ofz = Math.cos(obstacle.heading ?? 0);
      // Any heading: a car going my way but turning across my lane (emerging, pulling over) is the
      // same hazard, and a car behind or ahead going my way finds the future box further off, not nearer.
      // Only a player going too fast to be stopping: one creeping up to a give-way line was read as
      // about to cross the main road, the main road stopped for it, and then it waited on them.
      // On the ring I am about to join, it comes round the ring, not straight on along its heading:
      // projected straight, a learner circulating towards my entry was always somewhere off the ring.
      // (the ring I am joining: still ahead of me, or just crossed into -- pulling out is the moment)
      const rb = ringE?.rb ?? (A.yieldRb && A.s - A.yieldS < 10 ? A.yieldRb : null), Rme = rb ? len(obstacle.x - rb.x, obstacle.z - rb.z) : 0;
      const th0 = rb ? Math.atan2(obstacle.z - rb.z, obstacle.x - rb.x) : 0;
      // Only project along a constant-radius ring arc when the player is actually orbiting the ring
      // (within ~30° of the tangent), not entering steeply inward into lane 2 alongside us: curving
      // an inward-bound lane-2 entry along constant Rme swung its projected box into lane 1 (Stoke rb3149880).
      const onRing = rb && this.#circulating(rb, obstacle.x, obstacle.z, me.fx, me.fz) && (me.fx * -Math.sin(th0) + me.fz * Math.cos(th0)) * rb.sense > 0.85;
      // signalling left on it, it is leaving at the next exit: round no further than that. Projected all
      // the way round, a learner leaving by my own arm (whose exit comes before my entry) stopped me dead
      // as I pulled out (Driveuk seed 11, rb3), and the stop rippled into a jam three minutes later.
      // (Whether I go at all is still the decision above, made before I pull out, signal or no signal.)
      let leaveAt = Infinity;
      if (onRing && me.ind === 'left') for (const a of rb.arms) {
        const n = a.exit && this.net.nodes.get(a.exitNode ?? a.node); if (!n) continue;
        let d = (Math.atan2(n.z - rb.z, n.x - rb.x) - th0) * rb.sense; d = ((d % TAU) + TAU) % TAU;
        if (d > 0.05 && d < leaveAt) leaveAt = d;
      }
      if (obstacle.heading != null && obstacle.L && me.v > 3 && d2 < 1600) {
        for (const t of [0.6, 1.2, 1.8]) {
          let qx = obstacle.x + me.fx * me.v * t, qz = obstacle.z + me.fz * me.v * t, qfx = ofx, qfz = ofz;
          if (onRing) { if ((me.v * t) / Rme > leaveAt) break; const th = th0 + (rb.sense * me.v * t) / Rme; qx = rb.x + Rme * Math.cos(th); qz = rb.z + Rme * Math.sin(th); qfx = -Math.sin(th) * rb.sense; qfz = Math.cos(th) * rb.sense; }
          const arc = this.#onPath(A, qx, qz, qfx, qfz, obstacle.L / 2, obstacle.W / 2, 0.4, Math.hypot(qx - A.x, qz - A.z), s + 30);
          if (arc < 0) continue;
          const g = arc - s - A.L / 2 - this.ext - GAP;
          if (g < v * t + ACCEL * t * t / 2 + 2) { const was = want; want = follow(want, g, 0, v); if (want < was) { byMe = true; if (onRing) this.stats.ringCurve = (this.stats.ringCurve || 0) + 1; } if (g < freeD) freeD = g; if (g < gMe) gMe = g; break; }
        }
      }
      // Let it in: crawling in a queue, with the player standing at a side road or half out across the
      // mouth just ahead and facing across me, I hold back a car's length short of it instead of closing
      // the gap. Nobody did, so a learner turning right into a standing queue for the lights stayed
      // across the other lane until the two-minute watchdog (Guildford to Herne Bay, seed 3). For 15 s
      // at a time, then 30 s of not offering: a learner that will not take the gap does not hold the road.
      if (v < 2.5 && me.v < 1 && A.blockId > 0 && obstacle.heading != null && Math.abs(A.fx * ofx + A.fz * ofz) < 0.7) {
        const dx = obstacle.x - A.x, dz = obstacle.z - A.z, al = dx * A.fx + dz * A.fz, lat = Math.abs(dx * A.fz - dz * A.fx), now = this.clock || 0;
        if (al > A.L / 2 + 3 && al < 16 && lat > 1.2 && lat < 7 && now > (A.letInOff || 0)) {
          if (!A.letInT || now - A.letInT > 20) A.letInT = now;
          if (now - A.letInT < 15) want = follow(want, Math.max(0, al - A.L / 2 - 5.5), 0, v);
          else { A.letInOff = now + 30; A.letInT = 0; }
        }
      }
      // Neither of us can move for 25 s (someone behind each of us): squeeze past like a gridlock,
      // whichever test it was that stopped me for the player. Not when following it: a queue behind
      // the player at a red light is just a queue. This fallback once lived in the far test alone,
      // and a car the near test had stopped sat for the whole watchdog (Driveuk seed 4).
      // "Following" is by where I am, not only by which way I face: a car that came out of a side road
      // at the player, stopped with its nose across the player's lane and the player stopped beside
      // it, was within 60 degrees of the player's heading, so it counted as a queue behind it and the
      // two stood door to door for the watchdog (London seed 1 on the A1). Behind the player's back
      // bumper is a queue; alongside it is not.
      const behindMe = obstacle.heading == null ? 0 : (A.x - obstacle.x) * Math.sin(obstacle.heading) + (A.z - obstacle.z) * Math.cos(obstacle.heading);
      if (byMe && gMe < 8 && v < 0.3 && A.stopT > 25 && me.v < 0.3 && !A.held && obstacle.heading != null && (A.fx * Math.sin(obstacle.heading) + A.fz * Math.cos(obstacle.heading) < 0.5 || behindMe > -((obstacle.L || 4.2) / 2 + A.L / 2 - 1))) { if ((this.#unseen(A) || A.stopT > 40) && !A.drop) { A.drop = true; this.stats.squeezed = (this.stats.squeezed || 0) + 1; this.stats.squeezedMe = (this.stats.squeezedMe || 0) + 1; } } // (stuck behind the player with no way past: taken away out of sight, not driven through it)
    }
    for (let p = 0; p < this.peds.length; p++) {
      const q = this.peds[p]; if (!q.inRoad || Math.abs((A.deck || 0) - this.#pedDeck(q)) > 2.5) continue;
      const dx = q.x - A.x, dz = q.z - A.z, d2 = dx * dx + dz * dz;
      if (d2 > reach) continue;
      const arc = this.#onPath(A, q.x, q.z, 1, 0, 0.4, 0.4, 0.4, Math.sqrt(d2), s + look + 3);
      if (arc >= 0) { const g = arc - s - A.L / 2 - 0.4 - 1.2; want = follow(want, g, 0, v); if (g < freeD) freeD = g; }
    }
    if (A.stun > 0) want = 0;
    if (A.ghost > 0) want = Math.min(want, 3); // squeezing past: walking pace
    A.held = held; A.freeD = freeD; A.blockId = blockId; A.nudgeT = nudge; A.blockedByMe = byMe;
    // how long it has stood giving way (for #busyAt's patience): from the first stop at the line until it is away
    if (v > 1.5 || !A.minorNode) A.giveT = null; else if (held && A.giveT == null) A.giveT = this.clock || 0;
    return want;
  }

  /**
   * Going round a cyclist: how far to move out (negative: to the right), or 0. Decided once, with the
   * room and the time to do it all: nothing coming, no junction, crossing, bend or parked cars before I
   * am back in, for me or for it. Until I am out, #plan's follow rule holds me behind it. If something
   * comes while I am still behind, I drop back; alongside, I finish.
   */
  #passBike(A) {
    const t = this.clock || 0;
    if (A.bkId) {
      const B = this.#byId(A.bkId);
      if (!B || B.fx * A.fx + B.fz * A.fz < 0.5) { A.bkId = 0; return 0; }
      const dx = B.x - A.x, dz = B.z - A.z, al = dx * A.fx + dz * A.fz, reach = (A.L + B.L) / 2;
      if (Math.abs(al) < reach) A.bkGap = Math.min(A.bkGap, Math.abs(dx * A.fz - dz * A.fx) - (A.W + B.W) / 2);
      if (al < -reach - 2.5) { // past it, with my tail clear
        A.bkId = this.#nextBike(A, B, reach + 9); // another close in front of it: stay out for that one too
        this.stats.bikePasses = (this.stats.bikePasses || 0) + 1; this.stats.bikePassMin = Math.min(this.stats.bikePassMin ?? 99, A.bkGap);
        A.bkGap = 99;
        return A.bkId ? A.bkOff : 0;
      }
      // (dropping back only while there is the room to slow down to its speed behind it: too close for
      // that, coming back in is coming back in on top of it, and finishing is the safer of the two)
      const over = Math.max(0, A.v - B.v), T = (al + reach + 3) / Math.max(2, A.vcap[A.idx] - B.v) + 1;
      if (al > reach + 1.5 + over * over / 6 && (!this.ridesOn(B, B.s + B.v * T) || !this.#passClear(A, -A.bkOff, T) || !this.#roomPast(A, B, T))) { A.bkId = 0; A.bkLook = t + 2; return 0; }
      return A.bkOff;
    }
    if (t < (A.bkLook || 0) || A.park[A.idx] || A.rbArr[A.idx]) return 0;
    let B = null, bAl = 40;
    for (const C of this.cars) {
      if (!C.bike || C.v < 1 || Math.abs((A.deck || 0) - (C.deck || 0)) > 2.5) continue;
      const dx = C.x - A.x, dz = C.z - A.z, al = dx * A.fx + dz * A.fz;
      if (al > (A.L + C.L) / 2 && al < bAl && Math.abs(dx * A.fz - dz * A.fx) < 4 && C.fx * A.fx + C.fz * A.fz > 0.95) { B = C; bAl = al; }
    }
    if (!B) return 0;
    A.bkLook = t + 0.4; // (the look below is the dear part)
    const f = this.#pathFrame(A, B.x, B.z, 45), vA = A.vcap[A.idx];
    if (!f || f.lat < -0.3 || vA < B.v + 2) return 0;
    if (f.al > (A.L + B.L) / 2 + 8 + 2.5 * Math.max(0, A.v - B.v)) return 0; // not yet: out from well back is a long way on the wrong side
    const out = (A.W + B.W) / 2 + BIKE_GAP - f.lat;
    if (out < 0.05 || out > 2.9) return 0; // room as I am; or it is out in the lane, for a junction
    let last = f.al; // the furthest of a close group: they are passed in one go, so that is what has to fit
    for (let more = true; more;) {
      more = false;
      for (const C of this.cars) {
        if (!C.bike || C === B || C.fx * A.fx + C.fz * A.fz < 0.7 || Math.abs((A.deck || 0) - (C.deck || 0)) > 2.5) continue;
        const g = this.#pathFrame(A, C.x, C.z, 70);
        if (g && g.lat > -0.3 && g.lat < 5 && g.al > last + 0.1 && g.al < last + A.L + 14) { last = g.al; more = true; }
      }
    }
    const T = (last + (A.L + B.L) / 2 + 3) / Math.max(2, vA - B.v) + 2.5, end = A.s + last + B.v * T + 20, bEnd = B.s + B.v * T + 8;
    if (A.evI < A.ev.length && A.ev[A.evI].s < end) return 0;
    if (end > A.ps[A.n - 1] || (B.evI < B.ev.length && B.ev[B.evI].s < bEnd + 15)) return 0;
    for (let j = A.idx, h0 = null; j < A.n - 2 && A.ps[j] < end; j += 2) {
      if (A.park[j] || A.opp[j] || A.vcap[j] < B.v + 2) return 0;
      const h = Math.atan2(A.px[j + 2] - A.px[j], A.pz[j + 2] - A.pz[j]); h0 ??= h;
      if (Math.cos(h - h0) < 0.94) return 0; // a bend of 20 degrees
    }
    if (!this.ridesOn(B, bEnd)) return 0;
    const w = this.net.nearest(A.x, A.z, 8)?.way;
    if (!w || w.rb || Math.abs(this.net.laneOffset(w, 1)) - out - A.W / 2 < 0.3 - w.halfW) return 0; // off the far side of the road
    if (!this.#roomPast(A, B, T, last) || !this.#passClear(A, out, T)) return 0;
    A.bkId = B.id; A.bkOff = -out; A.bkGap = 99;
    return A.bkOff;
  }
  /** whether cyclist B keeps to its kerb, going straight on, as far as `to` along its path: one about to move out or turn is not to be overtaken */
  ridesOn(B, to) {
    if (to > B.ps[B.n - 1]) return false;
    const k = B.kerb[B.idx] - 0.15;
    for (let j = B.idx; j < B.n - 2 && B.ps[j] < to; j++) {
      const x = B.px[j + 2] - B.px[j], z = B.pz[j + 2] - B.pz[j];
      if (B.kerb[j] < k || x * B.fx + z * B.fz < 0.87 * len(x, z)) return false; // (30 degrees: a turn, or a bend too tight to pass on)
    }
    return true;
  }
  /**
   * Room to come back in once past B (and the group in front of it, the furthest `last` m along my path):
   * no car between us, nor one so close beyond that it would still be there in T seconds. Along my path,
   * not straight ahead: on a bend the car in front of the cyclist is off to one side.
   */
  #roomPast(A, B, T, last = null) {
    const b = this.#pathFrame(A, B.x, B.z, 45)?.al; if (b == null) return false;
    const far = last ?? b;
    const inWay = (C) => {
      if (C.fx * A.fx + C.fz * A.fz < 0 || Math.abs((A.deck || 0) - (C.deck || 0)) > 2.5 || Math.hypot(C.x - A.x, C.z - A.z) > 80) return false;
      const g = this.#pathFrame(A, C.x, C.z, 90);
      if (!g || g.al <= A.L / 2 || Math.abs(g.lat) > 4) return false;
      return g.al < b || g.al - far + (C.v - B.v) * T - (C.L || 4.2) / 2 < A.L + 5;
    };
    if (this.me.x != null && inWay(this.me)) return false; // (the player counts: not cut in on either)
    return !this.cars.some((C) => C !== A && !C.bike && inWay(C));
  }
  /** a cyclist in the middle of the lane, or about to take it: not one to draw level with, however wide the road */
  #movingOut(B) {
    const k = B.kerb[B.idx], end = B.s + 8 + B.v * 4;
    if (k < 0.2) return true;
    for (let j = B.idx + 1; j < B.n && B.ps[j] < end; j++) if (B.kerb[j] < k - 0.15) return true;
    return false;
  }
  /** the id of a cyclist other than B, going my way, beside me or up to d m ahead; 0 for none */
  #nextBike(A, B, d) {
    for (const C of this.cars) {
      if (!C.bike || C === B || C.fx * A.fx + C.fz * A.fz < 0.9 || Math.abs((A.deck || 0) - (C.deck || 0)) > 2.5) continue;
      const dx = C.x - A.x, dz = C.z - A.z, al = dx * A.fx + dz * A.fz, lat = dx * A.fz - dz * A.fx;
      if (al > -(A.L + C.L) / 2 && al < d && lat > 0 && lat < 5) return C.id;
    }
    return 0;
  }
  /** nobody, the player included, in the strip to the right of my path or getting to it within T seconds (out: how far I move over) */
  #passClear(A, out, T) {
    const vA = Math.max(A.v, A.vcap[A.idx]);
    const blocks = (x, z, fx, fz, v, bike) => {
      const dx = x - A.x, dz = z - A.z, d = len(dx, dz), far = (v + vA) * (T + 1) + 5;
      if (d > far) return false;
      let al = dx * A.fx + dz * A.fz, lat = dx * A.fz - dz * A.fx + A.nudge, dot = fx * A.fx + fz * A.fz;
      if (al > 10) {
        const f = this.#pathFrame(A, x, z, far); if (!f) return false;
        const i = Math.min(A.n - 2, f.i), tx = A.px[i + 1] - A.px[i], tz = A.pz[i + 1] - A.pz[i], tl = len(tx, tz) || 1;
        al = f.al; lat = f.lat; dot = (fx * tx + fz * tz) / tl;
      }
      if (lat > -1.2 || lat < (bike ? -out - (A.W + 0.6) / 2 - 0.7 : -6)) return false; // (a cyclist at the far kerb can be passed, with room)
      if (dot > 0.3) return al > -9 ? al < 12 : -al / Math.max(0.1, v - vA) < 4; // going my way: beside me, or coming up fast
      return dot < -0.3 && al > -4;
    };
    for (const C of this.cars) if (C !== A && Math.abs((A.deck || 0) - (C.deck || 0)) <= 2.5 && blocks(C.x, C.z, C.fx, C.fz, C.v, C.bike)) return false;
    const me = this.me;
    return !(me.x != null && me.hx != null && Math.abs((A.deck || 0) - (me.deck || 0)) <= 2.5 && blocks(me.x, me.z, me.hx, me.hz, me.v, false));
  }

  /** interpolated deck height along a car's path at its current s */
  #carDeck(A) {
    if (!A.pdeck || A.n <= 1) return 0;
    const i0 = Math.max(0, Math.min(A.n - 2, A.idx)), i1 = i0 + 1;
    const span = A.ps[i1] - A.ps[i0];
    const f = span > 1e-5 ? Math.max(0, Math.min(1, (A.s - A.ps[i0]) / span)) : 0;
    return A.pdeck[i0] + (A.pdeck[i1] - A.pdeck[i0]) * f;
  }
  #pedDeck(p) { return p.way?.hasDeck ? this.net.deckAt(p.way, p.s) : 0; }
  /** position and heading from s: on the polyline, facing a pursuit point just ahead, eased kerbwards */
  #pose(A, dt) {
    const n = A.n, ps = A.ps, px = A.px, pz = A.pz, i = A.idx;
    const L = ps[i + 1] - ps[i], t = L > 0 ? Math.min(1, (A.s - ps[i]) / L) : 0;
    A.x = px[i] + (px[i + 1] - px[i]) * t; A.z = pz[i] + (pz[i + 1] - pz[i]) * t;
    A.deck = this.#carDeck(A);
    // the pursuit point is close (1.5 m + 0.1 s): the body follows the bend instead of snapping round
    // at the points, and a longer look would swing the nose across the next lane on tight bends
    const target = A.s + 1.5 + 0.1 * A.v;
    let j = Math.max(A.aim, i + 1);
    while (j < n - 1 && ps[j] < target) j++;
    A.aim = j;
    const hx = px[j] - A.x, hz = pz[j] - A.z;
    if (hx * hx + hz * hz > 0.04) { A.heading = Math.atan2(hx, hz); A.fx = Math.sin(A.heading); A.fz = Math.cos(A.heading); }
    // the sideways ease towards the kerb, at a walking pace, off the lane centre to the left
    const dn = A.nudgeT - A.nudge, rate = 0.8 * dt;
    A.nudge += dn > rate ? rate : dn < -rate ? -rate : dn;
    if (A.nudge) { A.x += A.fz * A.nudge; A.z -= A.fx * A.nudge; }
  }
  /** does A's new box overlap some car more than its old box (at ox, oz facing ofx, ofz) did? Its id, else 0 (any: any overlap at all) */
  #worse(A, ox, oz, ofx, ofz, any = false) {
    const cars = this.cars;
    for (let b = 0; b < cars.length; b++) {
      const B = cars[b];
      if (B === A || Math.abs((A.deck || 0) - (B.deck || 0)) > 2.5 || Math.abs(B.x - A.x) > 7 || Math.abs(B.z - A.z) > 7) continue;
      const next = boxDepth(A.x, A.z, A.fx, A.fz, A.L, A.W, B);
      if (next > 0 && (any || next > boxDepth(ox, oz, ofx, ofz, A.L, A.W, B) + 1e-4)) return B.id;
    }
    return 0;
  }
  /** is A's box touching the player's car? */
  #overPlayer(A) {
    const me = this.me;
    if (me.x == null || !me.L || Math.abs((A.deck || 0) - (me.deck || 0)) > 2.5 || Math.abs(me.x - A.x) > 7 || Math.abs(me.z - A.z) > 7) return false;
    return boxDepth(A.x, A.z, A.fx, A.fz, A.L, A.W, { x: me.x, z: me.z, fx: me.hx, fz: me.hz, L: me.L, W: me.W }) > 0;
  }
  /** can A drive the next 10 m of its path without its box touching B's box where B stands? */
  #clearPast(A, B) {
    const ps = A.ps, px = A.px, pz = A.pz, n = A.n;
    let i = A.idx;
    for (let d = 0.5; d <= 10; d += 0.75) {
      const s = A.s + d;
      while (i < n - 2 && ps[i + 1] <= s) i++;
      if (s > ps[n - 1]) break;
      const t = Math.min(1, (s - ps[i]) / ((ps[i + 1] - ps[i]) || 1));
      const x = px[i] + (px[i + 1] - px[i]) * t, z = pz[i] + (pz[i + 1] - pz[i]) * t;
      const j = Math.min(n - 1, i + 2), k = Math.max(0, i - 1);
      let fx = px[j] - px[k], fz = pz[j] - pz[k]; const fl = len(fx, fz) || 1; fx /= fl; fz /= fl;
      if (boxDepth(x, z, fx, fz, A.L, A.W, B) > 0) return false;
    }
    return true;
  }
  /**
   * Does a body (centre x, z, facing bfx, bfz, half length hl, half width hw) reach into the strip
   * my body sweeps along my path ahead? Measured at each path point against the path's direction
   * there, so a car I'll pass alongside once round a corner isn't "in my way" now. Returns the arc
   * length of the first such point (and its half-extent along my path in this.ext), else -1.
   */
  #onPath(A, x, z, bfx, bfz, hl, hw, margin, chord, maxS) {
    const ps = A.ps, px = A.px, pz = A.pz, n = A.n, half = A.W / 2 + margin, big = half + hl + hw;
    // the path is never shorter than the straight line, so start where it could first come close
    let i = this.#idxAt(A, A.s + Math.max(0, chord - big - 2));
    if (i <= A.idx) i = A.idx + 1;
    for (; i < n; i++) {
      if (ps[i] > maxS) return -1;
      const dx = px[i] - x, dz = pz[i] - z, d2 = dx * dx + dz * dz;
      if (d2 >= big * big) continue;
      const j = i + 1 < n ? i + 1 : i, k = i - 1;
      let tx = px[j] - px[k], tz = pz[j] - pz[k]; const tl = len(tx, tz) || 1; tx /= tl; tz /= tl;
      const c = Math.abs(tx * bfx + tz * bfz), sn = Math.abs(tx * bfz - tz * bfx);
      const thr = half + hl * sn + hw * c;
      if (d2 < thr * thr) { this.ext = hl * c + hw * sn; return ps[i]; }
    }
    return -1;
  }
  #idxAt(A, s) {
    const ps = A.ps; let lo = A.idx, hi = A.n - 1;
    if (s <= ps[lo]) return lo;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ps[m] <= s) lo = m; else hi = m - 1; }
    return lo;
  }
  /**
   * Do A's and B's paths cross in the next ~40 m, and does B get there first? Returns how far
   * along A the crossing is if A should wait, else -1. B held short of the crossing (lights, a
   * give-way, a queue) makes no claim; a tie goes to the lower id so two cars never both wait.
   */
  #yieldTo(A, B, look) {
    // my path every 1.5 m against theirs every 3 m: anything that brings the two lane centres within
    // 2.2 m is a conflict (crossing, merging, or a carriageway split that pinches two lanes together)
    const DA = Math.min(look, 40), DB = 40, R2 = 4.84;
    const n = A.n, m = B.n;
    for (let i = A.idx + 1; i < n && A.ps[i] - A.s <= DA; i++) {
      const ax = A.px[i], az = A.pz[i];
      const ex = ax - B.x, ez = az - B.z;
      if (ex * ex + ez * ez > (DB + 4) * (DB + 4)) continue;
      for (let j = B.idx + 1; j < m && B.ps[j] - B.s <= DB; j += 2) {
        if (A.pdeck && B.pdeck && Math.abs(A.pdeck[i] - B.pdeck[j]) > 2.5) continue;
        const dx = B.px[j] - ax, dz = B.pz[j] - az;
        if (dx * dx + dz * dz >= R2) continue;
        const dA = A.ps[i] - A.s, dB = B.ps[j] - B.s;
        if (dB - B.L / 2 > B.freeD + 1) return -1;
        if (B.v < 0.5 && B.stopT > 3) return -1; // parked up or stuck: it isn't coming
        const tA = dA / Math.max(A.v, 2), tB = dB / Math.max(B.v, 2);
        return tA > tB + 0.25 || (tA >= tB - 0.25 && A.id > B.id) ? dA : -1;
      }
    }
    return -1;
  }
  /** a car on the ring coming round to my entry (the gap test LessonRun.rbConflict makes) */
  #ringBusy(A, e) {
    const rb = e.rb, cars = this.cars;
    for (let b = 0; b < cars.length; b++) {
      const B = cars[b];
      if (B === A || B.lane.rb !== rb.id) continue;
      if (B.v < 0.3 && B.blockId === A.id) continue; // stopped for my nose: it can't come until I go
      const th = Math.atan2(B.z - rb.z, B.x - rb.x), R = len(B.x - rb.x, B.z - rb.z);
      let d = (e.thE - th) * rb.sense; d = ((d % TAU) + TAU) % TAU; // how far round it has to come to reach me
      const arc = d * R;
      if ((TAU - d) * R < B.L / 2 + 3) return true; // just past my entry, still across it
      if (B.v < 0.3 && arc > B.L / 2 + 2) continue; // queued round the ring, not coming: I can go in front
      if (arc < Math.max(12, B.v * 3.2)) return true;
    }
    // the player's car on the ring has priority too (it isn't in this.cars)
    return this.#meComing(A, e, 3.2);
  }
  /**
   * The learner coming round the ring to my entry within about `secs`, or driving onto the ring on
   * an arm upstream of mine. Counted only once it was on the ring, a learner joining from the arm on
   * my right did not exist until it was in front of me: I pulled out as it came on, into its side.
   */
  #meComing(A, e, secs) {
    const me = this.me, rb = e.rb;
    if (me.x == null || me.v < 1) return false;
    const R = len(me.x - rb.x, me.z - rb.z);
    let d = (e.thE - Math.atan2(me.z - rb.z, me.x - rb.x)) * rb.sense; d = ((d % TAU) + TAU) % TAU;
    if (R < rb.r + 0.5 && R > (rb.island ?? 0) - 0.5) return (TAU - d) * R < 5 || d * R < Math.max(12, me.v * secs);
    // not on it yet: coming in towards it, close, on another arm (on mine it is behind me, waiting its turn)
    if (R > rb.r + 15 || me.v < 2 || A.fx * me.fx + A.fz * me.fz > 0.7) return false;
    if ((me.fx * (rb.x - me.x) + me.fz * (rb.z - me.z)) / R < 0.5) return false;
    const ring = d * (rb.r + (rb.island ?? 0)) / 2;
    const coming = ring > 4 && ring + R - rb.r < Math.max(12, me.v * secs);
    if (coming) this.stats.meJoining = (this.stats.meJoining || 0) + 1;
    return coming;
  }
  /** is (x, z), facing (fx, fz), going round ring rb (on it, and facing along it, not across it)? */
  #circulating(rb, x, z, fx, fz) {
    const R = len(x - rb.x, z - rb.z);
    if (R > rb.r + 0.5 || R < (rb.island ?? 0) - 0.5) return false;
    const th = Math.atan2(z - rb.z, x - rb.x);
    return (fx * -Math.sin(th) + fz * Math.cos(th)) * rb.sense > 0.6;
  }
  /**
   * Something on the main road coming to this junction (moving, within r m or 5.5 s, not itself
   * giving way here). With `yaw`, only traffic coming the other way counts (a right turn's view).
   */
  #majorBusy(A, e, r, yaw = null) {
    if (this.#busyAt(A, e, e.nx, e.nz, e.node, r, yaw)) return true;
    // a second junction this one line also answers for (net.js merges the pair when there is no room
    // to wait between them): its main road has to be clear as well
    return !!e.node2 && this.#busyAt(A, e, e.nx2, e.nz2, e.node2, r, yaw);
  }
  /**
   * Is stopped car B, through its queue, waiting on A? Following blockId: B behind C behind ... behind A.
   * Giving way to such a car is a loop nobody can break -- on Driveuk a car held at a staggered
   * crossroads gave way to a car standing in the box, which was queued behind the car that was
   * itself waiting on the one giving way, and a forty-car queue stood for the whole watchdog.
   * A car whose plan says go but whose move is refused, every frame, for pushing into the one giving
   * way (bumpId) is waiting on it too: #plan clears blockId, so the chain broke there, and a car held
   * at its line gave way for good to a car queued behind one pinned against its own nose (Manchester seed 1).
   */
  #waitsOn(B, A) {
    if (B.blockedByMe && this.#meWaitsFor(A)) return true; // ...or for the player, who is waiting for A
    // The next car along the chain: the one it is standing at a give-way line FOR, or else the one it
    // is queued behind or pushing into. A car held at its line is waiting on the car it gives way to
    // as surely as a queued car waits on the one in front, and until that link was followed two cars
    // crossing a big junction from opposite corners, each standing on the node the other had to give
    // way at, waited on each other for good with a queue up every arm (Liverpool seed 3, the East
    // Lancashire Road at Stopgate Lane: neither had a car in front of it, so neither chain led anywhere).
    const next = (C) => (C.held && C.busyBy > 0 ? C.busyBy : C.blockId || C.bumpId);
    for (let k = 0, id = next(B); id > 0 && k < 30; k++) {
      if (id === A.id) return true;
      const C = this.byId?.get(id) ?? this.cars.find((c) => c.id === id);
      if (!C || C.v >= 0.3) return false;
      if (C.blockedByMe && this.#meWaitsFor(A)) return true;
      id = next(C);
    }
    return false;
  }
  /**
   * Is the player standing waiting for A? Nobody can ask it, so it is read off the road: once the
   * player has stood a few seconds, it is waiting for any standing car whose body is close in front
   * of it, and for whoever that car is queued behind.
   * The two ring-breakers (#waitsOn, #gridlocked) follow a chain of cars each waiting for the next,
   * and both stopped dead at a car waiting for the player -- so a ring with the player in it was
   * never seen as one. In Driving City's big signalled junctions that is the ring that forms: the
   * learner stands behind a car crossing its nose, that car gives way to one queued behind the
   * learner, and all of them stood for the two-minute watchdog (Liverpool seed 4 at the East
   * Lancashire Road; the Guildford to Herne Bay drive, seed 1, at Stoke Road and Ladymead).
   */
  #meWaitsFor(A) {
    const me = this.me;
    if (me.x == null || me.hx == null || me.v >= 0.3 || !(me.stillT > 3)) return false;
    if (this.meWaitT !== this.clock) { // once a frame
      this.meWaitT = this.clock;
      const set = (this.meWait ||= new Set());
      set.clear();
      for (const C of this.cars) {
        if (C.v >= 0.3) continue;
        const dx = C.x - me.x, dz = C.z - me.z, al = dx * me.hx + dz * me.hz;
        if (al <= 0 || al > 9 + C.L / 2 || Math.abs(dx * me.hz - dz * me.hx) > 5) continue;
        for (let k = 0, X = C; X && X.v < 0.3 && !set.has(X.id) && k < 12; k++) { set.add(X.id); const id = X.blockId || X.bumpId; X = id > 0 ? this.#byId(id) : null; }
      }
    }
    return this.meWait.has(A.id);
  }
  /** where (x, z) lies across my path (+ = left of it), at the path's nearest point within d m ahead of s */
  #pathLat(A, x, z, s, d) {
    const px = A.px, pz = A.pz, ps = A.ps, n = A.n;
    let best = Infinity, lat = 0;
    for (let i = A.idx; i < n - 1 && ps[i] <= s + d; i++) {
      const ax = px[i], az = pz[i], tx = px[i + 1] - ax, tz = pz[i + 1] - az, L2 = tx * tx + tz * tz;
      if (L2 < 1e-6) continue;
      const k = Math.max(0, Math.min(1, ((x - ax) * tx + (z - az) * tz) / L2)), qx = ax + tx * k - x, qz = az + tz * k - z, d2 = qx * qx + qz * qz;
      if (d2 < best) { best = d2; lat = ((x - ax) * tz - (z - az) * tx) / Math.sqrt(L2); }
    }
    return lat;
  }
  /** nobody coming the other way within r m ahead on my right (the lane I would pass a parked car in), nor alongside there */
  /** a car standing in my own lane within d m ahead */
  #queueAhead(A, d) {
    for (const B of this.cars) {
      if (B === A || B.v > 1) continue;
      const dx = B.x - A.x, dz = B.z - A.z, al = dx * A.fx + dz * A.fz, lat = dx * A.fz - dz * A.fx;
      if (al > 0 && al < d && Math.abs(lat - A.nudge) < 1.3) return true;
    }
    return false;
  }
  #oppositeClear(A, r) {
    // The lane I would pass in: the strip a lane's width to my right. The car ahead of me in MY lane
    // is not in it (a queue behind a parked learner could never pass at all, each car seeing the one
    // in front as "alongside"), and a car coming the other way blocks me by the time it will take to
    // reach me, not by a fixed distance: a stream at 8 m/s passing 20 m off is a gap, 50 m off is not.
    const v = A.v;
    const blocks = (al, lat, facing, Bv) => {
      if (lat > -1.2 || lat < -5.5) return false;
      if (al > -8 && al < 14) return true; // alongside or just ahead, whichever way it faces
      return al >= 14 && al < r + Bv * 6 && facing < -0.3 && al / (Bv + v + 0.5) < 7; // coming towards me, here within 7 s
    };
    for (const B of this.cars) {
      if (B === A) continue;
      const dx = B.x - A.x, dz = B.z - A.z, al = dx * A.fx + dz * A.fz, lat = dx * A.fz - dz * A.fx;
      if (blocks(al, lat, B.fx * A.fx + B.fz * A.fz, B.v)) return false;
      // ...and measured along my path, which a straight line from my bonnet is not where the road
      // bends: on the curve of Longford Road a car coming the other way a hundred metres off lay
      // twenty-six metres to one side of my heading, never "in the lane I would pass in", and I
      // pulled out round a learner at its pull-up into it -- the two of us then stood nose to nose
      // with the oncoming queue behind it for most of a minute (Coventry seed 6).
      if (dx * dx + dz * dz > (r + B.v * 6 + 10) ** 2) continue;
      const f = this.#pathFrame(A, B.x, B.z, r + B.v * 6 + 10);
      if (f) { const i = Math.min(A.n - 2, f.i), tx = A.px[i + 1] - A.px[i], tz = A.pz[i + 1] - A.pz[i], tl = Math.hypot(tx, tz) || 1; if (blocks(f.al, f.lat, (B.fx * tx + B.fz * tz) / tl, B.v)) return false; }
    }
    return true;
  }
  /** where (x, z) lies along my path (metres ahead of me, at its nearest point within d m) and across it (+ = left), or null */
  #pathFrame(A, x, z, d) {
    const px = A.px, pz = A.pz, ps = A.ps, n = A.n;
    let best = Infinity, out = null;
    for (let i = A.idx; i < n - 1 && ps[i] <= A.s + d; i++) {
      const ax = px[i], az = pz[i], tx = px[i + 1] - ax, tz = pz[i + 1] - az, L2 = tx * tx + tz * tz;
      if (L2 < 1e-6) continue;
      const k = Math.max(0, Math.min(1, ((x - ax) * tx + (z - az) * tz) / L2)), qx = ax + tx * k - x, qz = az + tz * k - z, d2 = qx * qx + qz * qz;
      if (d2 < best) { best = d2; const L = Math.sqrt(L2); out = { i, al: ps[i] + k * L - A.s, lat: ((x - ax) * tz - (z - az) * tx) / L }; }
    }
    return out && best < 64 ? out : null; // (more than 8 m off my path: on another road)
  }
  /** anyone coming the other way who is in, or will reach, the stretch dFrom..dTo ahead of A before A is through it */
  #oncomingThrough(A, obstacle, dFrom, dTo) {
    // in the run already, or will reach it before I am through (my time to clear it, at a few
    // metres a second at the least, against its time to reach the far end)
    const mine = (dTo + 8) / Math.max(A.v, 4) + 1.5;
    // moving cars only: one standing in its own lane beside the run is no reason to wait, and
    // waiting on one that was itself waiting on this queue closed a ring round Driveuk's crossroads
    // Nor one shuffling forward in a queue beside the run: it is passed at a crawl like one standing.
    // Counted as coming, each car that crept a length held the car at the run again, whose own
    // queue stood back across the crossroads the oncoming queue was waiting to enter (Birmingham
    // seed 6: sixty cars where Woodthorpe Road meets Alcester Road South, none of them able to move).
    const test = (x, z, fx, fz, v) => {
      if (v < 0.5 || fx * A.fx + fz * A.fz > -0.5) return false; // not oncoming, or not coming
      const dx = x - A.x, dz = z - A.z, al = dx * A.fx + dz * A.fz, lat = Math.abs(dx * A.fz - dz * A.fx);
      if (lat > 4.5 || al < dFrom - 6) return false;
      return al < dTo + 8 ? v >= QUEUE_V : (al - dTo) / v < mine;
    };
    for (const B of this.cars) if (B !== A && Math.abs((A.deck || 0) - (B.deck || 0)) <= 2.5 && test(B.x, B.z, B.fx, B.fz, B.v)) return true;
    const me = this.me;
    if (obstacle && me.x != null && me.hx != null && Math.abs((A.deck || 0) - (me.deck || 0)) <= 2.5 && test(me.x, me.z, me.hx, me.hz, me.v)) return true;
    return false;
  }
  /** the car ahead (last frame's) is inside the junction d m ahead, or not far enough past it for me to clear the box (`across`: the junction's own length, round a ring) */
  #exitBlocked(A, d, across = 0) {
    if (!EXIT_CLEAR) return false;
    return A.freeD < d + 14 + across + A.L && A.blockId > 0 && (this.cars.find((c) => c.id === A.blockId)?.v ?? 9) < 2;
  }
  #busyAt(A, e, nx, nz, nodeId, r, yaw, atLights = false) {
    const ox = yaw == null ? 0 : Math.sin(yaw), oz = yaw == null ? 0 : Math.cos(yaw);
    // Patience runs out. A driver who has stood at the line for 20 s takes a smaller gap than the
    // 5.5 s they wanted at first, and after 40 s a smaller one still; the stream then eases off for
    // them, as #yieldTo makes it. Held to the full gap for ever, a car at a mini roundabout whose
    // other arm fed it a car every four seconds never moved at all, and the learner stood behind it
    // for the two-minute watchdog (Birmingham seed 4, Wheelers Lane). Not for the player's car:
    // nobody pulls out on the learner because they are tired of waiting.
    // Sooner at a mini roundabout, where nobody has the major road and the arms take turns: at 20 and
    // 40 s there too, each car of a queue on Warstock Lane stood its 40 s at the double mini roundabout
    // while the other arms streamed through, and the learner fourth in that queue lost four minutes
    // (Birmingham seed 4 again).
    const mini = e.kind === 'mini';
    const waited = A.giveT != null ? (this.clock || 0) - A.giveT : 0, k = waited > (mini ? 16 : 40) ? 0.35 : waited > (mini ? 8 : 20) ? 0.6 : 1;
    const cars = this.cars, r2 = r * r * k * k;
    for (let b = 0; b < cars.length; b++) {
      const B = cars[b];
      if (B === A || B.minorNode === nodeId || B.minorNode2 === nodeId || Math.abs((A.deck || 0) - (B.deck || 0)) > 2.5) continue; // itself giving way here, at this node or at the one its own line answers for
      if (B.v < 0.3 && this.#waitsOn(B, A)) continue; // it's waiting for me to get my nose out of its way, or queued behind someone who is
      if (yaw != null && B.fx * ox + B.fz * oz > -0.5) continue; // not oncoming
      if (atLights && B.held && B.ev[B.evI]?.kind === 'lights') continue; // standing at its own red light
      const dx = nx - B.x, dz = nz - B.z, d2 = dx * dx + dz * dz, rr = B.v * 5.5 * k; // or within 5.5 s (less, once patience has gone)
      if (d2 > r2 && d2 > rr * rr) continue;
      if ((B.v < 1.5 || B.held) && d2 > 144) continue; // stopped or held away from the mouth: not coming
      if (B.v < 0.3 && B.stopT > 3 && d2 > 16) continue; // standing in a queue on the main road, not coming (else a queue across the mouth never lets anyone out)
      // Stopped at its own give-way line, out of the mouth: not coming either. It is held, so its
      // stopT never grows and the queue test above never lets it go; and when its own line is at the
      // next junction along, the two cars each wait for the other for ever. On the Kent mock test this
      // held a car at a give-way for the whole two-minute watchdog with fourteen cars queued behind it,
      // giving way to a car 10 m off that was itself giving way. If it pulls out, it is moving and
      // counts again on the next frame.
      if (B.v < 0.3 && B.held && B.minorNode && B.minorNode !== nodeId && d2 > 16) continue;

      if (dx * B.fx + dz * B.fz < -2) continue; // past the junction, going away
      A.busyBy = B.id; // diagnostic: who it is giving way to (lesson-check's stall chain prints it)
      return true;
    }
    // the player coming along the main road (not behind me on my own road, nor waiting at this junction)
    const me = this.me;
    if (me.x != null && me.v > 1.5 && Math.abs((A.deck || 0) - (me.deck || 0)) <= 2.5 && A.fx * me.fx + A.fz * me.fz < 0.7 && (yaw == null || me.fx * ox + me.fz * oz <= -0.5)) {
      const dx = nx - me.x, dz = nz - me.z, d2 = dx * dx + dz * dz, rr = me.v * 5.5;
      if ((d2 <= r * r || d2 <= rr * rr) && dx * me.fx + dz * me.fz > -2) { A.busyBy = 'me'; return true; }
    }
    return false;
  }

  // ---------- cars: move ----------
  #move(A, dt) {
    const dv = A.want - A.v;
    const acc = A.bike ? 1.1 : ACCEL;
    A.v += dv > acc * dt ? acc * dt : dv < -MAX_BRAKE * dt ? -MAX_BRAKE * dt : dv;
    if (A.v < 0) A.v = 0;
    if (A.stun > 0) A.stun -= dt;
    if (A.passT > 0) A.passT -= dt;
    A.stunned = A.stun > 0;
    const n = A.n, ps = A.ps;
    // where I am now, to come back to if the move would push me into someone
    const os = A.s, oi = A.idx, oa = A.aim, ox = A.x, oz = A.z, oh = A.heading, ofx = A.fx, ofz = A.fz, on = A.nudge;
    let back = 0;
    if (A.backUp > 0 && dt > 0) { // reversing out of a jam, slowly
      back = Math.min(A.backUp, 1.4 * dt, A.s);
      A.s -= back; A.v = 0;
      while (A.idx > 0 && ps[A.idx] > A.s) A.idx--;
      A.aim = A.idx + 1;
    }
    if (A.v > 1) A.noRoom = false;
    A.s = Math.min(A.s + A.v * dt, ps[n - 1]);
    while (A.idx < n - 2 && ps[A.idx + 1] <= A.s) A.idx++;
    this.#pose(A, dt);
    // last resort: never move deeper into another car's box (the rules above should keep clear anyway)
    // squeezing: carry on until clear of every car and the player, then back to the normal rules
    if (A.ghost > 0) A.ghost = this.#worse(A, A.x, A.z, A.fx, A.fz, true) || this.#overPlayer(A) ? Math.max(A.ghost, 0.5) : A.ghost - dt;
    const bumped = dt > 0 && (A.v > 0 || back > 0) && !(A.ghost > 0) ? this.#worse(A, ox, oz, ofx, ofz) : 0;
    A.bumpId = bumped; // (kept through the next #plan, which clears blockId: #waitsOn follows it)
    if (bumped) {
      A.s = os; A.idx = oi; A.aim = oa; A.x = ox; A.z = oz; A.heading = oh; A.fx = ofx; A.fz = ofz; A.nudge = on; A.v = 0;
      A.freeD = 0; A.blockId = bumped; // so others know I'm going nowhere, and who for
      if (back > 0) { A.backUp = 0; A.noRoom = true; } // no room behind
    } else if (back > 0) {
      A.backUp -= back;
      while (A.evI > 0 && A.ev[A.evI - 1].s > A.s + A.L / 2) A.ev[--A.evI].go = false; // back behind a line: look again
    }
    const i = A.idx;
    // lines the front has crossed
    const front = A.s + A.L / 2;
    while (A.evI < A.ev.length && A.ev[A.evI].s <= front) {
      const e = A.ev[A.evI++];
      // over a line where I give way (onto a ring, out of a side road, a right turn across the
      // oncoming lane): until I am through the junction, a meeting with the learner is my fault
      if (!e.signalled && (e.kind === 'rb' || e.kind === 'emerge' || e.kind === 'cross' || e.kind === 'mini' || e.kind === 'right')) { A.yieldS = e.s; A.yieldRing = e.kind === 'rb'; A.yieldRb = e.kind === 'rb' ? e.rb : null; }
      if (e.kind === 'lights' && !(A.lastGroup === e.group && e.s - A.lastGroupS < 90)) { A.lastGroup = e.group; A.lastGroupS = e.s; }
      if (this.onEvent) this.onEvent('line', A, e);
    }
    // on a ring: its id and where round it I am (fraction of a turn in circulation order)
    const rb = A.rbArr[i];
    if (rb) { A.lane.rb = rb.id; const u = (Math.atan2(A.z - rb.z, A.x - rb.x) * rb.sense) / TAU; A.u = u - Math.floor(u); }
    else { A.lane.rb = null; A.u = A.s; }
    A.pos.set(A.x, 0, A.z);
    // waiting at a line is not being stuck; nor is creeping a metre or two and stopping again, which
    // is what a car does nose to nose with the learner -- reset only once it has got somewhere, or
    // the gridlock rules that count on stopT never fire and the pair sit for the whole watchdog
    if (A.v < 0.3) { if (!A.held) A.stopT += dt; if (A.stopS == null) A.stopS = A.s; }
    else if (A.v > 1 && (A.stopS == null || A.s - A.stopS > 3)) { A.stopT = 0; A.stopS = null; }
  }

  #meshes(dt, cam) {
    for (const c of this.cars) {
      const m = c.mesh; if (!m) continue;
      const near = len(c.x - cam.x, c.z - cam.z) < HIDE;
      m.visible = near;
      if (!near) continue;
      // Anchor height continuity to this car's own path deck height rather than stale mesh.position.y
      // (a car returning from beyond HIDE = 420 m otherwise fed a stale height into deckNear and fell/warped).
      let y = 0;
      if (this.groundY) {
        let deckHint = 0;
        if (c.pdeck && c.n > 1) {
          const i0 = Math.max(0, Math.min(c.n - 2, c.idx)), i1 = i0 + 1;
          const span = c.ps[i1] - c.ps[i0];
          const frac = span > 1e-5 ? Math.max(0, Math.min(1, (c.s - c.ps[i0]) / span)) : 0;
          deckHint = c.pdeck[i0] + (c.pdeck[i1] - c.pdeck[i0]) * frac;
        }
        const terrY = this.groundY(c.x, c.z, null);
        y = this.groundY(c.x, c.z, terrY + deckHint);
      }
      m.position.set(c.x, y, c.z);
      m.rotation.y = c.heading;
      if (this.gradeAt) {
        // YXZ so pitch turns about the car's own (already yawed) axis: nose up on a climb
        m.rotation.order = 'YXZ';
        m.rotation.x = -Math.atan(this.gradeAt(c.x, c.z, c.heading, m.position.y));
      }
      const { wheels, wheelR, lights } = c.model;
      const dh = c.prevH != null ? Math.atan2(Math.sin(c.heading - c.prevH), Math.cos(c.heading - c.prevH)) : 0;
      const targetSteer = dt > 0.001 ? THREE.MathUtils.clamp((dh / dt) * 0.45, -0.48, 0.48) : 0;
      c.steerVis = (c.steerVis || 0) + (targetSteer - (c.steerVis || 0)) * Math.min(1, dt * 10);
      if (wheels) for (const w of wheels) {
        w.spin.rotation.x += (w.spinSign ?? 1) * (c.v / (wheelR || 0.35)) * dt;
        if (w.front) w.pivot.rotation.y = c.steerVis;
      }
      c.model.animate?.(c.v, dt, c.steerVis); // a cyclist's legs, and the lean
      if (lights) {
        const braking = (c.prevV != null && (c.prevV - c.v) > 1.2 * dt) || (c.held && c.v < 1.2);
        lights.brake.visible = braking;
      }
      c.prevH = c.heading;
      c.prevV = c.v;
    }
    for (const p of this.peds) {
      const m = p.mesh; if (!m) continue;
      const near = len(p.x - cam.x, p.z - cam.z) < PED_HIDE;
      m.visible = near;
      if (!near) continue;
      const deckY = this.#pedDeck(p);
      const out = this.#pushOut(p.x, p.z, 0.42, deckY), px = out ? out.x : p.x, pz = out ? out.z : p.z;
      // Compute exact surface height directly from terrain + this pedestrian's own road deck
      // (feeding m.position.y + Y_PAVE back into deckNear ratcheted pavement pedestrians into the sky)
      const baseY = this.groundY ? this.groundY(px, pz, null) : 0;
      const targetKerbY = p.inRoad ? 0.02 : Y_PAVE;
      p.visKerbY = p.visKerbY == null ? targetKerbY : p.visKerbY + (targetKerbY - p.visKerbY) * Math.min(1, dt * 10);
      if (p.visHeading == null) p.visHeading = p.heading;
      else {
        const dh = Math.atan2(Math.sin(p.heading - p.visHeading), Math.cos(p.heading - p.visHeading));
        p.visHeading += dh * Math.min(1, dt * 8);
      }
      m.position.set(px, baseY + deckY + p.visKerbY, pz);
      m.rotation.y = p.visHeading;
      m.userData.animate?.(Math.min(p.speed, p.v * 1.2), dt);
    }
  }

  // ---------- spawning and recycling ----------
  #housekeep(dt) {
    const P = this.P, cars = this.cars;
    let heavy = false;
    for (let i = cars.length - 1; i >= 0; i--) {
      const A = cars[i], d = len(A.x - P.x, A.z - P.z);
      const end = A.s >= A.ps[A.n - 1] - 0.5;
      const jammed = A.stopT > 30 && A.noRoom && A.blockId && this.#byId(A.blockId)?.blockId === A.id; // nose to nose, no way back
      // a car that has reached the end of its route parks in the lane: in sight of the player it gets
      // a new destination (below); if that fails it goes after 20 s rather than block the road for good
      if (A.drop || d > (A.bike ? BIKE_DESPAWN : DESPAWN) || (d > UNSEEN && (end || A.stopT > STUCK || jammed)) || (A.s >= A.ps[A.n - 1] - 4 && A.stopT > 20)) {
        if (!end && (A.stopT > STUCK || jammed) && d <= DESPAWN) this.stats.watchdog++;
        this.#despawn(i, d);
        continue;
      }
      // nearly home and the player is about: carry on somewhere new rather than vanish in sight
      if (!heavy && !A.extTried && A.s > A.ps[A.n - 1] - 120 && d < 400) { A.extTried = true; heavy = true; if (this.#extend(A)) this.stats.extended++; }
    }
    this.spawnT -= dt;
    this.bikeT -= dt;
    if (!heavy && this.nBikes < this.maxBikes && this.bikeT <= 0) { this.bikeT = 0.5; heavy = true; this.#refreshCache(); this.#spawnCar(true); }
    if (!heavy && cars.length - this.nBikes < this.maxCars && this.spawnT <= 0) { this.spawnT = 0.06; this.#refreshCache(); this.#spawnCar(); }
    for (let i = this.peds.length - 1; i >= 0; i--) {
      const p = this.peds[i];
      if (p.dead || (len(p.x - P.x, p.z - P.z) > PED_DROP && p.state === 'walk')) { if (p.mesh) p.mesh.visible = false; this.peds.splice(i, 1); this.pedPool.push(p); }
    }
    this.pedT -= dt;
    if (this.peds.length < this.maxPeds && this.pedT <= 0) { this.pedT = 0.1; this.#refreshCache(); this.#spawnPed(); }
  }
  #byId(id) { for (const c of this.cars) if (c.id === id) return c; return null; }
  /** the layer (0 on the ground, 1 on a bridge...) of the road under a car going (fx, fz) at (x, z) */
  #layerAt(x, z, fx, fz) {
    let best = null, bd = Infinity;
    for (const { way, i } of this.net.grid.near(x, z, 12)) {
      const a = way.pts[i], b = way.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L = len(dx, dz) || 1;
      if (Math.abs((dx * fx + dz * fz) / L) < 0.8) continue; // not the road this car is driving along
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (L * L))), d = len(x - a[0] - dx * t, z - a[1] - dz * t);
      if (d < bd && d < way.halfW + 2) { bd = d; best = way; }
    }
    return best ? best.layer || (best.bridge ? 1 : 0) : 0;
  }
  /** the cars in a gridlock ring that A is part of, A first: stopped cars each waiting for the next;
   *  null when A's queue leads somewhere that will clear (a queue ends at someone waiting at a line) */
  #ring(A) {
    const ring = [A];
    let B = A;
    for (let k = 0; k < 16; k++) {
      // on to the car it is giving way to, when it is standing at a give-way line for one (see #waitsOn)
      const id = B.held && B.busyBy > 0 ? B.busyBy : B.blockId > 0 ? B.blockId : 0;
      B = id ? this.#byId(id) : null;
      if (!B || B.v > 0.3) return null;
      if (B === A) return ring;
      ring.push(B);
      if (B.blockedByMe && this.#meWaitsFor(A)) return ring; // the ring runs through the player (see #meWaitsFor)
      if (B.held && !(B.busyBy > 0)) return null; // at a light or a crossing: that changes by itself
    }
    return null;
  }
  #camD(C) { const c = this.cam || this.P; return len(C.x - c.x, C.z - c.z); }
  /**
   * Out of the player's sight: far off, or outside a cone of about 70 degrees either side of where the
   * camera looks (from the camera towards the player; the player's heading when they coincide, as in
   * the headless lesson check). Where a stuck car can be taken away without anyone seeing it vanish.
   */
  #unseen(C) {
    const c = this.cam || this.P, dx = C.x - c.x, dz = C.z - c.z, d = len(dx, dz);
    if (d > 150) return true;
    let fx = this.P.x - c.x, fz = this.P.z - c.z, f = len(fx, fz);
    if (f < 1) { if (this.me.hx == null) return false; fx = this.me.hx; fz = this.me.hz; f = 1; }
    return (dx * fx + dz * fz) / f < d * 0.34;
  }
  /** my path is out round parked cars within 3 m of the point al m ahead of me */
  #parkedAround(A, s, al) {
    if (!A.park) return false;
    for (let j = A.idx; j < A.n && A.ps[j] - s < al + 3; j++) if (A.ps[j] - s > al - 3 && A.park[j]) return true;
    return false;
  }
  /** the player stands on a road with a lane to overtake in: two-way, or one-way with two lanes or more; not a roundabout */
  #roomToPass() {
    const me = this.me;
    if (me.x == null || !this.net?.nearest) return false;
    const h = this.net.nearest(me.x, me.z, 8), w = h?.way;
    return !!w && !w.rb && (!w.oneway || (w.lanesF || 1) >= 2);
  }
  #despawn(i, d) {
    const A = this.cars[i];
    if (A.mesh) A.mesh.visible = false;
    A.lane.rb = null; A.v = 0;
    this.cars.splice(i, 1);
    if (A.bike) { this.nBikes--; this.bikePool.push(A); } else this.pool.push(A);
    this.stats.despawned++;
    if (this.onEvent) this.onEvent('despawn', A, d);
  }
  /** ways round the player to spawn on (cars, people), refreshed when the player moves 250 m */
  #refreshCache() {
    const P = this.P, kx = Math.floor(P.x / 250), kz = Math.floor(P.z / 250);
    if (this.cache.kx === kx && this.cache.kz === kz) return;
    const R = SPAWN_MAX + 250, x0 = P.x - R, x1 = P.x + R, z0 = P.z - R, z1 = P.z + R;
    const cars = [], peds = [], bikes = [];
    for (const b of this.boxes) {
      if (b.x1 < x0 || b.x0 > x1 || b.z1 < z0 || b.z0 > z1) continue;
      const w = b.way;
      if (!w.rb && w.cls !== 'service' && w.len > 70 && !w.outer) cars.push(w); // (not out on a ring road: see outerIds)
      if (!w.rb && w.cls !== 'service' && w.len > 70 && !this.bikeNo.has(w.id)) bikes.push(w);
      if (paveOk(w)) peds.push(w);
    }
    const cum = (list) => { const a = new Float64Array(list.length); let t = 0; list.forEach((w, i) => { t += w.len; a[i] = t; }); return a; };
    this.cache = { kx, kz, cars, carCum: cum(cars), peds, pedCum: cum(peds), bikes, bikeCum: cum(bikes) };
  }
  /** a random point on a random way of a list, weighted by length: [way, seg, s, x, z] */
  #pickOn(list, cum) {
    if (!list.length) return null;
    const r = this.rnd() * cum[cum.length - 1];
    let lo = 0, hi = cum.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < r) lo = m + 1; else hi = m; }
    const w = list[lo], s = this.rnd() * w.len, f = wayFrame(w, s, 0);
    return [w, f.i, s, f.x, f.z];
  }
  #nearNode(w, s, m) { // within m of a junction or road end along this way?
    for (let k = 0; k < w.nodes.length; k++) {
      if (!w.nodes[k]) continue;
      const nd = this.net.nodes.get(w.nodes[k]);
      if (nd && nd.kind !== 'via' && Math.abs(w.cum[k] - s) < m) return true;
    }
    return s < m || s > w.len - m;
  }
  #carNear(x, z, r) {
    for (const c of this.cars) if (Math.abs(c.x - x) < r && Math.abs(c.z - z) < r && len(c.x - x, c.z - z) < r) return true;
    return false;
  }
  /** a junction 1-3 km from (x, z) and at least 1 km from the player, so most cars leave by the 900 m rule */
  #pickDest(x, z) {
    const list = this.destNodes, P = this.P;
    for (let k = 0; k < 40; k++) {
      const n = list[Math.floor(this.rnd() * list.length)];
      const d = len(n.x - x, n.z - z);
      if (d < 1000 || d > 3000 || len(n.x - P.x, n.z - P.z) < 1000) continue;
      return n;
    }
    return null;
  }
  #spawnCar(bike = false) {
    const P = this.P, net = this.net, avoid = bike ? this.bikeAvoid : this.outerIds;
    for (let tries = 0; tries < 12; tries++) {
      const pick = bike ? this.#pickOn(this.cache.bikes, this.cache.bikeCum) : this.#pickOn(this.cache.cars, this.cache.carCum); if (!pick) return false;
      const [w, , s, x, z] = pick;
      const dp = len(x - P.x, z - P.z);
      if (dp < SPAWN_MIN || dp > (bike ? BIKE_SPAWN_MAX : SPAWN_MAX)) continue;
      if (this.#nearNode(w, s, 30) || this.#carNear(x, z, 30)) continue;
      const dest = this.#pickDest(x, z); if (!dest) continue;
      // one route per call: they cost a few milliseconds
      let route = null;
      try { route = net.route({ x, z, maxD: 10 }, dest.id, { avoid }); } catch { route = null; }
      const lp = route && route.ways.length ? net.lanePath(route) : null;
      if (!lp || lp.pts.length < 30 || route.ways[0].way !== w || len(lp.pts[0].x - P.x, lp.pts[0].z - P.z) < SPAWN_MIN) { this.stats.failed++; return false; }
      const A = bike ? this.bikePool.pop() || this.#newBike() : this.pool.pop() || this.#newCar();
      if (!A) { this.bikeT = 10; return false; }
      A.under = bike ? 0 : this.rnd() * 5;
      if (bike) A.cruise = BIKE_MIN + this.rnd() * (BIKE_MAX - BIKE_MIN);
      this.#setPath(A, lp, route, dest);
      // start at a speed that can still stop for the first line on the route (lights, a give-way)
      const first = A.ev.length ? A.ev[0].s - A.L / 2 : Infinity;
      A.v = Math.min(A.vcap[0] * 0.9, Math.sqrt(2 * STOP_BRAKE * Math.max(0, first - 3))); A.stun = 0; A.stopT = 0; A.extTried = false; A.lastGroup = null; A.lastGroupS = -1e9;
      A.held = false; A.freeD = Infinity; A.minorNode = 0; A.minorNode2 = 0; A.nudge = 0; A.nudgeT = 0; A.blockId = 0; A.bumpId = 0; A.blockedByMe = false; A.backUp = 0; A.noRoom = false; A.ghost = 0; A.drop = false; A.passT = 0; A.passOff = 0; A.pkT = 0; A.pkGo = 0; A.bkId = 0; A.bkLook = 0;
      this.#move(A, 0);
      if (A.mesh) A.mesh.position.set(A.x, (this.groundY ? this.groundY(A.x, A.z, null) : 0) + (w.hasDeck ? net.deckAt(w, s) : 0), A.z);
      this.cars.push(A);
      if (bike) this.nBikes++;
      this.stats.spawned++;
      if (this.onEvent) this.onEvent('spawn', A, dp);
      return true;
    }
    return false;
  }
  #newBike() {
    const model = this.buildCyclist?.(this.bikesMade || 0);
    if (!model) return null; // the people have not loaded: a bicycle with nobody on it is not wanted
    this.bikesMade = (this.bikesMade || 0) + 1;
    cullAsPerson(model.root);
    const A = this.#carRecord(model, model.length ?? 1.8, model.width ?? 0.6, model.radius ?? 0.95);
    A.bike = true; A.kerb = null;
    return A;
  }
  #newCar() {
    const bodies = this.bodies, body = bodies.length ? bodies[Math.floor(this.rnd() * bodies.length)] : { dims: { L: 4.6, W: 1.85 }, colors: [0x8a8f96] };
    const spec = { ...body, color: body.colors ? body.colors[Math.floor(this.rnd() * body.colors.length)] : 0x8a8f96 };
    const model = this.buildCar ? this.buildCar(spec) : null;
    const L = body.dims?.L ?? 4.6, W = body.dims?.W ?? 1.85, radius = model?.radius ?? len(L, W) / 2;
    return this.#carRecord(model, L, W, radius);
  }
  #carRecord(model, L, W, radius) {
    if (model) { model.root.visible = false; this.scene.add(model.root); }
    return {
      id: this.nextId++, model, mesh: model ? model.root : null, L, W, r: radius, radius,
      pos: new THREE.Vector3(), x: 0, z: 0, heading: 0, fx: 0, fz: 1, v: 0, want: 0,
      lane: { rb: null }, u: 0, stun: 0, stunned: false, under: 0, ghost: 0,
      n: 0, px: null, pz: null, ps: null, vcap: null, rbArr: [], ev: [], evI: 0, s: 0, idx: 0, aim: 0,
      route: null, dest: null, held: false, freeD: Infinity, blockId: 0, bumpId: 0, blockedByMe: false, nudge: 0, nudgeT: 0, backUp: 0, noRoom: false, minorNode: 0, minorNode2: 0, lastGroup: null, lastGroupS: -1e9, stopT: 0, extTried: false,
      bike: false, bkId: 0, bkOff: 0, bkGap: 99, bkLook: 0,
    };
  }
  /** load a lane path into a car: typed arrays, the speed it may do at each point, its lines */
  #setPath(A, lp, route, dest) {
    const net = this.net, pts = lp.pts, n = pts.length;
    if (!A.px || A.px.length < n) { const cap = Math.ceil(n * 1.25); A.px = new Float32Array(cap); A.pz = new Float32Array(cap); A.ps = new Float32Array(cap); A.pdeck = new Float32Array(cap); A.vcap = new Float32Array(cap); A.park = new Uint8Array(cap); A.opp = new Uint8Array(cap); }
    A.n = n; A.route = route; A.dest = dest;
    const px = A.px, pz = A.pz, ps = A.ps, pdeck = A.pdeck, vcap = A.vcap;
    let lastWay = null, curW = null, cls = null, kerbside = null;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      px[i] = p.x; pz[i] = p.z; ps[i] = p.s; A.park[i] = p.parked ? 1 : 0; // (parked: the path is out round parked cars here; not `park`, the examiner's car-park flag)
      if (p.way !== lastWay) { lastWay = p.way; curW = net.ways.get(p.way); cls = curW?.cls; kerbside = GIVE_WAY_AT_PARKED && curW && net.parked ? net.parked.on(curW) : null; if (kerbside && !kerbside.length) kerbside = null; }
      pdeck[i] = curW?.hasDeck ? net.deckAt(curW, net.sAlong(curW, p.x, p.z)) : 0;
      // opp: beside cars parked on the far kerb, within 8 m of one -- where a car coming the other
      // way is out on the centre line round them, and this side keeps in to the left (see #plan)
      A.opp[i] = 0;
      if (kerbside && !p.parked && i + 1 < n) {
        const q = pts[i + 1], hx = q.x - p.x, hz = q.z - p.z, hl = Math.hypot(hx, hz) || 1;
        for (const c of kerbside) { const dx = c.x - p.x, dz = c.z - p.z; if (dx * dx + dz * dz < 64 && (dx * hz - dz * hx) / hl < -2) { A.opp[i] = 1; break; } }
      }
      const lim = Math.min(p.road?.limit ?? 30, CRUISE[cls] ?? 30, p.parked ? 20 : 99); // (20 past parked cars, as a driver slows for them)
      vcap[i] = Math.max(4, (lim - A.under) * MPH);
      if (A.bike) vcap[i] = Math.min(vcap[i], A.cruise);
    }
    if (A.bike) this.#toKerb(A, lp);
    // bends: heading change across +-3 m
    for (let i = 2; i < n - 2; i++) {
      const h1 = Math.atan2(px[i] - px[i - 2], pz[i] - pz[i - 2]), h2 = Math.atan2(px[i + 2] - px[i], pz[i + 2] - pz[i]);
      let dh = Math.abs(h2 - h1); if (dh > Math.PI) dh = TAU - dh;
      const k = dh / Math.max(1, ps[i + 2] - ps[i - 2]);
      if (k > 1e-4) vcap[i] = Math.min(vcap[i], Math.sqrt(A_LAT / k));
    }
    vcap[n - 1] = 0; // pull up at the end
    for (let i = n - 2; i >= 0; i--) vcap[i] = Math.min(vcap[i], Math.sqrt(vcap[i + 1] * vcap[i + 1] + 2 * PLAN_BRAKE * (ps[i + 1] - ps[i])));
    // the lines along the route
    const idxAt = (s) => { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ps[m] <= s) lo = m; else hi = m - 1; } return lo; };
    const yawAt = (s) => { const i = Math.max(1, Math.min(n - 2, idxAt(s))); return Math.atan2(px[i + 1] - px[i - 1], pz[i + 1] - pz[i - 1]); };
    const ev = [], lightNodes = new Set(), jLights = [];
    for (const e of lp.events) if (e.kind === 'lights' && !e.crossing && e.node) {
      lightNodes.add(e.node);
      const ln = net.nodes.get(e.node);
      if (ln) jLights.push({ s: e.s, x: ln.x, z: ln.z });
    }
    const litJunction = (e, node) => lightNodes.has(e.node) || node.signals
      || (e.kind !== 'mini' && jLights.some((l) => e.s - l.s >= -6 && e.s - l.s < 30 && len(l.x - node.x, l.z - node.z) < 35));
    // the path point nearest (x, z) within s0..s1
    const nearestS = (x, z, s0, s1) => { let best = -1, bd = Infinity; for (let i = idxAt(s0); i < n && ps[i] <= s1; i++) { const d = (px[i] - x) ** 2 + (pz[i] - z) ** 2; if (d < bd) { bd = d; best = ps[i]; } } return best; };
    for (const e of lp.events) {
      if (e.kind === 'lights') {
        // stop lines where roads.js paints them, so the front stops on the paint: at a crossing 3.4 m
        // before its centre (the event is 4.5 m before it); at a junction the arm's line distance
        // back from the node (the cross road's half width + 1 m), measured from where the path passes it
        let line = e.s + 1.1;
        if (!e.crossing) {
          const node = net.nodes.get(e.node), here = pts[idxAt(e.s - 3)]?.way;
          let dist = 0;
          if (node) {
            const j = idxAt(e.s - 3), tx = px[Math.min(n - 1, j + 1)] - px[j], tz = pz[Math.min(n - 1, j + 1)] - pz[j];
            const info = nodeInfo(this.view, e.node);
            let best = -2; for (const a of info?.arms || []) { if (a.way.id !== here) continue; const dot = -(a.ax * tx + a.az * tz); if (dot > best && a.lineDist) { best = dot; dist = a.lineDist; } }
            if (!dist) { let hw = 3; for (const r of node.ways) if (r.way.id !== here && !r.way.rb) hw = Math.max(hw, r.way.halfW); dist = hw + 1; }
          }
          const nodeS = node ? nearestS(node.x, node.z, e.s - 10, e.s + 12) : e.s + 2;
          line = Math.max(0, (nodeS >= 0 ? nodeS : e.s + 2) - (dist || 4.5));
        }
        ev.push({ kind: 'lights', s: line, group: e.group, yaw: yawAt(line), node: e.node, go: false });
      } else if (e.kind === 'rb') {
        const rb = net.roundabouts.get(e.rb), node = net.nodes.get(e.node); if (!rb || !node) continue;
        // the give-way line is painted along the ring's outer edge: where the path first comes inside it
        let edge = e.entryS, wait = e.entryS;
        for (let i = idxAt(e.entryS - 14); i < n && ps[i] <= e.entryS + 10; i++) { const R = len(px[i] - rb.x, pz[i] - rb.z); if (R <= rb.r + 2.5 && wait === e.entryS) wait = ps[i]; if (R <= rb.r) { edge = ps[i]; break; } }
        // the front waits 2.5 m out from the ring's edge: the path comes in at a slant, and a car
        // whose nose is at the paint has a corner in the circulating lane
        ev.push({ kind: 'rb', s: Math.min(wait, edge - 0.8), ringS: edge + 1, rb, node: e.node, thE: Math.atan2(node.z - rb.z, node.x - rb.x), go: false });
      } else if (e.kind === 'emerge' || e.kind === 'cross' || e.kind === 'mini') {
        const node = net.nodes.get(e.node); if (!node) continue;
        // node2: a road we cross on the way in, too close to this one to wait between the two, so the
        // one line answers for both junctions and both have to be clear before we go
        const n2 = e.node2 ? net.nodes.get(e.node2) : null;
        ev.push({ kind: e.kind, dir: e.dir, yaw: yawAt(e.kind === 'mini' ? e.s : (e.lineS ?? e.s - 4)), s: e.kind === 'mini' ? e.s : (e.lineS ?? e.s - 4), node: e.node, nx: node.x, nz: node.z, node2: n2 ? e.node2 : 0, nx2: n2 ? n2.x : 0, nz2: n2 ? n2.z : 0, signalled: litJunction(e, node), go: false });
      } else if (e.kind === 'turn' && e.dir === 'right') { // turning right across the oncoming lane
        const node = net.nodes.get(e.node); if (!node) continue;
        const line = Math.max(0, e.s - 4);
        ev.push({ kind: 'right', s: line, yaw: yawAt(line), node: e.node, nx: node.x, nz: node.z, signalled: litJunction(e, node), go: false });
      } else if (e.kind === 'zebra') {
        const at = pts[idxAt(e.s + 4.5)]; let rec = null, bd = 144;
        if (at) for (const r of this.crossings.values()) { if (!r.zebra) continue; const d2 = (r.x - at.x) ** 2 + (r.z - at.z) ** 2; if (d2 < bd) { bd = d2; rec = r; } }
        ev.push({ kind: 'zebra', s: e.s + 1.5, rec, go: false }); // the give-way line, 3 m before the stripes' centre
      }
    }
    ev.sort((a, b) => a.s - b.s);
    A.ev = ev; A.evI = 0; A.yieldS = null; A.yieldRb = null; // a new route: no give-way line crossed on it yet
    // ring membership, from the give-way line on (the blend before it is still the approach)
    const rbArr = A.rbArr; rbArr.length = n; rbArr.fill(null);
    for (const e of ev) {
      if (e.kind !== 'rb') continue;
      const id = e.rb.id;
      let i = idxAt(e.s); const stop = Math.min(n, i + 30);
      while (i < stop && pts[i].rb !== id) i++; // the arc proper can start a point or two past the line
      for (; i < n && pts[i].rb === id; i++) if (ps[i] >= e.ringS && len(px[i] - e.rb.x, pz[i] - e.rb.z) <= e.rb.r + 1) rbArr[i] = e.rb;
    }
    A.s = 0; A.idx = 0; A.aim = 0;
    A.x = px[0]; A.z = pz[0];
    A.heading = Math.atan2(px[Math.min(n - 1, 3)] - px[0], pz[Math.min(n - 1, 3)] - pz[0]); A.fx = Math.sin(A.heading); A.fz = Math.cos(A.heading);
  }
  /**
   * Move a cyclist's path over from the lane's centre to near the kerb. It takes the middle of the lane
   * for junctions, rings and parked cars (Highway Code 72), so nobody turns left across it, and moves
   * between the two over a dozen metres. A.kerb: how far over it is at each point.
   */
  #toKerb(A, lp) {
    const net = this.net, pts = lp.pts, n = pts.length, px = A.px, pz = A.pz, ps = A.ps;
    if (!A.kerb || A.kerb.length < n) A.kerb = new Float32Array(A.px.length);
    const k = A.kerb;
    for (let i = 0; i < n; i++) {
      const p = pts[i], w = net.ways.get(p.way);
      k[i] = !w || w.rb || p.rb || p.parked || (p.lane || 1) > 1 ? 0 : Math.max(0, Math.min(1.8, w.halfW - Math.abs(net.laneOffset(w, 1)) - (p.off || 0) - BIKE_KERB));
    }
    for (const e of lp.events) {
      if (e.kind === 'zebra' || e.kind === 'bend' || (e.kind === 'lights' && e.crossing)) continue;
      const a = Math.min(e.s, e.lineS ?? e.s, e.entryS ?? e.s) - 15, b = Math.max(e.s, e.exitS ?? e.s) + 12;
      for (let i = 0; i < n && ps[i] <= b; i++) if (ps[i] >= a) k[i] = 0;
    }
    for (let i = 1; i < n; i++) k[i] = Math.min(k[i], k[i - 1] + 0.08 * (ps[i] - ps[i - 1]));
    for (let i = n - 2; i >= 0; i--) k[i] = Math.min(k[i], k[i + 1] + 0.08 * (ps[i + 1] - ps[i]));
    let lx = 0, lz = 0;
    for (let i = 0; i < n; i++) { // left of travel is (dz, -dx); from the unmoved points, so the next one ahead is still where it was
      if (i < n - 1) { const dx = px[i + 1] - px[i], dz = pz[i + 1] - pz[i], l = len(dx, dz); if (l > 1e-4) { lx = dz / l; lz = -dx / l; } }
      px[i] += lx * k[i]; pz[i] += lz * k[i];
    }
  }
  /**
   * Re-route from a junction the car has already passed, through its old destination, on to a new
   * one, and put the car back where it is on the new path. False if that can't be done cleanly.
   */
  #extend(A) {
    const net = this.net, route = A.route; if (!route || !A.dest) return false;
    let from = null, j = 0;
    for (const id of route.nodes) {
      const nd = net.nodes.get(id); if (!nd) continue;
      let best = -1, bd = 49;
      for (let i = j; i < A.n && A.ps[i] < A.s; i++) { const dx = A.px[i] - nd.x, dz = A.pz[i] - nd.z, d2 = dx * dx + dz * dz; if (d2 < bd) { bd = d2; best = i; } }
      if (best < 0) break;
      j = best;
      if (!nd.rb && A.ps[best] < A.s - 15) from = nd;
    }
    if (!from) return false;
    const dest = this.#pickDest(A.dest.x, A.dest.z); if (!dest) return false;
    let r2 = null;
    try { r2 = net.route(from.id, dest.id, { via: [A.dest.id], avoid: A.bike ? this.bikeAvoid : this.outerIds }); } catch { r2 = null; }
    if (!r2) return false;
    for (let k = 0; k + 1 < r2.ways.length; k++) if (r2.ways[k].way === r2.ways[k + 1].way && r2.ways[k].dir !== r2.ways[k + 1].dir) return false; // a U-turn at the old destination
    const lp = net.lanePath(r2);
    let bi = -1, bd = A.bike ? 9 : 2.25; // (a cyclist is over by the kerb from the lane's centre)
    for (let i = 0; i < lp.pts.length - 1; i++) {
      const p = lp.pts[i], dx = p.x - A.x, dz = p.z - A.z, d2 = dx * dx + dz * dz;
      if (d2 >= bd) continue;
      const q = lp.pts[i + 1], hx = q.x - p.x, hz = q.z - p.z;
      if (hx * A.fx + hz * A.fz <= 0) continue; // the other way along the same road
      bd = d2; bi = i;
    }
    if (bi < 0) return false;
    const v = A.v, group = A.lastGroup, since = A.s - A.lastGroupS; // keep how far past its last lights it is
    this.#setPath(A, lp, r2, dest);
    A.s = lp.pts[bi].s; A.idx = bi; A.aim = bi + 1; A.v = v;
    A.lastGroup = group; A.lastGroupS = A.s - since;
    const front = A.s + A.L / 2;
    while (A.evI < A.ev.length && A.ev[A.evI].s <= front) A.evI++;
    this.#move(A, 0);
    return true;
  }

  // ---------- pedestrians ----------
  #peds(dt) {
    const peds = this.peds, touched = this.touched;
    for (let i = 0; i < touched.length; i++) touched[i].busy = 0; // people say they're there again every frame
    touched.length = 0;
    this.pedTick = (this.pedTick || 0) + 1;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (p.state === 'walk') this.#walk(p, dt);
      else if (p.state === 'wait') this.#waitAt(p, dt);
      else if (p.state === 'island') this.#island(p, dt);
      else this.#crossOver(p, dt);
    }
  }
  // People keep to the footways. They walked a line a fixed distance from the centre of the road
  // they were on, to its very end, and the end of a side road is the centre line of the road it
  // meets: at every T-junction they walked out to the middle of the main road, then made for its
  // footway at twice walking pace. They walked the same line down the middle of a dual road, across
  // the lanes of a carriageway that had just parted from the other, and through the lanes a road
  // widens by on its way in to a roundabout (the A320 Woking Road at its roundabout with Stoughton Road,
  // Guildford: five people in the road and on the island in one look). Now:
  //   - the line is the middle of the footway roads.js draws: its kerb, wherever that is (#paveOff);
  //   - at each junction on the way they turn the corner on their own side on to the next road's
  //     footway, where the two footways meet, carry straight on if no road joins on their side, or
  //     turn back short of a road they would have to cross (#route). A drive or a car park's entrance
  //     is not one: the footway runs on across it;
  //   - the middle of a dual road is not a footway (#walkable);
  //   - they cross at zebras and signalled crossings only (#mayCross), both halves where the
  //     crossing is in two;
  //   - and anyone whose next step would still be on a carriageway turns round instead (#onRoad).
  /** roads.js's own drawing of a way: where its kerbs are (a flare, a split, a road narrowed for another) */
  #prep(w) { return w.pedPrep || (w.pedPrep = _internals.prepWay(this.view, w)); }
  /** from the centre line of way w to the middle of its footway on `side`, at s */
  #paveOff(w, s, side) {
    const p = this.#prep(w), f = frameAt(p.frames, (s * p.len) / (w.len || 1));
    return (side > 0 ? f.hwL : f.hwR) + PAVE_OFF;
  }
  /** is there a footway to walk on that side of w? (not the offside of a carriageway of a dual road: that is its middle) */
  #walkable(w, side) {
    if (!paveOk(w)) return false;
    if (!w.oneway || side > 0) return true;
    if (w.pedMedian === undefined) { this.net.splitExtra(w, 0); w.pedMedian = !!(w.dual || (w.split && (w.split[0] || w.split[1]))); }
    return !w.pedMedian;
  }
  /** is (x, z) on a carriageway, or within pad of one, other than way own's (and not a drive's)? A roundabout is one all over. */
  #onRoad(x, z, own, pad = 0.2, h = 0, sOwn = null) {
    const net = this.net;
    for (const { way, i } of net.grid.near(x, z, 14)) {
      const mine = way === own || (own && way.id === own.id);
      if ((mine && sOwn == null) || way.cls === 'service') continue;
      if (way.rb) { const rb = net.roundabouts.get(way.rb); if (rb && len(x - rb.x, z - rb.z) < rb.r + pad) return true; continue; }
      const a = way.pts[i], b = way.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2));
      if (len(x - a[0] - dx * t, z - a[1] - dz * t) >= way.halfW + pad) continue;
      if (mine && Math.abs(way.cum[i] + Math.sqrt(L2) * t - sOwn) < 2.5) continue; // (only skip the immediate stretch right beside the pedestrian, not bends/loops)
      if ((way.hasDeck || h) && Math.abs((way.hasDeck ? net.deckAt(way, way.cum[i] + Math.sqrt(L2) * t) : 0) - h) > 2) continue; // it passes over or under
      return true;
    }
    return false;
  }
  /** the junctions along a way, and its two ends: [{ i, s, node }] */
  #nodesOf(w) {
    if (w.pedNodes) return w.pedNodes;
    const out = [], last = w.pts.length - 1;
    for (let i = 0; i <= last; i++) {
      const nid = w.nodes[i], node = nid ? this.net.nodes.get(nid) : null;
      if (i === 0 || i === last || (node && node.ways.length > 1)) out.push({ i, s: w.cum[i], node: node || null });
    }
    return (w.pedNodes = out);
  }
  /** the roads leaving a node, each way along each: [{ way, idx, dir, ux, uz }] (not drives) */
  #armsAt(node) {
    if (node.pedArms) return node.pedArms;
    const out = [];
    for (const r of node.ways) {
      const w = r.way; if (w.cls === 'service') continue;
      for (const d of [-1, 1]) {
        const j = r.idx + d; if (j < 0 || j >= w.pts.length) continue;
        const a = w.pts[r.idx], b = w.pts[j], L = len(b[0] - a[0], b[1] - a[1]) || 1;
        out.push({ way: w, idx: r.idx, dir: d, ux: (b[0] - a[0]) / L, uz: (b[1] - a[1]) / L });
      }
    }
    return (node.pedArms = out);
  }
  /**
   * What someone walking along p.way does at the next junction ahead: p.plan = { at, act }, at the
   * point along the way where they do it. 'pass': no road joins on their side. 'turn': round the
   * corner on to { way, dir, side, s }, the first road round from theirs on their side, leaving at
   * the point where the middles of the two footways meet. 'back': that road has no footway there
   * (a roundabout, a slip road, a fast road, the middle of a dual road), or the road just ends.
   */
  #route(p) {
    const w = p.way, list = this.#nodesOf(w);
    let v = null;
    if (p.dir > 0) { for (let k = 0; k < list.length; k++) if (list[k].s > p.s + 1e-3) { v = list[k]; break; } }
    else for (let k = list.length - 1; k >= 0; k--) if (list[k].s < p.s - 1e-3) { v = list[k]; break; }
    if (!v) return (p.plan = { at: p.dir > 0 ? w.len : 0, act: 'back' });
    const arms = v.node ? this.#armsAt(v.node) : [];
    const mine = arms.find((a) => a.way === w && a.idx === v.i && a.dir === -p.dir);
    if (!mine) return (p.plan = { at: v.s, act: v.i === 0 || v.i === w.pts.length - 1 ? 'back' : 'pass' });
    // which way round from my road my side is, and the first road round that way
    const wdx = mine.ux * mine.dir, wdz = mine.uz * mine.dir, Lx = wdz * p.side, Lz = -wdx * p.side;
    const sgn = mine.ux * Lz - mine.uz * Lx < 0 ? -1 : 1;
    let next = null, al = 7;
    for (const a of arms) {
      if (a === mine) continue;
      let q = Math.atan2(sgn * (mine.ux * a.uz - mine.uz * a.ux), mine.ux * a.ux + mine.uz * a.uz);
      if (q <= 1e-3) q += 2 * Math.PI;
      if (q < al) { al = q; next = a; }
    }
    if (!next) return (p.plan = { at: v.s - p.dir * 0.5, act: 'back' });
    if (next.way === w && next.idx === v.i && al > 2.6 && al < 3.7) return (p.plan = { at: v.s, act: 'pass' });
    const offX = this.#paveOff(w, v.s, p.side), sin = Math.sin(al), cos = Math.cos(al), convex = al < 2.6;
    // the side of that road that faces mine
    const ndx = next.ux * next.dir, ndz = next.uz * next.dir, side = ndz * (sgn * next.uz) - ndx * (-sgn * next.ux) < 0 ? -1 : 1;
    if (this.#walkable(next.way, side)) {
      const sJ = next.way.cum[next.idx], offN = this.#paveOff(next.way, sJ, side);
      const tX = convex ? Math.max(0, (offN + offX * cos) / sin) : 0, tN = convex ? Math.max(0, (offX + offN * cos) / sin) : 0;
      if (tX <= 45 && tN <= (next.dir > 0 ? next.way.len - sJ : sJ) - 0.5) return (p.plan = { at: v.s - p.dir * tX, act: 'turn', way: next.way, idx: next.idx, dir: next.dir, side, s: sJ + next.dir * tN });
    }
    const tB = convex ? Math.max(0.5, Math.min(40, ((next.way.rb ? 0 : next.way.halfW) + 0.8 + offX * cos) / sin)) : 0.5;
    return (p.plan = { at: v.s - p.dir * tB, act: 'back' });
  }
  #walk(p, dt) {
    const w = p.way, s0 = p.s;
    if (!p.plan) this.#route(p);
    const pl = p.plan;
    p.s += p.v * dt * p.dir;
    if ((pl.at - p.s) * p.dir <= 0) {
      p.plan = null;
      if (pl.act === 'turn') { p.way = pl.way; p.i = Math.max(0, Math.min(pl.idx, pl.way.pts.length - 2)); p.s = pl.s; p.dir = pl.dir; p.side = pl.side; p.lastRec = null; }
      else if (pl.act === 'back') {
        // trapped bouncing back and forth on a short stub between two unwalkable ends: retire them
        const t = this.clock || 0;
        if (t - (p.bounceT ?? -99) < 3) p.dead = true;
        p.bounceT = t; p.dir = -p.dir; p.s = pl.at; p.lastRec = null;
      }
    }
    if (p.way === w) {
      p.s = Math.max(0, Math.min(w.len, p.s));
      const list = this.crossByWay.get(w.id);
      if (list) for (let k = 0; k < list.length; k++) {
        const rec = list[k];
        if ((s0 - rec.s) * (p.s - rec.s) > 0 || p.lastRec === rec) continue;
        p.lastRec = rec;
        // (once over a crossing, never back over it: on a footway they can only turn back at both ends of,
        // the 40 m of Townsend Avenue between its two roundabouts in Liverpool, everyone who came went over
        // and back for as long as the learner was near, 277 crossings in six minutes by some thirty people,
        // and neither roundabout moved again)
        if (this.rnd() < 0.5 && rec !== p.over && rec !== p.over2 && this.#mayCross(p, rec)) { p.state = 'wait'; p.rec = rec; p.t = 0; p.s = rec.s; p.lat = p.side * p.off; p.plan = null; p.over = rec; p.over2 = p.rec2; break; }
      }
    }
    const f = wayFrame(p.way, p.s, p.i); p.i = f.i;
    let tx = f.x + f.dz * p.side * p.off, tz = f.z - f.dx * p.side * p.off;
    if (p.state === 'walk') {
      // along the footway as it is drawn, round a bend with it (a line beside each straight of the
      // map's own met the next at a corner, and they cut the corner across the kerb)
      const pr = this.#prep(p.way), q = frameAt(pr.frames, (p.s * pr.len) / (p.way.len || 1));
      p.off = (p.side > 0 ? q.hwL : q.hwR) + PAVE_OFF;
      tx = q.x + q.mx * p.side * p.off; tz = q.z + q.mz * p.side * p.off;
    }
    if (p.state === 'walk') {
      const h = p.way.hasDeck ? this.net.deckAt(p.way, p.s) : 0;
      if (((this.pedTick + p.k) & 1) === 0 && this.#onRoad(tx, tz, p.way, 0.2, h, p.s)) {
        const t = this.clock || 0;
        if (t - (p.bounceT ?? -99) < 3) p.dead = true;
        p.bounceT = t; p.dir = -p.dir; p.plan = null; p.lastRec = null;
        if (p.way === w) p.s = s0;
        this.stats.pedTurnedBack = (this.stats.pedTurnedBack || 0) + 1;
        p.speed = 0;
        return;
      }
      const dx = tx - p.x, dz = tz - p.z, d = len(dx, dz), max = p.v * 1.18 * dt;
      if (d <= 25 && d > 1e-4) {
        const k = d > max ? max / d : 1, nx = p.x + dx * k, nz = p.z + dz * k;
        if (this.#onRoad(nx, nz, p.way, 0.15, h, p.s)) {
          if (!this.#onRoad(tx, tz, p.way, 0.15, h, p.s)) {
            p.x = tx; p.z = tz; p.speed = p.v; p.heading = Math.atan2(dx, dz); return;
          }
          const t = this.clock || 0;
          if (t - (p.bounceT ?? -99) < 3) p.dead = true;
          p.bounceT = t; p.dir = -p.dir; p.plan = null; p.lastRec = null;
          if (p.way === w) p.s = s0;
          this.stats.pedTurnedBack = (this.stats.pedTurnedBack || 0) + 1;
          p.speed = 0;
          return;
        }
      }
    }
    this.#stepTo(p, tx, tz, dt, true);
  }
  /**
   * May someone waiting on p's side of crossing rec cross there? There is a footway to stand on at
   * each end, off every other road. Where the far side is the middle of a dual road (a crossing in
   * two halves, one on each carriageway) there has to be the other half within 25 m to carry on
   * over: p.rec2, p.side2, the crossing and the side of its road the island is on.
   */
  #mayCross(p, rec) {
    const w = rec.way, off = this.#paveOff(w, rec.s, p.side), far = this.#paveOff(w, rec.s, -p.side);
    p.rec2 = null; p.off = off; p.offFar = far;
    if (this.#standsInRoad(w, rec.s, p.side * off) || this.#standsInRoad(w, rec.s, -p.side * far)) return false;
    if (this.#walkable(w, -p.side)) return true;
    const f = wayFrame(w, rec.s, 0), lx = f.x - f.dz * p.side * far, lz = f.z + f.dx * p.side * far; // where they would land
    let best = null, bd = 25;
    for (const r of this.crossings.values()) {
      if (r === rec || r.way === w || Math.abs(r.x - lx) > 30 || Math.abs(r.z - lz) > 30) continue;
      const g = wayFrame(r.way, r.s, 0), sd = (lx - g.x) * g.dz - (lz - g.z) * g.dx < 0 ? -1 : 1, o2 = this.#paveOff(r.way, r.s, sd);
      const wx = g.x + g.dz * sd * o2, wz = g.z - g.dx * sd * o2, d = len(wx - lx, wz - lz);
      if (d >= bd || !this.#walkable(r.way, -sd) || this.#onRoad(wx, wz, r.way, 0.2) || this.#standsInRoad(r.way, r.s, -sd * this.#paveOff(r.way, r.s, -sd))) continue;
      // and the island between the two is one island: no road to cross on the way along it
      let clear = true;
      for (let k = 1, n = Math.ceil(d); k < n && clear; k++) if (this.#onRoad(lx + ((wx - lx) * k) / n, lz + ((wz - lz) * k) / n, null, 0)) clear = false;
      if (!clear) continue;
      bd = d; best = r; p.side2 = sd;
    }
    p.rec2 = best;
    return !!best;
  }
  /** over the first half of a crossing in two: along the island to the second half, and wait there */
  #island(p, dt) {
    const r = p.rec2, w = r.way, off = this.#paveOff(w, r.s, p.side2), f = wayFrame(w, r.s, 0);
    const tx = f.x + f.dz * p.side2 * off, tz = f.z - f.dx * p.side2 * off, dx = tx - p.x, dz = tz - p.z, d = len(dx, dz), step = p.v * dt;
    if (d > step) { p.x += (dx / d) * step; p.z += (dz / d) * step; p.speed = p.v; p.heading = Math.atan2(dx, dz); return; }
    p.x = tx; p.z = tz; p.way = w; p.i = f.i; p.s = r.s; p.side = p.side2; p.off = off; p.offFar = this.#paveOff(w, r.s, -p.side2); p.lat = p.side * off;
    p.rec = r; p.rec2 = null; p.state = 'wait'; p.t = 0; p.onIsland = true; p.lastRec = r;
  }
  /**
   * Is the place someone would stand to wait at a crossing -- `lat` across from way w at s -- on
   * another road's carriageway? Where two carriageways run side by side (a gyratory's links, the two
   * halves of a dual carriageway) the pavement of one is drawn where the other's lane is. Someone
   * waiting is not in the road as far as any driver is told (inRoad is false, and lessons.js
   * pathClear leaves a person waiting at the kerb alone), so the learner drove into one standing in
   * the middle of Ladymead, waiting to cross Woodbridge Road beside it (the Guildford to Herne Bay
   * drive, seed 1). They walk on instead of waiting there.
   */
  #standsInRoad(w, s, lat) {
    const f = wayFrame(w, s, 0), x = f.x + f.dz * lat, z = f.z - f.dx * lat;
    for (const { way, i } of this.net.grid.near(x, z, 12)) {
      if (way === w || way.id === w.id) continue;
      const a = way.pts[i], b = way.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2));
      if (len(x - a[0] - dx * t, z - a[1] - dz * t) < way.halfW + 0.3) return true;
    }
    return false;
  }
  /** move towards a target point at no more than a brisk walk (corners are cut, not jumped) */
  #stepTo(p, tx, tz, dt, face) {
    const dx = tx - p.x, dz = tz - p.z, d = len(dx, dz), max = p.v * 1.18 * dt;
    if (d > 25) { p.x = tx; p.z = tz; p.speed = p.v; return; }
    const k = d > max ? max / d : 1;
    p.x += dx * k; p.z += dz * k;
    p.speed = dt > 0 ? (d * k) / dt : 0;
    if (face && d * k > 1e-4) p.heading = Math.atan2(dx, dz);
  }
  /** The player's car, as a box a person cannot stand inside: {x, z, hx, hz, L, W} or null. */
  #meBox() {
    const me = this.me;
    return me.x != null && me.L && me.hx != null ? me : null;
  }

  /** Nobody stands inside the player's car. Walking is timed exactly as it always was - the step
   *  along the pavement, the step across the road - and only where a person would END UP inside the
   *  bodywork are they moved the shortest way out of it, so they walk around the car and along it
   *  rather than through it. Keeping the timing untouched matters: people's steps feed the same
   *  random stream as the traffic, so halting them would reshuffle every car on the map. */
  #pushOut(x, z, pad = 0.42, deck = null) {
    const me = this.#meBox();
    if (!me || Math.abs(me.x - x) > 7 || Math.abs(me.z - z) > 7) return null;
    if (deck != null && Math.abs(deck - (me.deck || 0)) > 2.5) return null;
    const dx = x - me.x, dz = z - me.z;
    const f = dx * me.hx + dz * me.hz, t = dx * me.hz - dz * me.hx; // along the car, across it
    const hl = me.L / 2 + pad, hw = me.W / 2 + pad;
    const inF = hl - Math.abs(f), inT = hw - Math.abs(t);
    if (inF <= 0 || inT <= 0) return null; // outside it already
    // out the nearer face: sideways past the flank, or forwards/backwards past the nose or boot
    const F = inT <= inF ? f : Math.sign(f || 1) * hl;
    const T = inT <= inF ? Math.sign(t || 1) * hw : t;
    return { x: me.x + F * me.hx + T * me.hz, z: me.z + F * me.hz - T * me.hx };
  }

  #waitAt(p, dt) {
    const rec = p.rec, sig = this.signals;
    p.t += dt;
    if (rec.busy++ === 0) this.touched.push(rec);
    let go = false;
    if (rec.zebra) go = p.t > 0.8 && this.#zebraClear(rec);
    else if (sig) { sig.press(rec.group); go = sig.pedGreen(rec.group); }
    else go = p.t > 3;
    const f = wayFrame(rec.way, rec.s, p.i); p.i = f.i;
    this.#stepTo(p, f.x + f.dz * p.lat, f.z - f.dx * p.lat, dt, false);
    p.heading = Math.atan2(-f.dz * p.side, f.dx * p.side); // facing across the road
    if (go) { p.state = 'cross'; p.t = 0; if (rec.zebra) this.stats.zebraCrossings++; else this.stats.signalCrossings++; }
    else if (p.t > (!rec.zebra && sig ? sig.patience(rec.group) : 45)) {
      if (p.onIsland) p.t = 1; // half way over, on the island: there is nowhere to give up to
      else { p.state = 'walk'; p.rec = null; p.rec2 = null; p.plan = null; this.stats[rec.zebra ? 'zebraGaveUp' : 'signalGaveUp']++; } // gave up
    }
  }
  #crossOver(p, dt) {
    const rec = p.rec, sig = this.signals;
    if (rec.busy++ === 0) this.touched.push(rec);
    if (!rec.zebra && sig) sig.occupy(rec.group);
    p.lat -= p.side * p.v * 1.1 * dt;
    const f = wayFrame(rec.way, rec.s, p.i); p.i = f.i;
    p.x = f.x + f.dz * p.lat; p.z = f.z - f.dx * p.lat; p.speed = p.v * 1.1;
    p.heading = Math.atan2(-f.dz * p.side, f.dx * p.side);
    p.inRoad = Math.abs(p.lat) < rec.way.halfW + 0.3;
    if (p.lat * p.side <= -(p.offFar ?? p.off)) { // over: carry on along the far pavement, or along the island to the other half
      p.side = -p.side; p.inRoad = false; p.dir = this.rnd() < 0.5 ? 1 : -1; p.rec = null; p.plan = null; p.onIsland = false;
      p.state = p.rec2 ? 'island' : 'walk';
    }
  }
  /**
   * Nothing to stop someone stepping onto the zebra: no car standing on the stripes, and nothing
   * coming that couldn't stop comfortably before them. A car waiting at its give-way line is giving
   * way, which is what the line is for, so it doesn't count: measured by distance alone it did, and
   * then the car waited for the pedestrian and the pedestrian waited for the car until one gave up.
   */
  #zebraClear(rec) {
    for (const B of this.cars) {
      const dx = rec.x - B.x, dz = rec.z - B.z, d2 = dx * dx + dz * dz;
      if (d2 > 3600) continue;
      const along = dx * B.fx + dz * B.fz, lat = Math.abs(dx * B.fz - dz * B.fx);
      if (lat < 4 && Math.abs(along) < B.L / 2 + 1.6) return false; // its body is over the stripes
      if (along <= 0) continue; // going away
      if (B.v > 0.5 && (B.v * B.v) / 10 > along - B.L / 2 - 5) return false; // coming, and too fast to stop
    }
    // And the player's car, which is not one of this.cars and so was never looked at: someone who
    // reached the kerb as the learner reached the line stepped out 0.8 s later whatever the learner
    // did, into the side of the car if it had stopped across the stripes (the Kent mock test, on
    // Central Parade). The same two questions as for any car, on this road only.
    const me = this.me;
    if (me.x != null) {
      const dx = rec.x - me.x, dz = rec.z - me.z, L = me.L || 4.3, hx = me.hx ?? me.fx, hz = me.hz ?? me.fz; // (the way it points, for where its body is; the way it moves, for where it is going)
      if (Math.abs(dx * hz - dz * hx) < 4 && Math.abs(dx * hx + dz * hz) < L / 2 + 1.6) return false;
      const along = dx * me.fx + dz * me.fz;
      if (Math.abs(dx * me.fz - dz * me.fx) < 8 && along > 0 && along < 60 && me.v > 0.5 && (me.v * me.v) / 10 > along - L / 2 - 5) return false;
    }
    return true;
  }
  #spawnPed() {
    const P = this.P;
    for (let tries = 0; tries < 8; tries++) {
      // a third of people start near a crossing, walking towards it: that's where people cross
      const pick = this.rnd() < 0.33 ? this.#nearCrossing() : this.#pickOn(this.cache.peds, this.cache.pedCum); if (!pick) continue;
      const [w, seg, s, x, z] = pick;
      const dp = len(x - P.x, z - P.z);
      if (dp < PED_MIN || dp > PED_MAX) continue;
      // on a footway, and not one laid where another road is
      const dir = pick[5] || (this.rnd() < 0.5 ? 1 : -1);
      let side = this.rnd() < 0.5 ? 1 : -1;
      if (!this.#walkable(w, side)) side = -side;
      if (!this.#walkable(w, side)) continue;
      const off = this.#paveOff(w, s, side), f0 = wayFrame(w, s, seg);
      if (this.#onRoad(f0.x + f0.dz * side * off, f0.z - f0.dx * side * off, w, 0.4, w.hasDeck ? this.net.deckAt(w, s) : 0, s)) continue;
      const p = this.pedPool.pop() || this.#newPed();
      p.way = w; p.i = seg; p.s = s;
      p.dir = dir; p.side = side; p.off = off;
      p.v = 1.15 + this.rnd() * 0.35; p.state = 'walk'; p.rec = null; p.rec2 = null; p.lastRec = null; p.inRoad = false; p.t = 0;
      p.plan = null; p.dead = false; p.onIsland = false; p.bounceT = -99; p.over = null; p.over2 = null;
      const f = wayFrame(w, p.s, p.i);
      p.x = f.x + f.dz * p.side * p.off; p.z = f.z - f.dx * p.side * p.off;
      p.heading = Math.atan2(f.dx * p.dir, f.dz * p.dir); p.speed = p.v;
      p.visHeading = p.heading; p.visKerbY = Y_PAVE;
      if (p.mesh) {
        const baseY = this.groundY ? this.groundY(p.x, p.z, null) : 0;
        const deckY = w.hasDeck ? this.net.deckAt(w, p.s) : 0;
        p.mesh.position.set(p.x, baseY + deckY + Y_PAVE, p.z);
      }
      this.peds.push(p);
      return true;
    }
    return false;
  }
  /** a point on a pavement 5-25 m from a crossing in range of the player (same shape as #pickOn) */
  #nearCrossing() {
    const P = this.P;
    let rec = null, k = 0;
    for (const r of this.crossings.values()) { // reservoir pick among those in range
      const d = len(r.x - P.x, r.z - P.z);
      if (d < PED_MIN || d > PED_MAX || !paveOk(r.way)) continue;
      if (this.rnd() * ++k < 1) rec = r;
    }
    if (!rec) return null;
    const w = rec.way, s = Math.max(0, Math.min(w.len, rec.s + (this.rnd() < 0.5 ? -1 : 1) * (5 + this.rnd() * 20))), f = wayFrame(w, s, 0);
    return [w, f.i, s, f.x, f.z, rec.s > s ? 1 : -1];
  }
  #newPed() {
    const mesh = this.buildPedestrian ? this.buildPedestrian(this.pedPool.length + this.peds.length) : null;
    if (mesh) { mesh.visible = false; cullAsPerson(mesh); this.scene.add(mesh); }
    return { mesh, k: this.pedPool.length + this.peds.length, x: 0, z: 0, heading: 0, visHeading: null, visKerbY: Y_PAVE, v: 1.3, speed: 0, way: null, i: 0, s: 0, dir: 1, side: 1, off: 4, offFar: 4, state: 'walk', rec: null, rec2: null, side2: 1, lastRec: null, plan: null, lat: 0, t: 0, inRoad: false, dead: false, onIsland: false, bounceT: -99 };
  }

  dispose() {
    for (const c of [...this.cars, ...this.pool]) if (c.mesh) this.scene.remove(c.mesh);
    for (const p of [...this.peds, ...this.pedPool]) if (p.mesh) this.scene.remove(p.mesh);
    this.cars.length = 0; this.peds.length = 0; this.pool.length = 0; this.pedPool.length = 0;
  }
}

/** how far a box at (x, z) facing (fx, fz), L x W, overlaps car B's box (m, 0 if apart; 0.1 m grace a side) */
function boxDepth(x, z, fx, fz, L, W, B) {
  const ahl = L / 2 - 0.1, ahw = W / 2 - 0.1, bhl = B.L / 2 - 0.1, bhw = B.W / 2 - 0.1, dx = B.x - x, dz = B.z - z;
  let m = Infinity;
  for (let a = 0; a < 4; a++) {
    const ux = a === 0 ? fx : a === 1 ? fz : a === 2 ? B.fx : B.fz, uz = a === 0 ? fz : a === 1 ? -fx : a === 2 ? B.fz : -B.fx;
    const ra = ahl * Math.abs(fx * ux + fz * uz) + ahw * Math.abs(fz * ux - fx * uz);
    const rb = bhl * Math.abs(B.fx * ux + B.fz * uz) + bhw * Math.abs(B.fz * ux - B.fx * uz);
    const o = ra + rb - Math.abs(dx * ux + dz * uz);
    if (o <= 0) return 0;
    if (o < m) m = o;
  }
  return m;
}

/** the speed that keeps a safe gap g (m) to something ahead going lv m/s, when I'm doing v */
function follow(want, g, lv, v) {
  let w = Math.sqrt(2 * FOLLOW_BRAKE * Math.max(0, g));
  if (g < v * 1.5) w = Math.min(w, lv + Math.max(0, g - v * 0.9) * 0.4);
  return want < w ? want : w;
}
