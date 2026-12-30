import * as THREE from 'three';
import { drapeGeometry } from '../worlds/terrain.js';
import { macroVary, UNDERLAY, underlayOf } from './surface.js';
import {
  LW, LW_RING_SMALL, PAVE_W, KERB_W, KERB_H, Y_ROAD, Y_MARK, Y_DECAL, Y_PAVE,
  PATTERNS, centrePattern, hazardPattern, lanePattern, edgeWidth, hazardReach, arrowLength, wordHeight,
  GeoBatch, frameAt, frameIndex, offsetPt, ribbon, ribbonRuns, wrapInterval, samplesBetween, stripAlong, dashesAlong, transverse, transverseDashes,
  zigzag, hatch, chevrons, strokeSeg, strokePolyline, curvedArrow, arrowPolygon, placePolygon, subtract, union, marks,
} from './markings.js';

// Road geometry for the Kent world, one 500 m tile at a time. Ways from region.json become
// ribbons (frames with miter normals, world-space UVs), junction nodes get a patch disc and
// bell-mouth fillets, and the UK markings are laid on top as geometry: centre / hazard / lane /
// edge lines, give-way and stop lines, zig-zags and zebras, double yellows, hatching and
// chevrons. Roundabouts get ring lane lines, a kerbed island, splitter islands and entry lines.
// Everything is merged into one mesh per material per tile; decals (arrows, words) are quads
// with a material from `mats.decal(id, opts)` (src/signs.js) or a plain white shape when that
// is missing. Far tiles get asphalt only.
//
// Conventions: x east, z south, left-hand traffic, leftOf((dx,dz)) = (dz,-dx). A way's frames
// run in its point order; offsets are positive on the left. For an arm leaving a node along
// the way in direction `dir` (+1 / -1), the approaching driver's nearside half is the side
// `-dir` of the way frame (the way's left when dir = -1, its right when dir = +1).

export const TILE = 500;
export const OVERLAP = 15;

const RANK = { motorway: 8, motorway_link: 7, trunk: 7, trunk_link: 6, primary: 6, primary_link: 5, secondary: 5, secondary_link: 4, tertiary: 4, tertiary_link: 3, unclassified: 3, residential: 2, living_street: 1, service: 0 };
const TOWN_CENTRE_R = 350;   // double yellows this close to a town's place point
const FLARE_LEN = 40;        // roundabout approach widening
const GORE_LEN = 60;         // slip-road taper
const NOSEGS = [];           // no segments here (the lift's fine index)
const SPLIT_FROM = 0.5, SPLIT_FULL = 0.55, OVERHANG = 4.6; // (net.deckBlend joins roads up to 0.45 m apart and lets go by 0.9) // prepWay step 6: roads over each other
const DEG = Math.PI / 180;

export const tileKey = (tx, tz) => `${tx},${tz}`;
export function tileBounds(tx, tz) {
  return { tx, tz, x0: tx * TILE, z0: tz * TILE, x1: (tx + 1) * TILE, z1: (tz + 1) * TILE, cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE };
}

// ---------- net view: accept a RoadNet (net.js) or the raw region.json ----------

const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const wayIdOf = (e) => (e && typeof e === 'object' ? (e.way && typeof e.way === 'object' ? e.way.id : e.way ?? e.id) : e);

/** Normalised, cached view of the network with the per-way geometry and per-node analysis. */
export function netView(net) {
  if (net.__kentRoads) return net.__kentRoads;
  const data = net.data ?? net.region ?? net;
  const wayList = net.ways instanceof Map ? [...net.ways.values()] : Array.isArray(net.ways) ? net.ways : Array.isArray(data.ways) ? data.ways : [];
  const ways = new Map(wayList.map((w) => [w.id, w]));
  const nodes = new Map();
  const nodeSrc = net.nodes instanceof Map ? [...net.nodes.entries()] : Object.entries(net.nodes ?? data.nodes ?? {});
  for (const [k, n] of nodeSrc) {
    const id = typeof k === 'number' ? k : Number(k);
    nodes.set(id, {
      id, x: n.x, z: n.z, wayIds: (n.ways || []).map(wayIdOf).filter((w) => ways.has(w)),
      signals: !!n.signals, crossing: n.crossing || null, giveWay: !!n.giveWay, stop: !!n.stop, mini: !!n.mini, levelCrossing: !!n.levelCrossing,
    });
  }
  // every node shared by two ways is a junction even if the data forgot to list it
  const seen = new Map();
  for (const w of ways.values()) for (const id of w.nodes || []) {
    if (!id) continue; // 0 / null marks a plain vertex
    if (!seen.has(id)) seen.set(id, [w.id]); else seen.get(id).push(w.id);
  }
  for (const [id, list] of seen) {
    if (list.length < 2) continue;
    const n = nodes.get(id);
    if (!n) {
      const w = ways.get(list[0]), i = w.nodes.indexOf(id);
      nodes.set(id, { id, x: w.pts[i][0], z: w.pts[i][1], wayIds: list, signals: false, crossing: null, giveWay: false, stop: false, mini: false, levelCrossing: false });
    } else for (const wid of list) if (!n.wayIds.includes(wid)) n.wayIds.push(wid);
  }
  const pick = (k) => (Array.isArray(net[k]) ? net[k] : net[k] instanceof Map ? [...net[k].values()] : Array.isArray(data[k]) ? data[k] : []);
  const rbs = pick('roundabouts');
  const ringWayRb = new Map(), ringNodeRb = new Map();
  for (const rb of rbs) {
    for (const wid of rb.ringWays || []) ringWayRb.set(wid, rb);
    for (const nid of rb.ringNodes || []) ringNodeRb.set(nid, rb);
  }
  for (const w of ways.values()) {
    const rbId = w.rb ?? (w.roundabout ? 'rb' : null);
    if (rbId && !ringWayRb.has(w.id)) {
      const rb = rbs.find((r) => r.id === rbId);
      if (rb) ringWayRb.set(w.id, rb);
    }
    const rb = ringWayRb.get(w.id);
    if (rb) for (const nid of w.nodes || []) ringNodeRb.set(nid, rb);
  }
  const view = {
    net, data, ways, nodes, rbs, ringWayRb, ringNodeRb,
    minis: pick('minis'), crossings: pick('crossings'), signals: pick('signals'), places: pick('places'),
    calming: pick('calming'), // speed humps, cushions and tables, each pinned to a way at arc length s
    bounds: net.bounds ?? data.bounds ?? null,
    desc: new Map(), prep: new Map(), info: new Map(), index: new Map(),
  };
  buildIndex(view);
  net.__kentRoads = view;
  return view;
}

/** per-way descriptor with defaults for anything the data left out */
function descOf(view, way) {
  let d = view.desc.get(way.id);
  if (d) return d;
  const cls = way.cls || way.class || 'residential';
  const rank = RANK[cls] ?? 2;
  const rb = view.ringWayRb.get(way.id) || null;
  const oneway = !!way.oneway || !!rb;
  const lanesF = Math.max(1, num(way.lanesF ?? way.lanes_fwd, 1));
  const lanesB = oneway ? 0 : Math.max(0, num(way.lanesB ?? way.lanes_bwd, 1));
  const limit = num(way.limit ?? way.maxspeed_mph, way.nsl ? (oneway && way.dual ? 70 : 60) : 30);
  let width = num(way.width ?? way.width_m, 0);
  if (rb) {
    const lanes = Math.max(1, num(rb.lanes, 1)), laneW = num(rb.r, 20) < 12 ? LW_RING_SMALL : LW;
    width = lanes === 1 ? (num(rb.r, 20) < 12 ? 6.0 : 7.0) : lanes * laneW;
  } else if (!width) {
    if (oneway) width = lanesF * LW + (way.link ? 0.4 : 0);
    else if (lanesF + lanesB > 2) width = (lanesF + lanesB) * LW;
    else width = cls === 'service' ? 5.0 : cls === 'residential' || cls === 'living_street' ? 6.0 : cls === 'unclassified' ? 6.5 : 7.3;
  }
  let pave = way.pave != null ? !!way.pave : (!way.rural && rank <= 4 && !oneway) || (way.rural === false);
  if (cls === 'service' || way.link || limit >= 50 || (oneway && way.dual && limit >= 50)) pave = false;
  d = {
    id: way.id, cls, rank, oneway, lanesF, lanesB, limit, nsl: !!way.nsl, width, hw: width / 2,
    pave, rural: way.rural != null ? !!way.rural : !pave, rb, dual: !!way.dual && oneway && !way.link && !rb, link: !!way.link,
    bridge: !!way.bridge, tunnel: !!way.tunnel, layer: num(way.layer, 0), name: way.name || null, ref: way.ref || null,
    turnLanes: Array.isArray(way.turnLanes ?? way.turn_lanes) ? (way.turnLanes ?? way.turn_lanes) : null,
    mat: roadSurface(way, cls, limit, pave),
    centreLine: !oneway && !way.narrow && (rank >= 4 || width >= 6.5), // (a narrow street has none: there is not room for two lanes)
    edgeLines: !oneway && !pave && rank >= 3,
  };
  // the lanes a driver in each direction has, and the lateral position of the centre line
  d.fwdW = oneway ? width : (width * lanesF) / (lanesF + lanesB);
  d.centreOff = d.hw - d.fwdW;
  view.desc.set(way.id, d);
  return d;
}

function buildIndex(view) {
  const add = (key, kind, item) => {
    let cell = view.index.get(key);
    if (!cell) view.index.set(key, (cell = { ways: new Set(), nodes: new Set(), rbs: new Set(), minis: [], crossings: [], signals: [] }));
    if (kind === 'ways' || kind === 'nodes' || kind === 'rbs') cell[kind].add(item); else cell[kind].push(item);
  };
  for (const w of view.ways.values()) {
    if (!w.pts || w.pts.length < 2) continue;
    const pad = descOf(view, w).hw + 3 + OVERLAP;
    for (let i = 0; i < w.pts.length - 1; i++) {
      const [ax, az] = w.pts[i], [bx, bz] = w.pts[i + 1];
      const x0 = Math.floor((Math.min(ax, bx) - pad) / TILE), x1 = Math.floor((Math.max(ax, bx) + pad) / TILE);
      const z0 = Math.floor((Math.min(az, bz) - pad) / TILE), z1 = Math.floor((Math.max(az, bz) + pad) / TILE);
      for (let tx = x0; tx <= x1; tx++) for (let tz = z0; tz <= z1; tz++) add(tileKey(tx, tz), 'ways', w);
    }
  }
  const at = (x, z) => tileKey(Math.floor(x / TILE), Math.floor(z / TILE));
  for (const n of view.nodes.values()) add(at(n.x, n.z), 'nodes', n.id);
  for (const rb of view.rbs) add(at(rb.x, rb.z), 'rbs', rb);
  for (const m of view.minis) add(at(m.x, m.z), 'minis', m);
  for (const c of view.crossings) add(at(c.x, c.z), 'crossings', c);
  for (const s of view.signals) add(at(s.x, s.z), 'signals', s);
}

// ---------- node analysis ----------

const norm = (x, z) => { const l = Math.hypot(x, z) || 1; return [x / l, z / l]; };
/** unit direction of a way leaving its vertex i in direction dir (+1 towards higher indices) */
function wayDirAt(way, i, dir) {
  const j = Math.max(0, Math.min(way.pts.length - 1, i + dir));
  const [ax, az] = way.pts[i], [bx, bz] = way.pts[j];
  return norm(bx - ax, bz - az);
}

/**
 * How far along an arm its way keeps to the straight line it leaves the node on, to within 0.3 m (up
 * to 25 m, the longest a corner is cut). A corner is drawn for two straight arms: past this the road
 * is somewhere else, and the corner would leave bare ground on one side of it and lay its kerb on the
 * carriageway on the other.
 */
function straightReach(view, way, i, dir, ax, az) {
  const TOL = 0.3, MAX = 25, [x0, z0] = way.pts[i];
  const nodeIds = way.nodes || [];
  let pt = 0, pd = 0;
  for (let j = i + dir; j >= 0 && j < way.pts.length; j += dir) {
    const dx = way.pts[j][0] - x0, dz = way.pts[j][1] - z0, t = dx * ax + dz * az, d = Math.abs(dx * az - dz * ax);
    if (d > TOL) return Math.min(MAX, pt + (t - pt) * Math.max(0, Math.min(1, (TOL - pd) / (d - pd || 1))));
    if (t >= MAX) return MAX;
    pt = t; pd = d;
    // stop short of a neighbouring junction node so two ends of a short street never overlap their kerb fillets
    const nid = nodeIds[j];
    const fn = nid ? view.nodes.get(nid) : null;
    if (fn && (fn.wayIds.length > 1 || view.ringNodeRb.has(nid))) return Math.min(MAX, Math.max(0, pt > 12 ? pt - 8.5 : pt * 0.5));
  }
  return Math.min(MAX, pt); // the way ends first
}

/** fillet radius by road character: tight in town, generous on rural A-roads */
const filletRadius = (d) => (d.cls === 'service' ? 4 : d.pave ? 6 : d.rank >= 5 ? 10 : 8);

/**
 * Everything the builders need to know about a node: its arms (way, direction, geometry),
 * which arms give way, the patch radius, the bell-mouth fillets between adjacent arms, how far
 * each arm's pavement and ribbon are trimmed, and special roles (ring node, merge gore).
 */
function nodeInfo(view, id) {
  let info = view.info.get(id);
  if (info) return info;
  const node = view.nodes.get(id);
  const arms = [];
  for (const wid of node.wayIds) {
    const way = view.ways.get(wid);
    if (!way || !way.nodes) continue;
    const d = descOf(view, way);
    for (let i = 0; i < way.nodes.length; i++) {
      if (way.nodes[i] !== id) continue;
      for (const dir of [-1, 1]) {
        const j = i + dir;
        if (j < 0 || j >= way.pts.length) continue;
        const [ax, az] = wayDirAt(way, i, dir);
        arms.push({ way, d, dir, idx: i, ax, az, reach: straightReach(view, way, i, dir, ax, az), bearing: Math.atan2(az, ax), hw: d.hw, rank: d.rank, pave: d.pave, rf: filletRadius(d), key: `${way.id}:${dir}`, minor: false, ring: !!d.rb, link: d.link, trim: 0, cap: false, paveCut: { 1: 0, '-1': 0 }, edgeCut: { 1: 0, '-1': 0 } });
      }
    }
  }
  arms.sort((p, q) => p.bearing - q.bearing);
  const ring = view.ringNodeRb.get(id) || null;
  const degree = arms.length;
  let kind = degree <= 1 ? 'end' : degree === 2 ? 'via' : 'junction';
  const maxHw = Math.max(0, ...arms.map((a) => a.hw));
  const top = arms.reduce((best, a) => (!best || a.rank > best.rank ? a : best), null);
  const matKey = top ? top.d.mat : 'asphalt';
  if (kind === 'via') {
    const [p, q] = arms;
    const collinear = p.ax * q.ax + p.az * q.az < -0.6;
    if (p.d.mat !== q.d.mat || (!collinear && Math.abs(p.hw - q.hw) > 0.6)) kind = 'step';
  }
  info = { id, x: node.x, z: node.z, node, arms, degree, kind, ring, R: 0, matKey, fillets: [], gore: null, split: null, signals: node.signals, stop: node.stop, mini: node.mini, majors: [], minors: [] };
  view.info.set(id, info);
  if (ring) return info; // roundabout arm nodes are handled by the roundabout builder
  info.split = splitAt(arms);
  info.raised = arms.some((a) => a.way.hasDeck); // some of it is up on a deck or a ramp

  if (kind === 'junction' || kind === 'step') {
    // priority: lower class gives way; equal class: ways that end here give way to the through road,
    // and if everything ends here the straightest pair is the major road
    const maxRank = Math.max(...arms.map((a) => a.rank));
    const through = new Set(arms.filter((a) => arms.some((b) => b !== a && b.way === a.way)).map((a) => a.way));
    const byRank = arms.filter((a) => a.rank === maxRank);
    let majors = byRank.filter((a) => through.has(a.way));
    if (new Set(majors.map((a) => a.way)).size > 1) {
      // two through roads of the same class crossing: the wider / faster one has priority
      const score = (w) => { const q = descOf(view, w); return q.width * 100 + q.limit; };
      const best = [...new Set(majors.map((a) => a.way))].sort((p, q) => score(q) - score(p))[0];
      majors = majors.filter((a) => a.way === best);
    }
    if (!majors.length) {
      let best = null, bestDot = 2;
      for (const a of byRank) for (const b of byRank) if (a !== b) { const dot = a.ax * b.ax + a.az * b.az; if (dot < bestDot) { bestDot = dot; best = [a, b]; } }
      majors = best || byRank.slice(0, 1);
    }
    // A road parting into its two carriageways is one road: nobody on it gives way to anybody else on
    // it. Chosen as above, the road and one carriageway were the straightest pair and the other
    // carriageway the side road, so it got a give-way line and a triangle across the lane of a road
    // that simply carried on (the A320 Woking Road on its way in to its roundabout with Stoughton Road, Guildford).
    if (info.split && info.split.stem) {
      const trio = [info.split.stem, info.split.a, info.split.b];
      if (degree === 3 || trio.some((a) => majors.includes(a))) majors = [...trio, ...majors.filter((a) => !trio.includes(a))];
    }
    const majorSet = new Set(majors);
    for (const a of arms) a.minor = !majorSet.has(a);
    info.majors = majors;
    info.minors = arms.filter((a) => a.minor);
    // a slip road joining or leaving a one-way main carriageway: no give-way line, a gore instead
    const link = arms.find((a) => a.link && a.d.oneway);
    const main = arms.find((a) => !a.link && a.d.oneway && a.minor === false);
    if (link && main && degree <= 4) {
      const kindG = link.dir === -1 ? 'merge' : 'diverge';
      info.gore = { link, kindG, mainWay: main.way };
      link.minor = false;
      info.minors = arms.filter((a) => a.minor);
    }
    // patch radius from the major road (a wide minor approach would otherwise bulge into the major's
    // pavement); at a slip-road nose or a pure two-way->dual split the patch stays flush with the carriageway
    const pureSplit = !!(info.split && info.split.stem && degree === 3);
    const splitR = pureSplit ? Math.max(info.split.a.hw, info.split.b.hw) : 0;
    info.R = (kind === 'step' ? maxHw : pureSplit ? Math.min(Math.max(...majors.map((a) => a.hw)), splitR) : Math.max(...majors.map((a) => a.hw))) + (kind === 'step' ? 0.3 : info.gore || pureSplit ? 0 : 0.6);
    // ribbon trim: the chord of a same-material arm sits on the patch circle; other materials stop
    // just outside it and get a cap in the junction material
    for (const a of arms) {
      if (a.d.mat === matKey) { a.trim = Math.sqrt(Math.max(0, info.R * info.R - a.hw * a.hw)); a.cap = false; }
      else { a.trim = info.R + 0.1; a.cap = true; }
    }
    // bell-mouth fillets between angular neighbours (not at a slip-road nose: the gore does that)
    if (kind === 'junction' && !info.gore) {
      for (let i = 0; i < arms.length; i++) {
        const A = arms[i], B = arms[(i + 1) % arms.length];
        if (A === B) continue;
        if (info.split && (A === info.split.a || A === info.split.b) && (B === info.split.a || B === info.split.b)) continue; // (two carriageways of one road: there is no corner between them, see prepWay step 7)
        const f = fillet(view, info, A, B);
        if (!f) continue;
        if (!f.cutOnly) info.fillets.push(f); // (cutOnly: the two part too far off, or too nearly side by side, for a corner to be drawn: each still stops its kerb and footway where the other's lanes are)
        A.paveCut[f.sideA * A.dir] = Math.max(A.paveCut[f.sideA * A.dir], f.tA);
        B.paveCut[f.sideB * B.dir] = Math.max(B.paveCut[f.sideB * B.dir], f.tB);
      }
    }
    // edge lines break only on the side a road joins (the far side of a T runs through)
    for (const a of arms) for (const s of [1, -1]) a.edgeCut[s] = a.paveCut[s] > 0 || a.minor ? Math.max(a.paveCut[s], info.R + 0.5) : 0;
    // give-way / stop line distance along each minor arm: where it meets the major's edge
    for (const a of info.minors) {
      const m = majors[0];
      const sin = m ? Math.abs(a.ax * m.az - a.az * m.ax) : 1;
      a.lineDist = (m ? m.hw : maxHw) / Math.max(0.5, sin) + 0.3;
    }
    if (info.signals) for (const a of arms) {
      const other = Math.max(0, ...arms.filter((b) => b !== a && b.way !== a.way).map((b) => b.hw));
      a.lineDist = Math.max(a.lineDist || 0, other + 1.0);
    }
  }
  return info;
}

/**
 * A two-way road parting into two one-way carriageways at a node (or the two coming together):
 * { a, b, stem }, a the carriageway that sets off from the node, b the one that arrives at it, stem
 * the two-way road they belong to (null where they come straight off some other road). The map draws
 * both carriageways from the one node, so they lie on top of each other until they have parted.
 */
function splitAt(arms) {
  if (!arms.some((a) => !a.d.oneway && !a.ring)) return null;
  let a = null, b = null, bestDot = Math.cos(80 * DEG);
  for (const p of arms) {
    if (!p.d.oneway || p.ring || p.dir !== 1 || p.idx !== 0) continue;
    for (const q of arms) {
      if (!q.d.oneway || q.ring || q.way === p.way || q.dir !== -1 || q.idx !== q.way.pts.length - 1) continue;
      const dot = p.ax * q.ax + p.az * q.az;
      if (dot > bestDot) { bestDot = dot; a = p; b = q; }
    }
  }
  if (!a) return null;
  const [mx, mz] = norm(a.ax + b.ax, a.az + b.az);
  let stem = null, sd = -0.7;
  for (const s of arms) {
    if (s.d.oneway || s.ring) continue;
    const dot = s.ax * mx + s.az * mz;
    if (dot < sd) { sd = dot; stem = s; }
  }
  return { a, b, stem };
}

/** the points of the carriageway an arm starts, out from its node and on through the ways it carries on as, up to maxLen */
function chainPts(view, arm, maxLen = 160, ids = null) {
  const out = [];
  let w = arm.way, fwd = arm.dir === 1, total = 0;
  for (let hops = 0; hops < 8 && total < maxLen; hops++) {
    if (ids) ids.add(w.id);
    const P = fwd ? w.pts : w.pts.slice().reverse();
    for (const q of P) {
      const l = out[out.length - 1];
      if (l) { const dl = Math.hypot(q[0] - l[0], q[1] - l[1]); if (dl < 1e-6) continue; total += dl; }
      out.push(q);
    }
    const nid = fwd ? w.nodes[w.nodes.length - 1] : w.nodes[0];
    if (!nid || !view.nodes.has(nid) || view.ringNodeRb.has(nid)) break;
    const info = nodeInfo(view, nid);
    if (info.degree !== 2) break;
    const o = info.arms.find((q) => q.way !== w);
    if (!o || !o.d.oneway || (fwd ? o.idx !== 0 : o.idx !== o.way.pts.length - 1)) break;
    w = o.way;
  }
  return out;
}

/**
 * The splits a one-way way is part of: the node it sets off from or arrives at, or one a little
 * further back or on along the carriageway it is a piece of (the map cuts a carriageway into several
 * ways, and the second is as much on top of the other carriageway as the first). Each is
 * { pts, hwO }: the other carriageway's line and half-width.
 */
function splitsFor(view, way, frames = null) {
  const out = [], got = new Set([way.id]);
  if (globalThis.__NO_SPLIT_CLIP) return out; // (tools: the roads as they were drawn before step 7, to count against)
  // ...and any carriageway that runs the other way alongside, nearer than the two are wide: the two
  // halves of a dual road the map draws a few metres apart (centre lines 9 m apart, say, of
  // carriageways 7.3 m wide, each with a footway down its offside)
  const N = view.net, d = descOf(view, way);
  const alongside = () => {
    if (!N?.grid || !frames) return;
    // (the grid asked once for each stretch of twelve frames, not at every frame: its cells are 100 m)
    for (let c = 0; c < frames.length; c += 12) {
      const end = Math.min(frames.length, c + 12), R = d.hw + 16;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let k = c; k < end; k++) { const f = frames[k]; if (f.x < x0) x0 = f.x; if (f.x > x1) x1 = f.x; if (f.z < z0) z0 = f.z; if (f.z > z1) z1 = f.z; }
      const list = N.grid.query(x0 - R, z0 - R, x1 + R, z1 + R).filter((e) => e.way.oneway && !e.way.rb && e.way.id !== way.id);
      if (!list.length) continue;
      for (let k = c; k < end; k++) {
        const f = frames[k];
        for (const { way: o, i } of list) {
          if (got.has(o.id)) continue;
          const a = o.pts[i], b = o.pts[i + 1], ex = b[0] - a[0], ez = b[1] - a[1], L2 = ex * ex + ez * ez;
          if (L2 < 1e-9 || (f.tx * ex + f.tz * ez) / Math.sqrt(L2) > -0.5) continue; // not the other way
          const u = Math.max(0, Math.min(1, ((f.x - a[0]) * ex + (f.z - a[1]) * ez) / L2)), hwO = descOf(view, o).hw;
          if (Math.hypot(a[0] + ex * u - f.x, a[1] + ez * u - f.z) > d.hw + hwO + 2 * (KERB_W + PAVE_W) + 1) continue;
          got.add(o.id);
          out.push({ pts: o.pts, hwO, lead: way.id < o.id, o });
        }
      }
    }
  };
  for (const fwd of [false, true]) {
    let cur = way, dist = 0;
    for (let hops = 0; hops < 6 && dist < 90; hops++) {
      const nid = fwd ? cur.nodes[cur.nodes.length - 1] : cur.nodes[0];
      if (!nid || !view.nodes.has(nid) || view.ringNodeRb.has(nid)) break;
      const info = nodeInfo(view, nid), sp = info.split;
      if (sp) {
        const me = fwd ? sp.b : sp.a, other = fwd ? sp.a : sp.b;
        if (me.way === cur) out.push({ pts: chainPts(view, other, 160, got), hwO: other.d.hw, lead: me.way.id < other.way.id, o: other.way });
        break;
      }
      if (info.degree !== 2) break;
      const o = info.arms.find((q) => q.way !== cur);
      if (!o || !o.d.oneway || o.ring || (fwd ? o.idx !== 0 : o.idx !== o.way.pts.length - 1)) break;
      cur = o.way;
      let L = 0; for (let i = 1; i < cur.pts.length; i++) L += Math.hypot(cur.pts[i][0] - cur.pts[i - 1][0], cur.pts[i][1] - cur.pts[i - 1][1]);
      dist += L;
    }
  }
  alongside();
  out.ids = got;
  return out;
}

/**
 * Nothing of one road is drawn on another's carriageway. The runs of a way (by side, for its kerb,
 * its footway and its edge line, and for its lane and centre lines) where that part of it would lie
 * on another road: its footway across the lanes of the road it meets where there is no corner cut
 * for the two, a slip road's footway and lines down the carriageway it joins, a kerb through a
 * roundabout. Kerbs and footways give way to any road that is not a service road (a footway runs on
 * across a drive); lines only to a road running the same way or the opposite that is the bigger of
 * the two, since a main road's lines do run on across a side road's mouth. Not where the two are at
 * different heights (prepWay step 6 and the bridges see to those).
 */
function roadMask(view, p, partners) {
  const m = { pave: { 1: [], '-1': [] }, kerb: { 1: [], '-1': [] }, edge: { 1: [], '-1': [] }, lane: [] };
  const N = view.net, { way, d, frames, len } = p;
  if (!N?.grid || globalThis.__NO_SPLIT_CLIP || frames.length < 2) return m;
  const lines = d.centreLine || d.edgeLines || d.oneway;
  if (!d.pave && !lines) return m;
  const R = d.hw + KERB_W + PAVE_W + 9;
  const hAt = (w, s) => (w.hasDeck && N.deckAt ? N.deckAt(w, Math.max(0, Math.min(w.len, s))) : 0);
  const senior = (o) => { const q = descOf(view, o); return q.rank > d.rank || (q.rank === d.rank && (q.width > d.width + 0.01 || (Math.abs(q.width - d.width) <= 0.01 && o.id < way.id))); };
  const flags = []; // [s, kerbL, paveL, edgeL, kerbR, paveR, edgeR, lane]
  // the pieces of other roads near enough a point of this one for anything of it to lie on them
  // (`slack` more than that, for the stretch between two points)
  // (fetched once for a stretch of the way, load(): the net's grid is in 100 m cells, and asked at
  // every point it handed back the few hundred pieces of road in them each time, 0.3 ms a way)
  const CH = 12;
  let cands = [];
  const load = (i0) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = i0; k <= Math.min(frames.length - 1, i0 + CH); k++) { const f = frames[k]; if (f.x < x0) x0 = f.x; if (f.x > x1) x1 = f.x; if (f.z < z0) z0 = f.z; if (f.z > z1) z1 = f.z; }
    x0 -= R; x1 += R; z0 -= R; z1 += R;
    cands = [];
    // (straight from the grid's cells: a piece in two of them comes twice, which costs less than the set that would say so)
    const G = N.grid, c = G.cell;
    for (let ix = Math.floor(x0 / c); ix <= Math.floor(x1 / c); ix++) for (let iz = Math.floor(z0 / c); iz <= Math.floor(z1 / c); iz++) {
      const list = G.cells.get(G.key(ix, iz)); if (!list) continue;
      for (let k = 0; k < list.length; k++) {
        const e = list[k], o = e.way;
        if (o.id === way.id || o.cls === 'service') continue;
        const p0 = o.pts[e.i], p1 = o.pts[e.i + 1];
        if ((p0[0] < x0 && p1[0] < x0) || (p0[0] > x1 && p1[0] > x1) || (p0[1] < z0 && p1[1] < z0) || (p0[1] > z1 && p1[1] > z1)) continue;
        const ex = p1[0] - p0[0], ez = p1[1] - p0[1], L = Math.hypot(ex, ez);
        if (L < 1e-6) continue;
        const rb = view.ringWayRb.get(o.id) || null;
        cands.push({ o, i: e.i, rb, rr: rb ? num(rb.r, 15) : 0, ax: p0[0], az: p0[1], ux: ex / L, uz: ez / L, L, hw: descOf(view, o).hw, lo: e.i > 0 ? -0.3 : 0, hi: L + (e.i + 2 < o.pts.length ? 0.3 : 0), par: null });
      }
    }
  };
  /** is (x, z) inside candidate c's carriageway (as the map has it) by inset or more? Abeam the piece, not past an end of its way, where another road begins; a ring: inside its circle. */
  const ins = (c, x, z, inset) => {
    if (c.rb) return (x - c.rb.x) ** 2 + (z - c.rb.z) ** 2 < (c.rr - inset) ** 2;
    const dx = x - c.ax, dz = z - c.az, al = dx * c.ux + dz * c.uz;
    return al >= c.lo && al <= c.hi && Math.abs(dx * c.uz - dz * c.ux) < c.hw - inset;
  };
  /** is candidate c within lim (and its own half-width) of the frame? */
  const close = (c, f, lim) => {
    if (c.rb) return (f.x - c.rb.x) ** 2 + (f.z - c.rb.z) ** 2 <= (c.rr + lim) ** 2;
    const dx = f.x - c.ax, dz = f.z - c.az, al = Math.max(0, Math.min(c.L, dx * c.ux + dz * c.uz)), q = lim + c.hw;
    return (dx - c.ux * al) ** 2 + (dz - c.uz * al) ** 2 <= q * q;
  };
  const anyClose = (f, slack) => { const lim = Math.max(f.hwL, f.hwR) + KERB_W + PAVE_W + slack; for (let k = 0; k < cands.length; k++) if (close(cands[k], f, lim)) return true; return false; };
  const sample = (s, f = frameAt(frames, s)) => {
    const lim = Math.max(f.hwL, f.hwR) + KERB_W + PAVE_W + 0.2;
    let row = null, h = null;
    for (let k = 0; k < cands.length; k++) {
      const c = cands[k];
      if (!close(c, f, lim)) continue;
      const o = c.o;
      let dh = 0;
      if (way.hasDeck || o.hasDeck) {
        if (h == null) h = hAt(way, (s * way.len) / (len || 1));
        const u = Math.max(0, Math.min(c.L, (f.x - c.ax) * c.ux + (f.z - c.az) * c.uz));
        dh = Math.abs(h - hAt(o, o.cum[c.i] + u));
        if (dh >= OVERHANG) continue;
      }
      if (c.par == null) c.par = !o.rb && !partners.has(o.id) && senior(o);
      const par = lines && dh < SPLIT_FROM && c.par && Math.abs(f.tx * c.ux + f.tz * c.uz) > 0.7;
      if (!row) row = [s, 0, 0, 0, 0, 0, 0, 0];
      for (let sd = 0; sd < 2; sd++) {
        const side = sd ? -1 : 1, kk = sd ? 4 : 1, hw = sd ? f.hwR : f.hwL, mx = f.mx * side, mz = f.mz * side;
        if (d.pave) {
          if (!row[kk] && ins(c, f.x + mx * (hw + KERB_W / 2), f.z + mz * (hw + KERB_W / 2), 0.3)) row[kk] = 1;
          if (!row[kk + 1] && (row[kk] || ins(c, f.x + mx * (hw + KERB_W + PAVE_W / 2), f.z + mz * (hw + KERB_W + PAVE_W / 2), 0.3) || ins(c, f.x + mx * (hw + KERB_W + PAVE_W - 0.1), f.z + mz * (hw + KERB_W + PAVE_W - 0.1), 0.3))) row[kk + 1] = 1;
        }
        if (par && !row[kk + 2] && ins(c, f.x + mx * (hw - 0.3), f.z + mz * (hw - 0.3), 0.5)) row[kk + 2] = 1;
      }
      if (par && !row[7] && ins(c, f.x + f.mx * (d.centreOff || 0), f.z + f.mz * (d.centreOff || 0), 0.5)) row[7] = 1;
    }
    if (row && (row[1] || row[2] || row[3] || row[4] || row[5] || row[6] || row[7])) flags.push(row);
  };
  // only where another road is near: at each frame, and every metre and a half between two that are
  let was = false;
  for (let i = 0; i < frames.length; i++) {
    if (i % CH === 0) { load(i); was = cands.length > 0 && anyClose(frames[i], 3.5); }
    if (!cands.length) { was = false; continue; }
    if (was) sample(frames[i].s, frames[i]);
    const nxt = i + 1 < frames.length && anyClose(frames[i + 1], 3.5);
    if (i + 1 < frames.length && (was || nxt)) { const a0 = frames[i].s, b0 = frames[i + 1].s, n = Math.ceil((b0 - a0) / 1.5); for (let k = 1; k < n; k++) sample(a0 + ((b0 - a0) * k) / n); }
    was = nxt;
  }
  const runsOf = (col) => { const out = []; let run = null, prev = -1e9; for (const r of flags) { if (r[col]) { if (run && r[0] - prev < 1.8) run[1] = r[0] + 0.85; else { if (run) out.push(run); run = [r[0] - 0.85, r[0] + 0.85]; } prev = r[0]; } } if (run) out.push(run); return out; };
  m.kerb[1] = runsOf(1); m.pave[1] = runsOf(2); m.edge[1] = runsOf(3);
  m.kerb[-1] = runsOf(4); m.pave[-1] = runsOf(5); m.edge[-1] = runsOf(6);
  m.lane = runsOf(7);
  return m;
}

/** distance from (x, z) to a polyline of [x, z] points */
function distPoly(pts, x, z, i0 = 0, i1 = pts.length - 2) {
  let best = Infinity;
  for (let i = Math.max(0, i0); i <= Math.min(pts.length - 2, i1); i++) {
    const a = pts[i], b = pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
    const u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2)) : 0;
    const d2 = (a[0] + dx * u - x) ** 2 + (a[1] + dz * u - z) ** 2;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

/**
 * prepWay step 7, for one split: bring the edge that faces the other carriageway in to the line
 * between the two, where the carriageway as drawn would cross it. The line is where a point is as
 * far from each centre line as that carriageway is wide (half way, for two of a width). Each frame
 * also gets lmL / lmR, how far out that line is on that side, for the kerb and the footway (which
 * stop at it too), and p.pinch[side] the runs of the way where the carriageway is brought in.
 */
function clipToSplit(view, p, sp) {
  const { way, d, frames } = p, O = sp.pts, mine = way.pts, OVER = 0.03, N = view.net;
  if (O.length < 2 || frames.length < 2) return;
  // (not where the two are at different heights: one is on its way up to a bridge, and step 6 parts those)
  const decks = N?.deckAt && sp.o && (way.hasDeck || sp.o.hasDeck);
  const apart = (f) => {
    if (!decks) return false;
    const o = sp.o; let bs = 0, bd = Infinity;
    for (let i = 0; i < o.pts.length - 1; i++) {
      const a = o.pts[i], b = o.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
      const u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((f.x - a[0]) * dx + (f.z - a[1]) * dz) / L2)) : 0, dd = (a[0] + dx * u - f.x) ** 2 + (a[1] + dz * u - f.z) ** 2;
      if (dd < bd) { bd = dd; bs = o.cum[i] + u * Math.sqrt(L2); }
    }
    const hW = way.hasDeck ? N.deckAt(way, Math.max(0, Math.min(way.len, (f.s * way.len) / (p.len || 1)))) : 0, hO = o.hasDeck ? N.deckAt(o, bs) : 0;
    return Math.abs(hW - hO) >= SPLIT_FROM;
  };
  // which side of us the other carriageway is on: where the two are furthest apart and still close
  let side = 0, far = 0.5;
  const REACH = d.hw + sp.hwO + 2 * (KERB_W + PAVE_W) + 3;
  const dO = frames.map((f) => distPoly(O, f.x, f.z));
  frames.forEach((f, i) => {
    if (dO[i] <= far || dO[i] > REACH) return;
    let bx = 0, bz = 0, bd = Infinity;
    for (let k = 0; k < O.length - 1; k++) {
      const a = O[k], b = O[k + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
      const u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((f.x - a[0]) * dx + (f.z - a[1]) * dz) / L2)) : 0;
      const qx = a[0] + dx * u, qz = a[1] + dz * u, dd = (qx - f.x) ** 2 + (qz - f.z) ** 2;
      if (dd < bd) { bd = dd; bx = qx; bz = qz; }
    }
    const lat = (bx - f.x) * f.nx + (bz - f.z) * f.nz;
    if (Math.abs(lat) > 0.3) { side = Math.sign(lat); far = dO[i]; }
  });
  if (!side) return;
  const full = (f) => (side > 0 ? f.hwL : f.hwR), key = side > 0 ? 'lmL' : 'lmR';
  // (measured to the few segments of each line nearest the frame, not the whole of both lines every
  // time: a mile of dual road is two hundred frames against two hundred segments, forty times over)
  const nearSeg = (pts, x, z) => { let bi = 0, bd = Infinity; for (let k = 0; k < pts.length - 1; k++) { const a = pts[k], b = pts[k + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz, u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2)) : 0, dd = (a[0] + dx * u - x) ** 2 + (a[1] + dz * u - z) ** 2; if (dd < bd) { bd = dd; bi = k; } } return bi; };
  let kO = 0, kM = 0;
  const g = (f, e) => { const x = f.x + f.nx * side * e, z = f.z + f.nz * side * e; return distPoly(O, x, z, kO - 4, kO + 4) / sp.hwO - distPoly(mine, x, z, kM - 4, kM + 4) / d.hw; };
  let any = false;
  frames.forEach((f, i) => {
    if (dO[i] > REACH || apart(f)) return;
    kO = nearSeg(O, f.x, f.z); kM = nearSeg(mine, f.x, f.z);
    let lo = 0, hi = -1;
    if (g(f, 0) <= 0) hi = 0;
    else for (let e = 0.4; e <= 40; e += 0.4) { if (g(f, e) <= 0) { lo = e - 0.4; hi = e; break; } }
    if (hi < 0) return;
    for (let k = 0; k < 14 && hi > 0; k++) { const m = (lo + hi) / 2; if (g(f, m) <= 0) hi = m; else lo = m; }
    const lm = hi / (Math.hypot(f.mx, f.mz) || 1);
    f[key] = Math.min(f[key] ?? Infinity, lm);
    any = true;
  });
  if (!any) return;
  // a frame exactly where the carriageway becomes its whole width (and where it stops being), so the
  // edge turns there and not at the frame after
  const h = (f) => (f[key] === undefined ? Infinity : f[key] + OVER - full(f));
  for (let i = frames.length - 2; i >= 0; i--) {
    const a = frames[i], b = frames[i + 1], ha = h(a), hb = h(b);
    if ((ha < 0) === (hb < 0) || !Number.isFinite(ha) || !Number.isFinite(hb)) continue;
    const t = -ha / (hb - ha);
    if (t < 0.02 || t > 0.98) continue;
    const L = (u, v) => u + (v - u) * t, nl = Math.hypot(L(a.nx, b.nx), L(a.nz, b.nz)) || 1, nx = L(a.nx, b.nx) / nl, nz = L(a.nz, b.nz) / nl;
    const m = { x: L(a.x, b.x), z: L(a.z, b.z), tx: -nz, tz: nx, nx, nz, mx: L(a.mx, b.mx), mz: L(a.mz, b.mz), s: L(a.s, b.s), hwL: L(a.hwL, b.hwL), hwR: L(a.hwR, b.hwR), v: -1 };
    for (const k of ['lmL', 'lmR']) if (a[k] !== undefined || b[k] !== undefined) m[k] = L(a[k] ?? 1e6, b[k] ?? 1e6);
    m[key] = full(m) - OVER;
    frames.splice(i + 1, 0, m);
  }
  let run = null, nrun = null;
  const runs = p.pinch[side];
  for (const f of frames) {
    const hf = h(f), tight = hf < 1e-6;
    // (narrow: brought in by most of a metre, and so not as wide as its lanes; a lane line stops for that, not for a hand's width)
    if (hf < -0.8) { if (!nrun) p.narrow.push((nrun = [f.s, f.s])); else nrun[1] = f.s; } else if (nrun) { nrun[1] = f.s; nrun = null; }
    if (tight) {
      if (hf < 0) { if (side > 0) f.hwL = Math.max(0, f[key] + OVER); else f.hwR = Math.max(0, f[key] + OVER); }
      if (!run) run = [f.s, f.s]; else run[1] = f.s;
    } else if (run) { if (run[1] - run[0] > 0.05) runs.push(run); run = null; }
  }
  if (run && run[1] - run[0] > 0.05) runs.push(run);
  if (sp.lead && runs.length) p.pinchLead = side;
}

/** bell-mouth between adjacent arms A and B: corner C, arc centre O, tangent points, distances along each arm */
function fillet(view, info, A, B) {
  const ax = A.ax, az = A.az, bx = B.ax, bz = B.az;
  const dot = ax * bx + az * bz;
  const theta = Math.acos(Math.max(-1, Math.min(1, dot)));
  if (theta < 20 * DEG || theta > 160 * DEG) return null;
  const nax = az, naz = -ax, nbx = bz, nbz = -bx;         // leftOf
  const sA = Math.sign(bx * nax + bz * naz) || 1, sB = Math.sign(ax * nbx + az * nbz) || 1;
  const wx = nbx * sB * B.hw - nax * sA * A.hw, wz = nbz * sB * B.hw - naz * sA * A.hw;
  const det = -ax * bz + bx * az;
  if (Math.abs(det) < 1e-6) return null;
  const t = (wx * -bz + bx * wz) / det;
  const Cx = info.x + nax * sA * A.hw + ax * t, Cz = info.z + naz * sA * A.hw + az * t;
  let rf = Math.min(A.rf, B.rf);
  let l = rf / Math.tan(theta / 2);
  // no longer than 25 m, nor than either arm stays straight beyond the corner point (straightReach)
  const room = Math.min(25, A.reach - t, B.reach - ((Cx - info.x) * bx + (Cz - info.z) * bz));
  // The corner point lies beyond where one of the arms is straight: the two edges do not meet there
  // at all. Two roads that leave a node 24 degrees apart have their corner 17 m out, and one of them
  // has bent away after three (Park Copse, Leeds): the corner was drawn in a garden, both footways
  // were cut back the whole 17 m to it, and the ground between the roads where they really part was
  // left bare. Found on the edges as they run instead (realCorner).
  if (room < 0 && !globalThis.__NO_REAL_CORNER) return realCorner(view, info, A, B, sA, sB);
  // (but never under 1.2 m: with no corner at all each arm's footway would run on across the other's mouth)
  if (l > room) { l = Math.max(room, Math.min(l, 1.2)); rf = l * Math.tan(theta / 2); }
  const TAx = Cx + ax * l, TAz = Cz + az * l, TBx = Cx + bx * l, TBz = Cz + bz * l;
  const [mx, mz] = norm(ax + bx, az + bz);
  const Ox = Cx + mx * rf / Math.sin(theta / 2), Oz = Cz + mz * rf / Math.sin(theta / 2);
  const tA = (TAx - info.x) * ax + (TAz - info.z) * az, tB = (TBx - info.x) * bx + (TBz - info.z) * bz;
  if (tA < 0.5 || tB < 0.5) return null;
  return { A, B, C: [Cx, Cz], O: [Ox, Oz], TA: [TAx, TAz], TB: [TBx, TBz], rf, tA, tB, sideA: sA, sideB: sB, pave: A.pave || B.pave };
}

/**
 * The centre line an arm follows out from its node, as [x, z] points: its own way and, where that
 * ends at a node with one other way, on along that one, up to maxLen. `own` is how much of it is the
 * arm's own way.
 */
function armLine(view, arm, maxLen = 45) {
  const out = [arm.way.pts[arm.idx]];
  let w = arm.way, i = arm.idx, dir = arm.dir, total = 0;
  for (let hops = 0; hops < 6 && total < maxLen; hops++) {
    let j = i + dir;
    for (; j >= 0 && j < w.pts.length && total < maxLen; j += dir) {
      const l = out[out.length - 1], q = w.pts[j], dl = Math.hypot(q[0] - l[0], q[1] - l[1]);
      if (dl < 1e-6) continue;
      total += dl; out.push(q);
    }
    if (hops === 0) out.own = total;
    if (j >= 0 && j < w.pts.length) break; // long enough
    const end = dir > 0 ? w.pts.length - 1 : 0, nid = w.nodes ? w.nodes[end] : null, n = nid != null ? view.nodes.get(nid) : null;
    if (!n || n.wayIds.length !== 2 || view.ringNodeRb.has(nid)) break;
    const o = view.ways.get(n.wayIds.find((id) => id !== w.id));
    if (!o || !o.pts || !o.nodes) break;
    const k = o.nodes.indexOf(nid);
    if (k === 0) { w = o; i = 0; dir = 1; } else if (k === o.nodes.length - 1) { w = o; i = k; dir = -1; } else break;
  }
  if (out.own == null) out.own = total;
  out.len = total;
  return out;
}

/**
 * Where the edge of a road (centre line P, the edge `hw` out on `side`, +1 left) comes out of another
 * road's carriageway (centre line Q, half-width hwQ) on its way out from the node they share:
 * { s, x, z, ux, uz } the distance along P, the point on the edge and the way P runs there. Null if
 * the edge is never in the other carriageway; { open } if it has not come out by the end of P.
 */
function edgeExit(P, side, hw, Q, hwQ) {
  let s = 0, inside = false;
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-6) continue;
    const ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L, ox = uz * side * hw, oz = -ux * side * hw;
    const g = (t) => distPoly(Q, a[0] + ux * t + ox, a[1] + uz * t + oz) - hwQ;
    const n = Math.max(1, Math.ceil(L / 0.4));
    for (let k = 0; k <= n; k++) {
      const t = (L * k) / n;
      if (g(t) < 0) { inside = true; continue; }
      if (!inside) continue;
      let lo = k > 0 ? (L * (k - 1)) / n : t, hi = t;
      for (let it = 0; it < 14 && hi - lo > 1e-3; it++) { const m = (lo + hi) / 2; if (g(m) < 0) lo = m; else hi = m; }
      return { s: s + hi, x: a[0] + ux * hi + ox, z: a[1] + uz * hi + oz, ux, uz };
    }
    s += L;
  }
  return inside ? { s, open: true } : null;
}

/** the point of a line of [x, z] points nearest (x, z): { s, ux, uz } how far along it is and the way the line runs there */
function alongLine(P, x, z) {
  let best = null, bd = Infinity, s = 0;
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
    if (L < 1e-6) continue;
    const u = Math.max(0, Math.min(L, ((x - a[0]) * dx + (z - a[1]) * dz) / L)), d2 = (a[0] + (dx / L) * u - x) ** 2 + (a[1] + (dz / L) * u - z) ** 2;
    if (d2 < bd) { bd = d2; best = { s: s + u, ux: dx / L, uz: dz / L }; }
    s += L;
  }
  return best;
}

/** how far a line of points keeps within 0.3 m of the straight through (x, z) along (ux, uz), from s0 along it on (up to 25 m) */
function straightOn(P, s0, x, z, ux, uz) {
  let s = 0, far = 0;
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (s + L > s0 && L > 1e-6) {
      const n = Math.max(1, Math.ceil(L / 0.5));
      for (let k = 0; k <= n; k++) {
        const t = (L * k) / n; if (s + t < s0) continue;
        const px = a[0] + ((b[0] - a[0]) * k) / n - x, pz = a[1] + ((b[1] - a[1]) * k) / n - z;
        if (Math.abs(px * uz - pz * ux) > 0.3) return Math.min(25, far);
        far = s + t - s0;
        if (far >= 25) return 25;
      }
    }
    s += L;
  }
  return Math.min(25, far);
}

/**
 * The corner between two arms where they really part: where A's edge on B's side comes out of B's
 * carriageway and B's out of A's, each followed along the road as it runs (fillet() takes both for
 * straight from the node, which they are not out here). The same record as fillet(), tA and tB the
 * distance along each arm; `real` says its sides are not the straight lines from the node. Where the
 * two edges do not come out at one place, or part too nearly side by side for an arc, or beyond the
 * arm's own way, there is no corner to draw and the record is only how far each arm's kerb and
 * footway are held back (cutOnly).
 */
function realCorner(view, info, A, B, sA, sB) {
  const PA = armLine(view, A), PB = armLine(view, B);
  if (PA.length < 2 || PB.length < 2) return null;
  let eA = edgeExit(PA, sA, A.hw, PB, B.hw), eB = edgeExit(PB, sB, B.hw, PA, A.hw);
  if (!eA && !eB) return null;
  // (no further than 25 m, the longest a corner is cut: past that it is roadMask's to keep one road's kerb off another's lanes)
  const cut = (tA, tB) => (tA < 0.5 && tB < 0.5 ? null : { A, B, tA: Math.min(tA, PA.own, 25), tB: Math.min(tB, PB.own, 25), sideA: sA, sideB: sB, cutOnly: true });
  if ((eA && eA.open) || (eB && eB.open)) return cut(eA ? eA.s : 0, eB ? eB.s : 0); // still on each other at 45 m: one road, as far as a corner goes
  // (a wide road's edge is never in a narrow one's lanes: the corner is where the narrow one's edge comes out of it)
  if (!eA) { const q = alongLine(PA, eB.x, eB.z); eA = { s: q.s, x: eB.x, z: eB.z, ux: q.ux, uz: q.uz }; }
  if (!eB) { const q = alongLine(PB, eA.x, eA.z); eB = { s: q.s, x: eA.x, z: eA.z, ux: q.ux, uz: q.uz }; }
  if (Math.hypot(eA.x - eB.x, eA.z - eB.z) > 1.5 || eA.s > PA.own || eB.s > PB.own) return cut(eA.s, eB.s);
  const Cx = (eA.x + eB.x) / 2, Cz = (eA.z + eB.z) / 2;
  const theta = Math.acos(Math.max(-1, Math.min(1, eA.ux * eB.ux + eA.uz * eB.uz)));
  if (theta < 8 * DEG || theta > 160 * DEG) return cut(eA.s, eB.s);
  let rf = Math.min(A.rf, B.rf), l = rf / Math.tan(theta / 2);
  const room = Math.max(1.2, Math.min(straightOn(PA, eA.s, Cx, Cz, eA.ux, eA.uz), straightOn(PB, eB.s, Cx, Cz, eB.ux, eB.uz), PA.own - eA.s, PB.own - eB.s));
  if (l > room) { l = room; rf = l * Math.tan(theta / 2); }
  if (rf < 0.12) return cut(eA.s, eB.s);
  const [mx, mz] = norm(eA.ux + eB.ux, eA.uz + eB.uz);
  return {
    A, B, C: [Cx, Cz], O: [Cx + (mx * rf) / Math.sin(theta / 2), Cz + (mz * rf) / Math.sin(theta / 2)],
    TA: [Cx + eA.ux * l, Cz + eA.uz * l], TB: [Cx + eB.ux * l, Cz + eB.uz * l], rf, tA: eA.s + l, tB: eB.s + l, sideA: sA, sideB: sB, pave: A.pave || B.pave, real: true,
  };
}

// ---------- per-way geometry ----------

/** round an interior polyline corner: returns arc points (excluding the ends' straight parts) */
function cornerArc(P0, V, P1, maxT = 5) {
  const [d0x, d0z] = norm(V[0] - P0[0], V[1] - P0[1]);
  const [d1x, d1z] = norm(P1[0] - V[0], P1[1] - V[1]);
  const dot = Math.max(-1, Math.min(1, d0x * d1x + d0z * d1z));
  const theta = Math.acos(dot);
  if (theta < 1.5 * DEG || theta > 150 * DEG) return null;
  const L0 = Math.hypot(V[0] - P0[0], V[1] - P0[1]), L1 = Math.hypot(P1[0] - V[0], P1[1] - V[1]);
  const t = Math.min(maxT, 0.45 * L0, 0.45 * L1);
  if (t < 0.3) return null;
  const r = t / Math.tan(theta / 2);
  const left = d1x * d0z - d1z * d0x > 0 ? 1 : -1;   // turn towards leftOf(d0) = (d0z, -d0x)?
  const nx = d0z * left, nz = -d0x * left;
  const Ax = V[0] - d0x * t, Az = V[1] - d0z * t;
  const Cx = Ax + nx * r, Cz = Az + nz * r;
  const n = Math.max(2, Math.ceil(theta / Math.min(2.5 * DEG, 1.2 / r)));
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const phi = (theta * k) / n;
    pts.push([Cx - nx * r * Math.cos(phi) + d0x * r * Math.sin(phi), Cz - nz * r * Math.cos(phi) + d0z * r * Math.sin(phi)]);
  }
  return pts;
}

/** the neighbour way's direction through a two-way 'via' node, in the sense of travel out of `way` at its end `end` (0 | last) */
function viaContinuation(view, way, end) {
  const id = way.nodes[end];
  const n = view.nodes.get(id);
  if (!n || n.wayIds.length !== 2 || view.ringNodeRb.has(id)) return null; // arms meet a ring square on, not blended
  const other = view.ways.get(n.wayIds.find((w) => w !== way.id));
  if (!other || !other.pts) return null;
  const j = other.nodes.indexOf(id);
  if (j < 0) return null;
  // Only where the other way ends here as well: two ways meeting end to end, one road drawn in two
  // pieces. A node with two ways is just as often a side road ending on a road that carries on
  // through it, and blending there turned the side road's last frame half way round to the through
  // road's direction: its ribbon came into the junction sheared, off to one side of the mouth the
  // fillets and the patch were built for, and left a sliver of bare ground down one kerb and a
  // corner of it by the give-way line. Seven junctions in ten had one.
  if (j !== 0 && j !== other.nodes.length - 1) return null;
  if (other.nodes.indexOf(id, j + 1) >= 0) return null; // (a loop that ends where it began)
  // the direction of travel through the node, in this way's point order: arriving at our start,
  // or leaving from our end (so both ways compute the same bisector tangent at the join)
  if (end === 0) return (j === 0 ? wayDirAt(other, 0, 1) : wayDirAt(other, j, -1)).map((v) => -v);
  return j === 0 ? wayDirAt(other, 0, 1) : wayDirAt(other, j, -1);
}

/**
 * Frames along a way: corners rounded (except at junctions), straights sampled every 6 m,
 * curves every ~2 m, tangent/normal/miter per frame, arc length, half widths (flared near
 * roundabouts), the arc length of every node on the way and the cut lists the markings use.
 */
function prepWay(view, way) {
  let p = view.prep.get(way.id);
  if (p) return p;
  const d = descOf(view, way);
  const pts = way.pts;
  const nodeIds = way.nodes || [];
  const isJunctionVertex = (i) => {
    const n = view.nodes.get(nodeIds[i]);
    return n && (n.wayIds.length > 1 || view.ringNodeRb.has(nodeIds[i]));
  };
  // 1. rounded polyline with vertex markers
  const samples = []; // [x, z, vertexIndex | -1]
  samples.push([pts[0][0], pts[0][1], 0]);
  for (let i = 1; i < pts.length - 1; i++) {
    const arc = isJunctionVertex(i) ? null : cornerArc(pts[i - 1], pts[i], pts[i + 1]);
    if (!arc) { samples.push([pts[i][0], pts[i][1], i]); continue; }
    const mid = arc.length >> 1;
    arc.forEach((q, k) => samples.push([q[0], q[1], k === mid ? i : -1]));
  }
  samples.push([pts[pts.length - 1][0], pts[pts.length - 1][1], pts.length - 1]);
  // 2. subdivide long straights
  const dense = [];
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i], b = samples[i + 1];
    dense.push(a);
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.ceil(L / 6);
    for (let k = 1; k < n; k++) dense.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, -1]);
  }
  dense.push(samples[samples.length - 1]);
  // 3. frames
  const frames = [];
  let s = 0;
  const endDir0 = viaContinuation(view, way, 0), endDir1 = viaContinuation(view, way, nodeIds.length - 1);
  for (let i = 0; i < dense.length; i++) {
    const [x, z] = dense[i];
    if (i > 0) s += Math.hypot(x - dense[i - 1][0], z - dense[i - 1][1]);
    let tin, tout;
    if (i > 0) tin = norm(x - dense[i - 1][0], z - dense[i - 1][1]);
    if (i < dense.length - 1) tout = norm(dense[i + 1][0] - x, dense[i + 1][1] - z);
    if (!tin) tin = endDir0 || tout;
    if (!tout) tout = endDir1 || tin;
    const [tx, tz] = norm(tin[0] + tout[0], tin[1] + tout[1]);
    const nx = tz, nz = -tx;
    // miter: offset along the bisector normal, scaled so the ribbon keeps its width round the corner
    const nin = [tin[1], -tin[0]], nout = [tout[1], -tout[0]];
    const dot = nin[0] * nout[0] + nin[1] * nout[1];
    const scale = Math.min(1.5, 1 / Math.max(0.3, Math.sqrt((1 + dot) / 2)));
    frames.push({ x, z, tx, tz, nx, nz, mx: nx * scale, mz: nz * scale, s, hwL: d.hw, hwR: d.hw, v: dense[i][2] });
  }
  const len = s;
  // 4. arc length of each node on the way + continuous phase offset along via-chained segments of the same road
  const nodeS = new Map();
  for (const f of frames) if (f.v >= 0 && nodeIds[f.v] != null && view.nodes.has(nodeIds[f.v])) nodeS.set(nodeIds[f.v], f.s);
  let phaseOffset = 0;
  {
    const seenW = new Set([way.id]);
    let cur = way;
    for (let hops = 0; hops < 32; hops++) {
      const nid = cur.nodes?.[0];
      if (!nid || view.ringNodeRb.has(nid)) break;
      const n = view.nodes.get(nid);
      if (!n || n.wayIds.length !== 2) break;
      const prevId = n.wayIds.find((wid) => wid !== cur.id);
      if (prevId == null || seenW.has(prevId)) break;
      const prev = view.ways.get(prevId);
      if (!prev || !prev.pts || !prev.nodes || prev.nodes[prev.nodes.length - 1] !== nid) break;
      if (prev.cls !== way.cls || !!prev.oneway !== !!way.oneway) break;
      seenW.add(prevId);
      let prevLen = prev.len;
      if (!(prevLen > 0)) {
        prevLen = 0;
        for (let k = 1; k < prev.pts.length; k++) prevLen += Math.hypot(prev.pts[k][0] - prev.pts[k - 1][0], prev.pts[k][1] - prev.pts[k - 1][1]);
      }
      phaseOffset += prevLen;
      cur = prev;
    }
  }
  p = { way, d, frames, len, nodeS, phaseOffset, cuts: null, ringArms: [], closed: nodeIds.length > 2 && nodeIds[0] === nodeIds[nodeIds.length - 1] };
  view.prep.set(way.id, p);
  // 6. two roads drawn over each other at heights that cannot share tarmac: each gives up its half of
  // the overlap. The map often lays a road climbing to a bridge, or one running under a ramp, a few
  // metres from another, and both were drawn their full width: 1.5 km of road in the city had a
  // carriageway lying across another's at 0.75 m or more apart in height (the Guildford bypass and
  // its sliproads, Sharston in Manchester), each surface showing through the other or standing a
  // step above it. Where they differ by SPLIT_FROM or more (blending, net.deckBlend, joins less) the
  // edge facing the other road comes in towards the line half way across the overlap, fully by
  // SPLIT_FULL; a retaining wall and a barrier go on that line (the structures, below). Where one is
  // OVERHANG or more above the other there is headroom, and it passes over instead.
  const N = view.net;
  if (N?.grid && N.deckAt) {
    const hAt = (w, s) => (w.hasDeck ? N.deckAt(w, Math.max(0, Math.min(w.len, s))) : 0);
    for (const f of frames) {
      const h = hAt(way, (f.s * way.len) / (len || 1));
      for (const { way: o, i } of N.grid.near(f.x, f.z, d.hw + 9)) {
        if (o.id === way.id || o.rb || (!way.hasDeck && !o.hasDeck)) continue;
        const a = o.pts[i], b = o.pts[i + 1], ex = b[0] - a[0], ez = b[1] - a[1], L2 = ex * ex + ez * ez;
        const t = L2 > 1e-9 ? Math.max(0, Math.min(1, ((f.x - a[0]) * ex + (f.z - a[1]) * ez) / L2)) : 0, px = a[0] + ex * t, pz = a[1] + ez * t;
        // (by the whole of each road as drawn, footways too: a raised footway over a lane hung its wall in the lane)
        const dO = descOf(view, o), padS = d.pave ? KERB_W + PAVE_W : 0, padO = dO.pave ? KERB_W + PAVE_W : 0, hwO = dO.hw + padO;
        const dist = Math.hypot(px - f.x, pz - f.z);
        // (running together, not across: within 53 degrees. Asked within 30, a road that meets another at
        // an angle as it climbs, Ten Perch Road into Wincheap in Canterbury and Chester Road's slip road in
        // Manchester, lay across it 0.6 to 0.8 m apart with nothing between: 15 of the 60 steps of 15 cm or more)
        if (d.hw + padS + hwO - dist <= 0.05 || Math.abs((f.tx * ex + f.tz * ez) / (Math.sqrt(L2) || 1)) < 0.6) continue;
        const dh = Math.abs(h - hAt(o, o.cum[i] + t * Math.sqrt(L2)));
        if (dh < SPLIT_FROM || dh >= OVERHANG) continue;
        const k = Math.min(1, (dh - SPLIT_FROM) / (SPLIT_FULL - SPLIT_FROM)), e = Math.max(0.6 + padS, (dist + d.hw + padS - hwO) / 2) - padS;
        const left = (px - f.x) * f.nx + (pz - f.z) * f.nz > 0;
        // (drawn out along the mitre, so on a bend the edge is that much wider; and 15 cm short of the line, room for the wall)
        const sc = Math.hypot(f.mx, f.mz) || 1, cur = left ? f.hwL : f.hwR, want = cur - k * Math.max(0, cur - (e - 0.15) / sc);
        if (left) f.hwL = Math.min(f.hwL, want); else f.hwR = Math.min(f.hwR, want);
      }
    }
  }
  // 5. flares into roundabouts (two-way arms of multi-lane rings)
  if (!d.rb) for (const [nid, sN] of nodeS) {
    const rb = view.ringNodeRb.get(nid);
    if (!rb) continue;
    const arm = ringArm(view, rb, way, nid);
    if (!arm) continue;
    p.ringArms.push(arm);
    if (d.oneway || !arm.splitter) continue;
    const E = arm.entryLanes * 3.1 + arm.wMax - d.hw, X = Math.max(0, LW + arm.wMax - d.hw);
    for (const f of frames) {
      const u = Math.abs(f.s - sN) / FLARE_LEN;
      if (u >= 1) continue;
      const ramp = 1 - u;
      if (arm.dir === -1) { f.hwL += E * ramp; f.hwR += X * ramp; } else { f.hwR += E * ramp; f.hwL += X * ramp; }
    }
  }
  // 5b. smooth width tapers where a wider way continues into a narrower collinear way (or splits into
  // narrower one-way carriageways), eliminating 90-degree kerb cliffs and abrupt edge-line jumps
  if (!d.rb && frames.length >= 2 && len > 2) {
    const taperEnd = (atStart, toL, toR) => {
      const needL = toL < d.hw - 0.15, needR = toR < d.hw - 0.15;
      if (!needL && !needR) return;
      const T = Math.min(20, Math.max(4, len * 0.48));
      for (const f of frames) {
        const dist = atStart ? f.s : len - f.s;
        if (dist >= T) continue;
        const u = dist / T, k = u * u * (3 - 2 * u);
        if (needL) f.hwL = Math.min(f.hwL, toL + (d.hw - toL) * k);
        if (needR) f.hwR = Math.min(f.hwR, toR + (d.hw - toR) * k);
      }
    };
    for (const atStart of [true, false]) {
      const nid = nodeIds[atStart ? 0 : nodeIds.length - 1];
      if (!nid || view.ringNodeRb.has(nid)) continue;
      const n = view.nodes.get(nid);
      if (!n) continue;
      if (n.wayIds.length === 2) {
        const oid = n.wayIds.find((wid) => wid !== way.id);
        const o = oid != null ? view.ways.get(oid) : null;
        if (!o || o.rb) continue;
        const dO = descOf(view, o);
        if (dO.hw < d.hw - 0.15) {
          const mine = atStart ? frames[0] : frames[frames.length - 1];
          const oi = o.nodes[0] === nid ? 0 : o.nodes.length - 1;
          const odir = wayDirAt(o, oi, oi === 0 ? 1 : -1);
          const mdir = atStart ? [mine.tx, mine.tz] : [-mine.tx, -mine.tz];
          if (Math.abs(mdir[0] * odir[0] + mdir[1] * odir[1]) > 0.6) taperEnd(atStart, dO.hw, dO.hw);
        }
      } else if (!d.oneway && n.wayIds.length === 3) {
        const info = nodeInfo(view, nid);
        const sp = info.split;
        if (sp?.stem?.way === way) {
          const mine = atStart ? frames[0] : frames[frames.length - 1];
          // align split arms to this way's left (+nx) and right (-nx) sides
          const latA = sp.a.ax * mine.nx + sp.a.az * mine.nz;
          const latB = sp.b.ax * mine.nx + sp.b.az * mine.nz;
          const leftHw = latA >= latB ? sp.a.hw : sp.b.hw;
          const rightHw = latA >= latB ? sp.b.hw : sp.a.hw;
          taperEnd(atStart, leftHw, rightHw);
        }
      }
    }
  }
  // 7. the nose of a split. Where a two-way road parts into two one-way carriageways the map starts
  // both from the same node, and each was drawn its whole width from there: for the first 15 m or so
  // (as long as it takes two 7.3 m carriageways leaving each other at 30 degrees to part) each lay
  // across the other, its kerb, its footway and its edge line over the other's lanes, and a wedge of
  // grass came up through the middle as they parted. 997 nodes in the city are one. Each carriageway
  // is drawn to the line between the two instead (clipToSplit): at the node the pair is exactly the
  // road it came from, and each widens along that line until it is its own width, where its kerb
  // begins, and the island's paving between the two kerbs.
  p.pinch = { 1: [], '-1': [] }; p.narrow = [];
  const sps = d.oneway && !d.rb ? splitsFor(view, way, frames) : [];
  for (const sp of sps) clipToSplit(view, p, sp);
  // 8. and nothing of it is drawn on another road's carriageway (roadMask)
  p.mask = d.rb ? null : roadMask(view, p, sps.ids || new Set());
  return p;
}

/**
 * The bell mouth on one side of an arm where it meets its roundabout (side 1: the way's left edge,
 * -1: its right). An arm's kerb met the ring's in a square corner. The corner is now a circle of
 * radius rf touching both the arm's edge and the ring's outer edge, as the corners of a junction
 * are: { u, rf, P0, TA, TB, O } where P0 is the square corner, TA where the curve leaves the arm's
 * edge, u metres on along the arm from where its edge's own run stops (wayCuts), and TB where it
 * meets the ring. None (u 0) where the arm runs in along the ring, where it is still climbing to the
 * ring at another height, where the curve would lie over another road, or where it would reach more
 * than half way to the next arm's mouth: 555 of the 3,316 sides of an arm in the city have one.
 */
const NO_FILLET = { u: 0 };
function ringFillet(view, p, arm, side) {
  const memo = p.ringFil || (p.ringFil = new Map()), mk = `${arm.nid}:${side}`;
  if (memo.has(mk)) return memo.get(mk);
  let out = NO_FILLET;
  memo.set(mk, out);
  const rb = arm.rb, r = num(rb.r, 15), sN = p.nodeS.get(arm.nid) ?? 0, TAU = 2 * Math.PI;
  const off = (f) => (side > 0 ? f.hwL : -f.hwR);
  const c0 = ringCross(p, arm, r, off), f0 = frameAt(p.frames, sN + arm.dir * c0.t);
  const tx = arm.dir * f0.tx, tz = arm.dir * f0.tz, nx = side * f0.nx, nz = side * f0.nz; // out along the arm, and out of its side
  const cx = rb.x, cz = rb.z, angOf = (q) => Math.atan2(q[1] - cz, q[0] - cx), wrap = (a) => ((a % TAU) + TAU) % TAU;
  // the square corner: where this edge meets the ring. An arm that comes in at an angle has one edge
  // outside the ring all the way to its node, and its corner is back behind the node, on the line of
  // that edge carried on (it had no bell mouth on that side at all, half the arms in the city)
  let P0 = c0.pt, back = 0;
  {
    const ex = P0[0] - cx, ez = P0[1] - cz, b = ex * tx + ez * tz, c = ex * ex + ez * ez - r * r;
    if (c > 1e-6) {
      const disc = b * b - c;
      if (disc < 0) return out;
      const v1 = -b - Math.sqrt(disc), v2 = -b + Math.sqrt(disc), v = v2 <= 0 ? v2 : v1;
      if (!(v <= 0) || v < -8) return out;
      back = v; P0 = [P0[0] + tx * v, P0[1] + tz * v];
    }
  }
  // how far round the ring it may reach: half way to the next arm's mouth that way (so two bell
  // mouths between the same two arms meet at most in the middle, and never lie over each other)
  const mouths = ringMouths(view, rb), own = `${p.way.id}:${arm.nid}`, aP = angOf(P0);
  const room = (sg) => {
    let best = Infinity;
    for (const m of mouths) {
      if (m.key === own) continue;
      for (const e of [m.a0, m.a1]) { const d = wrap((e - aP) * sg); if (d < best) best = d; }
      if (wrap((m.a0 - aP) * sg) > wrap((m.a1 - aP) * sg)) best = 0; // (P0 inside another's mouth)
    }
    return best;
  };
  const N = view.net, heightAt = (w, sp) => (w.hasDeck && N?.deckAt ? N.deckAt(w, Math.max(0, Math.min(w.len, (sp * w.len) / (p.len || 1)))) : 0);
  const ringHeightAt = (x, z) => {
    let bd = Infinity, h = 0;
    for (const id of rb.ringWays || []) {
      const w = view.ways.get(id);
      if (!w || !w.pts) continue;
      const q = sNearest(prepWay(view, w), x, z), pw = prepWay(view, w);
      if (q.dist < bd) { bd = q.dist; h = w.hasDeck && N?.deckAt ? N.deckAt(w, (q.s * w.len) / (pw.len || 1)) : 0; }
    }
    return h;
  };
  const armLen = arm.dir > 0 ? p.len - sN : sN;
  for (const rf of [Math.min(8, filletRadius(arm.d || descOf(view, p.way))), 4, 2.5, 1.5]) {
    // O is rf out from the arm's edge and rf out from the ring's: on the line beside the edge, where it is r + rf from the centre
    const Dx = P0[0] + nx * rf - cx, Dz = P0[1] + nz * rf - cz, b = Dx * tx + Dz * tz, c = Dx * Dx + Dz * Dz - (r + rf) * (r + rf), disc = b * b - c;
    if (disc < 0) continue;
    const u = -b + Math.sqrt(disc);
    if (!(u > 0.3) || u > 2.5 * rf) continue; // (an arm running in along the ring: no corner to round)
    const ue = c0.t + back + u; // from where the edge's own run is stopped (wayCuts) to where the curve leaves it
    if (ue - c0.t < 0.3 || ue > armLen - 1) continue;
    const O = [P0[0] + tx * u + nx * rf, P0[1] + tz * u + nz * rf], TA = [P0[0] + tx * u, P0[1] + tz * u];
    const k = r / (r + rf), TB = [cx + (O[0] - cx) * k, cz + (O[1] - cz) * k];
    let dB = angOf(TB) - aP; while (dB > Math.PI) dB -= TAU; while (dB < -Math.PI) dB += TAU;
    if (Math.abs(dB) > room(Math.sign(dB) || 1) / 2 - 0.02) continue;
    // (nor where the arm is still climbing to the ring: at a different height from it, the corner was a sheet tilted between the two)
    if (Math.abs(heightAt(p.way, sN + arm.dir * ue) - ringHeightAt(TB[0], TB[1])) > 0.5) continue;
    // (nor over another road, anywhere in it: laid over one beside it at another height, the two met in a step, 125 of them)
    const cand = { u: ue - c0.t, rf, P0, TA, TB, O }, arc = filletArc(cand), inside = [];
    for (const q of arc.slice(1, -1)) for (const kk of [0.25, 0.5, 0.75, 1]) inside.push([P0[0] + (q[0] - P0[0]) * kk, P0[1] + (q[1] - P0[1]) * kk]);
    if (inside.some(([x, z]) => onOtherRoad(view, p.way, x, z, -0.3))) continue;
    out = cand;
    break;
  }
  memo.set(mk, out);
  return out;
}

/** each arm's mouth on its ring, by angle at the ring's outer edge: { key: 'way:node', a0, a1 } going the positive way from a0 to a1 */
const MOUTHS = new WeakMap();
function ringMouths(view, rb) {
  if (MOUTHS.has(rb)) return MOUTHS.get(rb);
  const out = [], r = num(rb.r, 15), seen = new Set(), angOf = (q) => Math.atan2(q[1] - rb.z, q[0] - rb.x);
  for (const nid of new Set([...(rb.ringNodes || []), ...(rb.arms || []).map((a) => a.node)])) {
    const n = view.nodes.get(nid);
    if (!n) continue;
    for (const wid of n.wayIds || []) {
      const w = view.ways.get(wid);
      if (!w || !w.pts || view.ringWayRb.get(wid) || seen.has(`${wid}:${nid}`)) continue;
      seen.add(`${wid}:${nid}`);
      const ap = prepWay(view, w), a = ap.ringArms.find((x) => x.nid === nid);
      if (!a) continue;
      const l = angOf(ringCross(ap, a, r, (f) => f.hwL).pt), rr = angOf(ringCross(ap, a, r, (f) => -f.hwR).pt);
      let da = l - rr; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
      const m = 0.6 / r; // (and a little either side: its kerb's end)
      out.push(da >= 0 ? { key: `${wid}:${nid}`, a0: rr - m, a1: rr + da + m } : { key: `${wid}:${nid}`, a0: l - m, a1: l - da + m });
    }
  }
  MOUTHS.set(rb, out);
  return out;
}

/** is (x, z) inside the carriageway of a road other than `way` and the roundabouts' rings, `inset` m or more in from its edge */
function onOtherRoad(view, way, x, z, inset) {
  for (const { way: w, i } of view.net.grid.near(x, z, 16)) {
    if (w === way || w.id === way.id || view.ringWayRb.get(w.id)) continue;
    const lim = descOf(view, w).hw - inset;
    if (lim <= 0) continue;
    const a = w.pts[i], c = w.pts[i + 1], dx = c[0] - a[0], dz = c[1] - a[1], L2 = dx * dx + dz * dz;
    const t = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2)) : 0;
    if (Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z) < lim) return true;
  }
  return false;
}

/**
 * Where the line at lateral offset off(f) along an arm comes out of its ring's circle of radius R:
 * { t, pt }, t metres from the ring node along the arm (0 where it is never inside it).
 */
function ringCross(p, arm, R, off) {
  const rb = arm.rb, sN = p.nodeS.get(arm.nid) ?? 0;
  const at = (t) => { const f = frameAt(p.frames, sN + arm.dir * t), q = offsetPt(f, off(f)); return [q, Math.hypot(q[0] - rb.x, q[1] - rb.z)]; };
  const maxT = Math.max(0, Math.min(Math.max(30, (arm.trim || 0) + 10), arm.dir > 0 ? p.len - sN : sN));
  let last = -1;
  for (let t = 0; t <= maxT; t += 0.5) if (at(t)[1] < R) last = t;
  if (last < 0) return { t: 0, pt: at(0)[0] };
  let lo = last, hi = Math.min(maxT, last + 0.5);
  if (at(hi)[1] < R) return { t: hi, pt: at(hi)[0] };
  for (let k = 0; k < 8; k++) { const m = (lo + hi) / 2; if (at(m)[1] < R) lo = m; else hi = m; }
  return { t: hi, pt: at(hi)[0] };
}

/** is (x, z) inside the polygon pts (even-odd)? */
function inPoly(pts, x, z) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The tarmac a roundabout lays beyond its circle, arm by arm: the cap between the arm's trimmed end
 * and the circle (out to where each of its edges reaches the ring), its bell mouths (ringFillet)
 * and the arm's own ribbon on from its trim. drawRoundabout draws the caps and the bell mouths from
 * here, and wayCuts and the ring's own kerb ask covers() so that nothing of a kerb, a footway or an
 * edge line is laid on it: the kerb of an arm ran on across the mouth of the next arm where two meet
 * the ring close together, the ring's kerb ended in a tab inside a mouth wider than the two points
 * its edges reach the circle at, and the edge lines of two one-way arms crossed on the tarmac between
 * them. Each arm: the ringArm record with p (its prepWay), key 'way:node', fe (the frame at its trim),
 * cl / cr (its corners there), mouthLeft / mouthRight (where its kerb lines reach the ring, or the
 * corners where those are nearer), cap and fans (polygons), bb (their bounds).
 */
const RIB_REACH = 45;
const TARMAC = new WeakMap();
function ringTarmac(view, rb) {
  if (TARMAC.has(rb)) return TARMAC.get(rb);
  const cx = rb.x, cz = rb.z, r = num(rb.r, 15), TAU = 2 * Math.PI;
  const angleOf = (q) => Math.atan2(q[1] - cz, q[0] - cx);
  const segs = Math.max(64, Math.round(r * 6));
  const arcPts = (rad, a0, a1) => { const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / (TAU / segs))); const out = []; for (let k = 0; k <= n; k++) out.push([cx + Math.cos(a0 + ((a1 - a0) * k) / n) * rad, cz + Math.sin(a0 + ((a1 - a0) * k) / n) * rad]); return out; };
  const T = { arms: [], covers: null, kerbRuns: null, paveRuns: null };
  TARMAC.set(rb, T);
  const ringWays = (rb.ringWays || []).map((id) => view.ways.get(id)).filter(Boolean);
  const nodeIds = new Set([...(rb.ringNodes || []), ...(rb.arms || []).map((a) => a.node)]);
  for (const w of ringWays) for (const nid of w.nodes || []) if (nid) nodeIds.add(nid);
  const seen = new Set();
  for (const nid of nodeIds) {
    const node = view.nodes.get(nid);
    if (!node) continue;
    for (const wid of node.wayIds) {
      const w = view.ways.get(wid);
      if (!w || view.ringWayRb.get(wid) || !w.pts || seen.has(`${wid}:${nid}`)) continue;
      seen.add(`${wid}:${nid}`);
      const ap = prepWay(view, w);
      const arm = ap.ringArms.find((x) => x.nid === nid);
      if (!arm) continue;
      const a = { ...arm, p: ap, key: `${wid}:${nid}` };
      const fe = frameAt(ap.frames, a.sN + a.dir * a.trim);
      const cl = offsetPt(fe, fe.hwL), cr = offsetPt(fe, -fe.hwR);
      const leftCorner = a.dir === -1 ? cr : cl, rightCorner = a.dir === -1 ? cl : cr; // the arm's own left / right
      // the mouth's corners: where each edge reaches the ring, if that is nearer the ring than where the ribbon stops
      const xl = ringCross(ap, a, r, (f) => f.hwL), xr = ringCross(ap, a, r, (f) => -f.hwR);
      const mL = xl.t < a.trim ? xl.pt : cl, mR = xr.t < a.trim ? xr.pt : cr;
      const fans = [];
      for (const side of [1, -1]) {
        const F = ringFillet(view, ap, a, side);
        if (!F.u) continue;
        // (the curve's angles round O, for the kerb on it: from TA the short way to TB, as filletArc)
        const b0 = Math.atan2(F.TA[1] - F.O[1], F.TA[0] - F.O[0]);
        let db = Math.atan2(F.TB[1] - F.O[1], F.TB[0] - F.O[0]) - b0; while (db > Math.PI) db -= TAU; while (db < -Math.PI) db += TAU;
        fans.push({ F, side, arc: filletArc(F), pts: [F.P0, ...filletArc(F)], b0, db });
      }
      // a bell mouth whose square corner lies back behind the node (an arm that comes in at a slant, one
      // edge still outside the ring at its node): the mouth runs on to that corner, so the ground between
      // the edge carried on, the curve and the ring is the arm's tarmac too (it was bare: under the ring's
      // footway, laid on the road there, until that gave way to the arm). Without a bell mouth on that
      // side there's no kerb to border the edge carried on, and the mouth stops at the node as before.
      const corner = (side) => { const f = fans.find((q) => q.side === side); return f && Math.hypot(f.F.P0[0] - (side > 0 ? mL : mR)[0], f.F.P0[1] - (side > 0 ? mL : mR)[1]) > 0.01 ? f.F.P0 : null; };
      const eL = xl.t === 0 ? corner(1) : null, eR = xr.t === 0 ? corner(-1) : null;
      const mouthLeft = a.dir === -1 ? mR : mL, mouthRight = a.dir === -1 ? mL : mR;
      const inLeft = a.dir === -1 ? eR : eL, inRight = a.dir === -1 ? eL : eR;
      const aR = angleOf(inRight || mouthRight);
      let da = angleOf(inLeft || mouthLeft) - aR; while (da > Math.PI) da -= TAU; while (da < -Math.PI) da += TAU;
      const cap = [rightCorner, mouthRight, ...(inRight ? [inRight] : []), ...arcPts(r, aR, aR + da), ...(inLeft ? [inLeft] : []), mouthLeft, leftCorner].filter((q, i, A) => !i || Math.hypot(q[0] - A[i - 1][0], q[1] - A[i - 1][1]) > 0.01);
      const bb = [Infinity, Infinity, -Infinity, -Infinity];
      for (const q of [...cap, ...fans.flatMap((f) => f.pts)]) { if (q[0] < bb[0]) bb[0] = q[0]; if (q[1] < bb[1]) bb[1] = q[1]; if (q[0] > bb[2]) bb[2] = q[0]; if (q[1] > bb[3]) bb[3] = q[1]; }
      Object.assign(a, { fe, cl, cr, leftCorner, rightCorner, mouthLeft, mouthRight, cap, fans, bb, sides: [[rightCorner, mouthRight], [mouthLeft, leftCorner]], pad: a.d.pave ? KERB_W : 0 });
      T.arms.push(a);
    }
  }
  // the flush hatched gore between a one-way entry and exit of the same road (drawRoundabout hatches
  // it): its strip from where both arms' ribbons stop, and the mouth of it between the ring and
  // there, so the ring's kerb and footway give way to it as to the arms (they ran across the end of
  // the gore, a kerb laid on the tarmac with grass and a loose slab of the strip beyond it)
  T.gores = [];
  for (const a of T.arms) {
    if (!a.d.oneway || a.dir !== -1 || a.d.pave || a.d.dual) continue;
    const exit = T.arms.find((x) => x !== a && x.d.oneway && x.dir === 1 && !x.d.pave && !x.d.dual && Math.hypot(x.node.x - a.node.x, x.node.z - a.node.z) < 30 && (x.d.ref || x.d.name) === (a.d.ref || a.d.name));
    if (!exit) continue;
    const entryTrack = edgeTrack(a.p, a.sN - a.trim, -1, -1, 32, 2), exitTrack = edgeTrack(exit.p, exit.sN + exit.trim, 1, -1, 40, 2);
    const L = [], R = [];
    for (const e of entryTrack) {
      const q = nearestOn(exitTrack, e.x, e.z);
      if (!q || q.dist > 10 || q.dist < 0.4) break;
      L.push([e.x, e.z]); R.push([q.x, q.z]);
    }
    if (L.length < 3) continue;
    // (the entry's edge on the gore is its own left, the exit's its own right)
    const aL = angleOf(a.mouthLeft);
    let da = angleOf(exit.mouthRight) - aL; while (da > Math.PI) da -= TAU; while (da < -Math.PI) da += TAU;
    const mouth = Math.abs(da) < Math.PI / 2 ? [a.leftCorner, a.mouthLeft, ...arcPts(r, aL, aL + da), exit.mouthRight, exit.rightCorner] : [];
    const strip = [...L, ...R.slice().reverse()];
    const g = { entry: a, exit, L, R, mouth, strip, bb: [Infinity, Infinity, -Infinity, -Infinity] };
    for (const q of [...mouth, ...strip]) { if (q[0] < g.bb[0]) g.bb[0] = q[0]; if (q[1] < g.bb[1]) g.bb[1] = q[1]; if (q[0] > g.bb[2]) g.bb[2] = q[0]; if (q[1] > g.bb[3]) g.bb[3] = q[1]; }
    T.gores.push(g);
  }
  /** is (x, z) on arm a's own ribbon, on from its trim (within RIB_REACH of the ring node), or within pad of its edge? */
  const onRibbon = (a, x, z, pad) => {
    if ((x - a.node.x) ** 2 + (z - a.node.z) ** 2 > RIB_REACH * RIB_REACH) return false;
    const q = sNearest(a.p, x, z);
    const along = a.dir > 0 ? q.s - a.sN : a.sN - q.s;
    if (along < a.trim - 0.05 || along > RIB_REACH) return false;
    const f = frameAt(a.p.frames, q.s);
    // (a point off the end of the way projects onto its last frame: it is beside the ribbon, not on
    // it, and the mouth's own tarmac covers the ground between that end and the ring)
    if ((q.s <= 1e-3 || q.s >= a.p.len - 1e-3) && Math.abs((x - f.x) * f.tx + (z - f.z) * f.tz) > 0.05) return false;
    return q.dist < ((x - f.x) * f.nx + (z - f.z) * f.nz > 0 ? f.hwL : f.hwR) + pad - 0.05;
  };
  const distSeg = (a, b, x, z) => { const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz; const u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2)) : 0; return Math.hypot(a[0] + dx * u - x, a[1] + dz * u - z); };
  /** is (x, z) on the kerb round a bell mouth: the band KERB_W wide on the far side of the curve from the road, between its two ends */
  const onFanKerb = (fan, x, z) => {
    const d = Math.hypot(x - fan.F.O[0], z - fan.F.O[1]);
    if (d > fan.F.rf + 0.02 || d < fan.F.rf - KERB_W - 0.02) return false;
    let u = Math.atan2(z - fan.F.O[1], x - fan.F.O[0]) - fan.b0; while (u > Math.PI) u -= TAU; while (u < -Math.PI) u += TAU;
    return fan.db >= 0 ? u >= 0 && u <= fan.db : u <= 0 && u >= fan.db;
  };
  /**
   * is (x, z) on the tarmac of any arm but the one with key `except` (its ribbon: but any arm of way
   * `exceptWay`)? Not the circle itself. With `kerbs`, under an arm's own kerb beside that tarmac too
   * (pad: its kerb's width, where it has one, and the kerb round each bell mouth): the ring's kerb
   * and footway ask so, since the arm's kerb runs there and the ring's would only lie under it. (Not
   * under the arm's footway: that is brought in to the ring's kerb, and the ring's footway behind
   * that stays. Asked to give way to each other, neither was drawn: a triangle of bare ground.)
   */
  T.covers = (x, z, except = null, exceptWay = null, kerbs = false) => {
    for (const a of T.arms) {
      if (a.key === except) continue;
      const pad = kerbs ? a.pad : 0;
      if (x >= a.bb[0] - pad && x <= a.bb[2] + pad && z >= a.bb[1] - pad && z <= a.bb[3] + pad) {
        if (a.cap.length >= 3 && inPoly(a.cap, x, z)) return true;
        for (const fan of a.fans) if (inPoly(fan.pts, x, z)) return true;
        if (pad) for (const [q0, q1] of a.sides) if (distSeg(q0, q1, x, z) < pad) return true;
        if (kerbs) for (const fan of a.fans) if (onFanKerb(fan, x, z)) return true;
      }
      if (a.p.way.id !== exceptWay && onRibbon(a, x, z, pad)) return true;
    }
    for (const g of T.gores) {
      if (x < g.bb[0] || x > g.bb[2] || z < g.bb[1] || z > g.bb[3]) continue;
      if ((g.mouth.length >= 3 && inPoly(g.mouth, x, z)) || inPoly(g.strip, x, z)) return true;
    }
    return false;
  };
  return T;
}

/**
 * Where the ring's own kerb and footway run, by angle: everywhere but where an arm's tarmac or kerb
 * is (ringTarmac, asked every 0.2 m round the kerb's band and the footway's, and each end found to a
 * centimetre between two of those), so the ring's kerb gives way to each mouth exactly as wide as
 * the mouth is drawn, bell mouths and all, and meets the arm's own kerb there. It ran on across the
 * mouths between the two points the arm's edges reach the circle at, a tab of kerb inside every
 * mouth wider than those, and ended where it pleased beside a bell mouth.
 */
function ringEdgeRuns(view, rb) {
  const T = ringTarmac(view, rb);
  if (T.kerbRuns) return T;
  const r = num(rb.r, 15), TAU = 2 * Math.PI, n = Math.max(64, Math.ceil((TAU * r) / 0.2)), step = TAU / n, m = 0.02 / r;
  // (the kerb asked down its middle, on the arms' tarmac and under their kerbs: asked at the band's
  // two edges too, it was cut wherever either was covered, and where an arm's edge crosses the band
  // at a slant that left a wedge of bare ground between the ring's kerb's end and the arm's. The
  // footway asked at its inner edge as well, on the tarmac only, so none of it lies on a bell
  // mouth's tarmac where the curve comes in to the ring)
  const at = (rad, kerbs) => (ang) => T.covers(rb.x + Math.cos(ang) * rad, rb.z + Math.sin(ang) * rad, null, null, kerbs);
  const scan = (hit) => {
    const list = [];
    // (where hit changes between angles lo and hi, to a centimetre round the ring)
    const edge = (lo, hi) => { const h0 = hit(lo); for (let k = 0; k < 6; k++) { const md = (lo + hi) / 2; if (hit(md) === h0) lo = md; else hi = md; } return (lo + hi) / 2; };
    const h = []; for (let k = 0; k < n; k++) h.push(hit(k * step));
    // (round from a sample that is clear, so a run across angle 0 is one run)
    const k0 = h.indexOf(false);
    if (k0 < 0) return [[0, TAU]];
    let start = null;
    for (let j = 1; j <= n; j++) {
      const k = (k0 + j) % n, prev = (k0 + j - 1) % n, a1 = (k0 + j) * step, a0 = a1 - step;
      if (h[k] && !h[prev]) start = edge(a0, a1) - m;
      else if (!h[k] && h[prev] && start != null) { list.push(...wrapInterval(start, edge(a0, a1) + m, TAU, true)); start = null; }
    }
    return list;
  };
  const kMid = at(r + KERB_W / 2, true), pIn = at(r + KERB_W + 0.03, false), pMid = at(r + KERB_W + PAVE_W / 2, true);
  T.kerbRuns = subtract([[0, TAU]], union(scan(kMid)));
  T.paveRuns = subtract([[0, TAU]], union(scan((ang) => pIn(ang) || pMid(ang))));
  return T;
}

/** arc length on a prepared way nearest to a point (projection on the frames) */
function sNearest(p, x, z) {
  const F = p.frames;
  if (F.length > SN_LINEAR) return sNearestGrid(F, x, z);
  let best = Infinity, bs = 0;
  for (let i = 0; i < F.length - 1; i++) {
    const a = F[i], b = F[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz;
    const t = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2)) : 0;
    const px = a.x + dx * t, pz = a.z + dz * t;
    const dd = (px - x) ** 2 + (pz - z) ** 2;
    if (dd < best) { best = dd; bs = a.s + (b.s - a.s) * t; }
  }
  return { s: bs, dist: Math.sqrt(best) };
}

// The drape asks sNearest for the height under every vertex of a deck, a ring or a junction it
// lifts, and a long way has thousands of frames: scanning them all was a third of the time a tile
// took to build, and a tile in the city took up to 675 ms, a stutter as it came into view. A way
// with more frames than this has its segments bucketed on a grid; the answer is the same one the
// scan gives (the nearest segment, the first of them on a tie).
const SN_LINEAR = 48, SN_CELL = 24;
const snGrids = new WeakMap(); // frames -> { n, x0, z0, nx, nz, cells }
function snGrid(F) {
  let g = snGrids.get(F);
  if (g && g.n === F.length) return g; // frames are only ever added (a pinch's own frame), never moved
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const f of F) { if (f.x < x0) x0 = f.x; if (f.x > x1) x1 = f.x; if (f.z < z0) z0 = f.z; if (f.z > z1) z1 = f.z; }
  const nx = Math.floor((x1 - x0) / SN_CELL) + 1, nz = Math.floor((z1 - z0) / SN_CELL) + 1;
  const cells = new Map();
  for (let i = 0; i < F.length - 1; i++) {
    const a = F[i], b = F[i + 1];
    const cx0 = Math.floor((Math.min(a.x, b.x) - x0) / SN_CELL), cx1 = Math.floor((Math.max(a.x, b.x) - x0) / SN_CELL);
    const cz0 = Math.floor((Math.min(a.z, b.z) - z0) / SN_CELL), cz1 = Math.floor((Math.max(a.z, b.z) - z0) / SN_CELL);
    for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
      const k = cx * nz + cz;
      let list = cells.get(k);
      if (!list) cells.set(k, (list = []));
      list.push(i);
    }
  }
  g = { n: F.length, x0, z0, nx, nz, cells };
  snGrids.set(F, g);
  return g;
}
function sNearestGrid(F, x, z) {
  const g = snGrid(F);
  // the cell the point is in, held to the grid: everything outside ring r of it is at least r cells off
  const qx = Math.min(g.nx - 1, Math.max(0, Math.floor((x - g.x0) / SN_CELL)));
  const qz = Math.min(g.nz - 1, Math.max(0, Math.floor((z - g.z0) / SN_CELL)));
  let best = Infinity, bi = -1, bs = 0;
  const rMax = Math.max(qx, g.nx - 1 - qx, qz, g.nz - 1 - qz);
  for (let r = 0; r <= rMax; r++) {
    for (let cx = qx - r; cx <= qx + r; cx++) {
      if (cx < 0 || cx >= g.nx) continue;
      const edge = cx === qx - r || cx === qx + r;
      for (let cz = qz - r; cz <= qz + r; cz += edge ? 1 : 2 * r) {
        if (cz >= 0 && cz < g.nz) {
          const list = g.cells.get(cx * g.nz + cz);
          if (list) for (const i of list) {
            const a = F[i], b = F[i + 1];
            const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz;
            const t = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2)) : 0;
            const px = a.x + dx * t, pz = a.z + dz * t;
            const dd = (px - x) ** 2 + (pz - z) ** 2;
            if (dd < best || (dd === best && i < bi)) { best = dd; bi = i; bs = a.s + (b.s - a.s) * t; }
          }
        }
      }
    }
    // a segment in no cell yet looked at lies wholly beyond ring r, at least r cells from the point
    if (bi >= 0 && Math.sqrt(best) < r * SN_CELL) break;
  }
  return { s: bs, dist: Math.sqrt(best) };
}

/** the roundabout arm record for a way meeting a ring at node nid (trim at the ring circle, splitter sizing, lanes) */
function ringArm(view, rb, way, nid) {
  const node = view.nodes.get(nid);
  if (!node) return null;
  const d = descOf(view, way);
  const i = way.nodes.indexOf(nid);
  if (i < 0) return null;
  const dir = i === 0 ? 1 : i === way.nodes.length - 1 ? -1 : 0;
  if (!dir) return null;
  const [ax, az] = wayDirAt(way, i, dir);
  const r = num(rb.r, 15), lanes = Math.max(1, num(rb.lanes, 1));
  // walk the arm's polyline out of the ring: the ribbon starts where the centreline crosses r + 0.3
  const R = r + 0.3;
  let trim = 0, acc = 0;
  const island = Math.max(1.5, Math.min(r - 3, num(rb.island, r - lanes * num(rb.laneW, r < 12 ? LW_RING_SMALL : LW))));
  let buried = Math.hypot(way.pts[i][0] - rb.x, way.pts[i][1] - rb.z) < island - 0.5;
  for (let k = i; k + dir >= 0 && k + dir < way.pts.length; k += dir) {
    const [x0, z0] = way.pts[k], [x1, z1] = way.pts[k + dir];
    const d0 = Math.hypot(x0 - rb.x, z0 - rb.z), d1 = Math.hypot(x1 - rb.x, z1 - rb.z), L = Math.hypot(x1 - x0, z1 - z0);
    if (d0 >= R) { trim = acc; break; }
    if (d1 >= R) { trim = acc + L * ((R - d0) / Math.max(1e-6, d1 - d0)); break; }
    if (acc <= 25 && acc + L > 25) { const u = (25 - acc) / Math.max(1e-6, L); buried = buried || Math.hypot(x0 + (x1 - x0) * u - rb.x, z0 + (z1 - z0) * u - rb.z) < island - 0.5; }
    acc += L;
    trim = acc;
    if (acc > 30 && !buried) break;
  }
  // (25 m at most, the arm running on round the ring's lanes beyond that, except an arm still under the
  // island there: a ring drawn as a circle larger than the real one, Redmoor in Milton Keynes at 101 m
  // round a ring from 65 to 118 m out, has a slip road that meets the real ring wholly inside the drawn
  // island, and its tarmac lay buried a metre under the grass. It is cut out to where it leaves the ring.)
  trim = Math.max(0, buried ? trim : Math.min(25, trim));
  const data = (rb.arms || []).find((a) => a.node === nid) || null;
  // when this arm's own OSM-derived lane count isn't found (a node the roundabout's precomputed
  // arm list doesn't match), fall back to the approach road's own real lane count instead of
  // silently assuming one lane - a genuinely two- or three-lane approach was losing its lane
  // arrows and dividing lines entirely because of this.
  // The arm's entryLanes is the max over every way the bake merged into that arm, so a one-lane
  // side road beside a two-lane slip inherits 2: clamp to what THIS way really has.
  const ownLanes = Math.max(1, d.oneway ? d.lanesF : dir === 1 ? d.lanesB : d.lanesF);
  // ...except on an arm the net marked as flared. A flare IS wider than the road it widens from, so
  // clamping it to the way's own lane count is exactly why one was never drawn on a two-way approach
  // to a two-lane ring. Only arms carrying that mark, which the net gives to substantial roads only,
  // so this does not revive the dividing line on every one-lane street.
  const entryLanes = data?.flare && !d.oneway
    ? Math.max(1, num(data.entryLanes, ownLanes))
    : Math.max(1, Math.min(ownLanes, num(data?.entryLanes, ownLanes)));
  // the flare is painted with exactly as many lanes as the approach road really has. It used to be
  // forced up to the ring's lane count, which put a dividing line and two or three lane arrows on
  // every one-lane street that happened to meet a two-lane roundabout.
  const markLanes = entryLanes;
  const splitter = !d.oneway && (entryLanes >= 2 || r >= 12) && r >= 7;
  const ghost = !d.oneway && !splitter && r >= 7;
  const wMax = splitter ? (r >= 18 ? 1.6 : 1.2) : ghost ? 0.8 : 0;
  const Ls = Math.max(8, Math.min(25, 0.9 * r));
  const sN = prepWay(view, way).nodeS.get(nid) ?? 0;
  const bearing = (Math.atan2(ax, -az) / DEG + 360) % 360; // clockwise from north
  const ringPave = (rb.ringWays || []).some((id) => { const w = view.ways.get(id); return w && descOf(view, w).pave; });
  return { rb, way, d, node, nid, dir, ax, az, bearing, trim, ringPave, entryLanes, markLanes, exitLanes: Math.max(1, num(data?.exitLanes, 1)), splitter, ghost, wMax, Ls, sN, data, lanes, isEntry: !d.oneway || dir === -1, isExit: !d.oneway || dir === 1 };
}

/**
 * Cut lists for a way (arc-length intervals where a feature is NOT drawn): asphalt at junction
 * patches, centre line at minor-arm mouths / crossings / roundabout approaches, edge lines and
 * pavements at bell mouths, kerbs at dropped crossings. Also the hazard anchors (junctions,
 * crossings, bends) that switch the centre line to the warning pattern.
 */
function wayCuts(view, p) {
  if (p.cuts) return p.cuts;
  const { d, nodeS, frames, len } = p;
  const c = { asphalt: [], tarmac: [], centre: [], edge: { 1: [], '-1': [] }, pave: { 1: [], '-1': [] }, kerb: { 1: [], '-1': [] }, dropped: { 1: [], '-1': [] }, yellow: [], hazards: [], lines: [], caps: [], humps: [] };
  const span = (s, dir, t) => (dir > 0 ? [s, s + t] : [s - t, s]);
  for (const [nid, s] of nodeS) {
    if (view.ringNodeRb.has(nid)) {
      const arm = p.ringArms.find((a) => a.nid === nid);
      if (!arm) continue;
      const t = arm.trim;
      c.asphalt.push([s - t, s + t]); c.tarmac.push([s - t, s + t]);
      c.centre.push(span(s, arm.dir, arm.trim + (arm.wMax ? arm.Ls + 1.5 : 1)));
      // A paved ring has its own kerb and pavement arcs: the arm's run up to the ring's outer edge,
      // each where it gets there itself (ringCross). They were all stopped where the centre line
      // gets there, and an arm seldom meets a ring square on: a carriageway of a dual road comes in
      // at 30 degrees or more, so the kerb and the footway on one side of it ran on across the
      // ring's lanes for metres, and on the other stopped short of the ring's kerb.
      const rr = num(arm.rb.r, 15);
      for (const side of [1, -1]) {
        const hwf = (f) => (side > 0 ? f.hwL : f.hwR);
        if (globalThis.__NO_SPLIT_CLIP) { const tp = arm.ringPave ? Math.max(0, t - 0.3) : t + 2; c.pave[side].push(span(s, arm.dir, tp)); c.kerb[side].push(span(s, arm.dir, tp)); c.edge[side].push(span(s, arm.dir, t + 2)); continue; } // (tools: as it was)
        // (out to where the bell mouth on this side leaves the arm's edge, ringFillet)
        const bell = ringFillet(view, p, arm, side).u;
        const tk = ringCross(p, arm, rr, (f) => side * hwf(f)).t + bell;
        const tf = ringCross(p, arm, rr, (f) => side * (hwf(f) + KERB_W)).t + bell;
        // (the kerb to where it reaches the ring's own kerb, which every ring has, paved or not: stopped
        // 2 m past the trim on an unpaved ring it left the near side of the mouth bare for metres; the
        // footway to where its own inner edge gets there, and on from there it is brought in to the
        // ring's kerb, below, where it was cut back to where its outer edge got there: a wedge of
        // bare ground beside the mouth of every arm that comes in at an angle)
        c.kerb[side].push(span(s, arm.dir, tk));
        c.pave[side].push(span(s, arm.dir, tf));
        c.edge[side].push(span(s, arm.dir, Math.max(tk, t) + 2));
      }
      // and nowhere on the tarmac of another arm of the ring, or on the ring itself (ringTarmac).
      // The edge line is cut wherever it lies on that tarmac (asked every quarter metre out from the
      // node to 40 m past the trim). The kerb and the footway are brought in to it instead, as at a
      // split (lmL / lmR, the line the kerb and footway stop at, clipToSplit): the footway of an arm
      // ran on across the mouth of the next arm where two meet the ring close together, and cut away
      // whole where it did, it left a wedge of bare ground between the two arms' kerbs. Where the
      // tarmac reaches the kerb itself, both are cut. A frame goes in where the footway's edge first
      // meets the tarmac, so the footway's edge turns there and not at the frame before.
      {
        const T = ringTarmac(view, arm.rb), own = `${p.way.id}:${nid}`, cx = arm.rb.x, cz = arm.rb.z;
        const tMax = Math.min(arm.dir > 0 ? len - s : s, t + 40), band = KERB_W + PAVE_W;
        const iv = ([t0, t1]) => (arm.dir > 0 ? [s + t0, s + t1] : [s - t1, s - t0]);
        // (the ring: its lanes. The kerb and the footway run on to them, under the ring's own kerb where
        // they cross its band, and that kerb stands over them: brought in to the ring's kerb instead,
        // they left the corner beside a mouth with no bell mouth bare ground)
        const on = (q, R) => (q[0] - cx) ** 2 + (q[1] - cz) ** 2 < R * R || T.covers(q[0], q[1], own, p.way.id);
        for (const side of [1, -1]) {
          const hwf = (f) => (side > 0 ? f.hwL : f.hwR), key = side > 0 ? 'lmL' : 'lmR';
          let run = null;
          for (let tt = 0; tt <= tMax; tt += 0.25) {
            const f = frameAt(frames, s + arm.dir * tt);
            if (on(offsetPt(f, side * (hwf(f) - 0.3)), rr + 0.1)) { if (run) run[1] = tt + 0.2; else run = [Math.max(0, tt - 0.2), tt + 0.2]; }
            else if (run) { c.edge[side].push(iv(run)); run = null; }
          }
          if (run) c.edge[side].push(iv(run));
          /** how far out from the centre line the other tarmac begins across the kerb and footway band, or Infinity */
          const lmAt = (f) => { const hw = hwf(f); for (let e = 0; e <= band + 0.05; e += 0.1) if (on(offsetPt(f, side * (hw + e)), rr + 0.02)) return hw + e; return Infinity; };
          const covered = (tt) => Number.isFinite(lmAt(frameAt(frames, s + arm.dir * tt)));
          // frames where the band first meets the tarmac and where it leaves it
          let was = covered(0);
          for (let tt = 0.25; tt <= tMax; tt += 0.25) {
            const now = covered(tt);
            if (now === was) continue;
            let lo = tt - 0.25, hi = tt;
            for (let k = 0; k < 5; k++) { const m = (lo + hi) / 2; if (covered(m) === now) hi = m; else lo = m; }
            const sb = s + arm.dir * (now ? hi : lo), i = frameIndex(frames, sb);
            if (i + 1 < frames.length && Math.abs(frames[i].s - sb) > 0.05 && Math.abs(frames[i + 1].s - sb) > 0.05) {
              const a = frames[i], b = frames[i + 1], u = (sb - a.s) / (b.s - a.s), L = (p0, p1) => p0 + (p1 - p0) * u;
              frames.splice(i + 1, 0, { ...frameAt(frames, sb), mx: L(a.mx, b.mx), mz: L(a.mz, b.mz), v: -1 });
            }
            was = now;
          }
          const sLo = Math.min(s, s + arm.dir * tMax), sHi = Math.max(s, s + arm.dir * tMax);
          let tight = null, noPave = null;
          for (const f of frames) {
            if (f.s < sLo - 0.01 || f.s > sHi + 0.01) continue;
            const lm = lmAt(f);
            if (!Number.isFinite(lm)) { if (tight) { c.kerb[side].push(tight); c.pave[side].push(tight); tight = null; } if (noPave) { c.pave[side].push(noPave); noPave = null; } continue; }
            f[key] = Math.min(f[key] ?? Infinity, lm);
            const hw = hwf(f);
            if (lm <= hw + 0.02) { if (tight) tight[1] = f.s; else tight = [f.s, f.s]; } else if (tight) { tight[1] = f.s; c.kerb[side].push(tight); c.pave[side].push(tight); tight = null; }
            if (lm <= hw + KERB_W + 0.02) { if (noPave) noPave[1] = f.s; else noPave = [f.s, f.s]; } else if (noPave) { noPave[1] = f.s; c.pave[side].push(noPave); noPave = null; }
          }
          if (tight) { c.kerb[side].push(tight); c.pave[side].push(tight); }
          if (noPave) c.pave[side].push(noPave);
        }
      }
      c.yellow.push(span(s, arm.dir, FLARE_LEN));
      c.hazards.push({ s, reach: hazardReach(d.limit) });
      continue;
    }
    const info = nodeInfo(view, nid);
    if (info.kind === 'end' || info.kind === 'via') {
      if (info.node.mini && info.arms.length >= 3) { /* a real 3+-arm mini on a via node: treated below */ }
      else continue;
    }
    for (const a of info.arms) {
      if (a.way !== p.way) continue;
      if (info.kind === 'junction' || info.kind === 'step') {
        c.asphalt.push(span(s, a.dir, a.trim));
        // (the tarmac itself runs a hand's breadth on under the patch where the two are one surface:
        // its end is square to the road as it runs there, the patch's edge is where a straight arm's
        // corners would be, and a road that bends at the node left a sliver of ground between them.
        // Not at a junction on a raised road: the patch and the arm are each lifted their own way
        // there, and one laid over the other shows as a step.)
        c.tarmac.push(span(s, a.dir, a.cap || info.raised ? a.trim : Math.max(0, a.trim - 0.25)));
        for (const side of [1, -1]) {
          if (a.paveCut[side] > 0) { c.pave[side].push(span(s, a.dir, a.paveCut[side])); c.kerb[side].push(span(s, a.dir, a.paveCut[side])); }
          if (a.edgeCut[side] > 0) c.edge[side].push(span(s, a.dir, a.edgeCut[side]));
        }
        c.yellow.push(span(s, a.dir, info.R + 2));
      }
      if (info.kind === 'junction' && !info.node.mini) {
        if (a.minor && a.lineDist) {
          c.centre.push(span(s, a.dir, a.lineDist + 0.3));
          c.lines.push({ s, dir: a.dir, dist: a.lineDist, stop: info.stop || info.signals, info, arm: a });
        } else if (info.signals && a.lineDist) {
          c.centre.push(span(s, a.dir, a.lineDist + 0.3));
          c.lines.push({ s, dir: a.dir, dist: a.lineDist, stop: true, info, arm: a });
        } else if (!a.minor && info.minors.length) c.hazards.push({ s, reach: hazardReach(d.limit) });
        if (info.gore && info.gore.mainWay === p.way) {
          const g = info.gore;
          c.edge[1].push(g.kindG === 'merge' ? [s - GORE_LEN - 5, s + 5] : [s - 5, s + GORE_LEN + 5]);
        }
      }
    }
    if (info.node.mini) {
      const Rm = Math.max(...info.arms.map((a) => a.hw)) + 2.0;
      c.centre.push([s - Rm - 1, s + Rm + 1]);
      c.yellow.push([s - Rm - 4, s + Rm + 4]);
      c.hazards.push({ s, reach: hazardReach(d.limit) });
    }
  }
  // speed humps on this way: a raised band of darker tarmac with a white chevron either side, the
  // way British humps are marked. Drawn here so the terrain drape carries them over the hills.
  for (const cm of view.calming) {
    if (cm.way !== p.way.id) continue;
    const s = num(cm.s, null) != null ? num(cm.s, 0) : sNearest(p, cm.x, cm.z).s;
    if (s < 1 || s > p.way.len - 1) continue;
    cm.__s = s;
    c.humps.push({ s, kind: cm.kind });
    c.hazards.push({ s, reach: hazardReach(d.limit) });
  }
  // crossings on this way
  for (const cr of view.crossings) {
    if (cr.way !== p.way.id) continue;
    const s = num(cr.s, null) != null && Math.abs(num(cr.s, 0) - sNearest(p, cr.x, cr.z).s) < 3 ? cr.s : sNearest(p, cr.x, cr.z).s;
    const t = cr.type || 'uncontrolled';
    cr.__s = s;
    if (t === 'zebra' || t === 'pelican' || t === 'puffin' || t === 'toucan' || t === 'signals') {
      const reach = 3.0 + 16 + 0.8;
      c.centre.push([s - reach, s + reach]);
      c.yellow.push([s - reach, s + reach]);
      c.hazards.push({ s, reach: hazardReach(d.limit) });
      // zig-zags stand in for the edge lines (the two were painted through each other, 10 cm apart)
      for (const side of [1, -1]) c.edge[side].push([s - reach, s + reach]);
    }
    if (t !== 'unmarked' && t !== 'island') for (const side of [1, -1]) { c.kerb[side].push([s - 1.8, s + 1.8]); c.dropped[side].push([s - 1.8, s + 1.8]); }
  }
  // signal stop lines mapped on the approach (OSM puts the node on the line)
  for (const sg of view.signals) {
    if (!sg.ways || !sg.ways.includes(p.way.id)) continue;
    if (nodeS.has(sg.node) && nodeInfo(view, sg.node).kind === 'junction') continue;
    const s = sNearest(p, sg.x, sg.z).s;
    // (not on a piece of an arm cut away inside its roundabout: the line stood alone under the island at Redmoor)
    if (p.ringArms.some((a) => a.trim > 0.5 && (s - a.sN) * a.dir > 0.5 && (s - a.sN) * a.dir < a.trim - 0.5)) continue;
    let bestJ = null, bestD = 75;
    for (const [nid, sj] of nodeS) {
      const info = nodeInfo(view, nid);
      if ((info.kind === 'junction' || info.ring) && Math.abs(sj - s) < bestD) { bestD = Math.abs(sj - s); bestJ = sj; }
    }
    const dir = bestJ == null ? 0 : Math.sign(bestJ - s) || 1;   // approach direction of travel
    c.lines.push({ s, dir: -dir, dist: 0, stop: true, signalVia: true, approach: dir });
    c.centre.push(dir ? [Math.min(s, bestJ) - 0.5, Math.max(s, bestJ) + 0.5] : [s - 1, s + 1]);
    c.hazards.push({ s, reach: hazardReach(d.limit) });
  }
  // bends: warning line where the radius is tight for the limit (TSM5 visibility rule, simplified)
  const limitR = d.limit <= 30 ? 60 : d.limit <= 40 ? 90 : d.limit <= 50 ? 130 : 180;
  for (let i = 1; i < frames.length - 1; i++) {
    const a = frames[i - 1], b = frames[i], q = frames[i + 1];
    const ang = Math.acos(Math.max(-1, Math.min(1, (b.x - a.x) * (q.x - b.x) + (b.z - a.z) * (q.z - b.z)) / (Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(q.x - b.x, q.z - b.z) || 1)));
    const r = ang > 1e-4 ? Math.hypot(q.x - a.x, q.z - a.z) / 2 / Math.sin(ang / 2) : Infinity;
    if (r < limitR) c.hazards.push({ s: b.s, reach: 40 });
  }
  // town centre: double yellows (both kerbs) on paved roads near a town's place point
  if (d.pave && d.rank >= 3 && !d.rb && !d.oneway && view.places.length) {
    const towns = view.places.filter((pl) => num(pl.r, 0) >= 900);
    let run = null;
    for (const f of frames) {
      const near = towns.some((pl) => (f.x - pl.x) ** 2 + (f.z - pl.z) ** 2 < TOWN_CENTRE_R * TOWN_CENTRE_R);
      if (near && !run) run = [f.s, f.s];
      if (near && run) run[1] = f.s;
      if (!near && run) { c.yellowRuns = c.yellowRuns || []; c.yellowRuns.push(run); run = null; }
    }
    if (run) { c.yellowRuns = c.yellowRuns || []; c.yellowRuns.push(run); }
  }
  // the nose of a split (prepWay step 7): no kerb or footway where the carriageway is brought in to
  // the line between the two, since the other carriageway is what is there; and no lane line, since
  // it is not yet as wide as its lanes
  c.pinch = union([...p.narrow, ...(p.mask ? p.mask.lane : [])]);
  for (const side of [1, -1]) { c.pave[side].push(...p.pinch[side]); c.kerb[side].push(...p.pinch[side]); c.edge[side].push(...p.pinch[side]); }
  // ...and nothing of this road on another's carriageway (prepWay step 8)
  if (p.mask) {
    for (const side of [1, -1]) { c.pave[side].push(...p.mask.pave[side]); c.kerb[side].push(...p.mask.kerb[side]); c.edge[side].push(...p.mask.edge[side]); }
    c.centre.push(...p.mask.lane);
  }
  for (const k of ['asphalt', 'tarmac', 'centre', 'yellow']) c[k] = union(c[k]);
  for (const side of [1, -1]) for (const k of ['edge', 'pave', 'kerb']) c[k][side] = union(c[k][side]);
  void len;
  p.cuts = c;
  return c;
}

// ---------- materials ----------

/**
 * The shared materials a Kent road tile is drawn with. `pbr` is assets.js's pbr(); `decal(id, opts)`
 * should return a material from src/signs.js's markingTexture (see decalQuad); `planting(spots)`
 * may return an Object3D of shrubs for big roundabout islands (assets.js instanced()).
 */
/**
 * Which surface a road is made of. OSM's `surface` tag wins where it exists; otherwise the class
 * decides, because in Britain you can tell a motorway from a country lane by the tarmac alone.
 * Everything used to come out as one grey asphalt, so every road looked like every other road.
 */
function roadSurface(way, cls, limit, pave) {
  const s = (way.surface || '').toLowerCase();
  if (s === 'sett' || s === 'cobblestone' || s === 'paving_stones') return 'settsTop';
  if (s === 'gravel' || s === 'fine_gravel' || s === 'compacted' || s === 'unpaved' || s === 'dirt' || s === 'ground') return 'gravelTop';
  if (s === 'concrete' || s === 'concrete:plates') return 'concreteTop';
  if (cls === 'service') return 'asphaltDark';                 // closes, yards, car park aisles
  if (cls === 'motorway' || cls === 'trunk' || cls === 'motorway_link' || cls === 'trunk_link') return 'trunkTop';
  if (!pave && limit >= 50) return 'laneTop';                  // unlit road out of town: a country lane
  if (cls === 'residential' || cls === 'living_street') return 'streetTop'; // a side street: older tarmac
  return 'asphalt';                                            // the through roads: clean
}

export function makeRoadMaterials({ pbr, decal = null, planting = null } = {}) {
  // Every surface gets a slow world-space variation on top of its tiles: a road is not one tone
  // for a mile, it is patched, damp in the shade, worn pale where the wheels run; and the tile's
  // repeat, obvious down a long straight, stops being findable.
  const tex = (name, color, extra = {}) => {
    // (not quite matt: under the low sun a road has a faint sheen, and at roughness 1 the whole
    // carriageway went to one flat black with the sun behind the car)
    const m = pbr(name, { repeat: [1, 1], color, roughness: 0.93, ...extra });
    for (const k of ['map', 'normalMap', 'aoMap', 'roughnessMap', 'metalnessMap']) if (m[k]) m[k].repeat.set(1 / 4, 1 / 4);
    return macroVary(m, { scale: 17, amount: 0.09, warm: 0.02 });
  };
  const flat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, ...extra });
  const asphalt = tex('clean_asphalt', 0x8c8c8c);
  const asphaltDark = tex('clean_asphalt', 0x6f6e6c);
  return {
    asphalt, asphaltDark,
    // A road's surface says what kind of road it is before you read a single sign. Everything used
    // to be this one grey asphalt, so a country lane, a high street and a motorway looked identical.
    // The spread is deliberately wide: a 10% tint reads as "the same road in different light", and
    // the whole point is that you can tell them apart at a glance.
    trunkTop: tex('clean_asphalt', 0xb5b7b8),      // motorway and trunk: pale, newly surfaced
    // The patched set carries metre-wide tar-filled cracks at this UV scale. On a country lane that
    // is the character; on a street in town it just read as filth, so side streets take the clean
    // set a few shades down. The tiers still differ by tone, which is what tells them apart.
    streetTop: tex('clean_asphalt', 0x82807a),     // side streets and closes: older, greyer tarmac
    laneTop: tex('asphalt_02', 0x6b6760),          // country lane: the worn, patched set
    settsTop: tex('rectangular_paving', 0x8d8075), // setts and cobbles
    gravelTop: tex('concrete_floor_02', 0x9e927d, { roughness: 0.96 }), // gravel and unsurfaced tracks: mineral grain, not grass
    concreteTop: tex('concrete_floor_02', 0xc4c2bc), // concrete carriageway and speed humps: real pale slabs
    // a UK footway is grey tarmac or grey slabs, kept slightly darker than the pale granite kerb so kerbs read crisply
    paving: tex('clean_asphalt', 0x9a968e),
    // a street dressed as a high street gets block paving footways, not grey tarmac
    pavingBlock: tex('rectangular_paving', 0xc9bea9),
    grass: tex('leafy_grass', 0x769856),
    white: flat(0xdcdcd6, { roughness: 0.82 }), // calm off-white thermoplastic so markings don't bloom like neon
    yellow: flat(0xdcb432, { roughness: 0.8 }),
    kerb: tex('concrete_floor_02', 0xe4e0d8, { roughness: 0.78 }), // bright pale UK granite/precast kerbstone
    barrier: new THREE.MeshStandardMaterial({ color: 0x8c9196, metalness: 0.25, roughness: 0.6 }), // dull galvanised, not glaring chrome-white
    concrete: tex('concrete_floor_02', 0xb6b2aa, { roughness: 0.88 }),
    decal, planting,
  };
}

/** Plain-colour stand-ins so tiles build under node or before the PBR sets load. */
export function flatRoadMaterials() {
  const m = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, ...extra });
  return { asphalt: m(0x555555), asphaltDark: m(0x444444),
    trunkTop: m(0x767778), streetTop: m(0x55544f), laneTop: m(0x474338), settsTop: m(0x5e564d), gravelTop: m(0x79705c), concreteTop: m(0x8a8882),
    paving: m(0x9e9a92), pavingBlock: m(0xb9ab98), grass: m(0x6f9a52), white: m(0xf2f2ee), yellow: m(0xe8c23a), kerb: m(0xe2ded6), barrier: m(0xc4c8cc), concrete: m(0xb9b5ad), decal: null, planting: null };
}

/**
 * The diagonals of a painted median (1040), between a dual carriageway's offside edge line and the
 * opposing carriageway's: 150 mm strokes at 45 degrees, 3 m apart. They are anchored to the way's
 * own start, so every tile the way crosses picks the same strokes and none is drawn twice.
 * `median` is the gap sampled along the way by the net; a sample of 0 means no partner there.
 */
function medianHatch(W, frames, median, runs, wr, keepS) {
  const SPACING = 3, STROKE = 0.15;
  const widthAt = (s) => {
    const ss = median.s, hi = ss.length - 1;
    let i = 0;
    while (i < hi && ss[i + 1] < s) i++;
    const j = Math.min(hi, i + 1), span = ss[j] - ss[i];
    const wa = median.w[i], wb = median.w[j];
    if (!(wa > 0) || !(wb > 0)) return 0; // don't hatch across the end of the median
    return wa + (wb - wa) * (span > 1e-6 ? Math.min(1, Math.max(0, (s - ss[i]) / span)) : 0);
  };
  // the edge lines sit inset inside each ribbon, so a stroke has to reach past our own edge to them
  const nearOff = (f) => -(f.hwR - 0.225 - wr / 2);
  for (const [a, c] of runs) {
    for (let s = Math.ceil(a / SPACING) * SPACING; s < c; s += SPACING) {
      const mw = widthAt(s);
      if (mw <= 0 || !keepS(s)) continue;
      const reach = mw + 0.45 + wr, s1 = s + reach; // 45 degrees: as far along as it is across
      if (s1 > c) continue;
      const f0 = frameAt(frames, s), f1 = frameAt(frames, s1);
      strokeSeg(W, offsetPt(f0, nearOff(f0)), offsetPt(f1, nearOff(f1) - reach), STROKE, Y_MARK);
    }
  }
}

// ---------- the tile builder ----------

/**
 * Build the road geometry of one tile.
 * tile: { tx, tz } (bounds are derived). Returns { group, colliders, roads, stats, dispose() }:
 * colliders = [{ cx, cz, w, d, yaw, carOnly }] for Colliders.obb; roads = minimap polylines
 * [{ points: Vector3[], width, closed }] clipped to the tile; stats = { tris, byMat, ms }.
 */
export function buildRoadTile(net, tile, { lod = 'near', mats, materials, groundY = null } = {}) {
  const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
  mats = mats || materials || flatRoadMaterials();
  const view = netView(net);
  const b = tileBounds(tile.tx, tile.tz);
  const near = lod === 'near';
  const cell = view.index.get(tileKey(b.tx, b.tz)) || { ways: new Set(), nodes: new Set(), rbs: new Set(), minis: [], crossings: [], signals: [] };
  const X0 = b.x0 - OVERLAP, X1 = b.x1 + OVERLAP, Z0 = b.z0 - OVERLAP, Z1 = b.z1 + OVERLAP;
  const inBox = (x, z) => x >= X0 && x <= X1 && z >= Z0 && z <= Z1;
  const inTile = (x, z) => x >= b.x0 && x < b.x1 && z >= b.z0 && z < b.z1;
  const uvWorld = (p) => p; // world xz: the PBR maps repeat 1/4 per metre

  const B = {};
  const batch = (k) => B[k] || (B[k] = new GeoBatch());
  const decals = new Map(); // material -> GeoBatch
  const colliders = [];
  const roads = [];
  const extraObjects = [];
  const miniDomes = [];

  const obb = (cx, cz, w, d, yaw, carOnly = true, src = null, minY = -Infinity, maxY = Infinity) => colliders.push({ cx, cz, w, d, yaw, carOnly, src, minY, maxY });
  /** colliders along a polyline of [x, z] points, chunked so each box stays short; src = ids of the ways it belongs to */
  const obbAlong = (pts, w, carOnly = true, src = null, chunk = 12, yRange = null) => {
    let i = 0;
    while (i < pts.length - 1) {
      let j = i, L = 0;
      while (j < pts.length - 1 && L < chunk) { L += Math.hypot(pts[j + 1][0] - pts[j][0], pts[j + 1][1] - pts[j][1]); j++; }
      const a = pts[i], c = pts[j];
      const dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz);
      if (len > 0.5) {
        const mx = (a[0] + c[0]) / 2, mz = (a[1] + c[1]) / 2;
        const [y0, y1] = yRange ? yRange(mx, mz) : [-Infinity, Infinity];
        obb(mx, mz, w, len, Math.atan2(dx, dz), carOnly, src, y0, y1);
      }
      i = j;
    }
  };
  /** kerb profile over exact runs at lateral offset e on side `side` (+1 left): vertical road face, pale stone top, and sealed back lip */
  const kerbRuns = (frames, e, side, runs, kw = null) => {
    const K = batch('kerb');
    const o0 = (f) => (typeof e === 'function' ? e(f) : e) * side, o1 = (f) => ((typeof e === 'function' ? e(f) : e) + (kw ? kw(f) : KERB_W)) * side;
    ribbonRuns(K, frames, side > 0 ? o1 : o0, side > 0 ? o0 : o1, KERB_H, runs, null, inBox);
    for (const [a, b] of runs) {
      const S = samplesBetween(frames, a, b);
      for (let i = 0; i < S.length - 1; i++) {
        if (!inBox(S[i].x, S[i].z) && !inBox(S[i + 1].x, S[i + 1].z)) continue;
        K.wall([offsetPt(S[i], o0(S[i])), offsetPt(S[i + 1], o0(S[i + 1]))], Y_ROAD, KERB_H, -side);
        if (KERB_H > Y_PAVE) K.wall([offsetPt(S[i], o1(S[i])), offsetPt(S[i + 1], o1(S[i + 1]))], Y_PAVE, KERB_H, side);
      }
    }
  };
  const runsFor = (p, cuts) => subtract([[0, p.len]], cuts);
  const inBoxS = (frames) => (s) => { const f = frameAt(frames, s); return inBox(f.x, f.z); };

  /** a decal quad (arrow, word) at a point with a forward direction; falls back to white geometry */
  const decalQuad = (id, opts, x, z, fx, fz, defaultW, defaultH, fallback = null, maxW = Infinity) => {
    const mat = mats.decal ? safeDecal(mats.decal, id, opts) : null;
    if (!mat) { if (fallback) fallback(); return; }
    const ud = (mat.map && mat.map.userData) || mat.userData || {};
    const w = Math.min(maxW, ud.wMm ? ud.wMm / 1000 : ud.wM || defaultW), h = ud.hMm ? ud.hMm / 1000 : ud.hM || defaultH;
    const box = ud.box || { u0: 0, v0: 0, u1: 1, v1: 1 };
    let D = decals.get(mat);
    if (!D) decals.set(mat, (D = new GeoBatch()));
    const rx = -fz, rz = fx;
    const P = (u, v) => [x + rx * u * w + fx * v * h, z + rz * u * w + fz * v * h];
    const uv = (u, v) => [box.u0 + (box.u1 - box.u0) * (u + 0.5), box.v0 + (box.v1 - box.v0) * (v + 0.5)];
    const p00 = P(-0.5, -0.5), p10 = P(0.5, -0.5), p11 = P(0.5, 0.5), p01 = P(-0.5, 0.5);
    const i0 = D.vert(p00[0], Y_DECAL, p00[1], 0, 1, 0, ...uv(-0.5, -0.5)), i1 = D.vert(p10[0], Y_DECAL, p10[1], 0, 1, 0, ...uv(0.5, -0.5));
    const i2 = D.vert(p11[0], Y_DECAL, p11[1], 0, 1, 0, ...uv(0.5, 0.5)), i3 = D.vert(p01[0], Y_DECAL, p01[1], 0, 1, 0, ...uv(-0.5, 0.5));
    // winding: (p00, p10, p11) faces up when the cross product's y is positive
    const cy = (p10[1] - p00[1]) * (p11[0] - p00[0]) - (p10[0] - p00[0]) * (p11[1] - p00[1]);
    if (cy > 0) D.idx.push(i0, i1, i2, i0, i2, i3); else D.idx.push(i0, i2, i1, i0, i3, i2);
  };
  const laneArrow = (kind, limit, x, z, fx, fz) => {
    const len = arrowLength(limit);
    decalQuad('lane_arrow_1038', { kind, arrow: kind, length: len * 1000 }, x, z, fx, fz, kind === 'ahead' ? 0.6 : 1.3, len,
      () => placePolygon(batch('white'), arrowPolygon(kind, len), x - fx * len / 2, z - fz * len / 2, fx, fz, Y_MARK));
  };
  // (maxW: the room there is for it. A word is 0.55 m a letter, and a destination in a lane has the
  // lane's width less a margin and no more: THE LINKS and FAVERSHAM, five metres each in lanes 3.65 m
  // wide, were painted through each other on the way in to Eddington. A long name is set narrower,
  // as it is on the road.)
  const wordDecal = (id, text, limit, x, z, fx, fz, maxW = Infinity) => {
    const h = wordHeight(limit);
    decalQuad(id, { text, lines: [text], height: h * 1000 }, x, z, fx, fz, Math.max(1.2, 0.55 * text.length), h, null, Math.max(1, maxW));
  };

  // ---- flyovers: who drew which vertices ----
  // Every batch is a flat list of vertices in the order they were pushed, so a marker at the head
  // of each way's (or junction's) drawing says which way owns the vertices from here to the next
  // marker. Once the tile is drawn, each owner's vertices are lifted by its deck height - a bridge
  // way to its deck, an approach road up its ramp, the road beneath not at all. Done by ownership
  // rather than by position because at the crossing itself both carriageways contain the point.
  const marks = [];
  const snapshot = () => { const m = new Map(); for (const gb of Object.values(B)) m.set(gb, gb.n); for (const gb of decals.values()) m.set(gb, gb.n); return m; };
  const snapIdx = () => { const m = new Map(); for (const gb of Object.values(B)) m.set(gb, gb.idx.length); return m; };
  const mark = (owner) => marks.push({ owner, at: snapshot(), ix: snapIdx(), ex: extraObjects.length });

  // ---- ways: ribbons, lines, pavements, kerbs ----
  const wayPreps = [];
  for (const way of cell.ways) {
    if (!way.pts || way.pts.length < 2) continue;
    const p = prepWay(view, way);
    mark({ p });
    const { d, frames } = p;
    if (d.rb || way.synthetic && d.rb) continue; // the circulatory carriageway comes from the roundabout record
    wayPreps.push(p);
    const cuts = wayCuts(view, p);
    const A = batch(d.mat);
    ribbonRuns(A, frames, (f) => f.hwL, (f) => -f.hwR, Y_ROAD, runsFor(p, cuts.tarmac), uvWorld, inBox);
    // minimap polyline (tile only, every ~8 m), carried one frame past each tile edge so the
    // neighbouring tile's run overlaps this one. Flushing at the edge emitted no point there, and
    // the samples are 8 m apart, so a road crossing a seam was left short on both sides and a run of
    // one point was dropped outright. A tile is 500 m and the minimap shows about 400, so most views
    // hold a seam. Measured either side of x = -500 beside Guildford's Woking Road roundabout: not
    // one of the 24 polyline ends at that seam reached the next tile (median 14.0 m away, worst
    // 32.2 m), and the roads there looked like they did not join up. With the carry, 19 of 28 meet
    // within 0.5 m, median 0.02 m; the rest are real road ends that happen to sit near the seam.
    // Frames are at most 6 m apart, so the overlap this adds is small.
    let run = [], last = -99;
    const flush = () => { if (run.length > 1) roads.push({ points: run, width: d.width, cls: way.cls, closed: false }); run = []; }; // (cls: the minimap draws main roads above side streets)
    const pt = (f) => new THREE.Vector3(f.x, 0, f.z);
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      if (!inTile(f.x, f.z)) { if (run.length) { run.push(pt(f)); flush(); } continue; }
      const prev = i > 0 ? frames[i - 1] : null;
      if (!run.length && prev && !inTile(prev.x, prev.z)) { run.push(pt(prev)); last = prev.s; }
      if (f.s - last >= 8 || i === frames.length - 1) { run.push(pt(f)); last = f.s; }
    }
    flush();
    if (!near) continue;

    const W = batch('white');
    const keepS = inBoxS(frames);
    const hazardIntervals = union(cuts.hazards.map((h) => [h.s - h.reach, h.s + h.reach]));
    // ---- speed humps: a raised band of darker tarmac, chevroned white at each edge ----
    // The band is laid 7 cm proud of the carriageway. Because the whole tile is draped onto the
    // terrain afterwards, that 7 cm rides the hills with everything else.
    for (const h of cuts.humps) {
      if (!keepS(h.s)) continue;
      const halfLen = h.kind === 'table' ? 3.2 : 1.6;    // a table is a long flat-topped one
      const top = h.kind === 'cushion' ? 0.06 : 0.07;
      const hw = h.kind === 'cushion' ? Math.min(d.hw, 0.9) : d.hw;  // cushions leave a gap each side
      ribbonRuns(batch('concreteTop'), frames, -hw, hw, Y_ROAD + top, [[h.s - halfLen, h.s + halfLen]]);
      // authentic UK triangular shark-tooth chevrons pointing into the hump on both ramps
      const nTri = Math.max(2, Math.round((hw * 2) / 0.9));
      const slot = (hw * 2 - 0.3) / nTri;
      for (const e of [-1, 1]) {
        const fEdge = frameAt(frames, h.s + e * halfLen * 0.84);
        const fTip = frameAt(frames, h.s + e * halfLen * 0.32);
        for (let k = 0; k < nTri; k++) {
          const c0 = -hw + 0.15 + (k + 0.5) * slot;
          const bL = offsetPt(fEdge, c0 - slot * 0.28);
          const bR = offsetPt(fEdge, c0 + slot * 0.28);
          const tip = offsetPt(fTip, c0);
          W.tri(bL, bR, tip, Y_ROAD + top + 0.005);
        }
      }
    }
    // centre line: hazard pattern near junctions / crossings / bends, else the normal broken line
    const phaseAnchor = -(p.phaseOffset || 0);
    if (d.centreLine && !d.rb) {
      const wide = d.width >= 10 || d.lanesF + d.lanesB >= 3;
      const runs = subtract([[0, p.len]], cuts.centre);
      for (const [a, c] of runs) {
        const haz = hazardIntervals.map((h) => [Math.max(a, h[0]), Math.min(c, h[1])]).filter((h) => h[1] > h[0]);
        const normal = subtract([[a, c]], haz);
        for (const [h0, h1] of haz) {
          const anchor = cuts.hazards.reduce((best, h) => (Math.abs(h.s - (h0 + h1) / 2) < Math.abs(best - (h0 + h1) / 2) ? h.s : best), h0);
          dashesAlong(W, frames, h0, h1, hazardPattern(d.limit, wide), d.centreOff, anchor <= h1 && anchor >= h0 ? anchor : phaseAnchor, Y_MARK, keepS);
        }
        for (const [n0, n1] of normal) dashesAlong(W, frames, n0, n1, centrePattern(d.limit, wide), d.centreOff, phaseAnchor, Y_MARK, keepS);
      }
      // extra forward lanes on a two-way road (2+1): lane lines on the forward side
      for (let k = 1; k < d.lanesF; k++) {
        const o = d.hw - (d.fwdW * k) / d.lanesF;
        for (const [a, c] of subtract([[0, p.len]], cuts.centre)) dashesAlong(W, frames, a, c, lanePattern(d.limit), o, phaseAnchor, Y_MARK, keepS);
      }
    }
    // one-way carriageways: lane lines between lanes, edge lines on duals / slips
    if (d.oneway && !d.rb) {
      const laneW = d.width / d.lanesF;
      for (let k = 1; k < d.lanesF; k++) {
        const o = d.hw - laneW * k;
        for (const [a, c] of subtract([[0, p.len]], union([...cuts.asphalt, ...cuts.pinch]))) dashesAlong(W, frames, a, c, lanePattern(d.limit), o, phaseAnchor, Y_MARK, keepS);
      }
      // the nose of a split with no edge lines of its own: a warning line down the line between the
      // two carriageways, from the road's centre line to the island (one of the two draws it)
      if (p.pinchLead && !(d.dual || d.link || d.limit >= 50)) {
        const sd = p.pinchLead;
        for (const [a, c] of subtract(p.pinch[sd], cuts.asphalt)) dashesAlong(W, frames, a, c, hazardPattern(d.limit), (f) => sd * ((sd > 0 ? f.hwL : f.hwR) - 0.03), a, Y_MARK, keepS);
      }
      if (d.dual || d.link || d.limit >= 50) {
        const wl = edgeWidth(d.limit, true, true), wr = edgeWidth(d.limit, true, false);
        const edgeRuns = subtract([[0, p.len]], union([...cuts.asphalt, ...cuts.edge[-1]]));
        for (const [a, c] of subtract([[0, p.len]], union([...cuts.asphalt, ...cuts.edge[1]]))) stripAlong(W, frames, a, c, (f) => f.hwL - 0.225 - wl / 2, wl, Y_MARK, null, inBox);
        for (const [a, c] of edgeRuns) stripAlong(W, frames, a, c, (f) => -(f.hwR - 0.225 - wr / 2), wr, Y_MARK, null, inBox);
        // painted median (1040): 45 degree diagonals filling the strip between this way's offside
        // edge line and the opposing carriageway's (only on unpaved medians; paved dual roads
        // already draw kerbed footways down the central island).
        if (way.median && !d.pave) medianHatch(W, frames, way.median, edgeRuns, wr, keepS);
      }
    }
    // rural single carriageway: edge lines
    if (d.edgeLines) {
      const we = edgeWidth(d.limit, false);
      for (const side of [1, -1]) {
        const cutsS = union([...cuts.asphalt, ...cuts.edge[side]]);
        for (const [a, c] of subtract([[0, p.len]], cutsS)) stripAlong(W, frames, a, c, (f) => side * ((side > 0 ? f.hwL : f.hwR) - 0.225 - we / 2), we, Y_MARK, null, inBox);
      }
    }
    // unpaved rural / dual road edge skirt: closes the 14 cm drop from tarmac (+0.02) to terrain (-0.12)
    if (!d.pave && !d.rb && !d.bridge && !d.tunnel) {
      const tarmacRuns = runsFor(p, cuts.tarmac);
      for (const side of [1, -1]) {
        const hw = (f) => (side > 0 ? f.hwL : f.hwR);
        for (const [a, c] of tarmacRuns) {
          const S = samplesBetween(frames, a, c);
          for (let i = 0; i < S.length - 1; i++) {
            if (!inBox(S[i].x, S[i].z) && !inBox(S[i + 1].x, S[i + 1].z)) continue;
            A.wall([offsetPt(S[i], side * hw(S[i])), offsetPt(S[i + 1], side * hw(S[i + 1]))], -0.13, Y_ROAD, side);
          }
        }
      }
    }
    // pavements + kerbs
    if (d.pave && !d.rb) {
      const P = batch(way.dress === 'high-street' ? 'pavingBlock' : 'paving'); // side streets keep tarmac footways
      for (const side of [1, -1]) {
        const hw = (f) => (side > 0 ? f.hwL : f.hwR);
        const paveRuns = runsFor(p, cuts.pave[side]);
        // (lm: the line between this carriageway and the one it has just parted from, where there is one.
        // The kerb and the footway stop at it, so the island comes to a paved point between two kerbs.)
        const lm = (f) => (side > 0 ? f.lmL : f.lmR) ?? 1e6, kw = (f) => Math.max(0, Math.min(KERB_W, lm(f) - hw(f)));
        const o0 = (f) => side * (hw(f) + kw(f)), o1 = (f) => side * Math.max(hw(f) + kw(f), Math.min(hw(f) + KERB_W + PAVE_W, lm(f)));
        ribbonRuns(P, frames, side > 0 ? o1 : o0, side > 0 ? o0 : o1, Y_PAVE, paveRuns, uvWorld, inBox);
        for (const [a, c] of paveRuns) {
          const S = samplesBetween(frames, a, c);
          for (let i = 0; i < S.length - 1; i++) {
            if (!inBox(S[i].x, S[i].z) && !inBox(S[i + 1].x, S[i + 1].z)) continue;
            P.wall([offsetPt(S[i], o1(S[i])), offsetPt(S[i + 1], o1(S[i + 1]))], 0, Y_PAVE, side);
          }
        }
        kerbRuns(frames, hw, side, runsFor(p, cuts.kerb[side]), kw);
        // a dropped kerb at a crossing is a kerb laid flush, not no kerb: with none, the strip it
        // stood on was bare ground, a line of grass between the road and the footway at every crossing
        const flush = subtract(union(cuts.dropped[side]), cuts.pave[side]).map(([a, c]) => [Math.max(0, a), Math.min(p.len, c)]).filter(([a, c]) => c - a > 0.05);
        const e0 = (f) => side * hw(f), e1 = (f) => side * (hw(f) + kw(f));
        ribbonRuns(batch('kerb'), frames, side > 0 ? e1 : e0, side > 0 ? e0 : e1, Y_ROAD + 0.015, flush, null, inBox);
      }
    }
    // double yellows at both kerbs through the town centre, with UK 1018.1 transverse terminal T-bars
    if (cuts.yellowRuns) {
      const Yb = batch('yellow');
      const yw = PATTERNS.double_yellow_1018_1.w, gap = PATTERNS.double_yellow_1018_1.between;
      const barSpan = yw * 2 + gap;
      for (const [a, c] of subtract(cuts.yellowRuns, cuts.yellow)) {
        if (c - a < 0.6) continue;
        for (const side of [1, -1]) {
          for (const k of [0, 1]) {
            stripAlong(Yb, frames, a, c, (f) => side * ((side > 0 ? f.hwL : f.hwR) - 0.25 - yw / 2 - k * (yw + gap)), yw, Y_MARK, null, inBox);
          }
          // transverse end T-bars closing both ends of the double-yellow run
          for (const sEnd of [a, c]) {
            if (!keepS(sEnd)) continue;
            const f = frameAt(frames, sEnd);
            const outer = side * ((side > 0 ? f.hwL : f.hwR) - 0.25);
            const inner = side * ((side > 0 ? f.hwL : f.hwR) - 0.25 - barSpan);
            transverse(Yb, frames, sEnd, Math.min(outer, inner), Math.max(outer, inner), yw, Y_MARK);
          }
        }
      }
    }
    // bridges: parapets; tunnels: full-height side walls + overhead roof deck
    if (d.bridge || d.tunnel) {
      const C = batch('concrete');
      const pad = d.pave && !d.tunnel ? PAVE_W + KERB_W + 0.05 : 0.15;
      const h = d.tunnel ? 4.6 : 1.1, th = 0.3;
      for (const side of [1, -1]) {
        const pts = [];
        for (let i = 0; i < frames.length - 1; i++) {
          const f0 = frames[i], f1 = frames[i + 1];
          if (!inBox(f0.x, f0.z) && !inBox(f1.x, f1.z)) continue;
          const o0 = side * ((side > 0 ? f0.hwL : f0.hwR) + pad + th / 2);
          const o1 = side * ((side > 0 ? f1.hwL : f1.hwR) + pad + th / 2);
          const a = offsetPt(f0, o0), c = offsetPt(f1, o1);
          const dx = c[0] - a[0], dz = c[1] - a[1], L = Math.hypot(dx, dz);
          C.box((a[0] + c[0]) / 2, 0, (a[1] + c[1]) / 2, th, h, L + 0.05, Math.atan2(dx, dz));
          if (!pts.length) pts.push(a);
          pts.push(c);
        }
        obbAlong(pts, th, false, [way.id], 12, (x, z) => {
          const g0 = groundY ? groundY(x, z) : 0;
          const dk = view.net.deckAt ? view.net.deckAt(way, view.net.sAlong(way, x, z)) : 0;
          return [g0 + dk, g0 + dk + h];
        });
      }
      if (d.tunnel) {
        // overhead concrete roof slab spanning wall-to-wall at 4.6 m clearance
        for (let i = 0; i < frames.length - 1; i++) {
          const f0 = frames[i], f1 = frames[i + 1];
          if (!inBox(f0.x, f0.z) && !inBox(f1.x, f1.z)) continue;
          const wSpan = ((f0.hwL + f0.hwR + f1.hwL + f1.hwR) / 2) + (pad + th) * 2;
          const dx = f1.x - f0.x, dz = f1.z - f0.z, L = Math.hypot(dx, dz);
          if (L < 0.05) continue;
          C.box((f0.x + f1.x) / 2, h, (f0.z + f1.z) / 2, wSpan, 0.5, L + 0.1, Math.atan2(dx, dz));
        }
      }
    }
  }

  // ---- junction nodes: patch, fillets, give-way / stop lines, minis, dead ends ----
  mark(null);
  // The tile's way segments on a grid, each in the cells its box covers. The checks below ask whether
  // any road comes within some reach of a point (a fillet's kerb, a parapet, a pier), and each used to
  // scan every segment of every way in the tile for every point it tried: with the pier check, near
  // half a second a tile in the flyover city. segsNear(x, z, extra, fn) calls fn(way, i) for each
  // segment that can be within the widest half-width plus `extra` of the point, until fn says true.
  const SEG_CELL = 16;
  let segGrid = null, segHw = 0;
  const segsNear = (x, z, extra, fn) => {
    if (!segGrid) {
      segGrid = new Map();
      for (const w of cell.ways) {
        if (!w.pts) continue;
        segHw = Math.max(segHw, descOf(view, w).hw);
        for (let i = 0; i < w.pts.length - 1; i++) {
          const [x0, z0] = w.pts[i], [x1, z1] = w.pts[i + 1];
          const cx1 = Math.floor(Math.max(x0, x1) / SEG_CELL), cz1 = Math.floor(Math.max(z0, z1) / SEG_CELL);
          for (let cx = Math.floor(Math.min(x0, x1) / SEG_CELL); cx <= cx1; cx++) for (let cz = Math.floor(Math.min(z0, z1) / SEG_CELL); cz <= cz1; cz++) {
            const k = `${cx},${cz}`;
            let list = segGrid.get(k);
            if (!list) segGrid.set(k, (list = []));
            list.push(w, i);
          }
        }
      }
    }
    const R = Math.max(0, segHw + extra);
    const cx1 = Math.floor((x + R) / SEG_CELL), cz1 = Math.floor((z + R) / SEG_CELL);
    for (let cx = Math.floor((x - R) / SEG_CELL); cx <= cx1; cx++) for (let cz = Math.floor((z - R) / SEG_CELL); cz <= cz1; cz++) {
      const list = segGrid.get(`${cx},${cz}`);
      if (list) for (let k = 0; k < list.length; k += 2) if (fn(list[k], list[k + 1])) return true;
    }
    return false;
  };
  /** is (x, z) within lim of segment i of way w? */
  const nearSeg = (w, i, x, z, lim) => {
    const [x0, z0] = w.pts[i], [x1, z1] = w.pts[i + 1];
    if (x < Math.min(x0, x1) - lim || x > Math.max(x0, x1) + lim || z < Math.min(z0, z1) - lim || z > Math.max(z0, z1) + lim) return false;
    const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz;
    const u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / L2)) : 0;
    return (x0 + dx * u - x) ** 2 + (z0 + dz * u - z) ** 2 < lim * lim;
  };
  /** is (x, z) inside a carriageway of this tile, `inset` m or more in from its edge? */
  const onCarriageway = (x, z, inset) => segsNear(x, z, -inset, (w, i) => {
    const q = descOf(view, w), lim = q.hw - inset;
    return !q.rb && lim > 0 && nearSeg(w, i, x, z, lim);
  });
  // a point inside a roundabout's circulating carriageway (the ring owns its own kerb + footways):
  // a junction fillet that sweeps in here would lay raised kerb and pavement across the lane
  const inRing = (x, z) => { const rbg = view.net?.rbGrid; if (!rbg) return false; for (const rb of rbg.near(x, z, 16)) if ((x - rb.x) ** 2 + (z - rb.z) ** 2 < (rb.r + 1) ** 2) return true; return false; };
  for (const nid of cell.nodes) {
    const info = nodeInfo(view, nid);
    mark({ nid });
    if (info.ring) continue;
    const J = batch(info.matKey);
    if (info.kind === 'junction' || info.kind === 'step') {
      const realMini = info.node.mini && info.arms.length >= 3;
      const discR = realMini ? Math.max(info.R, Math.max(...info.arms.map((a) => a.hw)) + 2.0) : info.R;
      J.disc(info.x, info.z, discR, Y_ROAD, discR > 6 ? 48 : 32, uvWorld);
      for (const a of info.arms) if (a.cap) { const p = info.raised ? null : prepWay(view, a.way); capFill(J, info, a, uvWorld, p, p ? p.nodeS.get(nid) : null); }
      for (const f of info.fillets) {
        const arc = filletArc(f);
        J.fan(f.C, arc, Y_ROAD, uvWorld);
        // A coat of tarmac painted on the land under each side of the corner (surface.js UNDERLAY: it
        // writes no depth, so the road itself is drawn over it). The corner is built for two straight
        // arms, and an arm that bends on its way in comes away from the straight edge its corner was
        // cut to: between them there was bare ground, a green spike down the kerb as long as the
        // corner. Of Coventry's junctions sampled, one in four had 0.1 m2 or more of it. The coat is
        // each arm's own half-width on the corner's side, from the node out to where the corner ends.
        // (not at a corner found on the edges as they run, realCorner: its sides are not straight
        // lines from the node, and up to it each arm's edge is on the other's tarmac)
        if (!f.real) for (const [arm, T, t] of [[f.A, f.TA, f.tA], [f.B, f.TB, f.tB]]) {
          batch(`apron:${arm.d.mat}`).poly([[info.x, info.z], [info.x + arm.ax * t, info.z + arm.az * t], T, f.C], Y_ROAD - 0.005, uvWorld);
        }
        if (!near || !f.pave) continue;
        if (inRing(f.TA[0], f.TA[1]) || inRing(f.TB[0], f.TB[1]) || inRing(f.O[0], f.O[1])) continue; // don't lay a bell-mouth kerb inside a roundabout
        // ...nor across a carriageway. The same bend puts the other side's corner on the road: its
        // kerb and the footway behind it lay on the tarmac of the arm that had swung over it, and a
        // corner beside a third road was simply laid across that. (The arc's own ends are on the
        // two edges it joins, so it is the points between them that are asked.)
        if (arc.slice(1, -1).some(([x, z]) => onCarriageway(x, z, 0.45))) continue;
        // kerb round the bell mouth (always offset outward toward the corner centre f.O, never into the road) and pavement behind it
        const K = batch('kerb');
        const mid = arc[arc.length >> 1], nxt = arc[(arc.length >> 1) + 1] || arc[(arc.length >> 1) - 1];
        const adx = nxt[0] - mid[0], adz = nxt[1] - mid[1];
        const toO = adz * (f.O[0] - mid[0]) - adx * (f.O[1] - mid[1]); // >0: corner centre O is to the left of arc (+1 side)
        strokeTop(K, arc, KERB_W, KERB_H, toO > 0 ? 1 : -1);
        K.wall(arc, Y_ROAD, KERB_H, -1);
        K.wall(arc.slice().reverse(), Y_ROAD, KERB_H, -1);
        if (f.rf > 2.6) {
          const highStreet = f.A?.way?.dress === 'high-street' || f.B?.way?.dress === 'high-street';
          const P = batch(highStreet ? 'pavingBlock' : 'paving');
          const a0 = Math.atan2(f.TA[1] - f.O[1], f.TA[0] - f.O[0]), a1raw = Math.atan2(f.TB[1] - f.O[1], f.TB[0] - f.O[0]);
          let da = a1raw - a0; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
          const pmR = f.rf - KERB_W - PAVE_W * 0.5, pmA = a0 + da * 0.5;
          if (!onCarriageway(f.O[0] + Math.cos(pmA) * pmR, f.O[1] + Math.sin(pmA) * pmR, 0.45)) {
            P.ring(f.O[0], f.O[1], Math.max(0.2, f.rf - KERB_W - PAVE_W), f.rf - KERB_W, a0, a0 + da, Y_PAVE, null, uvWorld);
          }
        }
      }
    }
    if (info.kind === 'end') {
      const a = info.arms[0];
      // a real cul-de-sac on a minor road gets its usual turning-circle disc; a map-edge cut (any
      // class - an A-road runs off the fetched bbox just as often as a lane) gets one too, so the
      // tarmac ends in a clean round cap instead of a hard perpendicular slice into the grass.
      const cul = a && (a.d.cls === 'residential' || a.d.cls === 'unclassified' || a.d.cls === 'service');
      if (a && a.d.pave && (cul || info.node.edge)) J.disc(info.x, info.z, a.d.width * 0.8, Y_ROAD - 0.001, 28, uvWorld);
    }
    if (!near) continue;
    const W = batch('white');
    // give-way / stop lines on the minor arms (and every arm at signals)
    for (const a of info.arms) {
      const p = prepWay(view, a.way);
      const cuts = wayCuts(view, p);
      for (const ln of cuts.lines) {
        if (ln.info !== info || ln.arm !== a) continue;
        drawStopLine(W, p, ln.s, ln.dir, ln.dist, ln.stop, a.d, info.gore, info.signals && !info.stop);
        if (!ln.stop && !info.gore) giveWayTriangle(W, p, ln.s, ln.dir, ln.dist, a.d);
        if (ln.stop && info.stop && !info.signals) {
          const f = frameAt(p.frames, ln.s + ln.dir * (ln.dist + 3.2));
          const o = -ln.dir * (a.d.oneway ? 0 : (ln.dir === -1 ? f.hwL : f.hwR) / 2);
          const pt = offsetPt(f, o);
          wordDecal('stop_word_1022', 'STOP', a.d.limit, pt[0], pt[1], -ln.dir * f.tx, -ln.dir * f.tz);
        }
        // lane arrows at signalised stop lines when OSM gives turn lanes (forward direction only)
        if (info.signals && a.d.turnLanes && ln.dir === -1) laneArrowsFor(p, a.d, ln.s - ln.dist, 1, a.d.turnLanes, laneArrow);
      }
    }
    // yellow box junction (TSRGD 1043) on major urban signalised 4-way crossroads
    if (info.signals && info.arms.length >= 4 && !info.gore && !info.node.mini && info.R >= 5) {
      const refArm = info.arms[0];
      const sideM = Math.min(info.R * 1.4, 10.5);
      const mm = Math.round(sideM * 1000 / 500) * 500;
      decalQuad('box_junction_1043', { wMm: mm, hMm: mm }, info.x, info.z, refArm.ax, refArm.az, sideM, sideM);
    }
    // painted UK speed roundel (TSRGD 1065) when entering a lower urban speed limit (20/30/40) from a faster road
    if (info.arms.length >= 2 && !info.gore && !info.node.mini) {
      const maxLim = Math.max(...info.arms.map((a) => a.d.limit || 30));
      for (const a of info.arms) {
        const lim = a.d.limit || 30;
        if (lim >= maxLim || (lim !== 20 && lim !== 30 && lim !== 40) || !a.d.pave) continue;
        if (a.d.oneway && a.dir === -1) continue; // drivers can't enter a one-way arm backwards
        const p = prepWay(view, a.way);
        const sN = p.nodeS.get(info.id);
        if (sN == null) continue;
        const sR = sN + a.dir * (info.R + 7.5);
        if (sR < 3 || sR > p.len - 3) continue;
        const f = frameAt(p.frames, sR);
        const laneOff = a.d.oneway ? 0 : a.dir * ((a.dir > 0 ? f.hwL : f.hwR) / 2);
        const pt = offsetPt(f, laneOff);
        decalQuad('speed_roundel_1065', { limit: String(lim), large: lim >= 40 }, pt[0], pt[1], a.dir * f.tx, a.dir * f.tz, 1.5, lim >= 40 ? 6.0 : 4.3);
      }
    }
    // slip-road gore: taper fill, boundary, chevrons, broken edge line on the main
    if (info.gore) drawGore(view, info, batch, inBox, uvWorld);
    // mini-roundabout: white dome, three arrows, 1003.3 give-way marks on every arm
    if (info.node.mini) drawMini(view, info, batch, laneArrow, wordDecal, uvWorld, miniDomes);
  }
  // signal stop lines on 'via' nodes (the node sits on the line, before the junction)
  mark(null);
  if (near) for (const p of wayPreps) {
    mark({ p });
    const cuts = wayCuts(view, p);
    for (const ln of cuts.lines) {
      if (!ln.signalVia) continue;
      const f = frameAt(p.frames, ln.s);
      if (!inTile(f.x, f.z)) continue;
      const W = batch('white');
      const dirT = ln.approach || 1;   // direction of travel over the line
      if (p.d.oneway) transverse(W, p.frames, ln.s, -f.hwR + 0.1, f.hwL - 0.1, PATTERNS.stop_line_1001.w, Y_MARK);
      else transverse(W, p.frames, ln.s, 0, dirT > 0 ? f.hwL - 0.1 : -(f.hwR - 0.1), PATTERNS.stop_line_1001.w, Y_MARK);
      if (p.d.turnLanes && dirT > 0) laneArrowsFor(p, p.d, ln.s, 1, p.d.turnLanes, laneArrow);
    }
  }

  // ---- crossings ----
  if (near) for (const cr of cell.crossings) {
    const way = view.ways.get(cr.way);
    if (!way || !way.pts) continue;
    const p = prepWay(view, way);
    wayCuts(view, p);
    const s = cr.__s ?? sNearest(p, cr.x, cr.z).s;
    mark({ p }); // its own road's, to go up with it (it was whichever road was drawn last)
    drawCrossing(batch('white'), p, s, cr.type || 'uncontrolled');
  }

  // ---- roundabouts whose centre is in this tile ----
  for (const rb of cell.rbs) { mark({ rb }); drawRoundabout(view, rb, { batch, near, obb, laneArrow, wordDecal, uvWorld, mats, extraObjects, roads, groundY, mark }); }
  mark(null);

  // ---- dual carriageway reservations + barriers ----
  for (const p of wayPreps) {
    mark({ p });
    if (!p.d.dual) continue;
    const partner = findPartner(view, cell, p);
    if (!partner || partner.way.id < p.way.id) continue;
    // (lifted from both: liftOf)
    mark({ res: [p, partner] });
    drawReservation(p, partner, { batch, near, inBox, obbAlong: (pts, w, carOnly) => obbAlong(pts, w, carOnly, [p.way.id, partner.way.id], 12, (x, z) => {
      const g0 = groundY ? groundY(x, z) : 0;
      const dk = view.net.deckAt ? view.net.deckAt(p.way, view.net.sAlong(p.way, x, z)) : 0;
      return [g0 + dk, g0 + dk + 1.0];
    }), uvWorld, trunk: p.d.cls === 'trunk' || p.d.cls === 'motorway', rbs: cell.rbs, net: view.net, onOtherRoad: (x, z, dp) => segsNear(x, z, 0, (w, i) => {
      if (w.id === p.way.id || w.id === partner.way.id || w.cls === 'service' || w.rb) return false;
      const q = descOf(view, w);
      if (!nearSeg(w, i, x, z, Math.max(0.1, q.hw - 0.15))) return false;
      const dw = w.hasDeck && view.net?.deckAt ? view.net.deckAt(w, view.net.sAlong(w, x, z)) : 0;
      return Math.abs(dp - dw) < 2.2;
    }) });
  }
  // Bridges are drawn at grade for now, so a parapet or reservation barrier can lie across a road
  // that really passes under or over it: drop any such box that overlaps another way's carriageway.
  const crossesOtherWay = (c) => {
    const ax = Math.sin(c.yaw), az = Math.cos(c.yaw), reach = c.w / 2 + 0.3;
    for (let t = -c.d / 2; t <= c.d / 2 + 1e-6; t += Math.min(2, c.d / 2 || 1)) {
      const x = c.cx + ax * t, z = c.cz + az * t;
      const cDeck = c.minY != null ? c.minY - (groundY ? groundY(x, z) : 0) : null;
      if (segsNear(x, z, reach, (w, i) => {
        if (c.src.includes(w.id) || !nearSeg(w, i, x, z, descOf(view, w).hw + c.w / 2 + 0.3)) return false;
        if (cDeck != null) {
          const wDeck = w.hasDeck || w.deckH ? view.net.deckAt(w, view.net.sAlong(w, x, z)) : 0;
          if (Math.abs(cDeck - wDeck) > 2.2) return false; // vertically separated (bridge passing over/under w)
        }
        return true;
      })) return true;
    }
    return false;
  };
  for (let i = colliders.length - 1; i >= 0; i--) {
    const c = colliders[i];
    if (c.src && crossesOtherWay(c)) colliders.splice(i, 1);
    else delete c.src;
  }

  // ---- flyovers: lift each owner's vertices to its deck ----
  mark(null);
  // A way's own vertices go up by the way's height where they are, level across its width. A
  // junction's and a roundabout's go up by the heights of the roads that meet there: inside one
  // road's width that road's height is all there is, so the junction meets each arm's ribbon where
  // the ribbon ends, at the arm's height and on its slope; between two arms it is theirs in
  // proportion to how near each is. (A junction used to go up by one flat height, a step of up to
  // 0.26 m at the end of every arm on a slope, and that only at the nodes of the bridges; on a
  // ramp it stayed on the ground. A roundabout was never lifted at all: at Eddington in Herne Bay
  // every arm ended in the air about 4 m over its own roundabout.)
  // (what each owner's vertices go up by is the one surface net.deckBlend describes, asked from the
  // owner's own level: a way's own height where the vertex is, a junction's node's, a roundabout's
  // ring's. A road that is not raised is lifted too where a raised one runs within reach of it.)
  const N = view.net, tLift = (typeof performance !== 'undefined' ? performance : Date).now();
  // (net.grid's cells are 100 m: asked once a vertex it handed back every segment of the district.
  // The tile's own segments, by 16 m cell, each in every cell within 14 m of it.)
  const SEG = 16, segCells = new Map();
  const segsAt = (x, z) => segCells.get(Math.floor(x / SEG) * 100003 + Math.floor(z / SEG)) || NOSEGS;
  // the cells within 24 m of a stretch of road that is raised: only there is there anything to ask
  // (a way 4 km long is "raised" for the 200 m of its ramp, and its box covers a district)
  const up = new Set(), ck = (x, z) => Math.floor(x / SEG) * 100003 + Math.floor(z / SEG);
  if (N?.grid && N.deckBlend) for (const { way, i } of N.grid.query(b.x0 - 80, b.z0 - 80, b.x1 + 80, b.z1 + 80)) {
    if (!way.hasDeck || (N.deckAt(way, way.cum[i]) < 0.01 && N.deckAt(way, way.cum[i + 1]) < 0.01)) continue;
    const p = way.pts[i], q = way.pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 8));
    for (let k = 0; k <= n; k++) {
      const x = p[0] + ((q[0] - p[0]) * k) / n, z = p[1] + ((q[1] - p[1]) * k) / n;
      for (let gx = Math.floor((x - 24) / SEG); gx <= Math.floor((x + 24) / SEG); gx++) for (let gz = Math.floor((z - 24) / SEG); gz <= Math.floor((z + 24) / SEG); gz++) up.add(gx * 100003 + gz);
    }
  }
  if (up.size) for (const { way, i } of N.grid.query(b.x0 - 80, b.z0 - 80, b.x1 + 80, b.z1 + 80)) {
    const p = way.pts[i], q = way.pts[i + 1], e = { way, i };
    for (let gx = Math.floor((Math.min(p[0], q[0]) - 14) / SEG); gx <= Math.floor((Math.max(p[0], q[0]) + 14) / SEG); gx++) for (let gz = Math.floor((Math.min(p[1], q[1]) - 14) / SEG); gz <= Math.floor((Math.max(p[1], q[1]) + 14) / SEG); gz++) {
      const k = gx * 100003 + gz;
      if (!up.has(k)) continue;
      let l = segCells.get(k); if (!l) segCells.set(k, (l = [])); l.push(e);
    }
  }
  const liftOf = (owner) => {
    if (!up.size) return null;
    if (owner.p) {
      const p = owner.p, w = p.way;
      if (w.hasDeck) return (x, z) => (up.has(ck(x, z)) ? N.deckBlend(x, z, N.deckAt(w, sNearest(p, x, z).s), segsAt(x, z)) : 0);
      return (x, z) => (up.has(ck(x, z)) ? N.deckBlend(x, z, 0, segsAt(x, z)) : 0);
    }
    if (owner.nid != null) {
      // (asked from the height of the arm the point is nearest, not the node's: where two arms leave at a
      // narrow angle, a road and its slip road, the junction's tarmac runs 50 m on between them, and
      // asked from the node's height it stayed on the ground under both of them as they climbed:
      // Kingsway in Manchester, 1.4 m)
      const info = nodeInfo(view, owner.nid), ref = N.nodeDeck?.get(owner.nid) || 0;
      if (!up.has(ck(info.x, info.z)) && !info.arms.some((a) => a.way.hasDeck)) return null;
      const arms = info.arms.filter((a) => a.way?.pts).map((a) => prepWay(view, a.way));
      const armAt = (x, z) => {
        let bd = Infinity, h = ref;
        for (const p of arms) { const q = sNearest(p, x, z); if (q.dist < bd) { bd = q.dist; h = p.way.hasDeck ? N.deckAt(p.way, q.s) : 0; } }
        return h;
      };
      return (x, z) => (up.has(ck(x, z)) ? N.deckBlend(x, z, armAt(x, z), segsAt(x, z)) : 0);
    }
    if (owner.fil) {
      // a bell mouth between an arm and its ring: the arm's height along the arm's edge, the ring's along the ring's, and between them by how near each is
      const la = liftOf({ p: owner.fp }), lb = liftOf({ rb: owner.rb });
      if (!la && !lb) return null;
      const { P0, TA } = owner.fil, rb = owner.rb, r = num(rb.r, 15), ex = TA[0] - P0[0], ez = TA[1] - P0[1], L = Math.hypot(ex, ez) || 1;
      return (x, z) => {
        const dA = Math.abs(((x - P0[0]) * ez - (z - P0[1]) * ex) / L), dB = Math.abs(Math.hypot(x - rb.x, z - rb.z) - r), w = dA + dB < 1e-6 ? 0.5 : dB / (dA + dB);
        return (la ? la(x, z) : 0) * w + (lb ? lb(x, z) : 0) * (1 - w);
      };
    }
    if (owner.res) {
      // a dual road's reservation: each carriageway's height along its own edge, and between them by how near
      // each is. (It went up by the one it was drawn with: where one of the A3's carriageways climbs away
      // from the other at Guildford, the grass lay a metre over the lower one's edge, 0.99 m up from its lanes.)
      const [pa, pb] = owner.res, la = liftOf({ p: pa }), lb = liftOf({ p: pb });
      if (!la && !lb) return null;
      // (only while the two are within a bank's height of each other: one on a bridge 6 m over the other's
      // level, Rheims Way in Canterbury 0.8 m apart, stood the grass on end. Further apart it is level with
      // the one it is drawn with, as it was, and its edge has the wall the structures below give every raised edge)
      const BANK = 1.2, BANK_TO = 1.5;
      return (x, z) => {
        const dA = Math.max(0, sNearest(pa, x, z).dist - pa.d.hw), dB = Math.max(0, sNearest(pb, x, z).dist - pb.d.hw), w = dA + dB < 1e-6 ? 0.5 : dB / (dA + dB);
        const ha = la ? la(x, z) : 0, hb = lb ? lb(x, z) : 0, k = Math.min(1, Math.max(0, (Math.abs(ha - hb) - BANK) / (BANK_TO - BANK)));
        return (ha * w + hb * (1 - w)) * (1 - k) + ha * k;
      };
    }
    if (owner.rb) {
      const rb = owner.rb, ring = (rb.ringWays || []).map((id) => view.ways.get(id)).filter(Boolean);
      if (!ring.some((w) => w.hasDeck) && !up.has(ck(rb.x, rb.z))) return null;
      const preps = ring.map((w) => prepWay(view, w));
      const ringAt = (x, z) => { let bd = Infinity, h = 0; for (const p of preps) { const q = sNearest(p, x, z); if (q.dist < bd) { bd = q.dist; h = p.way.hasDeck ? N.deckAt(p.way, q.s) : 0; } } return h; };
      const rbH = (x, z) => (rb.deckProfile && N.rbDeckAt ? N.rbDeckAt(rb, x, z) : ringAt(x, z));
      const r = num(rb.r, 15), lanes = Math.max(1, num(rb.lanes, 1)), island = Math.max(1.5, Math.min(r - 3, num(rb.island, r - lanes * num(rb.laneW, r < 12 ? LW_RING_SMALL : LW))));
      const NS = 24, TAU = Math.PI * 2;
      let hc = 0;
      for (let k = 0; k < NS; k++) {
        const a = (k / NS) * TAU, rx = rb.x + Math.cos(a) * island, rz = rb.z + Math.sin(a) * island;
        hc += up.has(ck(rx, rz)) ? N.deckBlend(rx, rz, rbH(rx, rz), segsAt(rx, rz)) : 0;
      }
      hc /= NS;
      return (x, z) => {
        if (!up.has(ck(x, z))) return 0;
        const dx = x - rb.x, dz = z - rb.z, rho = Math.hypot(dx, dz);
        if (rho < 1e-6) return hc;
        if (rho < island - 0.01) {
          const ex = rb.x + (dx / rho) * island, ez = rb.z + (dz / rho) * island;
          const eh = up.has(ck(ex, ez)) ? N.deckBlend(ex, ez, rbH(ex, ez), segsAt(ex, ez)) : 0;
          return hc + (eh - hc) * (rho / island);
        }
        return N.deckBlend(x, z, rbH(x, z), segsAt(x, z));
      };
    }
    return null;
  };
  for (let k = 0; k < marks.length - 1; k++) {
    const { owner, at, ex } = marks[k], next = marks[k + 1].at;
    if (!owner) continue;
    const lift = liftOf(owner);
    if (!lift) continue;
    marks[k].lift = lift;
    for (const [gb, from] of at) {
      const to = next.get(gb) ?? gb.n;
      for (let i = from; i < to; i++) gb.pos[i * 3 + 1] += lift(gb.pos[i * 3], gb.pos[i * 3 + 2]);
    }
    // batches born after this marker belong wholly to it until the next marker
    for (const [gb, to] of next) if (!at.has(gb)) {
      for (let i = 0; i < to; i++) gb.pos[i * 3 + 1] += lift(gb.pos[i * 3], gb.pos[i * 3 + 2]);
    }
    // and what it stood up as objects of their own (the planting on a roundabout's island)
    for (let i = ex; i < marks[k + 1].ex; i++) extraObjects[i].traverse?.((c) => {
      if (!c.isInstancedMesh) return;
      const e = c.instanceMatrix.array;
      for (let j = 0; j < c.count; j++) e[j * 16 + 13] += lift(e[j * 16 + 12], e[j * 16 + 14]);
      c.instanceMatrix.needsUpdate = true;
    });
  }

  // ---- one surface where two pieces of road lie on each other ----
  // Each owner is lifted by its own sum: a way's ribbon at vertices 6 m apart and straight between
  // them, a junction's patch at its own vertices, a ring's from its own lanes. Where two of them lie
  // on each other a few centimetres apart (meant to be one road: under SNAP of each other) the one
  // drawn later ends in a step on the other: 4 to 13 cm at every junction along a ramp (2,000 of
  // them in the city, the length of Walton Vale in Liverpool), 0.3 m where a slip road runs in under
  // a roundabout's edge. So the lesser piece is laid on the greater where they overlap: a slip road
  // or an arm on the ring it joins, and a junction's patch on the arms it joins.
  if (up.size) {
    // (a slip road is the lesser of a way and the road it runs in beside: a roundabout drawn as roads
    // of its own and not as a ring, Stump Cross at the M62, took its slip road's edge 0.4 m over it)
    const SNAP = 0.45, RANK_RB = 3, RANK_WAY = 2, RANK_LINK = 1, RANK_NODE = 0, HS = 4;
    const TOP = (key) => /Top$|^asphalt/.test(key) || /^apron:/.test(key);
    const isLink = (w) => !!w.link || /_link$/.test(w.cls || '');
    const rankOf = (o) => (!o ? -1 : o.rb ? RANK_RB : o.p ? (isLink(o.p.way) ? RANK_LINK : RANK_WAY) : o.nid != null ? RANK_NODE : -1);
    // the vertex ranges each marker owns, in each batch
    const ranges = (k) => {
      const { at } = marks[k], next = marks[k + 1].at, out = [];
      for (const [gb, from] of at) out.push([gb, from, next.get(gb) ?? gb.n]);
      for (const [gb, to] of next) if (!at.has(gb)) out.push([gb, 0, to]);
      return out;
    };
    // the triangles of every piece at a rank, hashed by 4 m cell: [ax, ay, az, bx, by, bz, cx, cy, cz]
    const trisOf = (rank) => {
      const h = new Map();
      for (let k = 0; k < marks.length - 1; k++) {
        if (rankOf(marks[k].owner) !== rank || !marks[k].lift) continue;
        const m = marks[k], nx = marks[k + 1];
        for (const [key, gb] of Object.entries(B)) {
          if (!TOP(key) || key.startsWith('apron:') || !nx.ix.has(gb)) continue;
          const P = gb.pos;
          for (let i = m.ix.get(gb) ?? 0, e = nx.ix.get(gb); i < e; i += 3) {
            const a = gb.idx[i] * 3, c = gb.idx[i + 1] * 3, d = gb.idx[i + 2] * 3;
            const t = [P[a], P[a + 1], P[a + 2], P[c], P[c + 1], P[c + 2], P[d], P[d + 1], P[d + 2]];
            for (let gx = Math.floor(Math.min(t[0], t[3], t[6]) / HS); gx <= Math.floor(Math.max(t[0], t[3], t[6]) / HS); gx++) for (let gz = Math.floor(Math.min(t[2], t[5], t[8]) / HS); gz <= Math.floor(Math.max(t[2], t[5], t[8]) / HS); gz++) {
              const kk = gx * 100003 + gz; let l = h.get(kk); if (!l) h.set(kk, (l = [])); l.push(t);
            }
          }
        }
      }
      return h;
    };
    // the height of the greater piece at a point, nearest to y and within SNAP of it (null if none)
    // (and just past its edge, within REACH, the plane of its nearest triangle carried out to the point:
    // a junction's corner beyond an arm's kerb line is lifted by a sum of its own, a few centimetres
    // off the arm, and the triangle between it and the vertex laid on the arm was that much askew)
    const REACH = 0.001; // (on it, give or take a millimetre: carried any further out it was worse, 41 steps to 52 on Walton Vale)
    const onto = (h, x, z, y) => {
      let best = null, bd = SNAP, bOut = Infinity;
      const seen = new Set();
      for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) for (const t of h.get((Math.floor(x / HS) + gx) * 100003 + Math.floor(z / HS) + gz) || []) {
        if (seen.has(t)) continue; seen.add(t);
        const D = (t[5] - t[8]) * (t[0] - t[6]) + (t[6] - t[3]) * (t[2] - t[8]);
        if (Math.abs(D) < 1e-12) continue;
        const u = ((t[5] - t[8]) * (x - t[6]) + (t[6] - t[3]) * (z - t[8])) / D, v = ((t[8] - t[2]) * (x - t[6]) + (t[0] - t[6]) * (z - t[8])) / D, w = 1 - u - v;
        // how far outside the triangle the point is (0 inside), roughly: by the most negative barycentric times the triangle's size
        const out = Math.max(0, -Math.min(u, v, w)) * Math.sqrt(Math.abs(D));
        if (out > REACH || out > bOut + 1e-6) continue;
        const ty = u * t[1] + v * t[4] + w * t[7], dd = Math.abs(ty - y);
        if (dd >= SNAP) continue;
        if (out < bOut - 1e-6 || dd < bd) { bOut = out; bd = dd; best = ty; }
      }
      return best;
    };
    for (const [lesser, greater] of [[RANK_LINK, RANK_WAY], [RANK_LINK, RANK_RB], [RANK_WAY, RANK_RB], [RANK_NODE, RANK_LINK], [RANK_NODE, RANK_WAY], [RANK_NODE, RANK_RB]]) {
      const h = trisOf(greater);
      if (!h.size) continue;
      for (let k = 0; k < marks.length - 1; k++) {
        if (rankOf(marks[k].owner) !== lesser || !marks[k].lift) continue;
        for (const [gb, from, to] of ranges(k)) {
          const key = Object.keys(B).find((kk) => B[kk] === gb);
          if (!key || !TOP(key)) continue;
          for (let i = from; i < to; i++) { const y = onto(h, gb.pos[i * 3], gb.pos[i * 3 + 2], gb.pos[i * 3 + 1]); if (y != null) gb.pos[i * 3 + 1] = y + (key.startsWith('apron:') ? -0.005 : 0); }
        }
      }
    }
  }
  const tStruct = (typeof performance !== 'undefined' ? performance : Date).now();
  // ---- structures: what a raised road stands on, and what keeps a car on it ----
  // A lifted road was a sheet of tarmac in the air: from its own carriageway the edge line was the
  // last thing before a drop to the grass 5 m below, and from beneath it was not there at all.
  // Every outer edge of a raised surface now has a wall under it down to the ground (the road
  // stands on fill, as a flyover's approach does), a bridge's own span has the depth of a deck
  // and an underside, open beneath for the road it crosses, and where the drop is more than
  // PARAPET_FROM there is a parapet. "Outer" is asked of the surface itself: an edge is outer when
  // just beyond it there is no road surface at its height, whoever drew it, so the seam between
  // an arm and its junction is not one and nor is the cut where a road runs on into the next tile.
  if (up.size && marks.some((m) => m.lift)) {
    const SURF = new Set(['asphalt', 'asphaltDark', 'trunkTop', 'streetTop', 'laneTop', 'settsTop', 'gravelTop', 'concreteTop', 'paving', 'pavingBlock', 'kerb', 'grass']);
    const PARAPET_FROM = 1.2, PARAPET_H = 1.0, PARAPET_T = 0.25, DECK_T = 0.9, HC = 4;
    const D = batch('deck'), hash = new Map(), T = [], hk = (x, z) => Math.floor(x / HC) * 100003 + Math.floor(z / HC);
    for (let k = 0; k < marks.length - 1; k++) {
      const m = marks[k], nx = marks[k + 1], span = !!(m.owner && m.owner.p && m.owner.p.way.deckH);
      for (const [key, gb] of Object.entries(B)) {
        if (!SURF.has(key) || !nx.ix.has(gb)) continue;
        const P = gb.pos;
        for (let i = m.ix.get(gb) ?? 0, e = nx.ix.get(gb); i < e; i += 3) {
          const a = gb.idx[i] * 3, c = gb.idx[i + 1] * 3, d = gb.idx[i + 2] * 3;
          const ux = P[c] - P[a], uy = P[c + 1] - P[a + 1], uz = P[c + 2] - P[a + 2], vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2];
          const nX = uy * vz - uz * vy, nY = uz * vx - ux * vz, nZ = ux * vy - uy * vx;
          if (Math.abs(nY) < 1e-9 || Math.abs(nY) < 0.7 * Math.hypot(nX, nY, nZ)) continue; // a kerb's face, not a surface
          const t = [P[a], P[a + 1], P[a + 2], P[c], P[c + 1], P[c + 2], P[d], P[d + 1], P[d + 2], span, !!m.lift];
          // (a reservation sloping down from a raised carriageway to the one beside it is a bank, not a road
          // going on: the raised edge has its wall, down to the lower one's tarmac)
          if (m.owner?.res && Math.max(t[1], t[4], t[7]) - Math.min(t[1], t[4], t[7]) > 0.3) continue;
          T.push(t);
          for (let gx = Math.floor(Math.min(t[0], t[3], t[6]) / HC); gx <= Math.floor(Math.max(t[0], t[3], t[6]) / HC); gx++) for (let gz = Math.floor(Math.min(t[2], t[5], t[8]) / HC); gz <= Math.floor(Math.max(t[2], t[5], t[8]) / HC); gz++) {
            const key2 = gx * 100003 + gz; let l = hash.get(key2); if (!l) hash.set(key2, (l = [])); l.push(t);
          }
        }
      }
    }
    /** the road surface within `tol` of height y at a point: 'solid', 'span' (a bridge's own deck) or null */
    const surfAt = (x, z, y, tol = 1) => {
      let got = null;
      for (const t of hash.get(hk(x, z)) || []) {
        const d = (t[5] - t[8]) * (t[0] - t[6]) + (t[6] - t[3]) * (t[2] - t[8]);
        if (Math.abs(d) < 1e-12) continue;
        const u = ((t[5] - t[8]) * (x - t[6]) + (t[6] - t[3]) * (z - t[8])) / d, v = ((t[8] - t[2]) * (x - t[6]) + (t[0] - t[6]) * (z - t[8])) / d, w = 1 - u - v;
        if (u < -1e-6 || v < -1e-6 || w < -1e-6 || Math.abs(u * t[1] + v * t[4] + w * t[7] - y) > tol) continue;
        if (!t[9]) return 'solid';
        got = 'span';
      }
      return got;
    };
    // (past the edge of what this tile draws the road goes on: within a way's own width, at its height, is covered too)
    const wayAt = (x, z, y, tol = 1.2) => {
      let got = null;
      for (const w of cell.ways) {
        if (!w.pts) continue;
        const d = descOf(view, w), lim = d.hw + (d.pave ? KERB_W + PAVE_W : 0) + 1;
        for (let i = 0; i < w.pts.length - 1; i++) {
          const [x0, z0] = w.pts[i], [x1, z1] = w.pts[i + 1];
          if (x < Math.min(x0, x1) - lim || x > Math.max(x0, x1) + lim || z < Math.min(z0, z1) - lim || z > Math.max(z0, z1) + lim) continue;
          const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz, u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / L2)) : 0;
          if ((x0 + dx * u - x) ** 2 + (z0 + dz * u - z) ** 2 > lim * lim) continue;
          const p = prepWay(view, w), q = sNearest(p, x, z);
          if (Math.abs((w.hasDeck ? view.net.deckAt(w, q.s) : 0) - y) > tol) continue;
          // (as drawn there: a road split from another, prepWay step 6, ends short of its full width on that side)
          const f = frameAt(p.frames, q.s), side = (x - f.x) * f.nx + (z - f.z) * f.nz > 0 ? f.hwL : f.hwR;
          if (q.dist > side * (Math.hypot(f.mx, f.mz) || 1) + (d.pave ? KERB_W + PAVE_W : 0) + 0.05) continue;
          if (!w.deckH) return 'solid';
          got = 'span';
        }
      }
      return got;
    };
    const drawnTo = (x, z) => x > b.x0 + 14 && x < b.x1 - 14 && z > b.z0 + 14 && z < b.z1 - 14; // well inside what this tile draws
    /** is there a road more than 4 m below height y within 1 m of a point (one passing underneath) */
    const wayBelow = (x, z, y) => {
      for (const { way: w, i } of view.net.grid.near(x, z, 12)) {
        const a = w.pts[i], c = w.pts[i + 1], dx = c[0] - a[0], dz = c[1] - a[1], L2 = dx * dx + dz * dz, u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2)) : 0;
        if (Math.hypot(a[0] + dx * u - x, a[1] + dz * u - z) > w.halfW + 1) continue;
        if (y - (w.hasDeck ? view.net.deckAt(w, w.cum[i] + Math.sqrt(L2) * u) : 0) > 4) return true;
      }
      return false;
    };
    /** the highest road surface at a point more than 5 cm below height y (-Infinity if there is none) */
    const lowerAt = (x, z, y) => {
      let best = -Infinity;
      for (const t of hash.get(hk(x, z)) || []) {
        const d = (t[5] - t[8]) * (t[0] - t[6]) + (t[6] - t[3]) * (t[2] - t[8]);
        if (Math.abs(d) < 1e-12) continue;
        const u = ((t[5] - t[8]) * (x - t[6]) + (t[6] - t[3]) * (z - t[8])) / d, v = ((t[8] - t[2]) * (x - t[6]) + (t[0] - t[6]) * (z - t[8])) / d, w = 1 - u - v;
        if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
        const yy = u * t[1] + v * t[4] + w * t[7];
        if (yy < y - 0.05 && yy > best) best = yy;
      }
      return best;
    };
    const quad = (v0, v1, v2, v3, nx, ny, nz) => {
      // the four corners going round; wound to face (nx, ny, nz)
      const ax = v1[0] - v0[0], ay = v1[1] - v0[1], az = v1[2] - v0[2], bx = v2[0] - v0[0], by = v2[1] - v0[1], bz = v2[2] - v0[2];
      const flip = (ay * bz - az * by) * nx + (az * bx - ax * bz) * ny + (ax * by - ay * bx) * nz < 0;
      const q = flip ? [v0, v3, v2, v1] : [v0, v1, v2, v3];
      const L = Math.hypot(v1[0] - v0[0], v1[2] - v0[2]);
      const i0 = D.vert(q[0][0], q[0][1], q[0][2], nx, ny, nz, 0, q[0][1]), i1 = D.vert(q[1][0], q[1][1], q[1][2], nx, ny, nz, flip ? 0 : L, q[1][1]);
      const i2 = D.vert(q[2][0], q[2][1], q[2][2], nx, ny, nz, L, q[2][1]), i3 = D.vert(q[3][0], q[3][1], q[3][2], nx, ny, nz, flip ? L : 0, q[3][1]);
      D.idx.push(i0, i1, i2, i0, i2, i3);
    };
    const E = new Map();
    const pk = (x, z) => `${Math.round(x * 50)},${Math.round(z * 50)}`;
    for (const t of T) {
      if (!t[10]) continue;
      for (const [i, j, o] of [[0, 3, 6], [3, 6, 0], [6, 0, 3]]) {
        if (t[i + 1] < 0.3 && t[j + 1] < 0.3) continue; // on the ground there
        const p = pk(t[i], t[i + 2]), q = pk(t[j], t[j + 2]), key = p < q ? p + '|' + q : q + '|' + p, e = E.get(key);
        if (e) e.n++; else E.set(key, { n: 1, t, i, j, o });
      }
      // a bridge's own span has an underside, and so does a raised road where it overhangs one below
      if (t[9] || (t[10] && Math.min(t[1], t[4], t[7]) >= OVERHANG && (() => { const cx = (t[0] + t[3] + t[6]) / 3, cz = (t[2] + t[5] + t[8]) / 3, lo = lowerAt(cx, cz, Math.min(t[1], t[4], t[7])); return lo > -1 && Math.min(t[1], t[4], t[7]) - lo >= OVERHANG; })())) {
        const i0 = D.vert(t[0], t[1] - DECK_T, t[2], 0, -1, 0, t[0], t[2]), i1 = D.vert(t[3], t[4] - DECK_T, t[5], 0, -1, 0, t[3], t[5]), i2 = D.vert(t[6], t[7] - DECK_T, t[8], 0, -1, 0, t[6], t[8]);
        const up = (t[5] - t[2]) * (t[6] - t[0]) - (t[3] - t[0]) * (t[8] - t[2]) > 0; // as wound, it faces up
        if (up) D.idx.push(i0, i2, i1); else D.idx.push(i0, i1, i2);
      }
    }
    // Piers. A bridge's span was held up by its two ends however long it was: the Clay Lane bridge in
    // Guildford crossed both carriageways of the A3 and the reservation between them, some 40 m, in one.
    // Where a span between supports is over PIER_GAP, a pier goes at the free ground nearest its middle:
    // ground with no road within a metre and a half of it (a central reservation, a verge), and at
    // least PIER_CLEAR under the deck. A pier is the width of the deck less a metre, a metre thick, and
    // the car hits it.
    const PIER_GAP = 24, PIER_CLEAR = 3.5, PIER_T = 1.0;
    const roadUnderPier = (x, z, pierTop, selfId) => {
      // any road passing below/through this pier blocks placing a pier here
      if (segsNear(x, z, KERB_W + PAVE_W + 1.8, (w, i) => {
        if (w.id === selfId) return false;
        const dd = descOf(view, w), lim = dd.hw + (dd.pave ? KERB_W + PAVE_W : 0) + 1.8;
        const [x0, z0] = w.pts[i], [x1, z1] = w.pts[i + 1];
        if (x < Math.min(x0, x1) - lim || x > Math.max(x0, x1) + lim || z < Math.min(z0, z1) - lim || z > Math.max(z0, z1) + lim) return false;
        const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz, u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / L2)) : 0;
        if ((x0 + dx * u - x) ** 2 + (z0 + dz * u - z) ** 2 > lim * lim) return false;
        const wd = w.hasDeck || w.deckH ? view.net.deckAt(w, w.cum[i] + Math.sqrt(L2) * u) : 0;
        return wd <= pierTop + 0.5;
      })) return true;
      for (const rb of cell.rbs || []) {
        const d = Math.hypot(x - rb.x, z - rb.z);
        if (d < (rb.r || 15) + 2.5 && d > Math.max(0, (rb.island || 4) - 2.5)) {
          const rws = (rb.ringWays || []).map((id) => view.ways.get(id)).filter(Boolean);
          const rbDeck = rws.length ? Math.max(...rws.map((rw) => (rw.hasDeck || rw.deckH ? view.net.deckAt(rw, view.net.sAlong(rw, x, z)) : 0))) : 0;
          if (rbDeck <= pierTop + 0.5) return true;
        }
      }
      return false;
    };
    const pierFootprintClear = (f, h, selfId) => {
      const hw = Math.max(2, Math.min(f.hwL, f.hwR) * 2 - 1) / 2, yaw = Math.atan2(f.tx, f.tz), c = Math.cos(yaw), sn = Math.sin(yaw);
      const top = h - DECK_T;
      for (const frac of [-1, -0.5, 0, 0.5, 1]) {
        const lx = frac * hw;
        if (roadUnderPier(f.x + lx * c, f.z - lx * sn, top, selfId)) return false;
      }
      return true;
    };
    for (const p of wayPreps) {
      if (!p.way.deckH || p.len < PIER_GAP) continue;
      const free = [];
      for (let s0 = 2; s0 < p.len - 2; s0 += 2) {
        const f = frameAt(p.frames, s0), h = view.net.deckAt(p.way, (s0 * p.way.len) / p.len);
        if (inTile(f.x, f.z) && h >= PIER_CLEAR && pierFootprintClear(f, h, p.way.id)) free.push({ s: s0, f, h });
      }
      if (!free.length) continue;
      const piers = [];
      const place = (lo, hi) => {
        if (hi - lo <= PIER_GAP) return;
        const mid = (lo + hi) / 2;
        let best = null;
        for (const q of free) if (q.s > lo + 6 && q.s < hi - 6 && (!best || Math.abs(q.s - mid) < Math.abs(best.s - mid))) best = q;
        if (!best) return;
        piers.push(best); place(lo, best.s); place(best.s, hi);
      };
      place(0, p.len);
      for (const { f, h } of piers) {
        const wAcross = Math.max(2, Math.min(f.hwL, f.hwR) * 2 - 1), c = Math.cos(Math.atan2(f.tx, f.tz)), sn = Math.sin(Math.atan2(f.tx, f.tz));
        const P = (lx, ly, lz) => [f.x + lx * c + lz * sn, ly, f.z - lx * sn + lz * c];
        const hw = wAcross / 2, ht = PIER_T / 2, top = h - DECK_T, bot = -0.3;
        const v = [P(-hw, bot, -ht), P(hw, bot, -ht), P(hw, bot, ht), P(-hw, bot, ht), P(-hw, top, -ht), P(hw, top, -ht), P(hw, top, ht), P(-hw, top, ht)];
        const face = (i0, i1, i2, i3, nx, nz) => quad(v[i0], v[i1], v[i2], v[i3], nx, 0, nz);
        face(0, 1, 5, 4, -sn, -c); face(2, 3, 7, 6, sn, c); face(1, 2, 6, 5, c, -sn); face(3, 0, 4, 7, -c, sn);
        const g0 = groundY ? groundY(f.x, f.z) : 0;
        colliders.push({ cx: f.x, cz: f.z, w: wAcross, d: PIER_T, yaw: Math.atan2(f.tx, f.tz), carOnly: true, minY: g0 + bot, maxY: g0 + top });
      }
    }
    for (const { n, t, i, j, o } of E.values()) {
      if (n !== 1) continue;
      const x1 = t[i], y1 = t[i + 1], z1 = t[i + 2], x2 = t[j], y2 = t[j + 1], z2 = t[j + 2];
      const dx = x2 - x1, dz = z2 - z1, L = Math.hypot(dx, dz);
      if (L < 0.02) continue;
      let nx = dz / L, nz = -dx / L;
      if ((t[o] - x1) * nx + (t[o + 2] - z1) * nz > 0) { nx = -nx; nz = -nz; } // away from the triangle's own third corner
      const mx = (x1 + x2) / 2, mz = (z1 + z2) / 2, my = (y1 + y2) / 2, span = t[9];
      const probe = (dist, tol) => { const x = mx + nx * dist, z = mz + nz * dist; return surfAt(x, z, my, 0.3) || (drawnTo(x, z) ? null : wayAt(x, z, my, tol)); };
      // (and 0.35 m on: a hairline crack between two triangles of one road is not its edge)
      // (near the tile's edge, a road past it goes on only if it is within SPLIT_FROM of this height: roads
      // further apart than that are split, and there is an edge between them. Taken within 1.2 m, the kerb
      // at the top of the A3's reservation bank at Guildford, 6 m from a tile's edge, had no wall down to the
      // carriageway a metre below it)
      const beyond = probe(0.08, SPLIT_FROM) || probe(0.35, SPLIT_FROM);
      if (beyond === 'solid' || (span && beyond === 'span')) continue; // a seam: the road goes on
      // under a bridge's own span the depth of its deck; elsewhere down to the road surface just past the
      // edge if there is one below it (a carriageway climbing away beside another: the wall between them
      // stands on the lower one's tarmac, and went on down through it, 173 walls across a lane in the
      // city), or else into the ground (where a ramp meets a span, its end is the abutment)
      // (a road OVERHANG or more over the one beside it overhangs it: the depth of a deck, not a wall into its lane)
      const low1 = lowerAt(x1 + nx * 0.1, z1 + nz * 0.1, y1), low2 = lowerAt(x2 + nx * 0.1, z2 + nz * 0.1, y2);
      const over = !span && Math.max(low1, low2) > -1 && Math.min(y1 - low1, y2 - low2) >= OVERHANG;
      const bot1 = span || over ? y1 - DECK_T : Math.max(-0.3, low1);
      const bot2 = span || over ? y2 - DECK_T : Math.max(-0.3, low2);
      if (y1 - bot1 > 0.02 || y2 - bot2 > 0.02) quad([x1, y1, z1], [x2, y2, z2], [x2, bot2, z2], [x1, bot1, z1], nx, 0, nz);
      // the parapet: a bridge way draws its own; none across an abutment, none where a road at this height is within 1.5 m, none for a low drop
      // (a barrier where the drop is PARAPET_FROM or more, to the ground or to the road below: on the line
      // between two roads split apart above, and along a ramp; none on a bridge, which draws its own)
      // (the drop is to the nearest road past the edge, not only one right under it: where two roads
      // are split apart, step 6, each stops 15 cm short of the line between them, and with nothing
      // found 10 cm out the drop was taken to the ground, and a metre of parapet stood on in the lanes
      // where the two came back together half a metre apart. Of the 152 walls in a lane in the city,
      // 110 were a parapet's top a metre over the road all round it.)
      // (and where the two come back together at the nose, the other one level with this or above it)
      // (asked at both its ends as well as its middle, and a little past each end: a segment of edge is 6 m
      // long, and one whose end ran into the mouth of a road joining was clear of it at its middle)
      const tX = dx / L, tZ = dz / L;
      const nextTo = (d) => surfAt(mx + nx * d, mz + nz * d, my, PARAPET_FROM) ||
        [[x1, y1, z1, -1], [x2, y2, z2, 1]].some(([ex, ey, ez, sg]) => surfAt(ex + nx * d, ez + nz * d, ey, PARAPET_FROM) || surfAt(ex + nx * d + tX * sg * 0.8, ez + nz * d + tZ * sg * 0.8, ey, PARAPET_FROM));
      const near1 = Math.max(low1, lowerAt(x1 + nx * 0.45, z1 + nz * 0.45, y1), lowerAt(x1 + nx * 0.9, z1 + nz * 0.9, y1));
      const near2 = Math.max(low2, lowerAt(x2 + nx * 0.45, z2 + nz * 0.45, y2), lowerAt(x2 + nx * 0.9, z2 + nz * 0.9, y2));
      const drop = Math.min(y1 - Math.max(0, bot1, near1), y2 - Math.max(0, bot2, near2));
      if (span || beyond || (over ? Math.min(y1, y2) : drop) < PARAPET_FROM || probe(0.6) || probe(1.5) || (!over && (nextTo(0.45) || nextTo(0.9)))) continue;
      // (on the raised road's own edge, not over the drop: past the edge may be another road's lane)
      const ox = -nx * PARAPET_T, oz = -nz * PARAPET_T, h = PARAPET_H;
      const a0 = [x1, y1, z1], b0 = [x2, y2, z2], a1 = [x1 + ox, y1, z1 + oz], b1 = [x2 + ox, y2, z2 + oz];
      const a0t = [x1, y1 + h, z1], b0t = [x2, y2 + h, z2], a1t = [x1 + ox, y1 + h, z1 + oz], b1t = [x2 + ox, y2 + h, z2 + oz];
      quad(a0, b0, b0t, a0t, nx, 0, nz);              // the face to the drop
      quad(a1, b1, b1t, a1t, -nx, 0, -nz);            // the face to the road
      quad(a0t, b0t, b1t, a1t, 0, 1, 0);              // the top
      quad(a0, a1, a1t, a0t, -dx / L, 0, -dz / L);    // its two ends
      quad(b0, b1, b1t, b0t, dx / L, 0, dz / L);
      // and the car hits it at deck level (never blocking traffic passing underneath, or intruding into a same-level lane at a ramp/roundabout flare)
      if (L < 0.5) continue;
      const pcx = (x1 + x2) / 2 + nx * (PARAPET_T * 0.5), pcz = (z1 + z2) / 2 + nz * (PARAPET_T * 0.5);
      const onSameLevelLane = (x, z, yRef) => {
        for (const w of cell.ways) {
          if (!w.pts) continue;
          const q = descOf(view, w), lim = Math.max(0.5, q.hw - 0.25);
          for (let i = 0; i < w.pts.length - 1; i++) {
            const [ax, az] = w.pts[i], [bx, bz] = w.pts[i + 1];
            if (x < Math.min(ax, bx) - lim || x > Math.max(ax, bx) + lim || z < Math.min(az, bz) - lim || z > Math.max(az, bz) + lim) continue;
            const ddx = bx - ax, ddz = bz - az, L2 = ddx * ddx + ddz * ddz;
            const u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * ddx + (z - az) * ddz) / L2)) : 0;
            if ((ax + ddx * u - x) ** 2 + (az + ddz * u - z) ** 2 > lim * lim) continue;
            const wd = w.hasDeck || w.deckH ? view.net.deckAt(w, w.cum[i] + Math.sqrt(L2) * u) : 0;
            if (Math.abs(wd - yRef) < 2.2) return true;
          }
        }
        for (const rb of cell.rbs || []) {
          const d = Math.hypot(x - rb.x, z - rb.z);
          if (d < (rb.r || 15) - 0.25 && d > Math.max(0, (rb.island || 4) + 0.25)) {
            const rws = (rb.ringWays || []).map((id) => view.ways.get(id)).filter(Boolean);
            const rbDeck = rws.length ? Math.max(...rws.map((rw) => (rw.hasDeck || rw.deckH ? view.net.deckAt(rw, view.net.sAlong(rw, x, z)) : 0))) : 0;
            if (Math.abs(rbDeck - yRef) < 2.2) return true;
          }
        }
        return false;
      };
      const g0 = groundY ? groundY(pcx, pcz) : 0;
      const c = { cx: pcx, cz: pcz, w: PARAPET_T, d: L, yaw: Math.atan2(dx, dz), carOnly: true, minY: g0 + my, maxY: g0 + my + h };
      if (!onSameLevelLane(c.cx, c.cz, my)) colliders.push(c);
    }
  }

  const tMesh = (typeof performance !== 'undefined' ? performance : Date).now();
  // ---- meshes ----
  // On a region with real hills, every ground-hugging piece (tarmac, markings, kerbs, pavement,
  // decals) is laid onto the terrain here. The ribbons are already sampled every 6 m along the way
  // (see the densify step above), so they follow the slope without being tessellated first; the
  // junction and roundabout caps are the only big flat spans, so they get split to 8 m edges.
  const drape = groundY
    ? (g) => drapeGeometry(g, groundY, Infinity)
    : (g) => g;
  const group = new THREE.Group();
  group.name = `roads ${b.tx},${b.tz} ${lod}`;
  const geos = [];
  const byMat = {};
  let tris = 0;
  // Build draped geometries first so flat markings (white, yellow, decals) can be snapped onto the
  // exact plane of the rendered tarmac triangles directly beneath them — preventing sunk or floating
  // lines on curved hills, elevated ramps, and sloped roundabouts.
  const builtGeos = new Map();
  for (const [k, gb] of Object.entries(B)) {
    if (gb.empty) continue;
    builtGeos.set(k, drape(gb.geometry()));
  }
  const builtDecals = [];
  for (const [mat, gb] of decals) {
    if (gb.empty) continue;
    builtDecals.push([mat, drape(gb.geometry()), gb.triangles]);
  }
  if (near && up.size && (builtGeos.has('white') || builtGeos.has('yellow') || builtDecals.length)) {
    const TARMAC_MAT = new Set(['asphalt', 'asphaltDark', 'trunkTop', 'streetTop', 'laneTop', 'settsTop', 'gravelTop', 'concreteTop']);
    const HC = 4, tHash = new Map(), hk = (x, z) => Math.floor(x / HC) * 100003 + Math.floor(z / HC);
    for (const [k, g] of builtGeos) {
      if (!TARMAC_MAT.has(k)) continue;
      const P = g.attributes.position.array, ix = g.index ? g.index.array : null, nt = ix ? ix.length / 3 : P.length / 9;
      for (let t = 0; t < nt; t++) {
        const i0 = (ix ? ix[t * 3] : t * 3) * 3, i1 = (ix ? ix[t * 3 + 1] : t * 3 + 1) * 3, i2 = (ix ? ix[t * 3 + 2] : t * 3 + 2) * 3;
        const ax = P[i0], ay = P[i0 + 1], az = P[i0 + 2], bx = P[i1], by = P[i1 + 1], bz = P[i1 + 2], cx2 = P[i2], cy = P[i2 + 1], cz2 = P[i2 + 2];
        // Only hash tarmac near raised roads/roundabouts (ground-only areas already drape identically onto groundY)
        if (!up.has(ck(ax, az)) && !up.has(ck(bx, bz)) && !up.has(ck(cx2, cz2))) continue;
        const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx2 - ax, vy = cy - ay, vz = cz2 - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        if (Math.abs(ny) < 0.7 * Math.hypot(nx, ny, nz)) continue;
        const tri = [ax, ay, az, bx, by, bz, cx2, cy, cz2];
        const x0 = Math.floor(Math.min(ax, bx, cx2) / HC), x1 = Math.floor(Math.max(ax, bx, cx2) / HC);
        const z0 = Math.floor(Math.min(az, bz, cz2) / HC), z1 = Math.floor(Math.max(az, bz, cz2) / HC);
        for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
          const kk = gx * 100003 + gz; let l = tHash.get(kk); if (!l) tHash.set(kk, (l = [])); l.push(tri);
        }
      }
    }
    const maxSnap = 0.65;
    const tarmacYAt = (x, z, y) => {
      const list = tHash.get(hk(x, z));
      if (!list) return null;
      let best = null, bd = maxSnap;
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        const d = (t[5] - t[8]) * (t[0] - t[6]) + (t[6] - t[3]) * (t[2] - t[8]);
        if (Math.abs(d) < 1e-12) continue;
        const u = ((t[5] - t[8]) * (x - t[6]) + (t[6] - t[3]) * (z - t[8])) / d;
        if (u < -1e-4) continue;
        const v = ((t[8] - t[2]) * (x - t[6]) + (t[0] - t[6]) * (z - t[8])) / d;
        if (v < -1e-4 || u + v > 1.0001) continue;
        const ty = u * t[1] + v * t[4] + (1 - u - v) * t[7];
        const dd = Math.abs(ty - y);
        if (dd >= maxSnap) continue;
        // Prefer the highest overlapping tarmac surface within the same level band (4 cm) so markings
        // never sink beneath an overlapping patch or roundabout cap.
        if (best == null || (Math.abs(ty - best) <= 0.04 ? ty > best : dd < bd)) { best = ty; bd = dd; }
      }
      return best;
    };
    const inMiniDome = (x, z) => {
      for (let i = 0; i < miniDomes.length; i++) {
        const md = miniDomes[i];
        if ((x - md[0]) ** 2 + (z - md[1]) ** 2 <= md[2] * md[2]) return true;
      }
      return false;
    };
    const snapGeo = (g, lift, checkDome = false) => {
      if (!tHash.size) return;
      const pos = g.attributes.position, nrm = g.attributes.normal;
      let changed = false;
      for (let i = 0; i < pos.count; i++) {
        if (nrm && nrm.getY(i) < 0.7) continue; // skip vertical faces (mini-roundabout dome skirt)
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (!up.has(ck(x, z))) continue;
        if (checkDome && inMiniDome(x, z)) continue;
        const ty = tarmacYAt(x, z, y);
        if (ty != null) { pos.setY(i, ty + lift); changed = true; }
      }
      if (changed) { pos.needsUpdate = true; g.computeBoundingSphere(); }
    };
    if (builtGeos.has('white')) snapGeo(builtGeos.get('white'), Y_MARK - Y_ROAD, true);
    if (builtGeos.has('yellow')) snapGeo(builtGeos.get('yellow'), Y_MARK - Y_ROAD, false);
    for (const [, g] of builtDecals) snapGeo(g, Y_DECAL - Y_ROAD, false);
  }
  for (const [k, gb] of Object.entries(B)) {
    const g = builtGeos.get(k);
    if (!g) continue;
    const under = k.startsWith('apron:'); // painted on the land: the surface's own material, writing no depth
    const mat = under ? underlayOf(mats[k.slice(6)] || mats.asphalt) : mats[k] || (k === 'deck' ? mats.concrete : null) || mats.asphalt;
    geos.push(g);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.castShadow = k === 'barrier' || k === 'concrete' || k === 'kerb' || k === 'deck';
    m.name = under ? 'apron' : k;
    if (under) m.renderOrder = UNDERLAY.apron;
    group.add(m);
    byMat[k] = gb.triangles;
    tris += gb.triangles;
  }
  for (const [mat, g, tCount] of builtDecals) {
    geos.push(g);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.name = 'decal';
    group.add(m);
    byMat.decal = (byMat.decal || 0) + tCount;
    tris += tCount;
  }
  for (const o of extraObjects) group.add(o);
  const ms = (typeof performance !== 'undefined' ? performance : Date).now() - t0;
  return {
    group, colliders, roads, stats: { tris, byMat, ms, ways: wayPreps.length, liftMs: tStruct - tLift, structMs: tMesh - tStruct },
    dispose() {
      for (const g of geos) g.dispose();
      for (const o of extraObjects) o.traverse?.((c) => { c.userData?.disposeCull?.(); if (c.isInstancedMesh) c.dispose(); });
      group.clear();
    },
  };
}

/** a builder entry for tiles.js's TileManager */
export function roadsBuilder(net, mats) {
  return { name: 'roads', build: (tile, lod) => buildRoadTile(net, tile, { lod, mats }) };
}

/**
 * The roads builder for the Kent world. Pass `pbr` (assets.js) for the real PBR asphalt/paving,
 * `decal(id, opts)` for signs.js marking decals and `planting(spots)` for island shrubs, or a ready
 * `mats` from makeRoadMaterials(). With `colliders` the builder registers its own oriented boxes
 * (and removes them on dispose), so the TileManager then needs no colliders of its own.
 */
export function makeRoadBuilder({ net, colliders = null, mats = null, pbr = null, decal = null, planting = null, groundY = null } = {}) {
  let m = mats;
  const materials = () => {
    if (m) return m;
    if (!pbr) console.warn('[kent roads] makeRoadBuilder: no pbr/mats given, using flat colours (pass pbr from assets.js)');
    return (m = pbr ? makeRoadMaterials({ pbr, decal, planting }) : flatRoadMaterials());
  };
  return {
    name: 'roads',
    get mats() { return materials(); },
    build(tile, lod) {
      const part = buildRoadTile(net, tile, { lod, mats: materials(), groundY });
      if (!colliders) return part;
      const handles = part.colliders.map((c) => colliders.obb(c.cx, c.cz, c.w, c.d, c.yaw || 0, c.carOnly !== false, c.minY, c.maxY));
      const inner = part.dispose;
      return { ...part, colliders: [], obbs: part.colliders, dispose() { for (const h of handles) colliders.remove(h); inner(); } };
    },
  };
}

function safeDecal(fn, id, opts) {
  try { return fn(id, opts) || null; } catch { return null; }
}

// ---------- pieces ----------

/**
 * Tarmac in the junction's material between the patch and the trimmed end of an arm of another
 * material: the arm's own carriageway as it runs, from the node out to where its own surface begins
 * (p its way's frames, sN the node's place along them).
 *
 * It was a straight piece from the patch's circle to a square end. An arm wider than the patch (the
 * patch is the size of the road with priority: a one-lane link that ends on a residential street
 * 7 m wide, Yarburgh Street in Manchester) has no chord on the circle, and outside the half circle
 * it was joined to there was bare ground the width of the road. And an arm's own tarmac ends square
 * to the road as it runs there, which at a node the road bends at is a few degrees off: a wedge of
 * ground showed between the two across half the road, up to 20 cm wide at the kerb, at one junction
 * in a hundred and twenty.
 *
 * (At a junction on a raised road, no p: the straight piece as it was, so that the patch, the caps
 * and the arms keep the edges the lift fits to each other; an arm wider than the patch gets its
 * whole width back to the node.)
 */
function capFill(J, info, a, uvWorld, p = null, sN = null) {
  if (p && sN != null) {
    const run = a.dir > 0 ? [sN, Math.min(p.len, sN + a.trim)] : [Math.max(0, sN - a.trim), sN];
    ribbonRuns(J, p.frames, (f) => f.hwL, (f) => -f.hwR, Y_ROAD, [run], uvWorld);
    return;
  }
  const hw = a.hw, R = info.R;
  const tIn = Math.sqrt(Math.max(0, R * R - hw * hw));
  const nx = a.az, nz = -a.ax;
  const P = (t, o) => [info.x + a.ax * t + nx * o, info.z + a.az * t + nz * o];
  if (hw >= R - 0.05) { J.poly([P(a.trim, hw), P(a.trim, -hw), P(0, -hw), P(0, hw)], Y_ROAD, uvWorld); return; }
  const phi = Math.atan2(hw, Math.max(0.01, tIn));
  const pts = [P(a.trim, hw), P(a.trim, -hw)];
  const n = 8;
  for (let k = 0; k <= n; k++) {
    const ang = -phi + (2 * phi * k) / n;
    pts.push(P(R * Math.cos(ang), R * Math.sin(ang)));
  }
  J.poly(pts, Y_ROAD, uvWorld);
}

/** points along a fillet's kerb arc from TA to TB (the short way round O) */
function filletArc(f) {
  const a0 = Math.atan2(f.TA[1] - f.O[1], f.TA[0] - f.O[0]);
  let da = Math.atan2(f.TB[1] - f.O[1], f.TB[0] - f.O[0]) - a0;
  while (da > Math.PI) da -= 2 * Math.PI;
  while (da < -Math.PI) da += 2 * Math.PI;
  const n = Math.max(3, Math.ceil(Math.abs(da) / (8 * DEG)));
  const pts = [];
  for (let k = 0; k <= n; k++) { const ang = a0 + (da * k) / n; pts.push([f.O[0] + Math.cos(ang) * f.rf, f.O[1] + Math.sin(ang) * f.rf]); }
  return pts;
}

/** a flat strip of width w along a polyline at height y, offset to one side (kerb tops on arcs) */
function strokeTop(batch, pts, w, y, side) {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], c = pts[i + 1];
    const dx = c[0] - a[0], dz = c[1] - a[1], L = Math.hypot(dx, dz) || 1;
    const nx = (dz / L) * side, nz = (-dx / L) * side;
    batch.quad(a, c, [c[0] + nx * w, c[1] + nz * w], [a[0] + nx * w, a[1] + nz * w], y);
  }
}

/** give-way (1003A, two broken lines) or stop line (1002.1 at STOP sign = 400 mm, 1001 at signals = 300 mm) */
function drawStopLine(W, p, sNode, dir, dist, stop, d, gore, isSignal = false) {
  if (gore) return;
  const s = sNode + dir * dist;
  if (s < 0.2 || s > p.len - 0.2) return;
  const f = frameAt(p.frames, s);
  const entryHw = dir === -1 ? f.hwL : f.hwR, exitHw = dir === -1 ? f.hwR : f.hwL;
  const sign = -dir;                       // the approaching driver's nearside is this side of the frame
  if (d.oneway && dir === 1) return;       // a one-way exit arm: nothing to give way to
  const o0 = d.oneway ? dir * exitHw : 0, o1 = sign * (entryHw - 0.1);
  if (stop) {
    transverse(W, p.frames, s, o0, o1, (isSignal ? PATTERNS.stop_line_1001 : PATTERNS.stop_line_1002_1).w, Y_MARK);
  } else {
    const g = PATTERNS.give_way_1003A;
    transverseDashes(W, p.frames, s + dir * (g.w / 2), o0 + (o1 > o0 ? 0.1 : -0.1), o1, g.w, g.mark, g.gap, Y_MARK);
    transverseDashes(W, p.frames, s + dir * (g.w * 1.5 + g.between), o0 + (o1 > o0 ? 0.1 : -0.1), o1, g.w, g.mark, g.gap, Y_MARK);
  }
  // 1009A continues the major road's edge across the exit half
  if (!d.oneway) transverseDashes(W, p.frames, s, 0, dir * (exitHw - 0.1), 0.1, PATTERNS.edge_line_1009A.mark, PATTERNS.edge_line_1009A.gap, Y_MARK);
}

/** 1023A triangle: 3.75 m long, 1.25 m base towards the line, 0.15 m sides, 0.6 m solid base band (clean mitered hollow ring) */
function giveWayTriangle(W, p, sNode, dir, dist, d) {
  // outer vertices: base towards the give-way line, apex pointing back at the approaching driver (TSRGD 1023A)
  const L = 3.75, halfB = 0.625, band = 0.6, sideW = 0.15;
  const sBase = sNode + dir * (dist + 2.4);
  const sApex = sNode + dir * (dist + 2.4 + L);
  if (Math.min(sBase, sApex) < 0.3 || Math.max(sBase, sApex) > p.len - 0.3) return;
  const fBase = frameAt(p.frames, sBase);
  const fBand = frameAt(p.frames, sBase + dir * band);
  const fApex = frameAt(p.frames, sApex);
  const entryHw = dir === -1 ? fBase.hwL : fBase.hwR;
  const lane = d.oneway ? 0 : -dir * entryHw / 2;
  // exact inner triangle inset: perpendicular side thickness `sideW` -> lateral inset = sideW * hypot(L, halfB) / L
  const latInset = (sideW * Math.hypot(L, halfB)) / L;
  const innerApexBack = (latInset * L) / halfB; // distance from outer apex back to inner apex
  const fInnerApex = frameAt(p.frames, sApex - dir * innerApexBack);
  const wAtBandOuter = halfB * (1 - band / L);
  const wAtBandInner = Math.max(0.02, wAtBandOuter - latInset);
  const oBL = offsetPt(fBase, lane + halfB), oBR = offsetPt(fBase, lane - halfB);
  const oML = offsetPt(fBand, lane + wAtBandOuter), oMR = offsetPt(fBand, lane - wAtBandOuter);
  const iML = offsetPt(fBand, lane + wAtBandInner), iMR = offsetPt(fBand, lane - wAtBandInner);
  const oAp = offsetPt(fApex, lane), iAp = offsetPt(fInnerApex, lane);
  // solid 0.6 m base band + two clean mitered legs meeting at a crisp point
  W.quad(oBL, oBR, oMR, oML, Y_MARK);
  W.quad(oML, iML, iAp, oAp, Y_MARK);
  W.quad(iMR, oMR, oAp, iAp, Y_MARK);
}

/** lane arrows from OSM turn:lanes, two per lane before a stop line at sLine (approach travelling in dirT) */
function laneArrowsFor(p, d, sLine, dirT, turnLanes, laneArrow) {
  const lanes = turnLanes.length;
  const laneW = d.fwdW / lanes;
  for (let k = 0; k < lanes; k++) {
    const turns = turnLanes[k] || [];
    const has = (t) => turns.includes(t);
    const kind = has('left') && has('right') ? 'left_right' : has('left') && (has('through') || !turns.length) ? 'ahead_left' : has('right') && (has('through') || !turns.length) ? 'ahead_right' : has('left') ? 'left' : has('right') ? 'right' : 'ahead';
    const o = d.hw - laneW * (k + 0.5);   // forward lanes count from the way's left edge
    for (const back of [8, 30]) {
      const f = frameAt(p.frames, sLine - dirT * back);
      const pt = offsetPt(f, o);
      laneArrow(kind, d.limit, pt[0], pt[1], dirT * f.tx, dirT * f.tz);
    }
  }
}

/** zebra / signal crossing markings across a way at arc length s */
function drawCrossing(W, p, s, type) {
  const F = p.frames, f = frameAt(F, s), d = p.d;
  const depth = type === 'zebra' ? 3.0 : 2.8, Z = PATTERNS.zigzag_1001;
  const signal = type === 'pelican' || type === 'puffin' || type === 'toucan' || type === 'signals';
  if (type !== 'zebra' && !signal) return;
  if (type === 'zebra') {
    // TSRGD 1001.3: 600 mm white stripes at 1.2 m pitch, symmetrically centred across the carriageway
    const span = f.hwL + f.hwR - 0.6;
    const count = Math.max(2, Math.floor(span / 1.2) + 1);
    const mid = (f.hwL - f.hwR) / 2;
    const start = mid - ((count - 1) * 1.2) / 2;
    for (let k = 0; k < count; k++) stripAlong(W, F, s - depth / 2, s + depth / 2, start + k * 1.2, 0.6, Y_MARK);
  } else {
    for (const side of [-1, 1]) { const q = frameAt(F, s + side * depth / 2); transverse(W, F, q.s, -q.hwR + 0.1, q.hwL - 0.1, 0.1, Y_MARK); }
  }
  const lineOff = depth / 2 + (type === 'zebra' ? 1.6 : 2.0);
  for (const dirT of d.oneway ? [1] : [1, -1]) {
    // give-way / stop line across the approach half (driver's left of travel is the frame's left for dirT = +1)
    const sl = s - dirT * lineOff, q = frameAt(F, sl); // (the width the road is at the line: on a flare or by a split, not what it is at the crossing)
    const o1 = dirT > 0 ? q.hwL - 0.1 : -(q.hwR - 0.1);
    if (type === 'zebra') transverseDashes(W, F, sl, d.oneway ? -(q.hwR - 0.1) : 0, o1, PATTERNS.zebra_give_way.w, 0.5, 0.5, Y_MARK);
    else transverse(W, F, sl, d.oneway ? -(q.hwR - 0.1) : 0, o1, PATTERNS.stop_line_1001.w, Y_MARK);
  }
  // zig-zags on both kerbs (and the centre on wide roads), both approaches, from the line outward
  // (each along its own edge as the edge runs: laid at the offset the edge had at the crossing, a
  // zig-zag by a split or on a flare ran off across the other carriageway or out over the kerb)
  const offs = [(q) => q.hwL - 0.4, (q) => -(q.hwR - 0.4)];
  if (d.width > 6 && !d.oneway) offs.push(d.centreOff);
  for (const o of offs) for (const dirZ of [-1, 1]) {
    const s0 = s + dirZ * lineOff;
    if (s0 + dirZ * Z.n * Z.markLen < 0 || s0 + dirZ * Z.n * Z.markLen > p.len) continue;
    zigzag(W, F, s0, dirZ, o, Z.amp, Y_MARK, Z.n, Z.markLen, Z.w);
  }
}

/** slip-road taper between the link's offside edge and the main carriageway's nearside edge */
function drawGore(view, info, batch, inBox, uvWorld) {
  const { link, kindG, mainWay } = info.gore;
  const pl = prepWay(view, link.way), pm = prepWay(view, mainWay);
  const sL = pl.nodeS.get(info.id), sM = pm.nodeS.get(info.id);
  if (sL == null || sM == null) return;
  const mainTrack = edgeTrack(pm, sM, kindG === 'merge' ? -1 : 1, 1, GORE_LEN + 10, 2);
  const L = [], M = [];
  for (let t = 0; t <= GORE_LEN; t += 3) {
    const f = frameAt(pl.frames, sL + link.dir * t);
    const pt = offsetPt(f, -f.hwR);
    const q = nearestOn(mainTrack, pt[0], pt[1]);
    if (!q || q.dist > 14) break;
    L.push(pt); M.push([q.x, q.z]);
  }
  if (L.length < 2) return;
  const A = batch(info.matKey), W = batch('white');
  for (let i = 0; i < L.length - 1; i++) A.quad(L[i], L[i + 1], M[i + 1], M[i], Y_ROAD, uvWorld);
  const len = (L.length - 1) * 3;
  const at = (arr) => (t) => { const k = Math.min(arr.length - 1, Math.max(0, t * (arr.length - 1))); const i = Math.floor(k), u = k - i; const a = arr[i], b = arr[Math.min(arr.length - 1, i + 1)]; return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]; };
  // boundary lines inset into the gore, chevrons with the apex towards the driver
  const inset = (E, O, k) => (t) => { const e = E(t), o = O(t); const dx = o[0] - e[0], dz = o[1] - e[1], d = Math.hypot(dx, dz) || 1; return [e[0] + dx / d * k, e[1] + dz / d * k]; };
  const Lf = at(L), Mf = at(M);
  hatch(W, inset(Lf, Mf, 0.15), inset(Mf, Lf, 0.15), len, Y_MARK, { spacing: 1e9, w: 0.15, boundary: { w: 0.2, solid: true }, steps: L.length * 2 });
  chevrons(W, inset(Lf, Mf, 0.5), inset(Mf, Lf, 0.5), len, Y_MARK, { spacing: 6, stroke: 0.45, upstreamSign: kindG === 'merge' ? -1 : 1 });
  // 1010 broken edge line along the main carriageway across the gore instead of the solid edge line
  const Mi = M.map((q, i) => { const l = L[i]; const dx = l[0] - q[0], dz = l[1] - q[1], dd = Math.hypot(dx, dz) || 1; return [q[0] + dx / dd * 0.3, q[1] + dz / dd * 0.3]; });
  strokePolyline(W, Mi, 0.2, Y_MARK, PATTERNS.edge_broken_1010);
  void inBox;
}

/** samples [{x, z, t}] along an edge of a way from s0 in direction dir on side (+1 left) */
function edgeTrack(p, s0, dir, side, maxLen, step = 2) {
  const out = [];
  for (let t = 0; t <= maxLen; t += step) {
    const s = s0 + dir * t;
    if (s < 0 || s > p.len) break;
    const f = frameAt(p.frames, s);
    const pt = offsetPt(f, side * (side > 0 ? f.hwL : f.hwR));
    out.push({ x: pt[0], z: pt[1], t, tx: f.tx, tz: f.tz });
  }
  return out;
}
function nearestOn(track, x, z) {
  let best = null, bd = Infinity;
  for (let i = 0; i < track.length - 1; i++) {
    const a = track[i], b = track[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz;
    const u = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2)) : 0;
    const px = a.x + dx * u, pz = a.z + dz * u;
    const dd = (px - x) ** 2 + (pz - z) ** 2;
    if (dd < bd) { bd = dd; best = { x: px, z: pz, t: a.t + (b.t - a.t) * u, tx: a.tx, tz: a.tz, i }; }
  }
  if (best) best.dist = Math.sqrt(bd);
  return best;
}

/** mini-roundabout: patch, white dome, three clockwise arrows, 1003.3 marks on every arm, SLOW on the approaches */
function drawMini(view, info, batch, laneArrow, wordDecal, uvWorld, miniDomes = null) {
  if (info.arms.length < 3) return;
  const Rm = Math.max(...info.arms.map((a) => a.hw)) + 2.0;
  const J = batch(info.matKey), W = batch('white');
  if (info.kind !== 'junction' && info.kind !== 'step') J.disc(info.x, info.z, Rm, Y_ROAD, 36, uvWorld);
  // scale dome and arrow ring to fit narrower residential junctions neatly inside the tarmac
  const rDisc = Math.min(1.6, Rm * 0.34);
  if (miniDomes) miniDomes.push([info.x, info.z, rDisc + 0.05]);
  W.disc(info.x, info.z, rDisc, 0.1, 28);
  const ring = [];
  for (let i = 0; i <= 28; i++) { const a = (i / 28) * Math.PI * 2; ring.push([info.x + Math.cos(a) * rDisc, info.z + Math.sin(a) * rDisc]); }
  W.wall(ring, Y_ROAD, 0.1, -1);
  // three arrows around the dome, clockwise on the map (atan2(z, x) increasing)
  const rArrow = Math.min(3.0, Math.max(rDisc + 0.85, Rm * 0.62));
  for (let k = 0; k < 3; k++) curvedArrow(W, info.x, info.z, rArrow, k * (2 * Math.PI / 3) + 0.3, 1.0, 0.28, Y_MARK, 0.78);
  const g = PATTERNS.mini_roundabout_give_way_1003_3;
  for (const a of info.arms) {
    const p = prepWay(view, a.way);
    const sN = p.nodeS.get(info.id);
    if (sN == null) continue;
    const s = sN + a.dir * (Rm + 0.3);
    const f = frameAt(p.frames, s);
    const entryHw = a.dir === -1 ? f.hwL : f.hwR;
    if (a.d.oneway && a.dir === 1) continue;
    transverseDashes(W, p.frames, s, a.d.oneway ? a.dir * (a.dir === -1 ? f.hwR : f.hwL) : 0, -a.dir * (entryHw - 0.1), g.w, g.mark, g.gap, Y_MARK);
    // SLOW on the approach lane
    const fs = frameAt(p.frames, sN + a.dir * (Rm + 14));
    if (Math.abs(fs.s - sN) > Rm + 10) {
      const o = a.d.oneway ? 0 : -a.dir * entryHw / 2;
      const pt = offsetPt(fs, o);
      wordDecal('slow_1024', 'SLOW', a.d.limit, pt[0], pt[1], -a.dir * fs.tx, -a.dir * fs.tz);
    }
  }
  void laneArrow;
}

/**
 * A roundabout from its record: the OSM ring line is the OUTER edge of the circulatory carriageway,
 * which is the annulus [island, r] (net.js puts ring lane k at r - (k - 0.5) * laneW). Draws the
 * annulus, concentric lane lines, the kerbed central island, the outer kerb and pavement arcs
 * between the arms, the arm caps, entry give-way lines, splitter islands with hatching, approach
 * lane lines, lane arrows and destinations. Arm ribbons were trimmed at r + 0.3 by wayCuts().
 */
function drawRoundabout(view, rb, { batch, near, obb, laneArrow, wordDecal, uvWorld, mats, extraObjects, roads, groundY = null, mark = null }) {
  const cx = rb.x, cz = rb.z, r = num(rb.r, 15), lanes = Math.max(1, num(rb.lanes, 1));
  const laneW = num(rb.laneW, r < 12 ? LW_RING_SMALL : LW);
  const island = Math.max(1.5, Math.min(r - 3, num(rb.island, r - lanes * laneW)));
  const limit = num(rb.limit, 30);
  const TAU = Math.PI * 2;
  const ringWays = (rb.ringWays || []).map((id) => view.ways.get(id)).filter(Boolean);
  const matKey = ringWays.length ? descOf(view, ringWays[0]).mat : 'asphalt';
  const paveRing = ringWays.some((w) => descOf(view, w).pave);
  const segs = Math.max(64, Math.round(r * 6));
  const P = (rad, a) => [cx + Math.cos(a) * rad, cz + Math.sin(a) * rad];
  const angleOf = (q) => Math.atan2(q[1] - cz, q[0] - cx);
  const arcPts = (rad, a0, a1) => { const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / (TAU / segs))); const out = []; for (let k = 0; k <= n; k++) out.push(P(rad, a0 + ((a1 - a0) * k) / n)); return out; };
  // ---- carriageway + island (both lods) ----
  // Subdivide radially into concentric bands so sloped/elevated roundabouts drape cleanly without diagonal creases.
  const radBands = Math.max(2, lanes * 2);
  const ringBatch = batch(matKey);
  for (let b = 0; b < radBands; b++) {
    const r0 = island + ((r - island) * b) / radBands;
    const r1 = island + ((r - island) * (b + 1)) / radBands;
    ringBatch.ring(cx, cz, r0, r1, 0, TAU, Y_ROAD, segs, uvWorld);
  }
  const mid = (island + r) / 2, circle = [];
  for (let k = 0; k < 24; k++) { const q = P(mid, (k / 24) * TAU); circle.push(new THREE.Vector3(q[0], 0, q[1])); }
  roads.push({ points: circle, width: r - island, closed: true });
  batch('grass').disc(cx, cz, island, 0.14, segs, uvWorld);
  if (island >= 2) {
    const rbDeck = ringWays.length && view.net.deckAt
      ? ringWays.reduce((m, rw) => Math.max(m, rw.hasDeck || rw.deckH ? view.net.deckAt(rw, rw.len * 0.5) : 0), 0)
      : 0;
    const g0 = groundY ? groundY(cx, cz) : 0;
    const minY = g0 + rbDeck, maxY = g0 + rbDeck + 1.5;
    obb(cx, cz, island * 1.32, island * 1.32, 0, true, null, minY, maxY);
    // rotated pair forms an octagonal collider on larger islands while staying 100% inside the kerb
    if (island >= 4) obb(cx, cz, island * 1.32, island * 1.32, Math.PI / 4, true, null, minY, maxY);
  }
  if (near) {
    const K = batch('kerb');
    K.ring(cx, cz, island - KERB_W, island, 0, TAU, KERB_H + 0.02, segs);
    K.wall(arcPts(island, 0, TAU), Y_ROAD, KERB_H + 0.02, 1);
    if (island >= 8 && mats.planting) {
      const spots = [];
      const n = Math.max(6, Math.round(island));
      // the island is draped on the hill, so the shrubs are planted on the ground under each one
      const gAt = (x, z) => (groundY ? groundY(x, z) : 0);
      for (let i = 0; i < n; i++) { const a = (i / n) * TAU + island * 0.37; const sx = cx + Math.cos(a) * island * 0.55, sz = cz + Math.sin(a) * island * 0.55; spots.push({ x: sx, z: sz, y: 0.14 + gAt(sx, sz), scale: 0.9 + 0.3 * ((i * 7) % 3) / 3, rot: a }); }
      spots.push({ x: cx, z: cz, y: 0.14 + gAt(cx, cz), scale: 1.3, rot: 0 });
      const o = mats.planting(spots);
      if (o) extraObjects.push(o);
    }
  }
  if (!near) return;
  const W = batch('white');
  // ---- circulating lane lines: 1004 pattern on concentric circles ----
  for (let k = 1; k < lanes; k++) {
    const rk = r - k * laneW, pat = hazardPattern(limit);
    for (const [m0, m1] of marks(0, TAU * rk, pat, 0)) W.ring(cx, cz, rk - pat.w / 2, rk + pat.w / 2, m0 / rk, m1 / rk, Y_MARK, Math.max(6, Math.ceil((m1 - m0) / 0.8)));
  }
  // ---- arms (ringTarmac: each with its cap and bell mouths; the ring's kerb and footway run
  // everywhere but where that tarmac is, ringEdgeRuns) ----
  const { arms, kerbRuns, paveRuns } = ringEdgeRuns(view, rb);
  const sense = rb.sense || 1;
  const K = batch('kerb');
  const ringHighStreet = ringWays.some((w) => w.dress === 'high-street') || arms.some((a) => a.p.way.dress === 'high-street');
  const ringPaveMat = ringHighStreet ? 'pavingBlock' : 'paving';
  for (const [a0, a1] of kerbRuns) {
    K.ring(cx, cz, r, r + KERB_W, a0, a1, KERB_H);
    K.wall(arcPts(r, a0, a1), Y_ROAD, KERB_H, -1);
    if (!paveRing) K.wall(arcPts(r + KERB_W, a0, a1), -0.13, KERB_H, 1);
  }
  if (paveRing) {
    const P = batch(ringPaveMat);
    for (const [a0, a1] of paveRuns) {
      P.ring(cx, cz, r + KERB_W, r + KERB_W + PAVE_W, a0, a1, Y_PAVE, null, uvWorld);
      P.wall(arcPts(r + KERB_W + PAVE_W, a0, a1), 0, Y_PAVE, 1);
    }
  }
  for (const a of arms) {
    const { p, d, dir, sN, trim, fe } = a;
    // cap between the arm's trimmed end and the ring's outer edge (out to where each of its edges
    // reaches the ring: its kerb runs that far), in the arm's own surface: the ring's, it was a slab
    // of another shade across the arm's end, square to the arm and at an angle to everything else;
    // now the only seam is the circle itself
    if (a.cap.length >= 3) batch(d.mat).poly(a.cap, Y_ROAD, uvWorld);
    // the bell mouths: tarmac from the square corner out to the curve, a kerb round it and the footway behind
    for (const { F, arc } of a.fans) {
      // (lifted between the arm's height along its edge and the ring's along the ring: liftOf)
      mark?.({ fil: F, fp: p, rb }); // (fp, not p: an owner with a p is lifted as that way)
      batch(d.mat).fan(F.P0, arc, Y_ROAD, uvWorld);
      if (!near || !(d.pave || paveRing)) { mark?.({ rb }); continue; }
      const K = batch('kerb'), mid = arc[arc.length >> 1], nxt = arc[(arc.length >> 1) + 1] || arc[(arc.length >> 1) - 1];
      // (the kerb's top on the side of the curve away from the road: towards its centre)
      const ex = nxt[0] - mid[0], ez = nxt[1] - mid[1], toO = ((F.O[0] - mid[0]) * ez - (F.O[1] - mid[1]) * ex) * (arc[(arc.length >> 1) + 1] ? 1 : -1);
      strokeTop(K, arc, KERB_W, KERB_H, toO > 0 ? 1 : -1);
      K.wall(arc, Y_ROAD, KERB_H, -1);
      K.wall(arc.slice().reverse(), Y_ROAD, KERB_H, -1);
      if (F.rf > KERB_W + PAVE_W + 0.2) {
        const b0 = Math.atan2(F.TA[1] - F.O[1], F.TA[0] - F.O[0]);
        let db = Math.atan2(F.TB[1] - F.O[1], F.TB[0] - F.O[0]) - b0; while (db > Math.PI) db -= TAU; while (db < -Math.PI) db += TAU;
        const filPaveMat = (p.way.dress === 'high-street' || ringHighStreet) ? 'pavingBlock' : 'paving';
        batch(filPaveMat).ring(F.O[0], F.O[1], F.rf - KERB_W - PAVE_W, F.rf - KERB_W, Math.min(b0, b0 + db), Math.max(b0, b0 + db), Y_PAVE, null, uvWorld);
      }
      mark?.({ rb });
    }
    if (!a.isEntry) continue;
    // entry give-way line 1003.1 along the ring's outer edge: full carriageway width on one-way
    // entries (duals / slips), or entry half on two-way roads
    const entryHw = dir === -1 ? fe.hwL : fe.hwR;
    const E0 = d.oneway ? offsetPt(fe, fe.hwL) : [fe.x, fe.z];
    const E1 = d.oneway ? offsetPt(fe, -fe.hwR) : offsetPt(fe, -dir * entryHw);
    const a0 = angleOf(E0);
    let dE = angleOf(E1) - a0; while (dE > Math.PI) dE -= TAU; while (dE < -Math.PI) dE += TAU;
    const g = PATTERNS.roundabout_give_way_1003_1;
    const w = limit >= 50 ? 0.3 : g.w, rl = r - w / 2 - 0.05;
    const e0 = Math.min(a0, a0 + dE), e1 = Math.max(a0, a0 + dE);
    for (const [m0, m1] of marks(e0 * rl, e1 * rl, { mark: g.mark, gap: g.gap, w }, a0 * rl)) W.ring(cx, cz, rl - w / 2, rl + w / 2, m0 / rl, m1 / rl, Y_MARK, Math.max(3, Math.ceil((m1 - m0) / 0.4)));
    // Arm approach markings (splitter islands, flare lane lines, lane arrows, destination words) extend
    // 10-50 m down the arm, so lift them with the arm's own deck height rather than the ring's.
    mark?.({ p });
    // splitter island / ghost island on two-way arms
    const entrySign = -dir;
    if (a.wMax > 0) {
      const s0 = sN + dir * (trim + 0.6), Ls = a.Ls;
      const wH = (t) => a.wMax * Math.max(0, 1 - t);
      const Lf = (t) => offsetPt(frameAt(p.frames, s0 + dir * t * Ls), wH(t)), Rf = (t) => offsetPt(frameAt(p.frames, s0 + dir * t * Ls), -wH(t));
      hatch(W, Lf, Rf, Ls, Y_MARK, { spacing: 2.0, w: 0.15, boundary: { w: 0.15, solid: true }, steps: 24 });
      if (a.splitter) {
        const Kb = batch('kerb');
        const outline = [];
        const n = 12;
        const sk = (k) => 0.4 + ((Ls * 0.72 - 0.4) * k) / n;
        for (let k = 0; k <= n; k++) outline.push(offsetPt(frameAt(p.frames, s0 + dir * sk(k)), Math.max(0.05, wH(sk(k) / Ls) - 0.45)));
        for (let k = n; k >= 0; k--) outline.push(offsetPt(frameAt(p.frames, s0 + dir * sk(k)), -Math.max(0.05, wH(sk(k) / Ls) - 0.45)));
        Kb.poly(outline, KERB_H + 0.01, uvWorld);
        const loop = [...outline, outline[0]];
        Kb.wall(loop, Y_ROAD, KERB_H + 0.01, 1);
        Kb.wall(loop.slice().reverse(), Y_ROAD, KERB_H + 0.01, 1);
        const fm = frameAt(p.frames, s0 + dir * Ls * 0.33);
        const spDeck = view.net.deckAt && (p.way.hasDeck || p.way.deckH) ? view.net.deckAt(p.way, (fm.s * p.way.len) / p.len) : 0;
        const sg0 = groundY ? groundY(fm.x, fm.z) : 0;
        obb(fm.x, fm.z, Math.max(0.3, 2 * (a.wMax - 0.65) * 0.5), Ls * 0.48, Math.atan2(dir * fm.tx, dir * fm.tz), true, null, sg0 + spDeck, sg0 + spDeck + 1.0);
      }
      // lane lines between the entry lanes over the flare
      if (a.markLanes >= 2) {
        const sLine = sN + dir * trim, sFar = sN + dir * FLARE_LEN;
        for (let k = 1; k < a.markLanes; k++) {
          const off = (f) => {
            const t = Math.abs(f.s - s0) / Ls;
            const inner = wH(Math.min(1, Math.max(0, t))) + 0.3;
            const hw = dir === -1 ? f.hwL : f.hwR;
            return entrySign * (inner + ((hw - inner) * k) / a.markLanes);
          };
          dashesAlong(W, p.frames, Math.min(sLine, sFar), Math.max(sLine, sFar), hazardPattern(limit), off, sLine, Y_MARK);
        }
      }
    }
    // lane arrows and destinations on 2-3 lane entries (arrow farther, legend nearer the line)
    if (a.markLanes >= 2) {
      const kinds = a.markLanes === 2 ? ['ahead_left', 'ahead_right'] : ['ahead_left', 'ahead', 'right'];
      const sLine = sN + dir * trim;
      const dests = exitDestinations(rb, a, sense);
      const laneCentre = (back, k) => {
        const f = frameAt(p.frames, sLine + dir * back);
        const hw = dir === -1 ? f.hwL : f.hwR;
        const inner = a.wMax ? a.wMax * Math.max(0, 1 - (back - 0.6) / a.Ls) + 0.3 : 0;
        // lane 0 = nearside (kerb side): one-way counts from the way's left edge, two-way from the kerb inward
        const o = d.oneway ? f.hwL - ((f.hwL + f.hwR) * (k + 0.5)) / a.markLanes : entrySign * (inner + ((hw - inner) * (a.markLanes - k - 0.5)) / a.markLanes);
        // (ok: the way reaches that far back, and is as wide there as its lanes. An arm shorter than
        // 50 m had its far arrows painted at its other end, and one that has only just parted from
        // the other carriageway is a lane wide where two arrows were laid side by side.)
        const sA = sLine + dir * back, ok = sA > 1.5 && sA < p.len - 1.5 && (!d.oneway || f.hwL + f.hwR >= d.width - 0.3);
        return { f, pt: offsetPt(f, o), laneW: d.oneway ? (f.hwL + f.hwR) / a.markLanes : (hw - inner) / a.markLanes, ok };
      };
      for (let k = 0; k < a.markLanes; k++) {
        for (const back of [20, 50]) {
          const { f, pt, ok } = laneCentre(back, k);
          if (ok) laneArrow(kinds[k] || 'ahead', limit, pt[0], pt[1], -dir * f.tx, -dir * f.tz);
        }
        const text = dests[k];
        if (text && laneCentre(12, k).ok) {
          const { f, pt, laneW } = laneCentre(12, k);
          wordDecal('lane_destination_1035', text, limit, pt[0], pt[1], -dir * f.tx, -dir * f.tz, laneW - 0.6);
        }
      }
    }
    mark?.({ rb });
  }
  // dual arms: flush hatched tarmac gore between unpaved, non-dual one-way entry/exit pairs only.
  // Paved split approaches already have a kerbed/paved splitter island and dual carriageways already
  // have a kerbed grass reservation — painting white hatching over grass or paving looked broken.
  for (const { entry: a, L, R, mouth } of ringTarmac(view, rb).gores) {
    mark?.({ p: a.p });
    const A = batch(a.d.mat); // (the arms' surface, as the caps: one piece with them)
    for (let i = 0; i < L.length - 1; i++) A.quad(L[i], L[i + 1], R[i + 1], R[i], Y_ROAD, uvWorld);
    if (mouth.length >= 3) A.poly(mouth, Y_ROAD, uvWorld);
    const at = (arr) => (t) => { const k = Math.min(arr.length - 1, Math.max(0, t * (arr.length - 1))); const i = Math.floor(k), u = k - i; const p0 = arr[i], p1 = arr[Math.min(arr.length - 1, i + 1)]; return [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u]; };
    const inset = (E, O, k) => (t) => { const e = E(t), o = O(t); const dx = o[0] - e[0], dz = o[1] - e[1], dd = Math.hypot(dx, dz) || 1; return [e[0] + (dx / dd) * k, e[1] + (dz / dd) * k]; };
    const Lf = at(L), Rf = at(R);
    hatch(W, inset(Lf, Rf, 0.15), inset(Rf, Lf, 0.15), (L.length - 1) * 2, Y_MARK, { spacing: 2.0, w: 0.15, boundary: { w: 0.15, solid: true }, steps: L.length * 2 });
    mark?.({ rb });
  }
}

/** destination words for the entry lanes of an arm: first exit on the left lane, the far exit on the right */
function exitDestinations(rb, arm, sense) {
  const list = (rb.arms || []).filter((x) => x.exit !== false && x.node !== arm.nid && x.dest);
  if (!list.length || !arm.data) return [];
  const rel = (x) => (((x.bearing - arm.data.bearing) * sense) % 360 + 360) % 360;
  const exits = list.map((x) => ({ x, rel: rel(x) })).filter((e) => e.rel > 15 && e.rel < 345).sort((p, q) => p.rel - q.rel);
  if (!exits.length) return [];
  const clean = (t) => String(t).toUpperCase().replace(/[^A-Z0-9' ]/g, '').slice(0, 10);
  const first = clean(exits[0].x.dest), last = clean(exits[exits.length - 1].x.dest);
  if (arm.entryLanes === 2) return [first, last !== first ? last : null];
  const mid = exits[Math.floor(exits.length / 2)];
  return [first, mid ? clean(mid.x.dest) : null, last !== first ? last : null];
}

/** the opposite carriageway of a dual one-way way, if it is in this tile cell */
function findPartner(view, cell, p) {
  const d = p.d;
  const key = d.ref || d.name;
  if (!key) return null;
  const mid = p.frames[Math.floor(p.frames.length / 2)];
  let best = null, bd = 30;
  for (const w of cell.ways) {
    if (w === p.way) continue;
    const q = descOf(view, w);
    if (!q.dual || (q.ref || q.name) !== key) continue;
    const qp = prepWay(view, w);
    const near = sNearest(qp, mid.x, mid.z);
    if (near.dist > 30 || near.dist < 3) continue;
    const f = frameAt(qp.frames, near.s);
    if (f.tx * mid.tx + f.tz * mid.tz > -0.3) continue;            // must run the other way
    if ((f.x - mid.x) * mid.nx + (f.z - mid.z) * mid.nz > 0) continue; // and lie on our right
    if (near.dist < bd) { bd = near.dist; best = qp; }
  }
  return best;
}

/** grass central reservation between two carriageways' offside edges, with kerbs and a steel barrier on trunk roads */
function drawReservation(p, partner, { batch, near, inBox, obbAlong, uvWorld, trunk, rbs = [], net = null, onOtherRoad = null }) {
  const trimBounds = (wp) => {
    let a0 = 0, a1 = wp.len;
    for (const arm of wp.ringArms || []) {
      if (arm.sN < wp.len * 0.5) a0 = Math.max(a0, arm.sN + arm.trim);
      else a1 = Math.min(a1, arm.sN - arm.trim);
    }
    return [a0, a1];
  };
  const [s0, s1] = trimBounds(p);
  const [ps0, ps1] = trimBounds(partner);
  if (s1 <= s0 + 1 || ps1 <= ps0 + 1) return;
  const track = edgeTrack(partner, ps0, 1, -1, ps1, 3);
  const inRb = (x, z, sP) => {
    for (const rb of rbs) {
      if (Math.hypot(x - rb.x, z - rb.z) >= num(rb.r, 15) + 0.6) continue;
      const dp = p.way.hasDeck && net?.deckAt ? net.deckAt(p.way, sP) : 0;
      const dr = rb.deckProfile && net?.rbDeckAt ? net.rbDeckAt(rb, x, z) : 0;
      if (Math.abs(dp - dr) < 2.2) return true;
    }
    return false;
  };
  const G = batch('grass');
  const A = [], Bp = [], mids = [];
  let run = [];
  const flush = () => {
    if (run.length < 2) { run = []; return; }
    for (let i = 0; i < run.length - 1; i++) {
      const [a0, b0] = run[i], [a1, b1] = run[i + 1];
      G.quad(a0, a1, b1, b0, 0.05, uvWorld);
    }
    if (near) {
      const K = batch('kerb');
      const ea = run.map((r) => r[0]), eb = run.map((r) => r[1]);
      K.wall(ea, Y_ROAD, 0.1, -1); strokeTop(K, ea, KERB_W, 0.1, -1);
      K.wall(eb, Y_ROAD, 0.1, 1); strokeTop(K, eb, KERB_W, 0.1, 1);
      const gapOK = run.every((r) => Math.hypot(r[1][0] - r[0][0], r[1][1] - r[0][1]) >= 1.5);
      if (trunk && gapOK) {
        const Bm = batch('barrier');
        const m = run.map((r) => [(r[0][0] + r[1][0]) / 2, (r[0][1] + r[1][1]) / 2]);
        for (let i = 0; i < m.length - 1; i++) {
          const dx = m[i + 1][0] - m[i][0], dz = m[i + 1][1] - m[i][1], L = Math.hypot(dx, dz);
          // a slim Armco rail at ~0.6 m with thin posts behind it, not a chunky elevated beam
          Bm.box((m[i][0] + m[i + 1][0]) / 2, 0.5, (m[i][1] + m[i + 1][1]) / 2, 0.12, 0.26, L + 0.02, Math.atan2(dx, dz));
          for (let t = 1.6; t < L; t += 3.2) Bm.box(m[i][0] + dx * t / L, 0, m[i][1] + dz * t / L, 0.08, 0.6, 0.08, Math.atan2(dx, dz));
        }
        obbAlong(m, 0.5, true);
      }
    }
    run = [];
  };
  for (const f of p.frames) {
    if (!inBox(f.x, f.z) || f.s < s0 - 0.1 || f.s > s1 + 0.1) { flush(); continue; }
    const a = offsetPt(f, -f.hwR);
    const q = nearestOn(track, a[0], a[1]);
    const ok = q && q.dist < 32 && q.dist > 0.4 && (q.tx * f.tx + q.tz * f.tz) < -0.3 && ((q.x - f.x) * f.nx + (q.z - f.z) * f.nz) < 0;
    if (!ok || inRb(a[0], a[1], f.s) || inRb(q.x, q.z, f.s) || inRb((a[0] + q.x) * 0.5, (a[1] + q.z) * 0.5, f.s)) { flush(); continue; }
    if (onOtherRoad) {
      const dp = p.way.hasDeck && net?.deckAt ? net.deckAt(p.way, f.s) : 0;
      if (onOtherRoad(a[0], a[1], dp) || onOtherRoad(q.x, q.z, dp) || onOtherRoad((a[0] + q.x) * 0.5, (a[1] + q.z) * 0.5, dp)) { flush(); continue; }
    }
    run.push([a, [q.x, q.z]]);
  }
  flush();
  void A; void Bp; void mids;
}

/** internals for node tests (tools/ and the lab); not part of the tile API */
export const _internals = { descOf, prepWay, nodeInfo, wayCuts, findPartner, ringArm, ringTarmac, ringEdgeRuns };
