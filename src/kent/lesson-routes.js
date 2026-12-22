// Driving lesson routes on the real Kent roads: where each lesson starts and the junctions it goes
// through, turned into a lane path with the events LessonRun marks (net.route + net.lanePath), plus
// the extra things a lesson needs that a traffic car doesn't: stop lines where roads.js paints them,
// pull-ups part way round (some behind a parked car, for the angled start), pulling up on the right
// and reversing, and a forward bay park at the Herne Bay test centre. Pure data and maths (no
// three.js scene work), so node can drive it (tools/lesson-check.mjs, tools/net-check.mjs).
//
// Conventions as net.js: metres, x east, z south, a heading h travels along (sin h, cos h), the
// driver's left is (cos h, -sin h); lateral offsets are + to the left of travel.

import { netView, _internals } from './roads.js';

const { nodeInfo } = _internals;
const hyp = Math.hypot;
const LW = 3.65;

// ---------- the test centres ----------
/** which test centre a lesson starts from */
export const CENTRES = {
  herne: { name: 'Herne Bay', match: /herne/i, area: 'kent' },
  canterbury: { name: 'Canterbury', match: /canterbury/i, area: 'canterbury' },
  kent: { name: 'Herne Bay', match: /herne/i, area: 'kent' }, // Driving City's Kent area is Herne Bay
};
/**
 * The two Driving City areas cut from the Kent sheet, and the hand-made key each keeps: their routes
 * and pools are written out by hand against Kent's own nodes rather than read off the map, so they are
 * moved to where their area sits in the city (shiftSpec / shiftedPool) instead of generated.
 */
export const KENT_AREAS = { kent: 'herne', canterbury: 'canterbury' };
/** the test centre for a key: Kent's two by name, anything else (a city region's auto pool) the region's one */
export function centreOf(net, key) {
  const c = CENTRES[key];
  if (c) {
    const hit = net.testCentres.find((t) => c.match.test(t.name));
    if (hit) return hit;
  }
  if (key) {
    const k = String(key).toLowerCase();
    const byArea = net.testCentres.find((t) => (t.area || '').toLowerCase() === k || (t.name || '').toLowerCase().includes(k));
    if (byArea) return byArea;
  }
  return net.testCentres[0];
}

/**
 * The test centre as scenery.js builds it: a 26 x 12 m brick box with its long side along the
 * nearest road and, if the road is more than 30 m away, a 40 x 20 m car park between the two with
 * eleven bays (2.6 m apart, 5 m deep) along the building side. u runs along the road, n points
 * from the building towards the road. Keep in step with scenery.js (landmarks, testCentre).
 */
export function testCentreLayout(net, tc) {
  const hit = net.nearest(tc.x, tc.z, 120);
  const roadYaw = hit ? Math.atan2(hit.dir[0], hit.dir[1]) : 0;
  const toRoad = hit ? [hit.px - tc.x, hit.pz - tc.z] : [0, 1];
  const yaw = roadYaw + Math.PI / 2, c = Math.cos(yaw), s = Math.sin(yaw);
  const nz = [s, c], sgn = Math.sign(nz[0] * toRoad[0] + nz[1] * toRoad[1]) || 1;
  const n = [nz[0] * sgn, nz[1] * sgn], u = [c, -s];
  const back = hit && hit.dist <= 30 ? 34 - hit.dist : 0;
  const bx = tc.x - n[0] * back, bz = tc.z - n[1] * back;
  const roadDist = hit ? hit.dist + back : 0;
  const out = { tc, hit, u, n, yaw, roadDist, back, building: { x: bx, z: bz }, lot: null, bays: [] };
  if (hit && roadDist > 30) {
    const lx = bx + n[0] * 17.5, lz = bz + n[1] * 17.5;
    out.lot = { x: lx, z: lz, w: 40, d: 20 }; // w along u, d along n
    const head = Math.atan2(-n[0], -n[1]); // nose in, towards the building
    for (let i = 0; i < 11; i++) {
      const o = -13 + i * 2.6;
      out.bays.push({ x: lx + u[0] * o - n[0] * 4, z: lz + u[1] * o - n[1] * 4, o, heading: head, w: 2.4, l: 5 });
    }
    // The parallel-parking space: two parked cars along the road-side edge of the car park with 11.5 m
    // between them. D is the way along u a car drives with the car park on its left (every route comes
    // in that way, turning left off the road), so the space is on the left driving back the other way,
    // -D, after reversing out of a bay. Clear of the way in (n 3-5), the bays (n -6.5 to -1.5) and the
    // eyesight car's bay. Keep in step with main.js addParkedCars and addCarParkCourse below.
    const D = u[1] * -n[0] - u[0] * -n[1] > 0 ? 1 : -1, len = 11.5, us = 2 * D, nC = 9.0, half = len / 2 + 2.4;
    const yaw = Math.atan2(-D * u[0], -D * u[1]);
    const pAt = (uo, no) => ({ x: lx + u[0] * uo + n[0] * no, z: lz + u[1] * uo + n[1] * no });
    out.parallel = { D, us, n: nC, len, space: { ...pAt(us, nC), yaw, len }, cars: [{ ...pAt(us - D * half, nC), heading: yaw }, { ...pAt(us + D * half, nC), heading: yaw }] };
  }
  /** local (u, n) offsets from the lot centre (or the centre itself) to world x, z */
  const base = out.lot || { x: tc.x, z: tc.z };
  out.at = (uo, no) => ({ x: base.x + u[0] * uo + n[0] * no, z: base.z + u[1] * uo + n[1] * no });
  out.local = (x, z) => ({ u: (x - base.x) * u[0] + (z - base.z) * u[1], n: (x - base.x) * n[0] + (z - base.z) * n[1] });
  /** inside the car park (with the verge between it and the road) */
  out.inLot = (x, z) => { if (!out.lot) return false; const l = out.local(x, z); return Math.abs(l.u) < out.lot.w / 2 + 1 && l.n > -out.lot.d / 2 - 1 && l.n < out.roadDist - 17.5 - 2.5; };
  return out;
}

// ---------- routes ----------
/** the ids of Driving City's ring roads and the ways out to them (tools/city-merge.mjs outerRoads): no test or lesson route leaves its area along one */
export function outerWays(net) {
  if (!net.outerIds) net.outerIds = [...net.ways.values()].filter((w) => w.outer).map((w) => w.id);
  return net.outerIds;
}
/**
 * spec: { centre, start: { x, z, heading? }, vias: [node id | { x, z }], to: node id | { x, z },
 *   end: 'pullup' | 'baypark', bayFrom: where on the road (m along it) the route hands over to the
 *   car park, stops: number of pull-ups part way, angled: true to make one an angled start,
 *   pullRight: true for the pull up on the right and reverse, or manoeuvre: 'either' to pick the bay
 *   park or the pull up on the right per run (then pullUpAt is where the run ends instead) }
 * Returns { pts, events, length, start, layout, route } with pts carrying { x, z, s, way, lane, rb,
 * road, man?, park?, off? } and the events net.lanePath gives, plus lineS on lights and zebras,
 * 'stop' / 'pullright' events, and a 'baypark' end with the bay.
 */
export function buildKentRoute(net, spec, { rnd = Math.random, legs = null } = {}) {
  // every test, mock, practice and skill lesson finishes in the test centre car park
  if (spec.manoeuvre === 'either') spec = rnd() < 0.5
    ? { ...spec, manoeuvre: 'baypark', end: 'baypark', bayFrom: spec.bayFrom ?? 38, pullRight: false }
    : { ...spec, manoeuvre: 'pullright', end: 'baypark', bayFrom: spec.bayFrom ?? 38, pullRight: true };
  const tc = spec.tc || centreOf(net, spec.centre || 'herne');
  const layout = testCentreLayout(net, spec.endTc || tc);
  let to = spec.to, bayOff = null, lane = 0;
  const toLot = (spec.end === 'baypark' || spec.end === 'course' || spec.byCentre) && layout.lot;
  if (toLot) {
    // finish on the road short of the car park entrance (approaching toward it)
    lane = layout.roadDist - 17.5; // road centreline n offset from the lot centre
    bayOff = spec.bayFrom ?? (-layout.parallel.D * 38);
    to = layout.at(bayOff, lane);
  }
  const startArg = { x: spec.start.x, z: spec.start.z, maxD: 30, ...(spec.start.fx != null ? { fx: spec.start.fx, fz: spec.start.fz } : {}) };
  const routeOpts = { via: spec.vias || [], noUturn: !!spec.noUturn, avoid: [...(spec.avoid || []), ...outerWays(net)], legs };
  let route = net.route(startArg, to, routeOpts); // legs: test-routes.js remembers legs across its tries
  if (!route) throw new Error(`no route for ${spec.id || 'lesson'}`);
  let lp = net.lanePath(route, { end: spec.end === 'baypark' || spec.end === 'parallel' || spec.end === 'course' ? 'pullup' : spec.end || 'pullup' });
  const duOf = (arr) => {
    if (arr.length < 2) return 0;
    const a = arr[Math.max(0, arr.length - 6)], b = arr[arr.length - 1];
    return (b.x - a.x) * layout.u[0] + (b.z - a.z) * layout.u[1];
  };
  if (spec.end === 'baypark' && layout.lot && bayOff != null && bayOff * duOf(lp.pts) > 0) {
    let r2 = null;
    try { r2 = net.route(startArg, layout.at(-bayOff, lane), routeOpts); } catch { r2 = null; }
    if (r2) {
      const lp2 = net.lanePath(r2, { end: 'pullup' });
      if ((-bayOff) * duOf(lp2.pts) < 0) { route = r2; lp = lp2; }
    }
  }
  const pts = lp.pts;
  let events = lp.events.filter((e) => e.kind !== 'pullup' || (spec.end !== 'baypark' && spec.end !== 'course'));
  fixLines(net, pts, events);
  events = dedupe(events);
  const viaXZ = (spec.vias || []).map((v) => (typeof v === 'number' ? { x: net.nodes.get(v).x, z: net.nodes.get(v).z } : v));
  const out = { pts, events, length: lp.length, start: lp.start, layout, route, tc, viaXZ, spec, net }; // spec as resolved (the manoeuvre picked)
  // parking practice: the pull-up at the end becomes the stop alongside the car in front of the
  // space, and a reversing leg from there into it
  if (spec.end === 'parallel' && spec.space) addRoadParallel(out, spec.space);
  if (spec.end === 'baypark' && layout.lot) addBayPark(out, layout, rnd, !!spec.reverse);
  if (spec.end === 'course' && layout.lot) addCarParkCourse(out, layout);
  // part-way pull-ups and the pull up on the right: on quiet, straight stretches of town road
  const used = [];
  if (spec.pullRight) addPullRight(out, used, rnd);
  const nStops = spec.stops ?? 0;
  for (let k = 0; k < nStops; k++) addStop(out, used, rnd, { angled: spec.angled && k === 0, frac: (k + 1) / (nStops + 1) });
  out.events.sort((a, b) => a.s - b.s);
  return out;
}

/** index of the last path point at or before arc length s (binary search) */
export function idxAtS(pts, s) {
  let lo = 0, hi = pts.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (pts[m].s <= s) lo = m; else hi = m - 1; }
  return lo;
}
const yawAt = (pts, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)]; return Math.atan2(b.x - a.x, b.z - a.z); };

/**
 * Stop lines where roads.js paints them: at a junction the arm's line distance back from the node
 * (as traffic.js stops its cars), at a signal crossing 3.4 m before its centre, and the give-way line
 * 3 m before a zebra's stripes. Lights groups get `lineS`; zebras get `lineS` and the crossing key.
 */
function fixLines(net, pts, events) {
  const view = netView(net);
  for (const e of events) {
    if (e.kind === 'lights') {
      if (e.crossing) { e.lineS = e.s + 1.1; continue; }
      const node = net.nodes.get(e.node);
      if (!node) { e.lineS = e.s; continue; }
      const j = idxAtS(pts, e.s - 3), here = pts[j]?.way, tx = pts[Math.min(pts.length - 1, j + 1)].x - pts[j].x, tz = pts[Math.min(pts.length - 1, j + 1)].z - pts[j].z;
      let dist = 0, best = -2;
      // A signal node that is not a junction is the stop line itself: OSM puts it on the paint, and
      // roads.js paints it there (its signalVia lines, dist 0). Set back by a cross road's width like a
      // junction's, the line the examiner marked was 4 to 8 m before the paint at 49 nodes in the city,
      // so a learner who pulled up to the white line on red was marked for driving through it (Thanington
      // Road and Tourtel Road in Canterbury, Queens Drive in Liverpool, Cromwell Avenue in Warrington).
      const lit = nodeInfo(view, e.node);
      const onLine = !!lit && lit.kind !== 'junction';
      if (!onLine) {
        for (const a of lit?.arms || []) { if (a.way.id !== here) continue; const dot = -(a.ax * tx + a.az * tz); if (dot > best && a.lineDist) { best = dot; dist = a.lineDist; } }
        if (!dist) { let hw = 3; for (const r of node.ways) if (r.way.id !== here && !r.way.rb) hw = Math.max(hw, r.way.halfW); dist = hw + 1; }
      }
      // where the path passes the node
      let nodeS = e.s + 2, bd = Infinity;
      for (let i = idxAtS(pts, e.s - 10); i < pts.length && pts[i].s <= e.s + 12; i++) { const d = hyp(pts[i].x - node.x, pts[i].z - node.z); if (d < bd) { bd = d; nodeS = pts[i].s; } }
      e.lineS = Math.max(0, nodeS - dist);
    } else if (e.kind === 'zebra') e.lineS = e.s + 1.5;
  }
}
/** one decision per set of lights (OSM splits big junctions over several signal nodes) and per zebra */
function dedupe(events) {
  const out = [];
  for (const e of events) {
    if (e.kind === 'lights' && out.some((o) => o.kind === 'lights' && o.group === e.group && e.s - o.s < 90)) continue;
    if (e.kind === 'zebra' && out.some((o) => o.kind === 'zebra' && o.key === e.key && e.s - o.s < 40)) continue;
    out.push(e);
  }
  return out;
}

/** a stretch [s0, s1] with nothing else going on: no junction, crossing, ring or lane change within `pad` m, a town road */
function quietAt(out, s0, s1, pad = 45, used = []) {
  const { pts, events } = out;
  if (s0 < 120 || s1 > out.length - 120) return false;
  if (events.some((e) => e.kind !== 'bend' && (e.lineS ?? e.entryS ?? e.s) > s0 - pad && (e.exitS ?? e.s) < s1 + pad)) return false;
  if (used.some(([a, b]) => s0 < b + 150 && s1 > a - 150)) return false;
  for (let i = idxAtS(pts, s0); i < pts.length && pts[i].s <= s1; i++) {
    const r = pts[i].road; if (!r || r.rb || r.dual || r.nsl || r.limit > 30 || r.lanes > 1 || pts[i].rb || pts[i].man || pts[i].park) return false;
    if (i > 3 && i < pts.length - 4) { // straight: under 12 degrees over 6 m
      let d = yawAt(pts, i + 3) - yawAt(pts, i - 3); d = Math.atan2(Math.sin(d), Math.cos(d));
      if (Math.abs(d) > 0.21) return false;
    }
    const w = wayAt(out, i); if (!w || w.oneway) return false;
  }
  return true;
}
const wayAt = (out, i) => out.route.ways.find((r) => r.way.id === out.pts[i].way)?.way;
/** pick a quiet stretch of `len` m somewhere around fraction `frac` of the route */
function pickStretch(out, len, used, frac, rnd, wayOk = null, sides = [1], also = null) {
  const L = out.length, tries = [];
  for (let k = 0; k < 60; k++) tries.push(L * Math.min(0.9, Math.max(0.08, frac + (rnd() - 0.5) * 0.5)));
  for (let s = 140; s < L - 140; s += 25) tries.push(s);
  const inLot = (s0) => out.pts.slice(idxAtS(out.pts, s0), idxAtS(out.pts, s0 + len) + 1).some((p) => p.park); // never in a car park
  for (const s0 of tries) if (!inLot(s0) && quietAt(out, s0, s0 + len, 45, used) && (!wayOk || wayOk(wayAt(out, idxAtS(out.pts, s0 + len / 2)))) && sides.every((side) => kerbClear(out, s0 - 12, s0 + len + 12, side)) && (!also || also(s0))) return s0;
  return null;
}
/**
 * No car parked along the kerb on this side (+1 left of travel, -1 right) between s0 and s1: a
 * pull-up there would stop on top of one, and the path there is already bent out round them.
 */
function kerbClear(out, s0, s1, side) {
  const net = out.net, pts = out.pts;
  if (!net?.parked) return true;
  for (let i = idxAtS(pts, Math.max(0, s0)); i < pts.length && pts[i].s <= s1; i += 3) {
    const p = pts[i], h = yawAt(pts, i), fx = Math.sin(h), fz = Math.cos(h);
    for (const c of net.parked.near(p.x, p.z, 7)) {
      const lat = (c.x - p.x) * fz - (c.z - p.z) * fx; // + = left of travel
      if (lat * side > 0) return false;
    }
  }
  return true;
}
/**
 * No other road joining at this kerb (+1 left of travel, -1 right) between s0 and s1. A side road the
 * route does not turn into is no event on it, so a pull-up could land across its mouth: the pull-up
 * on the right did where East Cross Road meets Glenavon Road (Birmingham seed 6), and was marked
 * a metre from a kerb that was not there.
 */
function noSideRoad(out, s0, s1, side) {
  const net = out.net, pts = out.pts;
  if (!net?.nearest) return true;
  for (let i = idxAtS(pts, Math.max(0, s0)); i < pts.length && pts[i].s <= s1; i += 3) {
    const p = pts[i], w = net.ways.get(p.way);
    if (!w) continue;
    const h = yawAt(pts, i), o = side * (w.halfW * (side > 0 ? 0.5 : 1.5) + 3); // from my lane's centre to 3 m beyond that kerb
    const n = net.nearest(p.x + Math.cos(h) * o, p.z - Math.sin(h) * o, 9);
    if (n && n.way.id !== p.way && n.dist < (n.way.halfW || 3) + 1) return false;
  }
  return true;
}
/** shift path points sideways (+ = left) by off(s) between s0 and s1, marking them as a manoeuvre */
function shift(pts, s0, s1, off, tag) {
  const base = pts.map((p) => ({ x: p.x, z: p.z }));
  for (let i = idxAtS(pts, s0); i < pts.length && pts[i].s <= s1; i++) {
    const h = yawAt(base, i), o = off(pts[i].s);
    pts[i].x = base[i].x + Math.cos(h) * o; pts[i].z = base[i].z - Math.sin(h) * o;
    pts[i].off = o;
    if (tag) pts[i][tag] = true;
  }
}
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/**
 * A pull-up part way: "pull up on the left at the next safe place", then move off again. The path
 * eases 0.45 m towards the kerb for the stop. An angled start puts a parked car 7 m ahead of the
 * stopping point and swings the path out round it.
 */
function addStop(out, used, rnd, { angled = false, frac = 0.5 } = {}) {
  // Not opposite cars parked on the far kerb: the traffic coming the other way is out on the centre
  // line round them, and a learner moving off from the kerb there met it head on (Stoke seed 6); an
  // angled start swings 2.3 m out round its own car as well, and passed them a hand's width off
  // (Leeds seed 5, a serious fault). Nor across the mouth of a side road.
  const len = angled ? 60 : 40, s0 = pickStretch(out, len, used, frac, rnd, null, [1], (s) => noSideRoad(out, s + 4, s + 36, 1) && kerbClear(out, s + 4, s + len, -1));
  if (s0 == null) return;
  used.push([s0, s0 + len]);
  const sStop = s0 + 18, pts = out.pts;
  // lane centre to kerb, less half a car and a hand's width: where a careful driver stops
  const w = wayAt(out, idxAtS(pts, sStop)), room = w ? Math.max(0, w.halfW - Math.abs(netLaneOff(w)) - 1.15) : 0.4;
  const kerb = Math.min(0.6, room);
  const e = { kind: 'stop', s: sStop, angled, text: angled ? 'Pull up on the left, just behind the parked car, please.' : 'Pull up on the left at the next safe place, please.' };
  if (!angled) shift(pts, s0, s0 + len, (s) => kerb * Math.min(ease((s - s0) / 14), ease((s0 + len - s) / 12)), 'man');
  else {
    // the parked car: nose 7 m past where we stop, tight to the kerb; the way out swings 2.3 m right round it
    const iP = idxAtS(pts, sStop + 9.5), h = yawAt(pts, iP), off = kerb + 0.15;
    e.parked = { x: pts[iP].x + Math.cos(h) * off, z: pts[iP].z - Math.sin(h) * off, heading: h };
    shift(pts, s0, s0 + len, (s) => (s < sStop ? kerb * ease((s - s0) / 14) : s < sStop + 1 ? kerb : s < sStop + 13 ? kerb + (-2.3 - kerb) * ease((s - sStop - 1) / 6) : -2.3 * (1 - ease((s - sStop - 13) / 22))), 'man');
  }
  out.events.push(e);
}
function netLaneOff(w) { return w.oneway ? 0 : w.halfW / 2; }

/**
 * Pull up on the right and reverse about two car lengths (DVSA manoeuvre): across to the right-hand
 * kerb over 25 m, stop, reverse 8 m, then back to the left over 30 m. Needs a quiet two-way street.
 */
function addPullRight(out, used, rnd) {
  // Both kerbs clear of parked cars for the whole stretch (pickStretch's `sides`): cars parked on
  // the far kerb bring the traffic coming the other way out on to the centre line just where the
  // learner crosses to it, and a shorter clear zone had the two nose to nose and the learner
  // reversing into the car behind (Warrington seed 6, Capesthorne Road). Few quiet streets have
  // 134 m of that once the streets have parked cars, so the choice often falls to any road with
  // room -- but never in the last 160 m before lights, where the first such pull-up sat on the
  // wrong side in a standing queue with the road locked solid both ways (London seed 2, Aerodrome
  // Road), and never across the mouth of a side road.
  const len = 110, clear = (s0) => noSideRoad(out, s0 + 30, s0 + 85, -1)
    && !out.events.some((e) => e.kind === 'lights' && (e.lineS ?? e.s) > s0 && (e.lineS ?? e.s) < s0 + len + 160);
  const quiet = (w) => w.cls === 'residential' || w.cls === 'unclassified';
  const s0 = pickStretch(out, len, used, 0.55, rnd, quiet, [1, -1], clear) ?? pickStretch(out, len, used, 0.55, rnd, null, [1, -1], clear);
  if (s0 == null) return;
  used.push([s0, s0 + len]);
  const pts = out.pts, w = wayAt(out, idxAtS(pts, s0 + 40));
  const right = -(w.halfW + w.halfW / 2 - 1.15); // from my lane centre to 0.3 m off the far kerb
  const sA = s0 + 20, sStop = sA + 40;
  // back across to the left fairly briskly once moving, so a car coming the other way has room
  shift(pts, s0, s0 + len, (s) => (s < sA + 28 ? right * ease((s - sA) / 28) : s < sStop + 2 ? right : right * (1 - ease((s - sStop - 2) / 14))), 'man');
  out.events.push({ kind: 'pullright', s: sA, stopS: sStop, reverse: 8.5, text: 'Pull up on the right-hand side of the road when it is safe, please.' });
}

/**
 * The end of the test at Herne Bay: off the road into the car park, along the aisle and forward
 * into a free bay. The tail is a polyline with rounded corners, resampled every 0.75 m.
 */
function addBayPark(out, layout, rnd, reverse = false) {
  const { pts, events } = out;
  const last = pts[pts.length - 1];
  const lastL = layout.local(last.x, last.z), lane = lastL.n; // the road lane we arrive in
  // travel along +u or -u?
  const pv = pts[Math.max(0, pts.length - 6)], du = (last.x - pv.x) * layout.u[0] + (last.z - pv.z) * layout.u[1], dirU = du >= 0 ? 1 : -1;
  // a bay well inside the car park (the eyesight car takes one near the end)
  const pick = layout.bays.filter((b) => b.o * dirU > -6 && b.o * dirU < 8);
  const bay = pick[Math.floor(rnd() * pick.length)] || layout.bays[5];
  let entryU = -16 * dirU;
  const aisleN = 3.2, bayN = -4, turnDir = dirU === layout.parallel.D ? 'left' : 'right';
  // Forward: along the aisle and nose in. Reverse: along the aisle past the bay, a metre further
  // from the bays for room, stop, then back into it. The reversing leg is part of the path, marked
  // rev, so s still grows along it: the lesson tracks the car into the bay, the autopilot reverses
  // along it, and the end is the bay itself.
  const revStop = bay.o + 7.5 * dirU, revN = aisleN + 2.2; // stopped well out from the bays: a longer straight run back into one
  let preEntry;
  if (lastL.u * dirU > -18) {
    entryU = Math.max(-16, Math.min(16, lastL.u + 6 * dirU));
    preEntry = [[lastL.u, lane], [entryU + 2 * dirU, aisleN + 1.5]];
  } else {
    preEntry = [[lastL.u, lane], [entryU - 5 * dirU, lane], [entryU + 2 * dirU, aisleN + 1.5]];
  }
  const corners = (reverse
    ? [...preEntry, [entryU + 6 * dirU, revN], [revStop, revN]]
    : [...preEntry, [entryU + 6 * dirU, aisleN], [bay.o - 5.8 * dirU, aisleN], [bay.o, aisleN - 5.6], [bay.o, bayN]]
  ).map(([uo, no]) => layout.at(uo, no));
  const radii = preEntry.length === 2 ? (reverse ? [0, 4, 3, 0] : [0, 4, 3, 5.4, 0, 0]) : (reverse ? [0, 4, 4, 3, 0] : [0, 4, 4, 3, 5.4, 0, 0]);
  const raw = roundCorners(corners, radii);
  const s0 = last.s;
  let s = s0, prev = last;
  // tail: the way in to the car park, laid straight in the car park's own (u, n), not along the road:
  // where the road curves (Elder Road at Stoke's test centre) or is another way than the one the car
  // came along (Wilton Avenue at Milton Keynes), it leaves the road's line, so the examiner does not
  // judge the kerb against the road there (lessons.js kentPosition)
  const meta = { way: last.way, lane: 1, rb: null, tail: true, road: { lanes: 1, limit: 10, nsl: false, dual: false, rb: null } };
  // The car park's 10 mph is the car park's. The tail's first metres are still on the road it turns off:
  // road.limit says 10 there for the autopilot, which slows for the turn, but marked to it a learner
  // doing 25 in a 30 was "well over the limit", a serious fault, before the car park was in sight.
  // markLimit is the limit the examiner marks to (lessons.js): the road's own, as far as the lot.
  const onRoad = roadMark(last, layout);
  const tail = [];
  const lay = (line, rev) => {
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1], b = line[k], L = hyp(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(L / 0.75));
      for (let j = 1; j <= n; j++) {
        const x = a.x + ((b.x - a.x) * j) / n, z = a.z + ((b.z - a.z) * j) / n;
        s += hyp(x - prev.x, z - prev.z);
        prev = { x, z, s, ...meta, park: layout.inLot(x, z) || k > 1 || rev, ...(rev ? { rev: true } : onRoad(x, z)) };
        tail.push(prev);
      }
    }
  };
  lay(raw, false);
  const revS = s;
  if (reverse) events.push({ kind: 'leg', s: revS, rev: false, nextRev: true });
  if (reverse) lay(roundCorners([[revStop, revN], [bay.o, revN], [bay.o, bayN]].map(([uo, no]) => layout.at(uo, no)), [0, 5.2, 0]), true);
  pts.push(...tail);
  out.length = s;
  // The direction is given 65 m before the turn in, as for a turn anywhere else, though not before the
  // junction before it is done with. Counted back from the bay, at the far end of the tail, it came 20
  // to 40 m before the turn: two seconds' notice at 25 mph, on a road the learner has never seen.
  const turnS = s0 + (preEntry.length === 3 ? Math.abs(entryU - 5 * dirU - lastL.u) : 0);
  const sayS = Math.min(s - 65, Math.max(turnS - 65, spokenBefore(events, s0) + 8));
  events.push(reverse
    ? { kind: 'baypark', s, bay, dir: turnDir, reverse: true, revS, entryS: s0 + 6, sayS, text: `At the end of the road, turn ${turnDir} into the test centre car park. Drive past a bay, stop, and reverse into it, please.` }
    : { kind: 'baypark', s, bay, dir: turnDir, entryS: s0 + 6, sayS, text: `At the end of the road, turn ${turnDir} into the test centre car park, and drive forward into a bay, please.` });
  out.bay = bay;
}
/** a car-park tail's points that are still on the road it turns off: the limit the examiner marks them to */
function roadMark(last, layout) {
  const limit = last.road?.limit;
  return (x, z) => (limit != null && !layout.inLot(x, z) ? { markLimit: limit } : {});
}
/** where the last direction given before arc length s0 is over with (lessons.js endOf), 0 if there is none */
function spokenBefore(events, s0) {
  let end = 0;
  for (const e of events) {
    if (!['turn', 'emerge', 'cross', 'mini', 'rb', 'merge', 'diverge', 'laneChange'].includes(e.kind) || e.s >= s0) continue;
    end = Math.max(end, e.kind === 'rb' ? e.exitS + 8 : e.kind === 'diverge' ? e.s + 110 : (e.lineS ?? e.s) + 12);
  }
  return end;
}
/**
 * The car park course, the end of the parking practice: in off the road and forward into a bay, reverse
 * out facing back up the car park, past another bay and reverse into it, drive out and pull up
 * alongside the front parked car, then reverse into the space behind it. Six legs, forward and reverse
 * in turn; the reversing ones are marked rev. A 'leg' event at the end of each leg says which way the
 * next one goes and, where one is due, which manoeuvre is judged there (lessons.js). Distances are in
 * the layout's (u, n), u counted in D (testCentreLayout: the way in).
 */
function addCarParkCourse(out, layout) {
  const { pts, events } = out, P = layout.parallel, D = P.D;
  const last = pts[pts.length - 1], lastL = layout.local(last.x, last.z), lane = lastL.n;
  const bayAt = (o) => layout.bays.find((b) => Math.abs(b.o - o * D) < 0.2);
  const oA = 7.8, oB = 2.6, A = bayAt(oA), B = bayAt(oB);
  const aisleN = 3.2, bayN = -4, revN = 4.6, outN = 6.0, entryU = -16; // revN: low enough that a car swinging out of a bay keeps clear of the parked cars
  const uE = P.us * D + 2.5, uStop = uE - 10; // where the car ends in the space (towards the back car), and where it stops alongside the front one
  const meta = { way: last.way, lane: 1, rb: null, tail: true, road: { lanes: 1, limit: 10, nsl: false, dual: false, rb: null } }; // tail: as in addBayPark
  let s = last.s, prev = last;
  const W = (uo, no) => layout.at(uo * D, no);
  const onRoad = roadMark(last, layout); // the way in is still the road's limit, as in addBayPark
  let wayIn = true; // the first leg, in off the road
  const lay = (line, rev) => {
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1], b = line[k], L = hyp(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(L / 0.6));
      for (let j = 1; j <= n; j++) {
        const x = a.x + ((b.x - a.x) * j) / n, z = a.z + ((b.z - a.z) * j) / n;
        s += hyp(x - prev.x, z - prev.z);
        prev = { x, z, s, ...meta, park: true, ...(rev ? { rev: true } : wayIn ? onRoad(x, z) : {}) };
        pts.push(prev);
      }
    }
  };
  const leg = (corners, radii, rev) => { const s0 = s; lay(roundCorners(corners.map(([uo, no]) => W(uo, no)), radii), rev); return s0; };
  // the S into the space: a half cosine across from the aisle to the space's line, long enough for the lock
  const sLine = (u0, n0, u1, n1, k = 24) => Array.from({ length: k + 1 }, (_, i) => { const t = i / k; return W(u0 + (u1 - u0) * t, n0 + ((n1 - n0) * (1 - Math.cos(Math.PI * t))) / 2); });
  const ordinal = (k) => ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh'][k - 1] || `${k}th`;
  const nthA = layout.bays.filter((b) => b.o * D <= oA + 0.1).length; // counted from the way in
  const before = spokenBefore(events, last.s);
  const s1 = leg([[lastL.u * D, lane], [entryU - 5, lane], [entryU + 2, aisleN + 1.5], [entryU + 6, aisleN], [oA - 5.8, aisleN], [oA, aisleN - 5.6], [oA, bayN]], [0, 4, 4, 3, 5.4, 0, 0], false);
  wayIn = false;
  const first = { kind: 'park', s: s, sayS: s1 + 6, text: `Turn left into the test centre car park, and drive forward into the ${ordinal(nthA)} bay on your left, please.` };
  events.push(first);
  events.push({ kind: 'leg', s, rev: false, nextRev: true, task: { type: 'bay', bay: A } });
  const s2 = leg([[oA, bayN], [oA, revN], [oA + 7, revN]], [0, 5.2, 0], true);
  events.push({ kind: 'park', s, sayS: s2 - 1.5, text: 'Now reverse out, turning so that you finish facing back along the car park.' });
  events.push({ kind: 'leg', s, rev: true, nextRev: false });
  const s3 = leg([[oA + 7, revN], [oB - 7.5, revN]], [0, 0], false);
  events.push({ kind: 'park', s, sayS: s3 - 1.5, text: 'Drive back along the car park. The bay two along from the one you used, on your right: go past it, stop, and reverse into it, please.' });
  events.push({ kind: 'leg', s, rev: false, nextRev: true });
  const s4 = leg([[oB - 7.5, revN], [oB, revN], [oB, bayN]], [0, 5.2, 0], true);
  events.push({ kind: 'leg', s, rev: true, nextRev: false, task: { type: 'revbay', bay: B } });
  const s5 = leg([[oB, bayN], [oB, outN], [uStop, outN]], [0, 5.2, 0], false);
  events.push({ kind: 'park', s, sayS: s5 - 1.5, text: 'Drive out and pull up alongside the parked car ahead on your left, about a metre out from it.' });
  events.push({ kind: 'leg', s, rev: false, nextRev: true });
  const s6 = s; lay(sLine(uStop, outN, uE, P.n), true);
  events.push({ kind: 'parallel', course: true, s, space: P.space, sayS: s6 - 1.5, text: 'Now reverse into the space behind it, please, and finish parallel to the edge and inside the space.' });
  // The way in is asked for 65 m before the turn, as a turn anywhere else is (it was said 10 m before
  // it, with the turn already begun for a learner at 20 mph). Not before the junction before it is done
  // with, and not until 30 m past the last place the lesson's emergency stop can come (lessons.js plans
  // it up to 200 m from the end), so the stop is never called on top of the direction.
  const turnS = s1 + Math.abs(entryU - 5 - lastL.u * D);
  first.sayS = Math.min(first.sayS, Math.max(turnS - 65, before + 8, s - 170));
  out.length = s;
  out.parkedCars = P.cars;
  out.bay = B;
}
/**
 * The parking practice's space, at the kerb of a street parked up (parked.js marks one now and then:
 * a car and a half of kerb between two parked cars). The route ends alongside the car in front of it,
 * where the pull-up was; from there a reversing leg runs back into the space, as the car park
 * course's does (addCarParkCourse): straight back, then two arcs of PARK_R, in towards the kerb and
 * straight again, timed to finish at PARK_END (a little behind the middle of the space, which leaves
 * room in front). The examiner tracks the car on the leg it is on and says when to reverse; the
 * autopilot backs in with parallelKent (lessons.js), steering by the same numbers. The two parked
 * cars either side are the ones the examiner minds being touched.
 *
 * The numbers: a learner car 4.53 x 1.94 stopped about 0.7 m out from the front car, a space of
 * SPACE_L 7.4 with 4.7 m cars 0.4 m past each end. Swept against both cars, arcs of 4 m (the car
 * turns 3.5 m at full lock) finishing 1.1 m behind the middle keep 0.6 m off each; arcs of 5.2 m
 * starting with the tail just past the front car's (what this was) went 0.24 m into the front car.
 */
export const PARK_R = 4.0; // the arcs into the space (the car's centre): nine tenths of full lock
export const PARK_END = { X: -1.1, Y: -0.2 }; // where the car's centre finishes, in the space's frame (X along it, Y towards the kerb)
export const parkEndX = (sp) => -Math.max(0.25, Math.min(1.1, ((sp?.len || 7.4) - 5.2) * 0.5));
export const parkRadius = (sp) => ((sp?.len || 7.4) < 7.0 ? 3.7 : PARK_R);
export const spaceKey = (sp) => (sp ? `${sp.way}:${Math.round(sp.s)}` : '');
function addRoadParallel(out, sp) {
  const { pts, events, net } = out;
  const pu = events.find((e) => e.kind === 'pullup');
  if (!pu || pts.length < 2) return;
  pu.kind = 'leg'; pu.rev = false; pu.nextRev = true; delete pu.text; // the stop alongside: the forward leg ends here
  const fx = Math.sin(sp.yaw), fz = Math.cos(sp.yaw), lx = fz, lz = -fx; // along the space (the way the car faces in it), and its left: the kerb
  const last = pts[pts.length - 1], X0 = (last.x - sp.x) * fx + (last.z - sp.z) * fz, Y0 = (last.x - sp.x) * lx + (last.z - sp.z) * lz;
  const R = parkRadius(sp), endX = parkEndX(sp);
  const A = Math.max(0.3, PARK_END.Y - Y0), phi = Math.acos(Math.max(-1, 1 - A / (2 * R))), long = 2 * R * Math.sin(phi);
  const X1 = Math.min(X0, endX + long), Xe = X1 - long;
  const P = (X, Y) => ({ x: sp.x + fx * X + lx * Y, z: sp.z + fz * X + lz * Y });
  const line = [];
  for (let X = X0; X > X1 + 0.25; X -= 0.5) line.push(P(X, Y0));
  for (let k = 0; k <= 12; k++) { const t = (phi * k) / 12; line.push(P(X1 - R * Math.sin(t), Y0 + R * (1 - Math.cos(t)))); }
  for (let k = 11; k >= 0; k--) { const u = (phi * k) / 12; line.push(P(Xe + R * Math.sin(u), Y0 + A - R * (1 - Math.cos(u)))); }
  const meta = { way: last.way, lane: 1, rb: null, dir: last.dir, road: { ...(last.road || {}), limit: 10 }, park: true, rev: true };
  let s = last.s, prev = last;
  const sStop = s;
  for (const q of line.slice(1)) { const d = hyp(q.x - prev.x, q.z - prev.z); if (d < 0.05) continue; s += d; prev = { ...q, s, ...meta }; pts.push(prev); }
  const tightTag = sp.tight ? ' tight' : '';
  events.push({ kind: 'park', s: sStop, sayS: sStop - 2, text: `Now reverse into the${tightTag} space behind it, please. Look all round first, and finish parallel to the kerb and inside the lines.` });
  events.push({ kind: 'parallel', s, space: sp, legs: true, text: `Pull up alongside the car in front of the${tightTag} marked space, about a metre out from it, then reverse into the space behind it. Finish parallel to the kerb and inside the lines.`, sayS: sStop - 90 });
  out.length = s;
  // the cars either side of the space
  const way = net.ways.get(sp.way);
  out.parkedCars = (way && net.parked ? net.parked.on(way) : []).filter((c) => c.side === sp.side && Math.abs(c.s - sp.s) < sp.len / 2 + 4).map((c) => ({ x: c.x, z: c.z, heading: c.yaw }));
}
/**
 * The parking practice from where the car is: the nearest marked space within r m that a route can
 * reach travelling the way its side's traffic flows, the route ending alongside the car in front of
 * it. null when there is none. (main.js; lesson-check)
 *
 * The via is the junction the street's traffic on that side comes from, at least PARK_RUN_IN m before
 * the space, so there is room to line up. A point in the street there (what this was) let the route
 * arrive at it driving the other way and turn round on the spot, a U-turn 70 m before the space and
 * up the kerb (Manchester, Ashwood Avenue); a junction holds the route to noUturn's rules. A space
 * with no such junction (a cul-de-sac's), or no route that way, gives way to the next nearest.
 */
const PARK_RUN_IN = 35;
export function parkPracticeSpec(net, from, r = 3000, opts = {}) {
  const { exclude = null, tight = null, minDist = 0 } = opts || {};
  const start = { x: from.x, z: from.z, ...(from.fx != null ? { fx: from.fx, fz: from.fz } : {}) };
  const cands = net.parked?.spacesNear(from.x, from.z, r, 28) || [];
  if (!cands.length) return null;
  const trySpace = (sp) => {
    const w = net.ways.get(sp.way), k = sp.side > 0 ? 1 : -1;
    if (!w?.links?.length || (w.oneway && k < 0)) return null; // (a one-way street's right-hand kerb: the space faces the wrong way)
    // back along the way against its flow from the space to the first junction PARK_RUN_IN m or more away
    let li = w.links.findIndex((l) => sp.s >= w.cum[l.i0] && sp.s < w.cum[l.i1]);
    if (li < 0) return null;
    let node = null;
    for (; li >= 0 && li < w.links.length; li -= k) {
      const l = w.links[li], n = k > 0 ? l.a : l.b, ns = k > 0 ? w.cum[l.i0] : w.cum[l.i1];
      if (!n) break; // the way's dead end
      if (Math.abs(sp.s - ns) >= PARK_RUN_IN) { node = n; break; }
    }
    if (node == null) return null;
    const at = (s) => net.laneCentre(w, k, Math.max(0, Math.min(w.len, s))), to = at(sp.s + k * (sp.len / 2 + 2.4 + 1.2));
    const spec = { centre: 'herne', start, vias: [node], to: { x: to.x, z: to.z }, end: 'parallel', space: sp, noUturn: true };
    let ok = null;
    try { ok = net.route({ x: start.x, z: start.z, maxD: 30, ...(start.fx != null ? { fx: start.fx, fz: start.fz } : {}) }, spec.to, { via: spec.vias, noUturn: true, avoid: outerWays(net) }); } catch { ok = null; }
    // and it comes along the street the way that side's traffic goes: from the junction the route may
    // not turn straight back (it came out of this street), and round the block it can come at the
    // space from the far end, which leaves it on the learner's right (Coventry, Hawkhurst Road)
    const lastWay = ok?.ways[ok.ways.length - 1];
    return lastWay && lastWay.way === w && lastWay.dir === k ? spec : null;
  };
  const isFresh = (sp) => !(exclude && exclude.has(spaceKey(sp))) && hyp(sp.x - from.x, sp.z - from.z) >= minDist;
  const matchTight = (sp) => tight == null || !!sp.tight === tight;
  const passes = [
    (sp) => isFresh(sp) && matchTight(sp),
    (sp) => isFresh(sp),
    (sp) => matchTight(sp),
    () => true,
  ];
  const checked = new Map();
  for (const pred of passes) {
    for (const sp of cands) {
      if (!pred(sp)) continue;
      const k = spaceKey(sp);
      if (checked.has(k)) continue;
      const spec = trySpace(sp);
      checked.set(k, spec);
      if (spec) return spec;
    }
  }
  return null;
}
/** a polyline with each inner corner replaced by a quadratic curve of the given radius */
function roundCorners(P, R) {
  const out = [P[0]];
  for (let i = 1; i < P.length - 1; i++) {
    const a = P[i - 1], b = P[i], c = P[i + 1], r = R[i] || 0;
    const la = hyp(b.x - a.x, b.z - a.z), lc = hyp(c.x - b.x, c.z - b.z);
    if (!r || la < 0.1 || lc < 0.1) { out.push(b); continue; }
    const rr = Math.min(r, la * 0.5, lc * 0.5);
    const A = { x: b.x + ((a.x - b.x) * rr) / la, z: b.z + ((a.z - b.z) * rr) / la }, C = { x: b.x + ((c.x - b.x) * rr) / lc, z: b.z + ((c.z - b.z) * rr) / lc };
    out.push(A);
    for (let k = 1; k < 8; k++) { const t = k / 8, u = 1 - t; out.push({ x: u * u * A.x + 2 * u * t * b.x + t * t * C.x, z: u * u * A.z + 2 * u * t * b.z + t * t * C.z }); }
    out.push(C);
  }
  out.push(P[P.length - 1]);
  return out;
}

/**
 * A Kent route spec moved by [dx, dz]: Driving City sets Herne Bay down elsewhere (tools/driving-city.mjs)
 * with its node ids unchanged, so only the points written as { x, z } move.
 */
export function shiftSpec(spec, [dx, dz]) {
  const P = (p) => (p && typeof p === 'object' ? { ...p, x: p.x + dx, z: p.z + dz } : p);
  return { ...spec, start: P(spec.start), to: P(spec.to), pullUpAt: P(spec.pullUpAt), vias: spec.vias?.map(P) };
}

// ---------- the lessons' routes ----------
// Each lesson starts RIGHT at the streets that teach its skill (zero dead commute from the test centre).
// Vias are graph node ids or points on two-way roads; shiftSpec moves them to Herne Bay's city offset.
const HB_EAST  = { x: 3335, z: -4743.2 };                     // The Boulevard, eastbound kerb, outside the test centre
const REC_NE   = { x: 3130, z: -4870, fx: 0.65, fz: -0.76 };  // Reculver Road straight, heading NE (quiet residential)
const REC_SW   = { x: 3568, z: -5343, fx: -0.65, fz: 0.76 };  // Reculver Road straight, heading SW back toward Herne Bay TC
const KINGS_J  = { x: 2005, z: -5435, fx: -0.95, fz: -0.3 };  // King's Road inside Herne Bay town (55 m to first junction)
const KINGS_X  = { x: 2110, z: -5400, fx: -0.95, fz: -0.3 };  // King's Road just east of first zebra (100 m to first crossing)
const RB_START = { x: 3320, z: -4746, fx: -1, fz: 0 };        // Approaching Margate Rd / Altira rings (56 m to first roundabout)
const EDD_APP  = { x: 2256, z: -4406 };                       // Approach to Eddington Junction & A299 slip road
const SEAV_MAN = { x: 3320, z: -5570, fx: 0.7, fz: 0.7 };     // Sea View Road residential straight -> pull up on right, emergency stop, bay park
const CT_NW    = { x: -815, z: 5060 };                        // New Dover Road, north-west bound kerb, by the Canterbury centre
export const KENT_ROUTES = {
  // 1. Moving off and stopping: quiet Reculver Road straight — 3 pull-ups (1 angled start behind a parked car), ending in the test centre car park.
  // From the far end of Reculver Road, heading back towards the test centre (as the clutch lesson does): started at the near
  // end, the route went out to node 1089 first and turned round in the road there, told only to "follow the road round"
  // (tools/net-check.mjs counts U-turns, and had been failing on this one).
  moveoff: { centre: 'herne', start: REC_SW, vias: [1089, 4495], end: 'baypark', bayFrom: 38, stops: 3, angled: true },
  // 2. Gearbox / controls: quiet straight Reculver Road — 2 guaranteed stops for drills, ending in the test centre car park
  clutch: { centre: 'herne', start: REC_SW, vias: [1089], end: 'baypark', bayFrom: 38, stops: 2 },
  autocontrols: { centre: 'herne', start: REC_SW, vias: [1089], end: 'baypark', bayFrom: 38, stops: 2 },
  // Gears (manual): Reculver Road, Mickleburgh Hill, A299 link up to 40, Eddington rings (change down, block change), A299 at 70 in fifth, off at Margate Rd, into the car park
  gears: { centre: 'herne', start: HB_EAST, vias: [{ x: 3300, z: -4746 }, 1000, 1179, 466, 469, 1723], end: 'baypark', bayFrom: 38 },
  // 3. Junctions: starts RIGHT inside Herne Bay town grid (55 m to first junction) — ~21 turns, T-junctions, crossroads & mini roundabout, ending in the car park
  junctions: { centre: 'herne', start: KINGS_J, vias: [996, 997, 1000, 1274, 2612, 2613, 1179, 999, 2008, 1003, 1720, 4685, 1709], end: 'baypark', bayFrom: 38 },
  // 4. Roundabouts: starts 56 m before the first Margate Road ring -> Altira -> Eddington multi-lane rings -> right round the Greenhill
  // roundabout and back, ending in the car park. (It used to go on down Greenhill Bridge Road to Sea Street, vias 3300 and 4224, from when
  // the lesson ended there; ending at the test centre instead, it turned round in the road on Sea Street: the other U-turn net-check caught.)
  roundabouts: { centre: 'herne', start: RB_START, vias: [4403, 121, 4066, 4214, 4217], end: 'baypark', bayFrom: 38 },
  // 5. Crossings and lights: starts RIGHT on King's Road (100 m to Zebra #1) -> 5 zebras and 5 sets of crossing lights, ending in the car park
  crossings: { centre: 'herne', start: KINGS_X, vias: [996, 1085, 1179, 999, 1003, 1719, 1710, 1720, 4015, 4683, 4848, 2453], end: 'baypark', bayFrom: 38 },
  // 6. Dual carriageways: starts right approaching Eddington Junction -> Eddington rings -> A299 slip road merge at 70 mph -> diverge at Margate Road -> test centre car park
  dual: { centre: 'herne', start: EDD_APP, vias: [121, 466, 469, 1723], end: 'baypark', bayFrom: 38 },
  // 7. Emergency stop and manoeuvres: Sea View Rd (pull up on right & reverse 2 car lengths) -> Reculver Rd straight (Emergency stop!) -> Herne Bay test centre forward bay park
  manoeuvres: { centre: 'herne', start: SEAV_MAN, vias: [1089, 4495], end: 'baypark', bayFrom: 38, pullRight: true },
  // 8 and 9. Bay parking, forward in and reverse in: the same last stretch to the test centre, into its car park
  baypark: { centre: 'herne', start: SEAV_MAN, vias: [4495], end: 'baypark', bayFrom: 38 },
  revbay: { centre: 'herne', start: SEAV_MAN, vias: [4495], end: 'baypark', bayFrom: 38, reverse: true },
  // 11. The parking practice: the pull up on the right and the emergency stop on the way, then the car park course
  parking: { centre: 'herne', start: SEAV_MAN, vias: [1089, 4495], end: 'course', bayFrom: 38, pullRight: true },
  // the Herne Bay test: A299 both ways, Eddington, Greenhill, Sea Street, the town, Beltinge, Mickleburgh Hill
  // the Canterbury test: St George's Place lights, the ring road clockwise (St George's, Rhodaus Town,
  // Wincheap, Rheims Way, the London Road roundabout), St Peter's Place, Kingsmead, the A28 Sturry Road
  // dual carriageway, the three-lane Northgate and Chaucer roundabouts, back down New Dover Road into the car park.
  // (The A2 has no junction to turn at inside the map: its next ones, Bridge and Harbledown, are off it.)
  'mock-canterbury': { centre: 'canterbury', start: CT_NW, vias: [41, 209, 384, 185, 502, 453, 3572, 100, 223, { x: -177, z: 3440 }, 224, 99, 96, 198, 42, 4289, 4290], end: 'baypark', stops: 2, angled: true, pullRight: true },
  // the Herne Bay test: Reculver Road and Beltinge, Central Parade's zebras, the town's 20 mph streets,
  // King's Road, Sea Street and its lights, the Greenhill roundabout, the A2990, Eddington B and A, the
  // A299 at 70, off at Margate Road. One manoeuvre, picked on the day: the bay park at the end, or
  // pulling up on the right.
  mock: { centre: 'herne', start: HB_EAST, vias: [{ x: 3300, z: -4746 }, 4495, 1089, 947, 1721, 4683, 4848, 2453, 2713, 1177, 1000, 997, 1085, 1179, 4230, 4224, 3300, 4218, 4216, 128, 466, 469, 1723], end: 'baypark', bayFrom: 38, stops: 2, angled: true, manoeuvre: 'either', pullUpAt: { x: 3420, z: -4743.5 } },
};
