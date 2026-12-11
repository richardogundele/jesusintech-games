// "Name this sign": Highway Code signs drawn by src/signs.js, four answers each. The instructor asks one
// at red lights in lessons (never on a test, and it isn't marked), and the phone can drill ten at home.
import { signTexture } from './signs.js';

// the meanings in plain Highway Code words (the sign list's names carry drawing notes)
// (UK roads have no red-circle 70 mph sign — 70 mph is indicated by the National Speed Limit sign)
const BANK = [
  ['speed_20', 'Maximum speed 20 mph'], ['speed_30', 'Maximum speed 30 mph'], ['speed_40', 'Maximum speed 40 mph'], ['speed_50', 'Maximum speed 50 mph'],
  ['speed_60', 'Maximum speed 60 mph'], ['speed_nsl', 'National speed limit applies'], ['zone_20', 'Start of a 20 mph zone'],
  ['stop', 'Stop and give way'], ['give_way', 'Give way to traffic on the major road'], ['no_entry', 'No entry for vehicular traffic'], ['one_way', 'One-way traffic'],
  ['ahead_only', 'Ahead only'], ['turn_left', 'Turn left'], ['turn_right', 'Turn right'], ['keep_left', 'Keep left'], ['no_right_turn', 'No right turn'], ['no_left_turn', 'No left turn'],
  ['no_u_turn', 'No U-turns'], ['no_overtaking', 'No overtaking'], ['no_stopping', 'No stopping (Clearway)'], ['no_waiting', 'No waiting'],
  ['give_way_oncoming', 'Give way to oncoming vehicles'], ['priority_oncoming', 'Priority over oncoming vehicles'], ['height_limit', 'No vehicles over the height shown'],
  ['mini_roundabout', 'Mini-roundabout: give way to traffic from the right'], ['roundabout_ahead', 'Roundabout ahead'],
  ['crossroads', 'Crossroads ahead'], ['t_junction', 'T-junction ahead'], ['side_road', 'Side road ahead'], ['staggered_junction', 'Staggered junction ahead'],
  ['bend_right', 'Bend to the right'], ['double_bend', 'Double bend, first to the left'], ['dual_carriageway_ends', 'Dual carriageway ends'],
  ['road_narrows_both', 'Road narrows on both sides'], ['road_narrows_right', 'Road narrows on the right'],
  ['traffic_signals_ahead', 'Traffic signals ahead'], ['zebra_crossing_ahead', 'Zebra crossing ahead'], ['pedestrians_in_road', 'Pedestrians in the road ahead'],
  ['school_children', 'Children going to or from school'], ['cyclists', 'Cycle route ahead (cyclists crossing or joining)'], ['road_humps', 'Road humps ahead'],
  ['slippery_road', 'Slippery road'], ['two_way_traffic', 'Two-way traffic straight ahead'], ['give_way_ahead', 'Give way ahead'],
  ['level_crossing_barrier', 'Level crossing with barrier or gate ahead'], ['level_crossing_no_barrier', 'Level crossing without barrier ahead'],
  ['steep_hill_down', 'Steep hill downwards'], ['steep_hill_up', 'Steep hill upwards'], ['roadworks', 'Road works ahead'],
];

/** Crop power-of-two WebGL sign texture tightly onto a square canvas so triangles fill the box like circles. */
function trimmedSignUrl(tex) {
  const src = tex?.image;
  if (!src?.getContext) return null;
  const sw = src.width, sh = src.height;
  const sctx = src.getContext('2d');
  const px = sctx.getImageData(0, 0, sw, sh).data;
  let x0 = sw, y0 = sh, x1 = 0, y1 = 0;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (px[(y * sw + x) * 4 + 3] > 16) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 <= x0 || y1 <= y0) return src.toDataURL();
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const out = document.createElement('canvas');
  const S = 256, pad = 12, avail = S - pad * 2;
  out.width = S; out.height = S;
  const scale = Math.min(avail / cw, avail / ch);
  const dw = cw * scale, dh = ch * scale;
  out.getContext('2d').drawImage(src, x0, y0, cw, ch, (S - dw) / 2, (S - dh) / 2, dw, dh);
  return out.toDataURL();
}

/** one question: { title, q, a: [right, wrong, wrong, wrong], img } (img a data URL, or null if it can't be drawn) */
export function signQuestion(rnd = Math.random) {
  const [id, right] = BANK[Math.floor(rnd() * BANK.length)];
  const others = BANK.filter(([k]) => k !== id).map(([, n]) => n);
  const wrong = [];
  while (wrong.length < 3) { const n = others[Math.floor(rnd() * others.length)]; if (!wrong.includes(n)) wrong.push(n); }
  let img = null;
  try { img = trimmedSignUrl(signTexture(id, { cutout: true })); } catch { img = null; }
  return { title: 'Name this sign', q: 'What does this sign mean?', a: [right, ...wrong], img };
}
