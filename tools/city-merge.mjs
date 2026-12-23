// node tools/city-merge.mjs: bake Driving City (tools/driving-city.mjs) into public/assets/city/region.json.
//
// Each area's baked region.json is cropped (optionally), moved to its place, and given its own node-id
// range: region-data.mjs numbers nodes from 1 in every region, so they would collide. Kent keeps its own
// ids, because its hand-made test pools (kent/test-routes.js) name Kent nodes. Way ids are OSM ids and
// stay as they are; a way cut by a crop, a synthetic way, and the link roads get fresh negative ids.
// Every record that names a node or a way (rings, lights, crossings, calming, level crossings) is
// carried across with it. The hills are one grid over the whole city: each area's own heights inside
// it, and a smooth fill across the country between, so a link road climbs gently from one to the next.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CITY } from './driving-city.mjs';
import { groundHeight } from '../src/worlds/ground.js';
import { clearBuildings } from './building-clearance.mjs';
import { findNarrow } from './narrow-streets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, `public/assets/${id}/region.json`), 'utf8'));
const hypot = Math.hypot;
const RANK = { motorway: 9, trunk: 8, primary: 7, secondary: 6, tertiary: 5, unclassified: 4, residential: 3, living_street: 2, service: 1 };

let nextWayId = -3_000_000_000; // fresh ids for cut pieces and link roads, clear of anything OSM or a bake uses
const usedWays = new Set();
const wayId = (id) => { if (id > 0 && !usedWays.has(id)) { usedWays.add(id); return id; } const n = nextWayId--; usedWays.add(n); return n; };

/** [t0, t1] of segment a->b inside box C (Liang-Barsky), or null */
function clipSeg(a, b, C) {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dz = b[1] - a[1];
  for (const [p, q] of [[-dx, a[0] - C.minX], [dx, C.maxX - a[0]], [-dz, a[1] - C.minZ], [dz, C.maxZ - a[1]]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [t0, t1];
}
const inBox = (x, z, C) => x >= C.minX && x <= C.maxX && z >= C.minZ && z <= C.maxZ;

/** the parts of a polyline inside C: [{pts, idx}] where idx[k] is the source index of pts[k], or -1 for a cut point */
function clipLine(pts, C) {
  if (pts.every((p) => inBox(p[0], p[1], C))) return [{ pts, idx: pts.map((_, i) => i), whole: true }];
  const out = []; let cur = inBox(pts[0][0], pts[0][1], C) ? { pts: [pts[0]], idx: [0] } : null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], r = clipSeg(a, b, C);
    if (!r) continue;
    const at = (t) => [+(a[0] + (b[0] - a[0]) * t).toFixed(2), +(a[1] + (b[1] - a[1]) * t).toFixed(2)];
    if (r[0] > 0) cur = { pts: [at(r[0])], idx: [-1] };
    if (r[1] < 1) { cur.pts.push(at(r[1])); cur.idx.push(-1); out.push(cur); cur = null; }
    else { cur.pts.push(b); cur.idx.push(i); }
  }
  if (cur) out.push(cur);
  // a sliver a metre long at a corner of the box is no road
  return out.filter((p) => p.pts.length >= 2 && p.pts.slice(1).reduce((s, q, k) => s + hypot(q[0] - p.pts[k][0], q[1] - p.pts[k][1]), 0) > 1);
}
const centroid = (pts) => { let x = 0, z = 0; for (const p of pts) { x += p[0]; z += p[1]; } return [x / pts.length, z / pts.length]; };

/**
 * area.rejoin: [{ way, at: [x, z], onto }] -- end `way` at its point nearest `at` with a T onto `onto` (at
 * the foot of the perpendicular, a new node there), dropping the rest of it towards the junction the two
 * share. For a junction OpenStreetMap draws as two roads converging for tens of metres: their
 * carriageways overlap, and traffic going opposite ways on them meets head on and can never pass.
 */
function rejoin(d, fixes = []) {
  let maxNode = 0; for (const id of Object.keys(d.nodes)) maxNode = Math.max(maxNode, +id);
  for (const f of fixes) {
    const w = d.ways.find((x) => x.id === f.way), J = d.ways.find((x) => x.id === f.onto);
    if (!w || !J) throw new Error(`rejoin: no way ${!w ? f.way : f.onto}`);
    let k = 0; w.pts.forEach((p, i) => { if (hypot(p[0] - f.at[0], p[1] - f.at[1]) < hypot(w.pts[k][0] - f.at[0], w.pts[k][1] - f.at[1])) k = i; });
    const tailEnd = J.nodes.includes(w.nodes[w.nodes.length - 1]); // the end the two already share
    if (!tailEnd && !J.nodes.includes(w.nodes[0])) throw new Error(`rejoin: ways ${f.way} and ${f.onto} share no end`);
    let best = null;
    for (let i = 0; i < J.pts.length - 1; i++) {
      const a = J.pts[i], b = J.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0.05, Math.min(0.95, ((w.pts[k][0] - a[0]) * dx + (w.pts[k][1] - a[1]) * dz) / L2)), q = [+(a[0] + dx * t).toFixed(1), +(a[1] + dz * t).toFixed(1)];
      const dd = hypot(q[0] - w.pts[k][0], q[1] - w.pts[k][1]);
      if (!best || dd < best.dd) best = { i, q, dd };
    }
    const id = ++maxNode;
    d.nodes[id] = { x: best.q[0], z: best.q[1], ways: [J.id, w.id], signals: false, crossing: null, giveWay: true, stop: false, mini: false, levelCrossing: false };
    J.pts.splice(best.i + 1, 0, best.q); J.nodes.splice(best.i + 1, 0, id);
    if (tailEnd) { w.pts = [...w.pts.slice(0, k + 1), best.q]; w.nodes = [...w.nodes.slice(0, k + 1), id]; }
    else { w.pts = [best.q, ...w.pts.slice(k)]; w.nodes = [id, ...w.nodes.slice(k)]; }
    console.log(`  rejoined ${w.name || w.id} onto ${J.name || J.id} at (${best.q}), ${best.dd.toFixed(0)} m from its point at (${w.pts[tailEnd ? w.pts.length - 2 : 1]})`);
  }
}

/** one area, cropped and renumbered (still in its own metres; moved at the end) */
function prepare(area, d, k) {
  rejoin(d, area.rejoin);
  const B = d.bounds, C = area.crop || B;
  // Kent's node ids pass through unshifted because its hand-made routes (lesson-routes.js vias) name
  // them: `base` is keyed on the source file, so Canterbury, cropped from the same Kent map, keeps
  // them too. Its crop shares no node with Herne Bay's, but both would number their cut-edge nodes
  // from the same maxNode, so an area sharing a source moves its run clear with `nodeShift`.
  const base = (area.src || area.id) === 'kent' ? 0 : (k + 1) * 1_000_000;
  let maxNode = 0; for (const id of Object.keys(d.nodes)) maxNode = Math.max(maxNode, +id);
  maxNode += area.nodeShift || 0;
  const nodes = new Map(); // new id -> record
  const nid = (old) => (old ? base + old : 0);
  const ways = [], pieces = new Map(); // source way id -> [{id, nodes}]
  for (const w of d.ways) {
    // each map's own house drive and jet-centre road: the city's home is the estate (estate() below)
    if (w.synthetic && /^(Home Drive|Jet Centre Road)$/.test(w.name)) continue;
    if (area.drop?.(w)) continue;
    const parts = clipLine(w.pts, C);
    for (const part of parts) {
      const pn = part.idx.map((i) => (i >= 0 ? nid(w.nodes[i]) : base + ++maxNode));
      // cut points are new end nodes on the box: a road that now ends at the edge of this area
      part.idx.forEach((i, j) => { if (i < 0) nodes.set(pn[j], { x: part.pts[j][0], z: part.pts[j][1], ways: [], signals: false, crossing: null, giveWay: false, stop: false, mini: false, levelCrossing: false, edge: true }); });
      const id = part.whole ? wayId(w.id) : wayId(-1);
      ways.push({ ...w, id, pts: part.pts, nodes: pn });
      let a = pieces.get(w.id); if (!a) pieces.set(w.id, (a = [])); a.push({ id, nodes: pn, pts: part.pts });
    }
  }
  for (const w of ways) for (const n of w.nodes) if (n && !nodes.has(n)) { const src = d.nodes[n - base]; if (src) nodes.set(n, { ...src, ways: [] }); }
  // A crop can leave streets that only reached the rest through what was cut (Herne Bay's estates that
  // joined it by the roads south): an island nobody can drive to. Keep the area's largest network, as
  // region-data.mjs does at the edge of its own fetch.
  {
    const parent = new Map(), find = (a) => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
    for (const w of ways) { const ns = w.nodes.filter(Boolean); for (const n of ns) if (!parent.has(n)) parent.set(n, n); for (let i = 1; i < ns.length; i++) parent.set(find(ns[i]), find(ns[0])); }
    const root = (w) => find(w.nodes.find(Boolean)), size = new Map();
    for (const w of ways) size.set(root(w), (size.get(root(w)) || 0) + w.pts.length);
    let main = null; for (const [r, n] of size) if (main == null || n > size.get(main)) main = r;
    const before = ways.length, gone = new Set();
    for (let i = ways.length - 1; i >= 0; i--) if (root(ways[i]) !== main) { gone.add(ways[i].id); ways.splice(i, 1); }
    const used = new Set(ways.flatMap((w) => w.nodes));
    for (const n of [...nodes.keys()]) if (!used.has(n)) nodes.delete(n);
    for (const [wid, ps] of pieces) pieces.set(wid, ps.filter((p) => !gone.has(p.id)));
    if (gone.size) console.log(`  ${area.id}: ${gone.size} of ${before} ways were islands once cropped, left out`);
  }
  for (const w of ways) for (const n of w.nodes) if (n) nodes.get(n).ways.push(w.id);
  const kept = (old) => nodes.has(nid(old));
  const pieceAt = (wid, newNode) => (pieces.get(wid) || []).find((p) => p.nodes.includes(newNode))?.id ?? null;
  const sAlong = (pts, j) => { let s = 0; for (let i = 1; i <= j; i++) s += hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; };
  const pieceNear = (wid, x, z) => {
    let best = null, bd = Infinity;
    for (const p of pieces.get(wid) || []) for (let i = 0; i < p.pts.length - 1; i++) {
      const a = p.pts[i], b = p.pts[i + 1], tx = b[0] - a[0], tz = b[1] - a[1], L2 = tx * tx + tz * tz || 1;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * tx + (z - a[1]) * tz) / L2)), d2 = (a[0] + tx * t - x) ** 2 + (a[1] + tz * t - z) ** 2;
      if (d2 < bd) { bd = d2; best = { id: p.id, s: sAlong(p.pts, i) + Math.sqrt(L2) * t }; }
    }
    return best;
  };
  const roundabouts = (d.roundabouts || []).filter((rb) => rb.ringNodes.every(kept)).map((rb) => ({
    ...rb, ringNodes: rb.ringNodes.map(nid), ringWays: rb.ringWays.map((w) => pieces.get(w)?.[0]?.id ?? w),
    arms: rb.arms.map((a) => ({ ...a, node: nid(a.node), exitNode: nid(a.exitNode),
      entryWays: (a.entryWays || []).map((w) => pieceAt(w, nid(a.node)) ?? pieceAt(w, nid(a.exitNode))).filter(Boolean),
      exitWays: (a.exitWays || []).map((w) => pieceAt(w, nid(a.exitNode)) ?? pieceAt(w, nid(a.node))).filter(Boolean) })),
  }));
  const ringIds = new Set(roundabouts.map((rb) => rb.id));
  for (const w of ways) if (w.rb && !ringIds.has(w.rb)) w.rb = null; // (a ring the crop cut through is not kept: none should be)
  const onNode = (r) => kept(r.node);
  const out = {
    ways, nodes,
    roundabouts,
    minis: (d.minis || []).filter(onNode).map((m) => ({ ...m, node: nid(m.node) })),
    signals: (d.signals || []).filter(onNode).map((s) => ({ ...s, node: nid(s.node), ways: s.ways.map((w) => pieceAt(w, nid(s.node))).filter(Boolean), junction: `${area.id}:${s.junction}` })),
    crossings: (d.crossings || []).filter(onNode).map((c) => {
      const id = pieceAt(c.way, nid(c.node)); if (!id) return null;
      const p = pieces.get(c.way).find((q) => q.id === id);
      return { ...c, node: nid(c.node), way: id, s: +sAlong(p.pts, p.nodes.indexOf(nid(c.node))).toFixed(1) };
    }).filter(Boolean),
    calming: (d.calming || []).filter((c) => inBox(c.x, c.z, C)).map((c) => { const p = pieceNear(c.way, c.x, c.z); return p && { ...c, way: p.id, s: +p.s.toFixed(1) }; }).filter(Boolean),
    levelCrossings: (d.levelCrossings || []).filter(onNode).map((c) => ({ ...c, node: nid(c.node), way: pieceAt(c.way, nid(c.node)) })).filter((c) => c.way),
    railways: (d.railways || []).flatMap((r) => clipLine(r.pts, C).map((p) => ({ ...r, pts: p.pts }))),
    rivers: (d.rivers || []).flatMap((r) => clipLine(r.pts, C).map((p) => ({ ...r, pts: p.pts }))),
    // The sea is the one layer that isn't cropped: Herne Bay needs it past its edge or the horizon
    // ends. An inland area cut from a coastal map (Canterbury) would carry the same sea to wherever
    // it is placed, so `coast: false` leaves it behind.
    coastline: area.coast === false ? [] : d.coastline || [], sea: area.coast === false ? [] : d.sea || [],
    buildings: (d.buildings || []).filter((b) => inBox(...centroid(b.pts), C)),
    landuse: (d.landuse || []).filter((l) => inBox(...centroid(l.pts), C)),
    landmarks: (d.landmarks || []).filter((l) => inBox(l.x, l.z, C)),
    places: (d.places || []).filter((p) => !p.far && inBox(p.x, p.z, C)),
    testCentres: (d.testCentres || []).filter((t) => inBox(t.x, t.z, C)).map((t) => ({ ...t, area: area.id })),
    crop: C, terrain: d.terrain, home: d.home, airfield: d.airfield,
  };
  return out;
}

/** move every coordinate in an area by (ox, oz) */
function shift(A, ox, oz) {
  const P = (p) => [+(p[0] + ox).toFixed(2), +(p[1] + oz).toFixed(2)];
  const XZ = (r) => r && { ...r, x: +(r.x + ox).toFixed(2), z: +(r.z + oz).toFixed(2) };
  for (const w of A.ways) w.pts = w.pts.map(P);
  for (const n of A.nodes.values()) { n.x = +(n.x + ox).toFixed(2); n.z = +(n.z + oz).toFixed(2); }
  A.roundabouts = A.roundabouts.map(XZ); A.minis = A.minis.map(XZ); A.signals = A.signals.map(XZ); A.crossings = A.crossings.map(XZ);
  A.calming = A.calming.map(XZ); A.levelCrossings = A.levelCrossings.map(XZ); A.landmarks = A.landmarks.map(XZ); A.places = A.places.map(XZ); A.testCentres = A.testCentres.map(XZ);
  for (const k of ['railways', 'rivers', 'buildings', 'landuse']) A[k] = A[k].map((r) => ({ ...r, pts: r.pts.map(P), ...(r.box ? { box: [r.box[0] + ox, r.box[1] + oz, r.box[2] + ox, r.box[3] + oz] } : {}) }));
  A.coastline = A.coastline.map(P); A.sea = A.sea.map(P);
  A.home = XZ(A.home); A.airfield = XZ(A.airfield);
  A.box = { minX: A.crop.minX + ox, maxX: A.crop.maxX + ox, minZ: A.crop.minZ + oz, maxZ: A.crop.maxZ + oz };
  A.ox = ox; A.oz = oz;
}

/** a smooth road from end x to end y: carry straight on along each road as it leaves its area (no kink
 * at the join), then a cubic curve between. A road that leaves at a slant gets a shorter lead, so it turns
 * out across the country sooner instead of running along the edge of the area. */
function curve(x, nx, y, ny, scale = null) {
  const P0 = [x.n.x, x.n.z], P3 = [y.n.x, y.n.z], D = hypot(P3[0] - P0[0], P3[1] - P0[1]);
  const lead = (o, s) => D * (scale ?? 0.4 * Math.max(0.3, Math.min(1, o[0] * s[0] + o[1] * s[1])));
  const la = lead(x.out, nx), lb = lead(y.out, ny);
  const P1 = [P0[0] + x.out[0] * la, P0[1] + x.out[1] * la], P2 = [P3[0] + y.out[0] * lb, P3[1] + y.out[1] * lb];
  const n = Math.max(2, Math.ceil(D / 12)), pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([+(u ** 3 * P0[0] + 3 * u * u * t * P1[0] + 3 * u * t * t * P2[0] + t ** 3 * P3[0]).toFixed(2), +(u ** 3 * P0[1] + 3 * u * u * t * P1[1] + 3 * u * t * t * P2[1] + t ** 3 * P3[1]).toFixed(2)]);
  }
  return pts;
}
const lengthOf = (pts) => pts.slice(1).reduce((s, q, i) => s + hypot(q[0] - pts[i][0], q[1] - pts[i][1]), 0);
/** do two polylines cross? */
function cross(a, b) {
  const ccw = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < a.length - 1; i++) for (let j = 0; j < b.length - 1; j++) {
    const d1 = ccw(a[i], a[i + 1], b[j]), d2 = ccw(a[i], a[i + 1], b[j + 1]), d3 = ccw(b[j], b[j + 1], a[i]), d4 = ccw(b[j], b[j + 1], a[i + 1]);
    if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  }
  return false;
}

/**
 * The road between two areas. Where a dual carriageway leaves both on the facing sides (the A299 out of
 * Herne Bay, Manchester's A34), the link is a dual too: each half carries on one way to the other area's
 * half going the same way, keeping left, so the two never cross. Otherwise it joins the best two-way
 * roads with a 60 mph single carriageway. Side: the edge of `a` the road leaves by; `bSide`, of `b`.
 */
function link(L, areas, ctx) {
  const A = areas.get(L.a), Bz = areas.get(L.b);
  const opp = L.bSide || { N: 'S', S: 'N', E: 'W', W: 'E' }[L.side];
  const normal = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
  const nA = normal[L.side], nB = normal[opp];
  const onSide = (X, side, n) => (side === 'E' ? Math.abs(n.x - X.box.maxX) : side === 'W' ? Math.abs(n.x - X.box.minX) : side === 'N' ? Math.abs(n.z - X.box.minZ) : Math.abs(n.z - X.box.maxZ)) < 2;
  const byId = (X) => X.byId || (X.byId = new Map(X.ways.map((w) => [w.id, w])));
  // every road end on this side: which way it points out of the area, and for a one-way road whether
  // its traffic is leaving (the edge is its last node) or arriving (its first)
  const ends = (X, side) => {
    const out = [];
    for (const [id, n] of X.nodes) {
      if (!n.edge || n.ways.length !== 1 || !onSide(X, side, n)) continue;
      const w = byId(X).get(n.ways[0]);
      if (!w || w.rb || w.link || (RANK[w.cls] ?? 3) < 4) continue;
      const atStart = w.nodes[0] === id, p = atStart ? w.pts[0] : w.pts[w.pts.length - 1], q = atStart ? w.pts[1] : w.pts[w.pts.length - 2];
      const l = hypot(p[0] - q[0], p[1] - q[1]) || 1;
      out.push({ id, n, w, rank: RANK[w.cls] ?? 3, leaving: w.oneway ? !atStart : null, out: [(p[0] - q[0]) / l, (p[1] - q[1]) / l] });
    }
    return out;
  };
  const ea = ends(A, L.side), eb = ends(Bz, opp);
  // a dual: a leaving half and an arriving half of a major road, within 60 m of each other, the same road
  const duals = (E) => {
    const out = [];
    for (const o of E) for (const i of E) {
      if (o.leaving !== true || i.leaving !== false || o.rank < 6 || i.rank < 6) continue;
      if (hypot(o.n.x - i.n.x, o.n.z - i.n.z) > 60 || (o.w.ref || o.w.name) !== (i.w.ref || i.w.name)) continue;
      out.push({ o, i, x: (o.n.x + i.n.x) / 2, z: (o.n.z + i.n.z) / 2, rank: Math.min(o.rank, i.rank) });
    }
    return out;
  };
  const score = (a, b) => hypot(b.x - a.x, b.z - a.z) - 300 * Math.min(a.rank, b.rank) - 100 * (a.rank + b.rank);
  const base = { nsl: true, lanesSrc: 'derived', rb: null, link: false, bridge: false, tunnel: false, layer: 0, pave: false, rural: true, turnLanes: null, synthetic: true };
  const join = (x, y, pts, props) => {
    const way = { id: wayId(-1), name: L.name || `${A.name} Road`, ref: L.ref || null, ...base, ...props, pts, nodes: pts.map((_, i) => (i === 0 ? x.id : i === pts.length - 1 ? y.id : 0)) };
    x.n.edge = false; y.n.edge = false; x.n.ways.push(way.id); y.n.ways.push(way.id);
    return way;
  };
  // A link may not cut through a third area, the home estate, or another link (two roads crossing with
  // no junction), nor fold back into a tight hairpin cusp (Abbey Road -> Totteridge Common had a 0.7 m
  // radius bend that broke London -> Leeds): the best-scoring pair whose road is clear and smooth is taken.
  const inner = [...areas.values()].map((X) => ({ minX: X.box.minX + 2, maxX: X.box.maxX - 2, minZ: X.box.minZ + 2, maxZ: X.box.maxZ - 2 }));
  const smooth = (pts) => {
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const ax = b[0] - a[0], az = b[1] - a[1], bx = c[0] - b[0], bz = c[1] - b[1];
      const la = hypot(ax, az), lb = hypot(bx, bz);
      if (la < 0.01 || lb < 0.01) continue;
      const rad = Math.acos(Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb))));
      if (rad > 0.01 && ((la + lb) / 2) / rad < 18) return false;
    }
    return true;
  };
  const clear = (pts) => smooth(pts)
    && pts.every(([x, z], k) => k < 3 || k > pts.length - 4 || (!inner.some((b) => inBox(x, z, b)) && !ctx.zones.some((f) => f.dist(x, z) <= 30)))
    && !ctx.built.some((b) => cross(b, pts));
  const byScore = (list) => list.sort((p, q) => p.sc - q.sc);
  const da = L.single ? [] : duals(ea), db = L.single ? [] : duals(eb);
  for (const { a, b } of byScore(da.flatMap((a) => db.map((b) => ({ a, b, sc: score(a, b) }))))) {
    // try the slanted lead first; if that kinks near a slanted end (e.g. A1/A3 London->Guildford), try a gentler 0.4*D handle
    let pair = null;
    for (const sc of [null, 0.4]) {
      const there = curve(a.o, nA, b.i, nB, sc), back = curve(b.o, nB, a.i, nA, sc);
      if (!cross(there, back) && clear(there) && clear(back)) { pair = { there, back }; break; }
    }
    if (!pair) continue;
    const { there, back } = pair;
    const cls = (RANK[a.o.w.cls] >= RANK[b.o.w.cls] ? b.o.w : a.o.w).cls, lanes = Math.max(1, Math.min(a.o.w.lanesF, b.i.w.lanesF, b.o.w.lanesF, a.i.w.lanesF));
    const props = (w1, w2) => ({ cls, limit: 70, oneway: true, dual: true, lanesF: lanes, lanesB: 0, width: Math.max(w1.width, w2.width) });
    const ways = [join(a.o, b.i, there, props(a.o.w, b.i.w)), join(b.o, a.i, back, props(b.o.w, a.i.w))];
    ctx.built.push(there, back);
    return { ways, kind: `dual ${cls}`, from: `${a.o.w.ref || a.o.w.name} (${L.a})`, to: `${b.o.w.ref || b.o.w.name} (${L.b})`, km: lengthOf(there) / 1000 };
  }
  const sa = ea.filter((e) => e.leaving === null), sb = eb.filter((e) => e.leaving === null);
  let pick = null;
  for (const c of byScore(sa.flatMap((x) => sb.map((y) => ({ x, y, sc: score({ ...x.n, rank: x.rank }, { ...y.n, rank: y.rank }) }))))) {
    for (const sc of [null, 0.4]) {
      const pts = curve(c.x, nA, c.y, nB, sc);
      if (clear(pts)) { pick = { ...c, pts }; break; }
    }
    if (pick) break;
  }
  if (!pick) throw new Error(`link ${L.a} ${L.side} -> ${L.b} ${opp}: no road leaving ${L.a} that side reaches one leaving ${L.b} without crossing an area, the estate or another link`);
  const { x, y, pts } = pick;
  ctx.built.push(pts);
  const way = join(x, y, pts, { cls: 'primary', limit: 60, oneway: false, dual: false, lanesF: 1, lanesB: 1, width: Math.max(7.3, x.w.width, y.w.width) });
  return { ways: [way], kind: 'single', from: `${x.w.name || x.w.cls} (${L.a})`, to: `${y.w.name || y.w.cls} (${L.b})`, km: lengthOf(pts) / 1000 };
}

/**
 * No road ends at the edge of an area. The crop cut every street that ran on past the box; a link road
 * carries a few of them on to the next area, and the rest stopped dead at a No Entry sign in a field.
 * Now each one runs on out to a ring road round the outside of its area, OUTER m beyond the box, and
 * meets it at a T. The ring is split wherever a link road leaves the area (it never crosses one), and
 * each piece runs only from the first street it serves to the last, so none of it wanders off along an
 * empty side (into the sea off Herne Bay). A piece with one street on it, or with only one-way streets
 * all going the same way, carries on to the link road beside it and meets that at a T instead. Where a
 * street is one-way out of the area at the end of a piece, the ring takes its traffic on one way as far
 * as a street that leads back in, so no stretch of it is a trap. Two street ends within MERGE m of each
 * other (the two halves of one road, mostly) become one end, so their junctions are not a metre apart;
 * a street whose way out would run alongside a link road leaving next to it meets that link road at a T.
 * Every new way is marked `outer`: a test or lesson route never leaves its area along one, and town
 * traffic keeps to the town (kent/traffic.js).
 */
const OUTER = 60, MERGE = 10, GAP = 25, CLEAR = 40;
function outerRoads(A, ways, nodes, linkWays) {
  const b = A.box, W = b.maxX - b.minX, H = b.maxZ - b.minZ, R = OUTER, q = (Math.PI * R) / 2, P = 2 * W + 2 * H + 4 * q;
  const off = { N: 0, E: W + q, S: W + H + 2 * q, W: 2 * W + H + 3 * q };
  const wrap = (p) => ((p % P) + P) % P;
  // the ring's point at perimeter position p, its direction of travel (p increasing: clockwise on the map) and outward normal
  const ringAt = (p0) => {
    let p = wrap(p0);
    const arc = (cx, cz, a0) => { const a = a0 + p / R; return { x: cx + R * Math.cos(a), z: cz + R * Math.sin(a), t: [-Math.sin(a), Math.cos(a)] }; };
    let r;
    if (p < W) r = { x: b.minX + p, z: b.minZ - R, t: [1, 0] };
    else if ((p -= W) < q) r = arc(b.maxX, b.minZ, -Math.PI / 2);
    else if ((p -= q) < H) r = { x: b.maxX + R, z: b.minZ + p, t: [0, 1] };
    else if ((p -= H) < q) r = arc(b.maxX, b.maxZ, 0);
    else if ((p -= q) < W) r = { x: b.maxX - p, z: b.maxZ + R, t: [-1, 0] };
    else if ((p -= W) < q) r = arc(b.minX, b.maxZ, Math.PI / 2);
    else if ((p -= q) < H) r = { x: b.minX - R, z: b.maxZ - p, t: [0, -1] };
    else { p -= H; r = arc(b.minX, b.minZ, Math.PI); }
    r.n = [r.t[1], -r.t[0]];
    return r;
  };
  // the perimeter position of a point on the box (a street end the crop made)
  const boxP = (x, z) => {
    const d = { N: z - b.minZ, S: b.maxZ - z, W: x - b.minX, E: b.maxX - x };
    const side = Object.keys(d).reduce((m, k) => (d[k] < d[m] ? k : m), 'N');
    const c = (v, L) => Math.max(0, Math.min(L, v));
    return off[side] + (side === 'N' ? c(x - b.minX, W) : side === 'E' ? c(z - b.minZ, H) : side === 'S' ? c(b.maxX - x, W) : c(b.maxZ - z, H));
  };
  const ring = []; for (let p = 0; p < P; p += 5) ring.push({ ...ringAt(p), p });
  const byId = new Map(ways.map((w) => [w.id, w]));

  // ---- the street ends ----
  let ends = [];
  const NORMAL = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
  // (and a street whose OpenStreetMap end is within a few metres of the edge, heading out: it reads the same)
  const nearEdge = (n) => Math.min(n.x - b.minX, b.maxX - n.x, n.z - b.minZ, b.maxZ - n.z) < 10;
  for (const [id, n] of A.nodes) {
    if (!(n.edge || nearEdge(n)) || n.ways.length !== 1) continue;
    const w = byId.get(n.ways[0]); if (!w || w.rb || (w.nodes[0] !== id && w.nodes[w.nodes.length - 1] !== id)) continue;
    const atStart = w.nodes[0] === id, e = atStart ? w.pts[0] : w.pts[w.pts.length - 1];
    // the way the street leaves: from the first point back along it at least a metre away (the crop can leave a 0 m last step)
    let f = null; for (let k = 1; k < w.pts.length && !f; k++) { const q = w.pts[atStart ? k : w.pts.length - 1 - k]; if (hypot(q[0] - e[0], q[1] - e[1]) > 1) f = q; }
    if (!f) f = atStart ? w.pts[w.pts.length - 1] : w.pts[0];
    const l = hypot(e[0] - f[0], e[1] - f[1]) || 1;
    // traffic on a one-way street either comes out here ('in' to the ring) or goes in ('out' of it)
    const kind = w.oneway ? (atStart ? 'out' : 'in') : 'both';
    const dd = { N: n.z - b.minZ, S: b.maxZ - n.z, W: n.x - b.minX, E: b.maxX - n.x }, side = Object.keys(dd).reduce((m, k) => (dd[k] < dd[m] ? k : m), 'N');
    if (!n.edge && ((e[0] - f[0]) * NORMAL[side][0] + (e[1] - f[1]) * NORMAL[side][1]) / l < 0.3) continue; // (a close that only happens to stop near the edge)
    ends.push({ id, n, w, rank: RANK[w.cls] ?? 3, kind, p: boxP(n.x, n.z), out: [(e[0] - f[0]) / l, (e[1] - f[1]) / l], normal: NORMAL[side] });
  }
  ends.sort((u, v) => u.p - v.p);
  // two ends a few metres apart are one end: the second street is bent onto the first's end node
  let merged = 0;
  for (let i = 0; i < ends.length; i++) {
    const a = ends[i];
    for (let j = i + 1; j < ends.length && ends[j].p - a.p < MERGE * 2; j++) {
      const c = ends[j];
      if (c.w === a.w || hypot(c.n.x - a.n.x, c.n.z - a.n.z) > MERGE) continue;
      const k = c.w.nodes[0] === c.id ? 0 : c.w.nodes.length - 1, k2 = k ? k - 1 : 1;
      c.w.pts[k] = [a.n.x, a.n.z]; c.w.nodes[k] = a.id; a.n.ways.push(c.w.id); nodes.delete(c.id); A.nodes.delete(c.id);
      // (a bare point the end now sits on is dropped, so the street has no 0 m step)
      if (c.w.pts.length > 2 && !c.w.nodes[k2] && hypot(c.w.pts[k2][0] - a.n.x, c.w.pts[k2][1] - a.n.z) < 1) { c.w.pts.splice(k2, 1); c.w.nodes.splice(k2, 1); }
      a.kind = a.kind === c.kind ? a.kind : 'both';
      if (c.rank > a.rank) { a.w = c.w; a.rank = c.rank; } // the connector is the bigger road's
      ends.splice(j--, 1); merged++;
    }
  }
  // Each street carries straight on out of the area, unless that would take it across or into its
  // neighbour's (two streets leaving at a slant towards each other): then both leave square to the edge.
  const lead = (e, d) => [[e.n.x, e.n.z], [e.n.x + d[0] * 30, e.n.z + d[1] * 30]];
  const segDist = (s, t) => {
    const pd = (p, a, c) => { const dx = c[0] - a[0], dz = c[1] - a[1], L2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L2)); return hypot(a[0] + dx * u - p[0], a[1] + dz * u - p[1]); };
    return cross(s, t) ? 0 : Math.min(pd(s[0], ...t), pd(s[1], ...t), pd(t[0], ...s), pd(t[1], ...s));
  };
  for (const e of ends) e.dep = e.out[0] * e.normal[0] + e.out[1] * e.normal[1] > 0.3 ? e.out : e.normal;
  for (let i = 0; i < ends.length; i++) {
    const a = ends[i], c = ends[(i + 1) % ends.length];
    if (a === c || hypot(a.n.x - c.n.x, a.n.z - c.n.z) > 60) continue;
    if (segDist(lead(a, a.dep), lead(c, c.dep)) < (a.w.width + c.w.width) / 2 + 1.5) { a.dep = a.normal; c.dep = c.normal; }
  }

  // ---- where the link roads leave (or pass) the area: the ring is cut there and never crosses them ----
  const signed0 = (d) => { d = wrap(d); return d > P / 2 ? d - P : d; };
  const segX = (a, c, d, e) => {
    const r = [c[0] - a[0], c[1] - a[1]], s = [e[0] - d[0], e[1] - d[1]], den = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(den) < 1e-9) return null;
    const t = ((d[0] - a[0]) * s[1] - (d[1] - a[1]) * s[0]) / den, u = ((d[0] - a[0]) * r[1] - (d[1] - a[1]) * r[0]) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null;
  };
  const cuts = [];
  for (const w of linkWays) {
    for (let i = 0; i < w.pts.length - 1; i++) {
      const a = w.pts[i], c = w.pts[i + 1];
      if (Math.max(a[0], c[0]) < b.minX - R - 5 || Math.min(a[0], c[0]) > b.maxX + R + 5 || Math.max(a[1], c[1]) < b.minZ - R - 5 || Math.min(a[1], c[1]) > b.maxZ + R + 5) continue;
      for (let k = 0; k < ring.length; k++) {
        const r0 = ring[k], r1 = ring[(k + 1) % ring.length], x = segX([r0.x, r0.z], [r1.x, r1.z], a, c);
        if (!x) continue;
        const pr = r0.p + x.t * (k + 1 < ring.length ? r1.p - r0.p : P - r0.p);
        // where it leaves the box: its own end node if it starts at one of this area's street ends
        const endN = [w.nodes[0], w.nodes[w.nodes.length - 1]].map((id) => A.nodes.get(id)).find((n) => n && (Math.abs(n.x - b.minX) < 2 || Math.abs(n.x - b.maxX) < 2 || Math.abs(n.z - b.minZ) < 2 || Math.abs(n.z - b.maxZ) < 2));
        if (cuts.some((C) => C.w === w && Math.abs(signed0(C.pr - pr)) < 2)) continue; // (a ring sample landing on it twice)
        cuts.push({ w, i, t: x.u, at: [a[0] + (c[0] - a[0]) * x.u, a[1] + (c[1] - a[1]) * x.u], pr: wrap(pr), pb: endN ? boxP(endN.x, endN.z) : wrap(pr) });
      }
    }
  }
  if (!cuts.length) throw new Error(`${A.id}: no link road leaves the area`);
  cuts.sort((u, v) => u.pb - v.pb);

  // ---- each stretch of the edge between two cuts: its street ends, their places on the ring ----
  const signed = signed0;
  const out = [], tees = new Map(); // link way -> [{ i, t, at, node }]
  let joined = 0, extended = 0, oneways = 0, teed = 0;
  const node = (x, z) => newNode(nodes, x, z);
  const props = (w) => ({ name: w.name, ref: w.ref, cls: (RANK[w.cls] ?? 9) >= 5 ? 'tertiary' : w.cls, limit: Math.min(w.limit || 30, 40), nsl: false, oneway: false, lanesF: w.lanesF || 1, lanesB: w.oneway ? 0 : w.lanesB || 1,
    lanesSrc: 'derived', rb: null, dual: false, link: false, bridge: false, tunnel: false, layer: 0, width: w.width, pave: false, rural: true, turnLanes: null, synthetic: true, outer: 'join' });
  const RING = { name: `${A.name} Ring Road`, ref: null, cls: 'tertiary', limit: 40, nsl: false, lanesF: 1, lanesB: 1, lanesSrc: 'derived', rb: null, dual: false, link: false, bridge: false, tunnel: false, layer: 0, width: 7.3, pave: false, rural: true, turnLanes: null, synthetic: true, outer: 'ring' };
  const add = (p, pts, ids) => { const way = { id: wayId(-1), ...p, pts: pts.map((q) => [+q[0].toFixed(2), +q[1].toFixed(2)]), nodes: ids }; for (const id of ids) if (id) nodes.get(id).ways.push(way.id); out.push(way); return way; };
  const bez = (P0, d0, P3, d3, k) => {
    const P1 = [P0[0] + d0[0] * k, P0[1] + d0[1] * k], P2 = [P3[0] - d3[0] * k, P3[1] - d3[1] * k], L = hypot(P3[0] - P0[0], P3[1] - P0[1]), n = Math.max(3, Math.ceil(L / 6)), pts = [];
    for (let i = 0; i <= n; i++) { const t = i / n, u = 1 - t; pts.push([u ** 3 * P0[0] + 3 * u * u * t * P1[0] + 3 * u * t * t * P2[0] + t ** 3 * P3[0], u ** 3 * P0[1] + 3 * u * u * t * P1[1] + 3 * u * t * t * P2[1] + t ** 3 * P3[1]]); }
    return pts;
  };
  for (let c = 0; c < cuts.length; c++) {
    const L = cuts[c], Rt = cuts[(c + 1) % cuts.length];
    const span = cuts.length === 1 ? P : wrap(Rt.pb - L.pb);
    const g = ends.filter((e) => { const u = wrap(e.p - L.pb); return u > 0 && u < span; }).map((e) => ({ ...e, u: wrap(e.p - L.pb) })).sort((x, y) => x.u - y.u);
    if (!g.length) continue;
    // on the ring, clear of where the two link roads cross it
    const lo = signed(L.pr - L.pb) + CLEAR, hi = span + signed(Rt.pr - Rt.pb) - CLEAR;
    // where each street meets the ring; `ext`: the piece carries on to the link road at that end (L or R)
    let ext = null;
    const plan = () => {
      const k = g.length, allIn = g.every((e) => e.kind === 'in'), allOut = g.every((e) => e.kind === 'out');
      // carry on to a link road at the end nearer the last street (one street; or all one way, one way)
      ext = k === 1 || allIn || allOut ? (g[0].u - lo <= hi - g[k - 1].u ? 'L' : 'R') : null;
      // the two end streets turn into the ring along it (the anchor a ring's width along), the rest meet it square
      g.forEach((e, i) => { e.end = (i === 0 && ext !== 'L') || (i === k - 1 && ext !== 'R'); e.first = i === 0; e.a = Math.max(lo, Math.min(hi, e.u + (e.end ? (i === 0 ? R : -R) : 0))); });
      for (let i = 1; i < k; i++) g[i].a = Math.max(g[i].a, g[i - 1].a + GAP);
      g[k - 1].a = Math.min(g[k - 1].a, hi);
      for (let i = k - 2; i >= 0; i--) g[i].a = Math.min(g[i].a, g[i + 1].a - GAP);
      for (const e of g) {
        const r = ringAt(L.pb + e.a);
        e.r = r; e.pts = bez([e.n.x, e.n.z], e.dep, [r.x, r.z], e.end ? (e.first ? r.t : [-r.t[0], -r.t[1]]) : r.n, e.end ? R * 0.55 : R * 0.4);
      }
    };
    // A street whose way out to the ring would run alongside a link road leaving next to it (or that has no
    // room on the ring at all: one between the two halves of a dual link) meets that link road at a T instead.
    const clash = (e) => {
      if (e.a < lo - 1 || e.a > hi + 1) return near(e, [L.w, Rt.w]);
      for (const w of linkWays) for (const p of e.pts) for (let i = 0; i < w.pts.length - 1; i++) {
        const a = w.pts[i], c2 = w.pts[i + 1];
        if (Math.abs(a[0] - p[0]) > 60 && Math.abs(c2[0] - p[0]) > 60) continue;
        if (segDist([p, p], [a, c2]) < (w.width + e.w.width) / 2 + 1) return w;
      }
      return null;
    };
    const near = (e, list) => list.reduce((best, w) => { const d = Math.min(...w.pts.map((p) => hypot(p[0] - e.n.x, p[1] - e.n.z))); return !best || d < best.d ? { w, d } : best; }, null).w;
    const teeOnto = (e, w) => {
      const M = [e.n.x + e.dep[0] * 30, e.n.z + e.dep[1] * 30];
      let best = null;
      for (let i = 0; i < w.pts.length - 1; i++) {
        const a = w.pts[i], c2 = w.pts[i + 1], dx = c2[0] - a[0], dz = c2[1] - a[1], L2 = dx * dx + dz * dz || 1;
        const t = Math.max(0.05, Math.min(0.95, ((M[0] - a[0]) * dx + (M[1] - a[1]) * dz) / L2)), at = [a[0] + dx * t, a[1] + dz * t], dd = hypot(at[0] - M[0], at[1] - M[1]);
        if (!best || dd < best.dd) best = { i, t, at, dd };
      }
      const id = node(best.at[0], best.at[1]); let list = tees.get(w); if (!list) tees.set(w, (list = [])); list.push({ i: best.i, t: best.t, at: best.at, node: id });
      const to = [best.at[0] - e.n.x, best.at[1] - e.n.z], tl = hypot(...to) || 1;
      const pts = bez([e.n.x, e.n.z], e.dep, best.at, [to[0] / tl, to[1] / tl], tl * 0.35), ids = [e.id, ...pts.slice(1, -1).map(() => 0), id];
      const p = props(e.w);
      if (e.kind === 'both') add(p, pts, ids); else if (e.kind === 'in') add({ ...p, oneway: true }, pts, ids); else add({ ...p, oneway: true }, pts.slice().reverse(), ids.slice().reverse());
      e.n.edge = false; joined++; teed++;
    };
    for (let iter = 0; iter < 4 && g.length; iter++) {
      plan();
      const bad = g.map((e) => [e, clash(e)]).filter(([, w]) => w);
      if (!bad.length) break;
      for (const [e, w] of bad) { teeOnto(e, w); g.splice(g.indexOf(e), 1); }
    }
    if (!g.length) continue;
    const k = g.length;
    if (g[0].a < lo - 1 || g[k - 1].a > hi + 1) console.warn(`  ${A.id}: ${k} street ends squeezed into ${Math.round(hi - lo)} m of ring at p ${Math.round(L.pb)}`);
    // the chain along the ring: its nodes (street junctions, and the link road at an extended end)
    const chain = g.map((e) => ({ u: e.a, kind: e.kind, e, end: e.end }));
    // (a piece either side of the same link road meets it at the same node: a crossroads)
    const cutAt = (C, u) => {
      if (!C.node) { C.node = node(C.at[0], C.at[1]); let list = tees.get(C.w); if (!list) tees.set(C.w, (list = [])); list.push({ i: C.i, t: C.t, at: C.at, node: C.node }); }
      return { u, kind: 'both', id: C.node, link: true };
    };
    if (ext === 'L') chain.unshift(cutAt(L, signed(L.pr - L.pb)));
    if (ext === 'R') chain.push(cutAt(Rt, span + signed(Rt.pr - Rt.pb)));
    if (ext) extended++;
    for (const h of chain) if (!h.id) { const r = ringAt(L.pb + h.u); h.id = node(r.x, r.z); }
    // which way each stretch of the chain runs: one way from an end street that only comes out, until a street leads back in
    const dir = new Array(chain.length - 1).fill(0);
    for (let i = 0; i < chain.length - 1 && chain[i].kind === 'in'; i++) dir[i] = 1;
    for (let i = chain.length - 1; i > 0 && chain[i].kind === 'in'; i--) dir[i - 1] = dir[i - 1] === 1 ? 1 : -1;
    // ring points between two chain nodes, every 10 m (a link road end is the exact point the link crosses)
    const along = (h0, h1) => {
      const pts = []; for (let u = h0.u; u < h1.u - 2; u += 10) { const r = ringAt(L.pb + u); pts.push([r.x, r.z]); }
      const r = ringAt(L.pb + h1.u); pts.push([r.x, r.z]);
      const exact = (h) => [nodes.get(h.id).x, nodes.get(h.id).z];
      if (h0.link) pts[0] = exact(h0);
      if (h1.link) pts[pts.length - 1] = exact(h1);
      return pts;
    };
    // stretches with the same direction are one way (road)
    for (let i = 0; i < chain.length - 1;) {
      let j = i + 1; while (j < chain.length - 1 && dir[j] === dir[i]) j++;
      let pts = [], ids = [];
      for (let m = i; m < j; m++) {
        const seg = along(chain[m], chain[m + 1]);
        if (m === i) { pts.push(...seg); ids.push(chain[m].id, ...seg.slice(1, -1).map(() => 0), chain[m + 1].id); }
        else { pts.push(...seg.slice(1)); ids.push(...seg.slice(1, -1).map(() => 0), chain[m + 1].id); }
      }
      if (dir[i] === -1) { pts.reverse(); ids.reverse(); }
      if (dir[i]) oneways++;
      add({ ...RING, oneway: !!dir[i], lanesB: dir[i] ? 0 : 1 }, pts, ids);
      i = j;
    }
    // each street on to its node on the ring: square to it, or (at an end of the chain) turning along it
    for (const h of chain) {
      if (h.link) continue;
      const e = h.e, pts = e.pts, ids = [e.id, ...pts.slice(1, -1).map(() => 0), h.id];
      const p = props(e.w);
      if (e.kind === 'both') add(p, pts, ids);
      else if (e.kind === 'in') add({ ...p, oneway: true }, pts, ids);
      else add({ ...p, oneway: true }, pts.slice().reverse(), ids.slice().reverse());
      e.n.edge = false; joined++;
    }
  }
  // the link roads get a node where a ring piece meets them
  for (const [w, list] of tees) {
    list.sort((x, y) => y.i - x.i || y.t - x.t); // from the far end, so the indexes still to come stay put
    for (const t of list) { w.pts.splice(t.i + 1, 0, [+t.at[0].toFixed(2), +t.at[1].toFixed(2)]); w.nodes.splice(t.i + 1, 0, t.node); nodes.get(t.node).ways.push(w.id); }
  }
  const left = [...A.nodes.values()].filter((n) => n.edge && n.ways.length === 1).length;
  return { ways: out, note: `${ends.length + merged} street ends (${merged} merged into a neighbour), ${joined} joined (${teed} straight on to a link road beside them), ${extended} ring pieces carried on to a link road, ${oneways} one-way stretches, ${left} left` };
}

/** one height grid for the whole city: the areas' own hills, and a smooth fill (0 at the city's edge) between */
function terrain(areas, bounds, flat = []) {
  const step = 100, x0 = Math.floor(bounds.minX / step) * step, z0 = Math.floor(bounds.minZ / step) * step;
  const nx = Math.ceil((bounds.maxX - x0) / step) + 1, nz = Math.ceil((bounds.maxZ - z0) / step) + 1;
  const h = new Float64Array(nx * nz), fixed = new Uint8Array(nx * nz);
  for (const A of areas.values()) {
    if (!A.terrain) continue;
    const at = groundHeight(A.terrain), T = A.terrain;
    const tx0 = T.x0 + A.ox, tz0 = T.z0 + A.oz, tx1 = tx0 + (T.nx - 1) * T.step, tz1 = tz0 + (T.nz - 1) * T.step;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + i * step, z = z0 + j * step;
      if (x < tx0 || x > tx1 || z < tz0 || z > tz1 || !inBox(x, z, A.box)) continue;
      h[j * nx + i] = at(x - A.ox, z - A.oz); fixed[j * nx + i] = 1;
    }
  }
  // the house and the jet park are built level, at height 0: their ground is held at 0, and for 300 m
  // round it the hills are let go, so the fill below eases them down to it
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + i * step, z = z0 + j * step, k = j * nx + i, d = Math.min(Infinity, ...flat.map((f) => f.dist(x, z)));
    if (d <= 0) { h[k] = 0; fixed[k] = 1; } else if (d < 300) fixed[k] = 0;
  }
  // between the areas: relax towards the average of the neighbours (a soap film across the gaps)
  for (let it = 0; it < 800; it++) for (let j = 1; j < nz - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i; if (fixed[k]) continue;
    h[k] = (h[k - 1] + h[k + 1] + h[k - nx] + h[k + nx]) / 4;
  }
  let min = Infinity, max = -Infinity; for (const v of h) { if (v < min) min = v; if (v > max) max = v; }
  return { source: 'the areas\' own EU-DEM grids, joined by tools/city-merge.mjs', step, x0, z0, nx, nz, base: 0, min: +min.toFixed(1), max: +max.toFixed(1), heights: [...h].map((v) => +v.toFixed(1)) };
}

/**
 * The country between the areas: a patchwork of fields (farmland, pasture, the odd wood) on a jittered
 * 250 m grid whose corners are shared, so the fields tile with no gaps. Only cells wholly outside every
 * area are laid; inside, the area's own OpenStreetMap landuse stands, which stops dead at the edge of its
 * fetch and left a straight seam of bare grass against the open land.
 */
function countryside(areas, bounds, inSea = () => false) {
  let seed = 20261103;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const S = 250, x0 = bounds.minX, z0 = bounds.minZ, nx = Math.ceil((bounds.maxX - x0) / S), nz = Math.ceil((bounds.maxZ - z0) / S);
  const corner = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const edge = i === 0 || j === 0 || i === nx || j === nz;
    corner.push([+(x0 + i * S + (edge ? 0 : (rnd() - 0.5) * 90)).toFixed(1), +(z0 + j * S + (edge ? 0 : (rnd() - 0.5) * 90)).toFixed(1)]);
  }
  const at = (i, j) => corner[j * (nx + 1) + i];
  const boxes = [...areas.values()].map((A) => A.box);
  // keep the part of a polygon on the outer side of one edge of a box (Sutherland-Hodgman, one plane)
  const clipOut = (pts, b, side) => {
    const keep = { E: (p) => p[0] >= b.maxX, W: (p) => p[0] <= b.minX, S: (p) => p[1] >= b.maxZ, N: (p) => p[1] <= b.minZ }[side];
    const cut = (p, q) => {
      const t = side === 'E' ? (b.maxX - p[0]) / (q[0] - p[0]) : side === 'W' ? (b.minX - p[0]) / (q[0] - p[0]) : side === 'S' ? (b.maxZ - p[1]) / (q[1] - p[1]) : (b.minZ - p[1]) / (q[1] - p[1]);
      return [+(p[0] + (q[0] - p[0]) * t).toFixed(1), +(p[1] + (q[1] - p[1]) * t).toFixed(1)];
    };
    const out = [];
    pts.forEach((p, k) => { const q = pts[(k + 1) % pts.length]; if (keep(p)) { out.push(p); if (!keep(q)) out.push(cut(p, q)); } else if (keep(q)) out.push(cut(p, q)); });
    return out.length >= 3 ? out : null;
  };
  const out = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    let pts = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
    if (inSea((pts[0][0] + pts[2][0]) / 2, (pts[0][1] + pts[2][1]) / 2)) continue; // (no field on the sea)
    const hits = boxes.filter((b) => pts.some((p) => inBox(p[0], p[1], b)));
    if (hits.length > 1) continue;
    if (hits.length) {
      // straddling one edge of an area: lay only the part outside it (at a corner of the box, nothing)
      const b = hits[0], cx = pts.reduce((s, p) => s + p[0], 0) / 4, cz = pts.reduce((s, p) => s + p[1], 0) / 4;
      const sides = [cx > b.maxX - S && 'E', cx < b.minX + S && 'W', cz > b.maxZ - S && 'S', cz < b.minZ + S && 'N'].filter(Boolean);
      if (sides.length !== 1 || !(pts = clipOut(pts, b, sides[0]))) continue;
    }
    const r = rnd();
    out.push({ kind: r < 0.7 ? 'farmland' : r < 0.92 ? 'grass' : 'wood', pts });
  }
  return out;
}

/**
 * Home: the house and, beside it, the jet park, at points in an area's own metres (CITY.home). Each is
 * built level by house.js / airfield.js, so their ground is flattened (terrain), nothing is built on
 * them, and they get private roads to the nearest quiet street (estateRoads), as kent-data.mjs gave
 * Beltinge its Home Drive and Maypole its Jet Centre Road.
 */
function estate(cfg, areas) {
  const A = areas.get(cfg.area);
  // (the house in city metres when `houseAt` says where, else in the area's own like the jet park)
  const home = cfg.houseAt ? { x: cfg.houseAt[0], z: cfg.houseAt[1] } : { x: A.ox + cfg.house[0], z: A.oz + cfg.house[1] }, airfield = { x: A.ox + cfg.jets[0], z: A.oz + cfg.jets[1] };
  // airfield.js: the fenced site x -230..+45, z -920..+50 of its origin, the approach strip x +-40, z -1320..-920
  const rects = [
    { minX: airfield.x - 230, maxX: airfield.x + 45, minZ: airfield.z - 920, maxZ: airfield.z + 50 },
    { minX: airfield.x - 40, maxX: airfield.x + 40, minZ: airfield.z - 1320, maxZ: airfield.z - 920 },
  ];
  const rectDist = (r, x, z) => Math.hypot(Math.max(r.minX - x, 0, x - r.maxX), Math.max(r.minZ - z, 0, z - r.maxZ));
  const grow = (r, m) => ({ minX: r.minX - m, maxX: r.maxX + m, minZ: r.minZ - m, maxZ: r.maxZ + m });
  // the plot house.js builds: x -31..31, z -32..+44 of the origin (hedges, lawn, motor court, drive)
  const plot = { minX: home.x - 31, maxX: home.x + 31, minZ: home.z - 32, maxZ: home.z + 44 };
  // Two jobs, two shapes, because the house stands in a street now rather than in a field.
  //  `cull` is what the house replaces, and is its own plot and nothing more: a 120 m circle used to be
  //    harmless on open land, but on a street it would have taken a neighbourhood down with it.
  //  `zones` is what gets levelled, and has to be bigger than the plot however small the plot is.
  //    terrain() works on a 100 m grid and reads the ground under the plot from the grid points around
  //    it, so holding only the points that land inside a 62 x 76 m plot can hold none at all and leave
  //    the house buried or afloat. Grown past the step, every point its own cells are read from is held
  //    at 0. It only levels: nothing is removed for being inside it.
  const jetZones = rects.map((r) => ({ dist: (x, z) => rectDist(r, x, z) - 40 }));
  const zones = [{ dist: (x, z) => rectDist(grow(plot, 110), x, z) }, ...jetZones];
  const cull = [{ dist: (x, z) => rectDist(plot, x, z) }, ...jetZones];
  // the house faces south: its drive leaves the gate 42 m south of it (house.js driveEnd), and the jet
  // park's gate is at its origin + (-120, 50); `junction` is where the jet park's road turns for the street
  const junction = cfg.junction ? [A.ox + cfg.junction[0], A.oz + cfg.junction[1]] : null;
  return { home, airfield, plot, zones, cull, junction, onto: cfg.onto || null, homeGate: [home.x, home.z + 42], jetGate: [airfield.x - 120, airfield.z + 50] };
}
let nextNodeId = 50_000_000; // nodes the bake adds itself (drive gates and joins), clear of every area's range
const newNode = (nodes, x, z) => { const id = nextNodeId++; nodes.set(id, { x: +x.toFixed(2), z: +z.toFixed(2), ways: [], signals: false, crossing: null, giveWay: false, stop: false, mini: false, levelCrossing: false }); return id; };
const privateRoad = (name, pts, ids, nodes) => {
  const way = { id: wayId(-1), name, ref: null, cls: 'service', limit: 20, nsl: false, oneway: false, lanesF: 1, lanesB: 1, lanesSrc: 'derived', rb: null, dual: false, link: false, bridge: false, tunnel: false, layer: 0,
    width: 5.0, pave: false, rural: false, turnLanes: null, pts: pts.map((p) => [+p[0].toFixed(2), +p[1].toFixed(2)]), nodes: ids, synthetic: true };
  for (const id of ids) if (id) nodes.get(id).ways.push(way.id);
  return way;
};
/**
 * A straight private road from node `from` (at point `at`) to the nearest quiet two-way street it can reach
 * without crossing a link road or running through the estate, joined at the foot of the perpendicular. A
 * street end the crop left at an area's edge stops being one (no cap, no No Entry sign: the road goes on).
 */
function addDrive(name, at, from, ways, nodes, avoid, onto = null) {
  const cands = [];
  for (const w of ways) {
    const r = RANK[w.cls] ?? 3;
    // (or onto the road named in `onto`, whatever it is: the house out between two towns joins the link road between them)
    if (onto ? w.name !== onto || w.oneway || w.rb : w.oneway || w.rb || (w.synthetic && w.outer !== 'ring') || w.link || r < 2 || r > 5) continue;
    for (let i = 0; i < w.pts.length - 1; i++) {
      const a = w.pts[i], b = w.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dz) / L2)), q = [a[0] + dx * t, a[1] + dz * t], d = hypot(q[0] - at[0], q[1] - at[1]);
      if (d < 900) cands.push({ w, i, q, d });
    }
  }
  cands.sort((p, q) => p.d - q.d);
  const best = cands.find((c) => { const seg = [at, c.q]; return !avoid.lines.some((l) => l !== c.w.pts && cross(l, seg)) && [0.25, 0.5, 0.75].every((f) => !avoid.inside(at[0] + (c.q[0] - at[0]) * f, at[1] + (c.q[1] - at[1]) * f)); });
  if (!best) throw new Error(`${name}: no street within 900 m of (${at}) reachable without crossing a link or the estate`);
  const { w, i, q } = best;
  let join;
  if (hypot(q[0] - w.pts[i][0], q[1] - w.pts[i][1]) < 1.5) join = w.nodes[i] || (w.nodes[i] = newNode(nodes, ...w.pts[i]));
  else if (hypot(q[0] - w.pts[i + 1][0], q[1] - w.pts[i + 1][1]) < 1.5) join = w.nodes[i + 1] || (w.nodes[i + 1] = newNode(nodes, ...w.pts[i + 1]));
  else { join = newNode(nodes, q[0], q[1]); w.pts.splice(i + 1, 0, [+q[0].toFixed(2), +q[1].toFixed(2)]); w.nodes.splice(i + 1, 0, join); }
  const jn = nodes.get(join);
  if (!jn.ways.includes(w.id)) jn.ways.push(w.id);
  jn.edge = false;
  return { drive: privateRoad(name, [at, q], [from, join], nodes), to: w.name || w.cls, m: Math.round(best.d) };
}
/**
 * The two private roads: the Home Drive, south out of the house's gate to the street the house stands on
 * (it faces that way -- a drive leaving the gate at a slant ran back past the house, through the garden),
 * and the Jet Centre Road, south out of the jet park's gate, along the fence to the junction and on from
 * there to the nearest quiet street. They were one chain of roads while the house stood beside the jet
 * park; now the house is in a town and they share nothing but the rule that each leaves its gate heading south.
 */
function estateRoads(E, ways, nodes, avoid) {
  const J = E.junction || [E.jetGate[0], E.jetGate[1] + 300];
  const g1 = newNode(nodes, ...E.homeGate), g2 = newNode(nodes, ...E.jetGate), j = newNode(nodes, ...J);
  // Each gate is in its site's south fence, so each road leaves it heading south. The house is in a street
  // now, so its drive is the few metres from the gate to that street's kerb and nothing more. The jet park
  // is still out on its own: its road runs south along the fence (a wall for 100 m), turns at the junction,
  // and goes on to the nearest quiet street -- the road the Home Drive used to reach it by, half a
  // kilometre from a house that is no longer there.
  const bend = [E.jetGate[0], J[1]];
  const jetRoad = privateRoad('Jet Centre Road', [E.jetGate, bend, J], [g2, 0, j], nodes);
  const home = addDrive('Home Drive', E.homeGate, g1, ways, nodes, avoid, E.onto);
  const jets = addDrive('Jet Centre Road', J, j, ways, nodes, avoid);
  return { roads: [jetRoad, home.drive, jets.drive],
    note: `Home Drive ${home.m} m from the gate on to ${home.to}, Jet Centre Road ${Math.round(lengthOf(jetRoad.pts))} m from the jet park's gate, then ${jets.m} m on to ${jets.to}` };
}



/**
 * The flyover roads (CITY.flyover; Richard's drawing of 1 Dec 2026). A dual carriageway ring road runs
 * through the ten outer towns, 2 km in from the city's edge, and three cross roads run through the
 * middle of the grid; all of it is a viaduct 6 m over the streets (`flyover`: net.js #buildDecks), so no
 * street is cut and the roads below carry on underneath. Where two of them cross there is a roundabout
 * up on the viaduct. Each town has an access junction: a roundabout on the nearest of these roads, from
 * which a road runs toward the test centre, up on the viaduct until it reaches a corridor with no street
 * in it, comes down a ramp there, and joins the nearest street. Driving on the left, the carriageway in
 * the direction a road is traced (the ring road clockwise) is the left-hand one.
 */
function flyover(cfg, areas, nodes, ctx, E) {
  const SEP = 7, R = cfg.ringR ?? 35, LANES = 2, LW = 3.65, RAMP = cfg.ramp ?? 200;
  const L = cfg.loop, RC = L.corner ?? 700;
  const W = L.x1 - L.x0 - 2 * RC, H = L.z1 - L.z0 - 2 * RC, q = (Math.PI * RC) / 2, P = 2 * W + 2 * H + 4 * q;
  const wrapP = (p) => ((p % P) + P) % P;
  // the ring road as a perimeter, clockwise from the end of the top-left corner: straights between rounded corners
  const loopAt = (p0) => {
    let p = wrapP(p0);
    const arc = (cx, cz, a0) => { const a = a0 + p / RC; return { x: cx + RC * Math.cos(a), z: cz + RC * Math.sin(a), t: [-Math.sin(a), Math.cos(a)] }; };
    if (p < W) return { x: L.x0 + RC + p, z: L.z0, t: [1, 0] };
    if ((p -= W) < q) return arc(L.x1 - RC, L.z0 + RC, -Math.PI / 2);
    if ((p -= q) < H) return { x: L.x1, z: L.z0 + RC + p, t: [0, 1] };
    if ((p -= H) < q) return arc(L.x1 - RC, L.z1 - RC, 0);
    if ((p -= q) < W) return { x: L.x1 - RC - p, z: L.z1, t: [-1, 0] };
    if ((p -= W) < q) return arc(L.x0 + RC, L.z1 - RC, Math.PI / 2);
    if ((p -= q) < H) return { x: L.x0, z: L.z1 - RC - p, t: [0, -1] };
    p -= H; return arc(L.x0 + RC, L.z0 + RC, Math.PI);
  };
  const clampP = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // where a point is along the ring road, by the nearest straight (a corner is never a junction)
  const loopProject = (x, z) => {
    const c = [
      { p: clampP(x, L.x0 + RC, L.x1 - RC) - (L.x0 + RC), d: Math.abs(z - L.z0) },
      { p: W + q + (clampP(z, L.z0 + RC, L.z1 - RC) - (L.z0 + RC)), d: Math.abs(x - L.x1) },
      { p: W + q + H + q + (L.x1 - RC - clampP(x, L.x0 + RC, L.x1 - RC)), d: Math.abs(z - L.z1) },
      { p: 2 * W + H + 3 * q + (L.z1 - RC - clampP(z, L.z0 + RC, L.z1 - RC)), d: Math.abs(x - L.x0) },
    ].sort((a, b) => a.d - b.d)[0];
    return c;
  };
  const roads = [{ id: 'loop', name: cfg.name, ref: cfg.ref || null, closed: true, at: loopAt, wrap: wrapP, project: loopProject, rbs: [] }];
  for (const c of cfg.cross) {
    const vertical = c.axis === 'x', p0 = vertical ? L.z0 : L.x0, p1 = vertical ? L.z1 : L.x1;
    roads.push({ id: `${c.axis}${c.at}`, name: c.name, ref: c.ref || null, closed: false, p0, p1, wrap: (p) => p, rbs: [],
      at: (p) => (vertical ? { x: c.at, z: p, t: [0, 1] } : { x: p, z: c.at, t: [1, 0] }),
      project: (x, z) => (vertical ? { p: clampP(z, p0, p1), d: Math.abs(x - c.at) } : { p: clampP(x, p0, p1), d: Math.abs(z - c.at) }) });
  }
  // --- the roundabouts: where the roads cross, and each town's access ---
  const rbs = [];
  const rbAt = (x, z) => rbs.find((r) => hypot(r.x - x, r.z - z) < 2 * R + 50);
  const addRb = (x, z, through, label = null) => {
    let rb = rbAt(x, z);
    if (!rb) { rb = { x, z, roads: [], label: null }; rbs.push(rb); }
    for (const road of through) { const pr = road.project(x, z); if (pr.d > 1 && !rb.roads.some((r) => r.road === road)) throw new Error(`flyover: (${x}, ${z}) is ${pr.d.toFixed(0)} m off ${road.name}`); if (!rb.roads.some((r) => r.road === road)) { rb.roads.push({ road, p: pr.p }); road.rbs.push({ rb, p: pr.p }); } }
    if (label) rb.label = label;
    return rb;
  };
  const loop = roads[0];
  for (const road of roads.slice(1)) {
    const a = road.at(road.p0), b = road.at(road.p1);
    addRb(a.x, a.z, [loop, road]); addRb(b.x, b.z, [loop, road]);
    for (const other of roads.slice(1)) if (other !== road && other.id[0] !== road.id[0]) { const vertical = road.id[0] === 'x'; const x = vertical ? +road.id.slice(1) : +other.id.slice(1), z = vertical ? +other.id.slice(1) : +road.id.slice(1); addRb(x, z, [road, other]); }
  }
  const towns = [];
  for (const acc of cfg.access) {
    const A = areas.get(acc.town); if (!A) throw new Error(`flyover: no area ${acc.town}`);
    const [x, z] = acc.at, road = roads.map((r) => ({ r, pr: r.project(x, z) })).sort((a, b) => a.pr.d - b.pr.d)[0].r;
    const c = road.at(road.project(x, z).p), rb = addRb(c.x, c.z, [road], A.name);
    rb.access = { A, tc: A.testCentres[0] };
    towns.push(rb);
  }
  for (const road of roads) road.rbs.sort((a, b) => a.p - b.p);
  // --- ways ---
  // (`outer`, like the ring roads round the towns: the traffic drives these but never starts out on one or heads for
  // one, and a test never leaves its town along one. Without it the cars that spawned on 500 m of viaduct beside a
  // test centre all came down the one ramp into the streets round it, and Guildford's tests ran 21 and 25 minutes)
  const base = { nsl: true, lanesSrc: 'derived', rb: null, link: false, bridge: true, tunnel: false, layer: 1, flyover: true, pave: false, rural: true, turnLanes: null, surface: 'asphalt', synthetic: true, outer: 'viaduct' };
  const ways = [], roundabouts = [], lines = [], under = [];
  const mk = (props, pts, ids) => { const way = { id: wayId(-1), ...base, ...props, pts: pts.map((p) => [+p[0].toFixed(2), +p[1].toFixed(2)]), nodes: ids }; for (const id of ids) if (id) { const nd = nodes.get(id); if (!nd.ways.includes(way.id)) nd.ways.push(way.id); } ways.push(way); under.push(way.pts); return way; };
  const cw = { cls: 'trunk', limit: 70, oneway: true, dual: true, lanesF: LANES, lanesB: 0, width: +(LANES * LW).toFixed(2) };
  const s = Math.sqrt(R * R - SEP * SEP), left = (t) => [t[1], -t[0]];
  // each roundabout's nodes on its ring, per road through it: the arriving and departing node of each carriageway
  for (const rb of rbs) {
    rb.nodes = {}; rb.pts = {};
    for (const { road, p } of rb.roads) {
      const c = road.at(p), t = c.t, n = left(t);
      const pt = (a, b) => [rb.x + t[0] * a + n[0] * b, rb.z + t[1] * a + n[1] * b];
      const P4 = { fwdIn: pt(-s, SEP), fwdOut: pt(s, SEP), bwdIn: pt(s, -SEP), bwdOut: pt(-s, -SEP) };
      const N4 = {}; for (const k of Object.keys(P4)) N4[k] = newNode(nodes, ...P4[k]);
      rb.nodes[road.id] = N4; rb.pts[road.id] = P4;
    }
  }
  // the carriageways between neighbouring roundabouts along each road
  const sample = (road, pa, pb, off, from, to) => { const Lp = road.closed ? (road.wrap(pb - pa) || P) : pb - pa, n = Math.max(1, Math.ceil(Lp / 12)), pts = [from]; for (let k = 1; k < n; k++) { const c = road.at(pa + (Lp * k) / n), nn = left(c.t); pts.push([c.x + nn[0] * off, c.z + nn[1] * off]); } pts.push(to); return { pts, n }; };
  for (const road of roads) {
    const list = road.rbs, m = list.length;
    for (let i = 0; i < (road.closed ? m : m - 1); i++) {
      const a = list[i], b = list[(i + 1) % m];
      const pa = a.p + s, pb = b.p - s;
      const na = a.rb.nodes[road.id], nb = b.rb.nodes[road.id], qa = a.rb.pts[road.id], qb = b.rb.pts[road.id];
      const f = sample(road, pa, pb, SEP, qa.fwdOut, qb.fwdIn);
      const fwd = mk({ ...cw, name: road.name, ref: road.ref }, f.pts, [na.fwdOut, ...new Array(f.n - 1).fill(0), nb.fwdIn]);
      const g = sample(road, pa, pb, -SEP, qa.bwdIn, qb.bwdOut);
      const bwd = mk({ ...cw, name: road.name, ref: road.ref }, g.pts.reverse(), [nb.bwdOut, ...new Array(g.n - 1).fill(0), na.bwdIn]);
      a.rb.out = a.rb.out || {}; b.rb.inn = b.rb.inn || {};
      (a.rb.arms = a.rb.arms || []).push({ road, dir: 'on', inWay: null, outWay: fwd.id, next: b.rb });
      (b.rb.arms = b.rb.arms || []).push({ road, dir: 'back', inWay: fwd.id, outWay: bwd.id, next: a.rb });
      // the 'on' arm at a takes bwd in; the 'back' arm at b takes fwd in (filled below)
      a.rb.arms[a.rb.arms.length - 1].inWay = bwd.id;
      lines.push(fwd.pts, bwd.pts);
    }
  }
  // --- access roads: from the ring, up on the viaduct toward the test centre, a ramp down where no street is, then on to the nearest street ---
  const zones = E ? E.cull : [];
  const segsNear = (A, x, z, r) => { const out = []; for (const w of A.ways) { if (w.synthetic || !w.pts) continue; for (let i = 0; i < w.pts.length - 1; i++) { const a = w.pts[i], b = w.pts[i + 1]; if (Math.max(a[0], b[0]) < x - r || Math.min(a[0], b[0]) > x + r || Math.max(a[1], b[1]) < z - r || Math.min(a[1], b[1]) > z + r) continue; out.push([a, b]); } } return out; };
  const rectOf = (x0, z0, ux, uz, len, hw) => { const nx = uz, nz = -ux; return [[x0 + nx * hw, z0 + nz * hw], [x0 + ux * len + nx * hw, z0 + uz * len + nz * hw], [x0 + ux * len - nx * hw, z0 + uz * len - nz * hw], [x0 - nx * hw, z0 - nz * hw]]; };
  const inRect = (r, x, z) => { let c = false; for (let i = 0, j = 3; i < 4; j = i++) { const a = r[i], b = r[j]; if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const hits = (segs, r) => segs.filter(([a, b]) => inRect(r, a[0], a[1]) || inRect(r, b[0], b[1]) || cross([a, b], [...r, r[0]])).length;
  const accessNote = [];
  for (const rb of towns) {
    const { A, tc } = rb.access, segs = segsNear(A, rb.x, rb.z, 900);
    const u0 = Math.atan2(tc.z - rb.z, tc.x - rb.x);
    const taken = Object.values(rb.pts).flatMap((P4) => Object.values(P4)).map((pt) => Math.atan2(pt[1] - rb.z, pt[0] - rb.x));
    let best = null;
    for (const da of [0, 15, -15, 30, -30, 45, -45, 60, -60]) {
      const ang = u0 + (da * Math.PI) / 180, ux = Math.cos(ang), uz = Math.sin(ang);
      if (taken.some((a) => Math.abs(norm180Rad(a - ang)) < (25 * Math.PI) / 180)) continue; // not on top of a carriageway's node
      for (let d = R + 40; d <= 700; d += 20) {
        const x0 = rb.x + ux * d, z0 = rb.z + uz * d, rect = rectOf(x0, z0, ux, uz, RAMP, 9);
        if (zones.some((zn) => rect.some(([x, z]) => zn.dist(x, z) <= 20))) continue;
        const n = hits(segs, rect);
        const sc = n * 1000 + d + Math.abs(da) * 3;
        if (!best || sc < best.sc) best = { sc, n, d, ux, uz, ang };
        if (n === 0) break;
      }
      if (best && best.n === 0 && best.sc < 1000) { /* a clear corridor at this angle: a smaller angle was tried first, so keep the first found */ }
    }
    if (!best) throw new Error(`flyover: no way down from the ring road for ${A.name}`);
    if (best.n > 0) throw new Error(`flyover: no corridor without a street for ${A.name}'s ramp (best has ${best.n})`);
    const { d, ux, uz } = best;
    const linkPt = [rb.x + ux * R, rb.z + uz * R], top = [rb.x + ux * d, rb.z + uz * d], foot = [rb.x + ux * (d + RAMP), rb.z + uz * (d + RAMP)];
    const nLink = newNode(nodes, ...linkPt), nTop = newNode(nodes, ...top), nFoot = newNode(nodes, ...foot);
    const name = `${A.name} Access Road`;
    const up = mk({ cls: 'primary', limit: 40, nsl: false, oneway: false, dual: false, lanesF: 1, lanesB: 1, width: 7.3, name, ref: null }, [linkPt, top], [nLink, nTop]);
    const ramp = mk({ cls: 'primary', limit: 40, nsl: false, oneway: false, dual: false, lanesF: 1, lanesB: 1, width: 7.3, name, ref: null, bridge: false, layer: 0, flyover: false }, [top, foot], [nTop, nFoot]);
    // and from the foot of the ramp to the nearest street
    const drive = addDrive(name, foot, nFoot, A.ways, nodes, { lines: ctx.built, inside: () => false });
    drive.drive.cls = 'primary'; drive.drive.limit = 30; drive.drive.width = 7.3; drive.drive.rural = false; drive.drive.outer = 'viaduct';
    ways.push(drive.drive); under.push(drive.drive.pts);
    rb.link = { node: nLink, pt: linkPt, way: up };
    accessNote.push(`${A.name}: ${Math.round(d - R)} m up, a ${RAMP} m ramp, ${drive.m} m on to ${drive.to}`);
    lines.push(up.pts, ramp.pts, drive.drive.pts);
  }
  // --- the rings, and the roundabout records ---
  const bearing = (dx, dz) => (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360;
  for (const rb of rbs) {
    const pts = {}, ids = {};
    for (const [rid, P4] of Object.entries(rb.pts)) for (const k of Object.keys(P4)) { pts[`${rid}:${k}`] = P4[k]; ids[`${rid}:${k}`] = rb.nodes[rid][k]; }
    if (rb.link) { pts.link = rb.link.pt; ids.link = rb.link.node; }
    const ang = (k) => Math.atan2(pts[k][1] - rb.z, pts[k][0] - rb.x);
    const order = Object.keys(pts).sort((a, b) => ang(a) - ang(b));
    const id = `rbf${rbs.indexOf(rb)}`, name = rb.label ? `${rb.label} Junction` : rb.roads.map((r) => r.road.name).join(' and ') + ' Junction';
    const ringWays = [];
    for (let i = 0; i < order.length; i++) {
      const a = order[i], b = order[(i + 1) % order.length];
      let a0 = ang(a), a1 = ang(b); if (a1 <= a0) a1 += 2 * Math.PI;
      const n = Math.max(2, Math.round(((a1 - a0) * R) / 4)), rp = [pts[a]], ri = [ids[a]];
      for (let k = 1; k < n; k++) { const g = a0 + ((a1 - a0) * k) / n; rp.push([rb.x + R * Math.cos(g), rb.z + R * Math.sin(g)]); ri.push(0); }
      rp.push(pts[b]); ri.push(ids[b]);
      ringWays.push(mk({ cls: 'trunk', limit: 40, nsl: false, oneway: true, lanesF: LANES, lanesB: 0, lanesSrc: 'tag', rb: id, dual: false, width: LANES * 4, name, ref: null }, rp, ri).id);
    }
    const arms = [];
    for (const arm of rb.arms || []) {
      const N4 = rb.nodes[arm.road.id], c = arm.road.at(rb.roads.find((r) => r.road === arm.road).p), t = c.t;
      const sgn = arm.dir === 'on' ? 1 : -1;
      const inNode = arm.dir === 'on' ? N4.bwdIn : N4.fwdIn, outNode = arm.dir === 'on' ? N4.fwdOut : N4.bwdOut;
      const dest = arm.next.label || arm.road.name;
      arms.push({ bearing: +bearing(t[0] * sgn, t[1] * sgn).toFixed(1), node: inNode, exitNode: outNode, entry: true, exit: true, entryWays: [arm.inWay], exitWays: [arm.outWay], entryLanes: LANES, exitLanes: LANES, names: [arm.road.name], refs: arm.road.ref ? [arm.road.ref] : [], cls: 'trunk', signed: false, dest });
    }
    if (rb.link) arms.push({ bearing: +bearing(rb.link.pt[0] - rb.x, rb.link.pt[1] - rb.z).toFixed(1), node: rb.link.node, exitNode: rb.link.node, entry: true, exit: true, entryWays: [rb.link.way.id], exitWays: [rb.link.way.id], entryLanes: 1, exitLanes: 1, names: [rb.link.way.name], refs: [], cls: 'primary', signed: false, dest: rb.label });
    arms.sort((a, b) => a.bearing - b.bearing);
    roundabouts.push({ id, name, x: +rb.x.toFixed(1), z: +rb.z.toFixed(1), r: R, lanes: LANES, lanesSrc: 'tag', laneW: 4, island: +(R - LANES * 4).toFixed(1), sense: 1, limit: 40, signals: false, mini: false, cls: 'trunk', ringWays, ringNodes: order.map((k) => ids[k]), arms });
  }
  for (const l of lines) ctx.built.push(l);
  const km = ways.filter((w) => w.dual).reduce((t, w) => t + lengthOf(w.pts), 0) / 2000;
  return { ways, roundabouts, lines, under, note: `${cfg.name} and ${cfg.cross.length} cross roads: ${km.toFixed(1)} km of dual carriageway on the viaduct, ${rbs.length} roundabouts (${towns.length} with a way down to a town). ` + accessNote.join('; ') };
}
const norm180Rad = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
/** the houses in a strip under the viaduct and its ramps come down (a roof at 8 m through a deck at 6) */
function clearUnder(areas, polylines, r = 14) {
  const CELL = 20, grid = new Map(), key = (x, z) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
  for (const pl of polylines) for (let i = 0; i < pl.length - 1; i++) { const a = pl[i], b = pl[i + 1], L = hypot(b[0] - a[0], b[1] - a[1]) || 1; for (let t = 0; t <= L; t += 6) { const x = a[0] + ((b[0] - a[0]) * t) / L, z = a[1] + ((b[1] - a[1]) * t) / L; const k = key(x, z); if (!grid.has(k)) grid.set(k, []); grid.get(k).push([x, z]); } }
  const near = (x, z) => { for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of grid.get(`${Math.floor(x / CELL) + i},${Math.floor(z / CELL) + j}`) || []) if (hypot(p[0] - x, p[1] - z) < r) return true; return false; };
  const hitsBldg = (pts) => {
    let cx = 0, cz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      cx += a[0]; cz += a[1];
      if (near(a[0], a[1])) return true;
      const L = hypot(b[0] - a[0], b[1] - a[1]);
      if (L > 8) {
        const steps = Math.ceil(L / 8);
        for (let k = 1; k < steps; k++) if (near(a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps)) return true;
      }
    }
    return pts.length > 0 && near(cx / pts.length, cz / pts.length);
  };
  let n = 0;
  for (const A of areas.values()) { const keep = A.buildings.filter((b) => !hitsBldg(b.pts)); n += A.buildings.length - keep.length; A.buildings = keep; }
  return n;
}


/**
 * The sea (CITY.sea): the city is an island. Its shore runs `margin` m outside the towns' boxes, and the
 * sea runs in along a channel south of Canterbury to Herne Bay's own sea, which keeps its real coastline.
 * The sea is one polygon with the island cut out of it (the ring round the outside joined to the ring
 * round the island by a zero-width cut, which an even-odd point test reads right), the coastline the
 * island's shore as one closed chain, and `seaLevel` one flat level all round (scenery.js: a sea wall
 * and a beach the whole way, no cliff).
 */
const inPolyEO = (P, x, z) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
function islandSea(cfg, areas, box) {
  const M = cfg.margin, K = areas.get('kent');
  const x0 = box.minX - M, x1 = box.maxX + M, z0 = box.minZ - M, z1 = box.maxZ + M;
  const coast = (K?.coastline || []).filter((p) => Array.isArray(p) && p[0] >= K.box.minX && p[0] <= K.box.maxX).sort((a, b) => a[0] - b[0]);
  if (coast.length < 2) throw new Error('islandSea: no Herne Bay coastline');
  const zAt = (x) => { for (let i = 0; i < coast.length - 1; i++) { const a = coast[i], b = coast[i + 1]; if ((a[0] - x) * (b[0] - x) <= 0 && a[0] !== b[0]) return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]); } return x < coast[0][0] ? coast[0][1] : coast[coast.length - 1][1]; };
  const wx = K.box.minX, ex = K.box.maxX, bank = cfg.bank;
  // the island's shore, clockwise on the map from its top-left corner: round the outside, in along the
  // channel's north bank, down the west end of Herne Bay's sea, along Herne Bay's real coast, and out again
  const shore = [[x0, z0], [x1, z0], [x1, bank], [wx, bank], [wx, zAt(wx)], ...coast.filter((p) => p[0] > wx && p[0] < ex).map((p) => [p[0], p[1]]), [ex, zAt(ex)], [x1, zAt(ex)], [x1, z1], [x0, z1]];
  const far = 3000, outer = [[x0 - far, z0 - far], [x1 + far, z0 - far], [x1 + far, z1 + far], [x0 - far, z1 + far]];
  const inner = shore.slice().reverse();
  const sea = [...outer, outer[0], ...inner, inner[0], outer[0]].map((p) => [+p[0].toFixed(1), +p[1].toFixed(1)]);
  // the water itself as simple pieces (scenery.js caps each at seaLevel): the four strips of the frame round the
  // island, and the bay at Herne Bay with its channel. One plane over the whole sea's extent lay under the island
  // too, and where the land stands below -0.3 m (the Mersey valley in Warrington) the streets were under water.
  const zc = zAt(ex), bay = [[wx, bank], [x1, bank], [x1, zc], [ex, zc], ...coast.filter((p) => p[0] > wx && p[0] < ex).map((p) => [p[0], p[1]]).reverse(), [wx, zAt(wx)]];
  const seaParts = [[[x0 - far, z0 - far], [x1 + far, z0 - far], [x1 + far, z0], [x0 - far, z0]], [[x0 - far, z1], [x1 + far, z1], [x1 + far, z1 + far], [x0 - far, z1 + far]], [[x1, z0], [x1 + far, z0], [x1 + far, z1], [x1, z1]], [[x0 - far, z0], [x0, z0], [x0, z1], [x0 - far, z1]], bay].map((P) => P.map((p) => [+p[0].toFixed(1), +p[1].toFixed(1)]));
  // the ground: every town's grid is its own DEM, relative to its centre, so half the land sits 'below' a sea at
  // -0.3 m; the sea's ground is held at 0 and the land eases down to it over the 300 m behind the shore, like
  // the ground round the house (terrain's `flat` zones): in the water, -1; on land, the distance to the shore
  const segD = (x, z, a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2)); return hypot(a[0] + dx * u - x, a[1] + dz * u - z); };
  const ring = [...shore, shore[0]];
  const zone = { dist: (x, z) => { if (inPolyEO(sea, x, z)) return -1; let d = Infinity; for (let i = 0; i < ring.length - 1; i++) { const v = segD(x, z, ring[i], ring[i + 1]); if (v < d) d = v; } return d; } };
  return { sea, seaParts, zone, coastline: [...shore, shore[0]].map((p) => [+p[0].toFixed(1), +p[1].toFixed(1)]), seaLevel: cfg.level, km: shore.slice(1).reduce((t, p, i) => t + hypot(p[0] - shore[i][0], p[1] - shore[i][1]), 0) / 1000 };
}


/**
 * A ring road stops at the sea. Herne Bay's north side is its seafront, so its ring road ran round that
 * side in the water: each ring piece is cut where it enters the sea, and what is left is trimmed back
 * to the last street it serves, so no stub runs out to the shore for nothing.
 */
function ringsOutOfTheSea(outerWays, nodes, inSea) {
  const out = [];
  let cut = 0;
  for (const w of outerWays) {
    if (w.outer !== 'ring' || !w.pts.some((p) => inSea(p[0], p[1]))) { out.push(w); continue; }
    cut++;
    for (const id of w.nodes) if (id) { const n = nodes.get(id); n.ways = n.ways.filter((x) => x !== w.id); }
    const runs = []; let run = null;
    for (let i = 0; i < w.pts.length; i++) {
      if (inSea(w.pts[i][0], w.pts[i][1])) { run = null; continue; }
      if (!run) runs.push((run = { pts: [], ids: [] }));
      run.pts.push(w.pts[i]); run.ids.push(w.nodes[i]);
    }
    for (const r of runs) {
      // trimmed to the streets it serves: a node with another way on it is one
      const isJ = (id) => id && (nodes.get(id)?.ways.length || 0) > 0;
      let a = r.ids.findIndex(isJ), b = r.ids.length - 1; while (b >= 0 && !isJ(r.ids[b])) b--;
      if (a < 0 || b <= a) continue;
      const pts = r.pts.slice(a, b + 1), ids = r.ids.slice(a, b + 1);
      const way = { ...w, id: wayId(-1), pts, nodes: ids };
      for (const id of ids) if (id) nodes.get(id).ways.push(way.id);
      out.push(way);
    }
  }
  return { ways: out, cut };
}

// ---------- bake ----------
const areas = new Map();
CITY.areas.forEach((area, k) => {
  const d = read(area.src || area.id);
  const A = prepare(area, d, k);
  A.name = area.name; A.id = area.id; A.origin = d.origin; A.attribution = d.attribution;
  shift(A, area.at[0], area.at[1]);
  areas.set(area.id, A);
});
const nodes = new Map();
for (const A of areas.values()) for (const [id, n] of A.nodes) { if (nodes.has(id)) throw new Error(`node id ${id} in two areas`); nodes.set(id, n); }
const E = CITY.home.house || CITY.home.houseAt ? estate(CITY.home, areas) : null;
// (a link road keeps clear of the house's own plot and the jet park, not of all the ground levelled round
// them: with the towns 200 m apart, the house stands in the gap between two of them, beside the road)
const linkCtx = { zones: E ? E.cull : [], built: [] };
const links = CITY.links.map((L) => link(L, areas, linkCtx));
const fly = CITY.flyover ? flyover(CITY.flyover, areas, nodes, linkCtx, E) : { ways: [], roundabouts: [], lines: [], under: [], note: null };
const cleared = fly.under.length ? clearUnder(areas, fly.under) : 0;
const all = (k) => [...areas.values()].flatMap((A) => A[k]);
const box = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
for (const A of areas.values()) { box.minX = Math.min(box.minX, A.box.minX); box.maxX = Math.max(box.maxX, A.box.maxX); box.minZ = Math.min(box.minZ, A.box.minZ); box.maxZ = Math.max(box.maxZ, A.box.maxZ); }
const island = CITY.sea ? islandSea(CITY.sea, areas, box) : null;
const bounds = { minX: box.minX - 1500, maxX: box.maxX + 1500, minZ: box.minZ - 1500, maxZ: box.maxZ + 1500 };
const home = areas.get(CITY.home.area);
const ways = [...all('ways'), ...links.flatMap((l) => l.ways), ...fly.ways];
const outer = [...areas.values()].map((A) => ({ A, ...outerRoads(A, A.ways, nodes, links.flatMap((l) => l.ways)) }));
if (island) for (const o of outer) { const r = ringsOutOfTheSea(o.ways, nodes, (x, z) => inPolyEO(island.sea, x, z)); o.ways = r.ways; o.seaCut = r.cut; }
ways.push(...outer.flatMap((o) => o.ways));
// what the house and the jet park stand on -- their own ground, not the wider patch that gets levelled
const inEstate = (x, z) => !!E && E.cull.some((f) => f.dist(x, z) <= 0);
// (the private roads may not cross a link road or a ring road, nor run through the house or the jet park themselves)
const estateAvoid = { lines: [...linkCtx.built, ...outer.flatMap((o) => o.ways.map((w) => w.pts))], inside: (x, z) => !!E && inBox(x, z, E.plot) };
const estateNet = E ? estateRoads(E, ways, nodes, estateAvoid) : null;
if (estateNet) ways.push(...estateNet.roads);
for (const A of areas.values()) A.buildings = A.buildings.filter((b) => !b.pts.some((p) => inEstate(p[0], p[1])));
// a building kept for its centre that pokes out past the crop into a ring road, or a street's way out to one, is left out
{
  const G = 20, grid = new Map(), at = (x, z) => `${Math.floor(x / G)},${Math.floor(z / G)}`;
  for (const w of outer.flatMap((o) => o.ways)) for (let i = 0; i < w.pts.length - 1; i++) {
    const a = w.pts[i], c = w.pts[i + 1], L = hypot(c[0] - a[0], c[1] - a[1]) || 1;
    for (let t = 0; t <= L; t += 1.5) { const p = [a[0] + ((c[0] - a[0]) * t) / L, a[1] + ((c[1] - a[1]) * t) / L, w.width / 2 + 1.5], k = at(p[0], p[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); }
  }
  const segD = (p, a, c) => { const dx = c[0] - a[0], dz = c[1] - a[1], L2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L2)); return hypot(a[0] + dx * u - p[0], a[1] + dz * u - p[1]); };
  const inside = (p, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const inTheWay = (b) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of b.pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    for (let i = Math.floor((x0 - 10) / G); i <= Math.floor((x1 + 10) / G); i++) for (let j = Math.floor((z0 - 10) / G); j <= Math.floor((z1 + 10) / G); j++)
      for (const p of grid.get(`${i},${j}`) || []) if (inside(p, b.pts) || b.pts.some((q, k) => segD(p, q, b.pts[(k + 1) % b.pts.length]) < p[2])) return true;
    return false;
  };
  let gone = 0;
  for (const A of areas.values()) A.buildings = A.buildings.filter((b) => { const hit = inTheWay(b); if (hit) gone++; return !hit; });
  console.log(`  ${gone} buildings at the edge of an area left out: in the way of a ring road or a way out to one`);
}
// Touching is not enough: every road has to be drivable TO and FROM every other. The island drop
// above is undirected, so it keeps one-way fragments a car can drive into and never out of (Milton
// Keynes' Goslington, Manchester's Broad Oak Lane, Stoke's Bradford Terrace, three Coventry slip
// nodes) and others nothing can reach at all (1.5 km of Coventry motorway and its slips). A learner
// or a traffic car that enters one is stuck there for the rest of the test.
// Drop a way with no node in the main strongly connected component, and trim one whose tip hangs
// outside it: a stranded node is always at an end, because a node between two mutually reachable
// ones is itself mutually reachable. Repeat until nothing moves -- dropping a way can strand its
// neighbour. tools/lanes-check.mjs fails if any of this is left.
const undrivable = { ways: new Set(), nodes: new Set() };
{
  const lenOf = (pts) => { let L = 0; for (let i = 1; i < pts.length; i++) L += hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return L; };
  let dropped = 0, trimmed = 0, metres = 0;
  for (let pass = 1; pass <= 8; pass++) {
    const fwd = new Map(), rev = new Map(), seen = new Set();
    const edge = (a, b) => {
      if (!fwd.has(a)) fwd.set(a, []); fwd.get(a).push(b);
      if (!rev.has(b)) rev.set(b, []); rev.get(b).push(a);
    };
    for (const w of ways) {
      const ns = w.nodes.filter(Boolean);
      for (const n of ns) seen.add(n);
      for (let i = 1; i < ns.length; i++) { edge(ns[i - 1], ns[i]); if (!w.oneway) edge(ns[i], ns[i - 1]); }
    }
    // Kosaraju, iterative: the recursion is 60k deep on this map
    const order = [], vis = new Set();
    for (const s of seen) {
      if (vis.has(s)) continue;
      const st = [[s, 0]]; vis.add(s);
      while (st.length) {
        const t = st[st.length - 1], nb = fwd.get(t[0]) || [];
        if (t[1] < nb.length) { const n = nb[t[1]++]; if (!vis.has(n)) { vis.add(n); st.push([n, 0]); } }
        else { order.push(t[0]); st.pop(); }
      }
    }
    const comp = new Map();
    for (let i = order.length - 1, c = 0; i >= 0; i--) {
      const s = order[i]; if (comp.has(s)) continue;
      const st = [s]; comp.set(s, c);
      while (st.length) { const v = st.pop(); for (const n of rev.get(v) || []) if (!comp.has(n)) { comp.set(n, c); st.push(n); } }
      c++;
    }
    const size = new Map();
    for (const n of seen) size.set(comp.get(n), (size.get(comp.get(n)) || 0) + 1);
    let main = null; for (const [k, n] of size) if (main == null || n > size.get(main)) main = k;
    let moved = 0;
    for (let i = ways.length - 1; i >= 0; i--) {
      const w = ways[i], ns = w.nodes;
      let a = -1, b = -1;
      for (let j = 0; j < ns.length; j++) if (ns[j] && comp.get(ns[j]) === main) { if (a < 0) a = j; b = j; }
      if (a >= 0 && a === 0 && b === ns.length - 1) continue;
      const pts = a < 0 ? [] : w.pts.slice(a, b + 1);
      if (pts.length < 2) { metres += lenOf(w.pts); undrivable.ways.add(w.id); ways.splice(i, 1); dropped++; moved++; continue; }
      metres += lenOf(w.pts) - lenOf(pts);
      w.pts = pts; w.nodes = ns.slice(a, b + 1); trimmed++; moved++;
    }
    if (!moved) break;
  }
  const used = new Set(ways.flatMap((w) => w.nodes).filter(Boolean));
  for (const n of [...nodes.keys()]) if (!used.has(n)) { nodes.delete(n); undrivable.nodes.add(n); }
  const kept = new Set(ways.map((w) => w.id));
  for (const n of nodes.values()) if (n.ways) n.ways = n.ways.filter((id) => kept.has(id));
  console.log(`  not drivable both ways: ${dropped} ways dropped, ${trimmed} trimmed (${metres.toFixed(0)} m), ${undrivable.nodes.size} nodes left out`);
}
// OSM's width on a street is sometimes the whole street, wall to wall, and region-data.mjs took it as
// the carriageway: nine Stoke terraces were laid 14 to 23 m wide with one lane each way (Louise Street
// 23 m). Two lanes are 7.3 m; past 9 m, which leaves room for parking bays, the tag is not the
// carriageway, and the street gets what its class would have had. region-data.mjs now does the same
// when a town is baked; this covers the towns already baked.
{
  let narrowed = 0;
  for (const w of ways) {
    if (w.rb || w.oneway || (w.lanesF || 1) + (w.lanesB || 1) > 2 || !(w.width > 9)) continue;
    w.width = w.cls === 'residential' ? (w.limit <= 20 ? 6.0 : 6.5) : w.cls === 'living_street' || w.cls === 'service' ? 5.0 : w.cls === 'unclassified' ? 6.0 : w.cls === 'tertiary' ? 6.5 : 7.3;
    narrowed++;
  }
  if (narrowed) console.log(`  ${narrowed} two-lane streets tagged wider than 9 m laid at their class width`);
}
const out = {
  attribution: [...new Set([...areas.values()].map((A) => A.attribution))].join(' | '),
  osm_base: 'per area, see each area\'s own region.json',
  region: CITY.id, name: CITY.name,
  idNote: 'node ids: each area\'s own (from its region.json) plus a million per area, Kent unchanged; way ids are OSM way ids (negative = cut at a crop, synthetic, or a Driving City link road)',
  origin: home.origin,
  bounds,
  areas: [...areas.values()].map((A) => ({ id: A.id, name: A.name, x: A.ox, z: A.oz, box: A.box })),
  ways,
  nodes: Object.fromEntries([...nodes].map(([id, n]) => [id, n])),
  roundabouts: [...all('roundabouts'), ...fly.roundabouts], minis: all('minis'), signals: all('signals'), crossings: all('crossings'), calming: all('calming'),
  levelCrossings: all('levelCrossings'), railways: all('railways'), rivers: all('rivers'),
  coastline: island ? island.coastline : all('coastline'), sea: island ? island.sea : all('sea'), ...(island ? { seaLevel: island.seaLevel, seaParts: island.seaParts } : {}),
  buildings: all('buildings'), landuse: [...all('landuse'), ...countryside(areas, bounds, island ? (x, z) => inPolyEO(island.sea, x, z) : undefined)].filter((l) => !inEstate(...centroid(l.pts))), landmarks: all('landmarks'),
  // each area is a place in its own right, so the signs at a link road name the next area
  places: [...[...areas.values()].map((A) => ({ name: A.name, x: (A.box.minX + A.box.maxX) / 2, z: (A.box.minZ + A.box.maxZ) / 2, r: Math.round(hypot(A.box.maxX - A.box.minX, A.box.maxZ - A.box.minZ) / 2 + 200), rank: 1 })), ...all('places').filter((p) => !CITY.areas.some((a) => a.name === p.name))],
  testCentres: all('testCentres'),
  // a junction's own light plan (driving-city.mjs `signals`), by its group name in the city
  signalPlans: Object.fromEntries(CITY.areas.flatMap((a) => Object.entries(a.signals || {}).map(([k, v]) => [`${a.id}:${k}`, v]))),
  home: E ? E.home : home.home || null, airfield: E ? E.airfield : home.airfield,
  terrain: terrain(areas, bounds, [...(E ? E.zones : []), ...(island ? [island.zone] : [])]),
};
// a light, crossing or hump pinned to a node or way the drop above removed would point at nothing
{
  let gone = 0;
  for (const k of ['signals', 'crossings', 'minis', 'levelCrossings']) {
    const before = out[k].length;
    out[k] = out[k].filter((r) => !undrivable.nodes.has(r.node) && !(r.way != null && undrivable.ways.has(r.way)));
    gone += before - out[k].length;
  }
  const beforeCalm = out.calming.length;
  out.calming = out.calming.filter((r) => !undrivable.ways.has(r.way));
  gone += beforeCalm - out.calming.length;
  if (gone) console.log(`  ${gone} signals/crossings/minis/level crossings/calming left out with the roads they sat on`);
}
// narrow streets, from how close the houses on them stand (tools/narrow-streets.mjs): before the
// buildings are cut back to the roads, which would otherwise measure the old width back
{
  const { n, km, hist } = findNarrow(out.ways, out.buildings);
  if (process.env.NARROW_HIST) console.log('  front-to-front gaps (km of street by metre):', Object.entries(hist).map(([k, v]) => k + ':' + v.toFixed(0)).join(' '));
  console.log(`  narrow streets: ${n} side streets, ${km.toFixed(1)} km, laid at their houses' width`);
}
// buildings off the roads (tools/building-clearance.mjs), last, so it sees the roads as they ship
{
  const { buildings, stat } = clearBuildings(out.ways, out.buildings);
  console.log(`  buildings in a road: ${stat.cut} cut back to the kerb line, ${stat.through} left out with a road through them, ${stat.sliver} left out as slivers (${stat.m2.toFixed(0)} m2 in all)${stat.left ? `, ${stat.left} still over a line` : ''}`);
  out.buildings = buildings;
}
const file = path.join(ROOT, 'public/assets/city/region.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out));
console.log(`${CITY.name}: ${areas.size} areas, ${ways.length} ways, ${nodes.size} nodes, ${out.roundabouts.length} rings, ${out.signals.length} signal nodes, ${out.testCentres.length} test centres, ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`);
for (const A of areas.values()) console.log(`  ${A.name.padEnd(12)} at ${A.ox},${A.oz}  ${A.ways.length} ways, ${A.testCentres.map((t) => t.name).join(', ')}`);
for (const l of links) console.log(`  link (${l.kind}) ${l.from} -> ${l.to}: ${l.km.toFixed(2)} km`);
for (const o of outer) console.log(`  ${o.A.name} Ring Road: ${o.note}`);
if (fly.note) console.log(`  ${fly.note}; ${cleared} buildings under it taken down`);
if (island) console.log(`  an island: ${island.km.toFixed(1)} km of shore, the sea at ${island.seaLevel} m; ring roads cut at the sea: ${outer.filter((o) => o.seaCut).map((o) => o.A.name).join(', ') || 'none'}`);
if (E) console.log(`  home at ${E.home.x},${E.home.z}, jets at ${E.airfield.x},${E.airfield.z}; ${estateNet.note}`);
