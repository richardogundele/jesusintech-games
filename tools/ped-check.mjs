#!/usr/bin/env node
// Do the people keep off the road? Runs the real pedestrians (src/kent/traffic.js, no cars) round a
// spread of places in Driving City and asks, every step, where each of them is standing on the roads
// as roads.js draws them:
//
//   1. off the carriageway   nobody who is walking, waiting or on an island is on a carriageway, or
//                            inside a roundabout (a drive or a car park's entrance is not one: the
//                            footway runs on across it)
//   2. crossing at crossings whoever is in the road is on a zebra or a signalled crossing, within
//                            3 m of it along the road
//   3. they still get about  people do turn corners and do cross (a rule that kept everyone off the
//                            road by standing them still would pass 1 and 2)
//
//   node tools/ped-check.mjs [--sites 48] [--secs 240] [--impl src/kent/traffic.js] [-v]
//
// Before it was looked for (2026-11-29), 5.95% of the time a person was out was spent on a carriageway
// that was not a crossing: the last metres of every side road, the middle of dual roads, the lanes
// a road widens by on its way in to a roundabout.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RoadNet } from '../src/kent/net.js';
import { netView, _internals } from '../src/kent/roads.js';
import { frameAt } from '../src/kent/markings.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const SITES = +opt('sites', 48), SECS = +opt('secs', 240), verbose = argv.includes('-v'), DT = 0.05;
const { KentTraffic } = await import(pathToFileURL(path.resolve(REPO, opt('impl', 'src/kent/traffic.js'))).href);
const region = JSON.parse(fs.readFileSync(path.join(REPO, 'public/assets/city/region.json'), 'utf8'));
const net = new RoadNet(region), view = netView(net), { prepWay } = _internals;

/** how far inside a carriageway as drawn (x, z) is (0: on none), and which: not drives; a roundabout is one all over */
function onCarriageway(x, z, h = 0) {
  let worst = 0, which = null;
  for (const { way, i } of net.grid.near(x, z, 16)) {
    if (way.cls === 'service') continue;
    if (way.rb) { const rb = net.roundabouts.get(way.rb); if (rb) { const d = rb.r - Math.hypot(x - rb.x, z - rb.z); if (d > worst) { worst = d; which = way; } } continue; }
    const a = way.pts[i], b = way.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
    if (L < 1e-6) continue;
    const al = ((x - a[0]) * dx + (z - a[1]) * dz) / L;
    if (al < -0.01 || al > L + 0.01) continue;
    const lat = ((x - a[0]) * dz - (z - a[1]) * dx) / L; // + = left of the way
    const p = prepWay(view, way), f = frameAt(p.frames, ((way.cum[i] + al) * p.len) / (way.len || 1));
    const into = lat > 0 ? f.hwL - lat : f.hwR + lat;
    if (into <= worst) continue;
    if ((way.hasDeck || h) && Math.abs((way.hasDeck ? net.deckAt(way, way.cum[i] + al) : 0) - h) > 2) continue;
    worst = into; which = way;
  }
  onCarriageway.way = which;
  return worst;
}

// the places: junctions of streets with footways, spread over every area, and the one this was written for
const sites = [{ x: -500, z: 690, name: 'A320 Woking Road at the Stoughton Road roundabout (Guildford)' }];
{
  const per = Math.max(1, Math.ceil((SITES - 1) / region.areas.length));
  for (const a of region.areas) {
    const c = [...net.nodes.values()].filter((n) => n.x > a.box.minX + 300 && n.x < a.box.maxX - 300 && n.z > a.box.minZ + 300 && n.z < a.box.maxZ - 300 && n.ways.length >= 2 && n.ways.every((r) => r.way.pave && !r.way.rb && r.way.limit < 50));
    // (half of them by a crossing or a roundabout, where there is most to get wrong)
    const busy = c.filter((n) => (region.crossings || []).some((k) => Math.abs(k.x - n.x) < 150 && Math.abs(k.z - n.z) < 150) || [...net.roundabouts.values()].some((r) => Math.hypot(r.x - n.x, r.z - n.z) < 150));
    for (let k = 0; k < per && sites.length < SITES; k++) { const list = k % 2 === 0 && busy.length ? busy : c; if (!list.length) continue; const n = list[Math.floor(((k + 0.5) / per) * list.length)]; sites.push({ x: n.x, z: n.z, name: `${a.name} (${n.x.toFixed(0)}, ${n.z.toFixed(0)})` }); }
  }
}
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const tot = { steps: 0, onRoad: 0, crossSteps: 0, crossOff: 0, turns: 0, crossed: 0, islands: 0, gone: 0, worst: 0 };
const notes = [], cells = new Map();
sites.forEach((site, si) => {
  const scene = { add() {}, remove() {} };
  const T = new KentTraffic({ net, scene, signals: null, maxCars: 0, maxPeds: 55, rnd: rng(1000 + si) });
  const st = { steps: 0, onRoad: 0, crossSteps: 0, crossOff: 0 };
  const lastWay = new Map();
  let crossed0 = 0;
  for (let t = 0; t < SECS; t += DT) {
    T.update(DT, null, { x: site.x, z: site.z });
    for (const p of T.peds) {
      if (!p.way) continue;
      if (lastWay.has(p) && lastWay.get(p) !== p.way && p.state === 'walk') tot.turns++;
      lastWay.set(p, p.way);
      if (p.state === 'island') tot.islands++;
      const h = p.way.hasDeck ? net.deckAt(p.way, Math.max(0, Math.min(p.way.len, p.s))) : 0;
      if (p.state === 'cross') {
        st.crossSteps++;
        const r = p.rec; if (r && Math.hypot(p.x - r.x, p.z - r.z) > Math.max(12, r.way.halfW + 4)) st.crossOff++;
        continue;
      }
      st.steps++;
      const into = onCarriageway(p.x, p.z, h);
      if (into > 0.3) {
        st.onRoad++;
        if (into > tot.worst) tot.worst = into;
        const k = `${Math.round(p.x / 6)}|${Math.round(p.z / 6)}`, w = onCarriageway.way;
        if (!cells.has(k)) { cells.set(k, 0); if (notes.length < 60) notes.push(`${site.name}: someone ${p.state === 'walk' ? 'walking' : p.state === 'wait' ? 'waiting' : 'on an island'} ${into.toFixed(1)} m into ${w.name || w.ref || w.id} (${w.cls}${w.rb ? ', roundabout' : ''}) at (${p.x.toFixed(0)}, ${p.z.toFixed(0)}), beside ${p.way.name || p.way.id}`); }
        cells.set(k, cells.get(k) + 1);
      }
    }
  }
  crossed0 = (T.stats.zebraCrossings || 0) + (T.stats.signalCrossings || 0);
  tot.crossed += crossed0; tot.gone += T.stats.pedTurnedBack || 0;
  for (const k of ['steps', 'onRoad', 'crossSteps', 'crossOff']) tot[k] += st[k];
  if (verbose) console.log(`${site.name.padEnd(52)} ${(st.steps * DT / 60).toFixed(0).padStart(4)} person-min, on a carriageway ${(100 * st.onRoad / Math.max(1, st.steps)).toFixed(2)}%, crossed ${crossed0}`);
});
if (verbose || tot.onRoad) for (const l of notes) console.log('   ' + l);
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const share = (100 * tot.onRoad) / Math.max(1, tot.steps);
console.log('');
ok(tot.steps > 100000, `${sites.length} places, ${SECS} s each: ${(tot.steps * DT / 60).toFixed(0)} person-minutes walking or waiting, ${(tot.crossSteps * DT / 60).toFixed(0)} crossing`);
ok(share <= 0.05, `people keep off the carriageway: ${share.toFixed(3)}% of the time anyone is walking or waiting they are more than 0.3 m into one (${cells.size} places, the worst ${tot.worst.toFixed(1)} m in; 0.05% passes, it was 5.95%)`);
ok(tot.crossOff === 0, `whoever is in the road is on a crossing (${tot.crossOff} steps of crossing away from one)`);
ok(tot.turns > sites.length * 3 && tot.crossed > 0, `and they still get about: ${tot.turns} corners turned, ${tot.crossed} crossings made (${Math.round(tot.islands * DT)} s spent between the two halves of one), ${tot.gone} about-turns at a road in the way`);
console.log(fails ? `\n${fails} check(s) FAILED` : '\nall pedestrian checks passed');
process.exit(fails ? 1 : 0);
