// A test-route pool for ANY test centre, read off the road network instead of written by hand.
//
// Kent's two pools in test-routes.js were authored: an examiner's-eye list of the big road, the
// estates and the way home, every via a hand-picked node, then swept with the autopilot. That does
// not scale to 350 centres. This builds the same shape of pool from the map around a centre:
//   mains  the big-road parts: two junction nodes 350-900 m apart on a dual carriageway or 40+ road,
//          and the entry/exit of every multi-lane roundabout (validateRoute demands one of each)
//   loops  the estates: residential junctions clustered on a 350 m grid, each cell an estate the
//          router picks a junction inside, so one estate drives differently from test to test
// generateTest then assembles, routes, lane-paths and validates exactly as it does for Kent, so a
// route here passes the same fairness checks (two roundabouts, left and right turns, emerging, a
// crossing or lights, 14-16 minutes) or is rejected. Pure data and maths: node runs it
// (tools/testgen-check.mjs).

import { testCentreLayout } from './lesson-routes.js';
import { REGIONS } from '../../tools/regions.mjs';

const BIG = new Set(['trunk', 'primary', 'secondary', 'tertiary']);
const ESTATE = new Set(['residential', 'unclassified', 'living_street', 'tertiary']);
/**
 * A junction inside an estate, the kind a test goes round: every road at it a street (not all of them
 * tertiary, which is a main road's junction), and three ways or more a car may leave by, so it is a
 * junction and not a bend. The loops below are made of these, and test-routes.js longerWay takes a
 * test that is running early round one more.
 */
export function estateJunction(n) {
  if (n.kind !== 'junction' || n.rb) return false;
  const ws = n.ways.map((r) => r.way);
  if (ws.length < 2 || !ws.every((w) => ESTATE.has(w.cls) && !w.rb && !w.link)) return false;
  if (ws.filter((w) => w.cls === 'tertiary').length === ws.length) return false;
  return n.arms().filter((a) => a.legal).length >= 3;
}

/**
 * autoPool(net, tc, { key, world, radius }) -> a pool generateTest accepts in place of a POOLS key.
 * tc: the test centre { name, x, z } (net.testCentres[0] for a city region).
 *
 * How far out it looks is set by the map, not by a constant. A part near the edge is a part whose
 * approaches were cut off by the fetch, and a route to it is a route the validator throws away:
 * Manchester's two multi-lane roundabouts sat 2.3 km out on a 2.5 km map, 75 m from the edge, and
 * the only way to them came out at 12.5 km. So the reach grows with the map and stops 900 m short of
 * the edge, and never falls below the 2.2 km that the first three cities were measured at.
 * In Driving City the map is the centre's own area (`bounds`, its box in the city), not the whole
 * city, and `timeK` is that area's (the world, 'city', has none of its own).
 */
export function autoPool(net, tc, { key = 'auto', world = null, radius = null, bounds = null, timeK = null } = {}) {
  const layout = testCentreLayout(net, tc);
  const hit = layout.hit;
  if (!hit) throw new Error(`${tc.name}: no road within 120 m of the test centre`);
  const b = bounds ?? net.bounds;
  const edge = b ? Math.min(tc.x - b.minX, b.maxX - tc.x, tc.z - b.minZ, b.maxZ - tc.z) : 2500;
  const reach = radius ?? Math.max(2200, Math.min(3000, edge - 900));
  const near = (x, z) => Math.hypot(x - tc.x, z - tc.z) <= reach;
  // A multi-lane roundabout further out than this is one the test cannot reach and come back inside
  // its 15 minutes: the router gives up on the leg and every seed fails with "no route". Manchester's
  // nearest is 2,285 m from West Didsbury, which is why its test is judged on its lights instead
  // (relaxRb below). Roads and estates still use the full reach -- it is the ring that has to be near.
  const RING_REACH = 2200;
  const nearRing = (x, z) => Math.hypot(x - tc.x, z - tc.z) <= Math.min(reach, RING_REACH);
  const nodeOf = (id) => net.nodes.get(id);

  // ---- where the test starts and ends: on the centre's road, pulled up just along from it ----
  const start = { x: hit.px, z: hit.pz };
  const w0 = hit.way, ahead = w0.len - hit.s > hit.s ? 1 : -1; // the longer way along the road
  const sPull = Math.max(8, Math.min(w0.len - 8, hit.s + ahead * 55));
  const pp = net.pointAt(w0, sPull);
  const pullUpAt = { x: pp[0], z: pp[1] };

  // ---- mains: the big roads ----
  const mains = {};
  const groups = new Map(); // road name/ref -> ways
  for (const w of net.ways.values()) {
    if (!BIG.has(w.cls) || w.rb || w.link) continue;
    if (!(w.dual || w.limit >= 40)) continue;
    if (!w.pts.some((p) => near(p[0], p[1]))) continue;
    const k = w.ref || w.name; if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(w);
  }
  let mi = 0;
  for (const [name, ways] of groups) {
    // the junction nodes on this road, in a line; take the pair 350-900 m apart nearest the centre
    const nodes = [];
    for (const w of ways) w.nodes.forEach((id, i) => { const n = id && nodeOf(id); if (n && n.kind === 'junction' && !n.rb && near(n.x, n.z)) nodes.push({ id, x: n.x, z: n.z, s: w.cum[i], w }); });
    if (nodes.length < 2) continue;
    let best = null;
    for (let a = 0; a < nodes.length; a++) for (let b = a + 1; b < nodes.length; b++) {
      const A = nodes[a], Bn = nodes[b], d = Math.hypot(A.x - Bn.x, A.z - Bn.z);
      if (d < 350 || d > 900) continue;
      const dc = Math.hypot((A.x + Bn.x) / 2 - tc.x, (A.z + Bn.z) / 2 - tc.z);
      if (!best || dc < best.dc) best = { a: A.id, b: Bn.id, dc };
    }
    if (!best) continue;
    mains[`main${mi++}`] = { name: `the ${name}`, vias: [best.a, best.b], rev: true };
    if (mi >= 8) break;
  }
  // every multi-lane roundabout: in by one arm, out by another (the router drives the ring between)
  for (const rb of net.roundabouts.values()) {
    // (not a roundabout up on the viaduct, Driving City's ring road and cross roads: its ways are `outer`, which
    // no test route may use, so every route planned through one failed and the seed fell back to a worse route)
    if ((rb.ringWays || []).some((id) => net.ways.get(id)?.outer)) continue;
    if ((rb.lanes || 1) < 2 || !nearRing(rb.x, rb.z)) continue;
    const ins = rb.arms.filter((a) => a.entry && nodeOf(a.node)), outs = rb.arms.filter((a) => a.exit && nodeOf(a.exitNode ?? a.node));
    if (ins.length < 2 || outs.length < 2) continue;
    // pick an entry and an exit that are not the same arm, roughly across the ring
    const a = ins[0], b = outs.find((o) => (o.exitNode ?? o.node) !== a.node && Math.abs(((o.bearing - a.bearing + 540) % 360) - 180) < 110) || outs.find((o) => (o.exitNode ?? o.node) !== a.node);
    if (!b) continue;
    // an unnamed roundabout carries the map fetch's numbered stand-in ("Roundabout 57"), not a name to show
    const rbName = rb.name && !/^Roundabout \d+$/.test(rb.name) ? rb.name : null;
    mains[`rb${mi++}`] = { name: rbName ? `the ${rbName}` : `a roundabout`, vias: [a.node, b.exitNode ?? b.node], kind: 'ring' };
  }

  // ---- loops: the estates, residential junctions on a 350 m grid ----
  const CELL = 350;
  const cells = new Map();
  for (const n of net.nodes.values()) {
    if (n.kind !== 'junction' || n.rb || !near(n.x, n.z)) continue;
    if (Math.hypot(n.x - tc.x, n.z - tc.z) < 120) continue; // not the centre's own doorstep
    if (!estateJunction(n)) continue;
    const ws = n.ways.map((r) => r.way);
    const k = `${Math.floor((n.x - tc.x) / CELL)},${Math.floor((n.z - tc.z) / CELL)}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push({ id: n.id, x: n.x, z: n.z, names: ws.map((w) => w.name).filter(Boolean) });
  }
  const loops = {};
  const cellList = [...cells.entries()].filter(([, v]) => v.length >= 3)
    .map(([k, v]) => ({ k, v, d: Math.hypot(v.reduce((s, q) => s + q.x, 0) / v.length - tc.x, v.reduce((s, q) => s + q.z, 0) / v.length - tc.z) }))
    .sort((a, b) => a.d - b.d).slice(0, 24);
  cellList.forEach(({ k, v }, i) => {
    const names = [...new Set(v.flatMap((q) => q.names))].slice(0, 3);
    const pick = v.sort((a, b) => Math.hypot(a.x - tc.x, a.z - tc.z) - Math.hypot(b.x - tc.x, b.z - tc.z)).slice(0, 8).map((q) => q.id);
    loops[`est${i}`] = { name: names.length ? names.join(', ') : `estate ${i + 1}`, pick, area: k };
  });

  const multiLaneRbs = Object.keys(mains).filter((k) => k.startsWith('rb')).length;
  return {
    key, world, tc, auto: true,
    // no multi-lane ring in reach: judge the route on its lights instead (DT1: roundabouts where available)
    relaxRb: multiLaneRbs === 0,
    name: (tc.name || 'the test centre').replace(/\s*\(.*\)\s*$/, ''),
    start, pullUpAt, bay: !!layout.lot, first: [], last: [], avoid: [],
    mains, loops, homes: {},
    // How long the route will take. The estimate is the same shape as Kent's, but how closely it
    // matches a careful driver is a property of the city's roads: measured over the completed runs of
    // `lesson-check --gen auto --region <id>`, Birmingham drives in 0.94 of its estimate and London in
    // 1.05 of it. That ratio lives with the region (tools/regions.mjs) and is read here, so the game
    // and both checks plan the same test. The planning window stays the wide one: narrowing it to
    // Kent's 14.3-15.7 was measured and rejected -- it forces the few routes that fit, which on
    // Birmingham meant nearly every seed driving through the same two junctions it gridlocks at.
    timeK: timeK ?? REGIONS[world]?.timeK ?? 1.0, quick: [1.0, 0.03, 2.4], window: [13.8, 16.2],
    stats: { mains: Object.keys(mains).length, loops: Object.keys(loops).length, multiLaneRbs, reach: Math.round(reach) },
  };
}

/**
 * The whole-city mock: one drive from one town's test centre to another's, over the link road
 * between them. Two autoPools in one -- the first town's estates and big roads, then the second's,
 * and the route ends at the second town's pull-up spot, so getting there is the drive.
 *
 * The ordering is the `at: 'last'` rule generateTest already has for the way home: every part of
 * the second town goes in the tail, so a route sweeps one town, takes the link road and sweeps the
 * other instead of crossing back and forth. It ends on a pull-up rather than a bay park, because
 * the car park it would reverse into belongs to the town it started from.
 *
 * It is a mock only. The real test is the DVSA format and stays inside one town.
 */
export function wholeCityPool(net, tcA, tcB, { idA = '', idB = '', boundsA = null, boundsB = null, timeK = null, nameA = '', nameB = '', window = null } = {}) {
  // The key carries the pair, because the seed alone cannot: "Retry route" replays a saved test from
  // its centre and its seed, and for this route the centre is which two towns, in which order.
  const key = `whole:${idA}:${idB}`;
  const A = autoPool(net, tcA, { key, world: 'city', bounds: boundsA, timeK });
  const B = autoPool(net, tcB, { key, world: 'city', bounds: boundsB, timeK });
  const tail = (o, mark) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${mark}${k}`, { ...v, at: 'last' }]));
  return {
    ...A,
    name: `${nameA} to ${nameB}`,
    mains: { ...A.mains, ...tail(B.mains, 'b:') },
    loops: { ...A.loops, ...tail(B.loops, 'b:') },
    pullUpAt: B.pullUpAt,
    endTc: B.tc,
    bay: !!B.bay,                                 // end in the destination town's test centre car park
    relaxRb: A.relaxRb && B.relaxRb,
    // a drive across the city is the two towns plus the link road between them: measured, not guessed
    window: window || [26, 42],
    // one leg of this route is the whole crossing: out of this town, along the link road and in to the
    // next. That is minutes on its own, and the 7-minute cap a one-town test uses refuses it outright.
    maxLeg: 900,
    wholeCity: true, towns: [nameA, nameB], areas: [idA, idB],
    stats: { ...A.stats, b: B.stats },
  };
}
