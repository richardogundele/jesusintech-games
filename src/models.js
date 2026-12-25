import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { M } from './materials.js';
import { gltf as loadGltf, misc, pbr, REAL_FERRARI } from './assets.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { buildCasualBody, DEFAULT_LOOK, CIVILIANS } from './character.js';

// ---------- helpers ----------

/** Side-profile shape (x = along car, y = height) extruded across the width, centred, forward = +Z. */
function sideExtrude(points, width, bevel = 0.06) {
  const shape = new THREE.Shape();
  points.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
  const depth = Math.max(0.01, width - bevel * 2);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 6,
  });
  g.translate(0, 0, -depth / 2);
  g.rotateY(-Math.PI / 2); // x -> +z (forward)
  return g;
}

/** Plan-view shape (x, zForward) extruded upward by height. */
function planExtrude(points, height, bevel = 0) {
  const shape = new THREE.Shape();
  points.forEach(([x, zf], i) => (i ? shape.lineTo(x, -zf) : shape.moveTo(x, -zf)));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: height, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2,
  });
  g.rotateX(-Math.PI / 2);
  return g;
}

function mesh(geo, mat, { cast = true, receive = false } = {}) {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

let blobTex = null;
export function blobShadow(w, l, opacity = 0.55) {
  if (!blobTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 10, 64, 64, 64);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    blobTex = new THREE.CanvasTexture(c);
  }
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, l),
    new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.036;
  m.renderOrder = 1;
  m.userData.isBlobShadow = true;
  return m;
}

// ---------- cars ----------

// Each car body is ONE smooth surface lofted through cross-sections along its length.
// Station: [zFrac (-0.5 rear .. 0.5 front), halfWidthFrac, bottomY, topY, topNarrow, beltY, roofY]
//   - topNarrow pulls the upper half in (tumblehome / greenhouse)
//   - glass = above beltY and below roofY (roofY null = glass all the way up, e.g. windscreen); beltY null = no glass
const LOFTS = {
  revuelto: {
    n: 3.2, nb: 7, wheelR: 0.37, axles: [0.31, -0.29], hl: [0.47, 0.6], tl: 0.86,
    st: [
      [-0.5, 0.84, 0.32, 0.8, 0.95, null, null], [-0.44, 0.98, 0.22, 0.92, 0.9, null, null], [-0.3, 1, 0.2, 0.99, 0.8, null, null],
      [-0.2, 1, 0.2, 1.06, 0.64, 0.86, 1.01], [-0.05, 0.99, 0.2, 1.14, 0.56, 0.85, 1.09], [0.07, 0.98, 0.2, 1.1, 0.58, 0.83, null],
      [0.17, 0.97, 0.2, 0.92, 0.66, 0.8, null], [0.25, 0.95, 0.2, 0.8, 0.86, null, null], [0.37, 0.93, 0.21, 0.67, 0.92, null, null],
      [0.46, 0.86, 0.24, 0.55, 0.95, null, null], [0.5, 0.7, 0.3, 0.44, 0.96, null, null],
    ],
  },
  chiron: {
    n: 2.6, nb: 6, wheelR: 0.37, axles: [0.31, -0.29], hl: [0.46, 0.62], tl: 0.9, twoTone: true,
    st: [
      [-0.5, 0.82, 0.34, 0.84, 0.95, null, null], [-0.43, 0.97, 0.24, 0.96, 0.88, null, null], [-0.28, 1, 0.21, 1.02, 0.76, null, null],
      [-0.18, 1, 0.21, 1.08, 0.62, 0.88, 1.03], [-0.04, 0.99, 0.21, 1.17, 0.55, 0.87, 1.11], [0.08, 0.98, 0.21, 1.12, 0.57, 0.85, null],
      [0.18, 0.96, 0.21, 0.94, 0.66, 0.82, null], [0.26, 0.94, 0.22, 0.82, 0.84, null, null], [0.38, 0.9, 0.23, 0.72, 0.9, null, null],
      [0.46, 0.82, 0.27, 0.62, 0.94, null, null], [0.5, 0.62, 0.34, 0.52, 0.96, null, null],
    ],
  },
  cullinan: {
    n: 4.2, nb: 8, wheelR: 0.46, axles: [0.32, -0.31], hl: [0.5, 0.96], tl: 1.1, grille: 'rolls',
    st: [
      [-0.5, 0.9, 0.46, 1.22, 0.92, null, null], [-0.47, 0.97, 0.38, 1.76, 0.86, 1.2, null], [-0.4, 1, 0.36, 1.84, 0.84, 1.19, 1.79],
      [0.02, 1, 0.36, 1.86, 0.84, 1.18, 1.81], [0.13, 1, 0.36, 1.82, 0.85, 1.17, 1.78], [0.23, 0.99, 0.36, 1.4, 0.88, 1.16, null],
      [0.3, 0.98, 0.36, 1.18, 0.93, null, null], [0.44, 0.97, 0.4, 1.12, 0.95, null, null], [0.5, 0.92, 0.46, 1.06, 0.96, null, null],
    ],
  },
  g63: {
    n: 9, nb: 10, wheelR: 0.44, axles: [0.31, -0.31], hl: [0.5, 1.0], tl: 1.05, grille: 'g', round: true, spare: true,
    st: [
      [-0.5, 0.97, 0.5, 1.84, 0.93, 1.18, 1.8], [-0.47, 1, 0.42, 1.93, 0.9, 1.17, 1.88], [0.16, 1, 0.42, 1.93, 0.9, 1.17, 1.88],
      [0.23, 1, 0.42, 1.87, 0.92, 1.17, null], [0.27, 1, 0.42, 1.2, 0.97, null, null], [0.47, 0.99, 0.45, 1.14, 0.98, null, null],
      [0.5, 0.97, 0.5, 1.08, 0.98, null, null],
    ],
  },
  sedan: {
    n: 3.0, nb: 6, wheelR: 0.36, axles: [0.31, -0.3], hl: [0.47, 0.78], tl: 0.98,
    st: [
      [-0.5, 0.86, 0.42, 0.94, 0.95, null, null], [-0.43, 0.98, 0.32, 1.05, 0.93, null, null], [-0.3, 1, 0.3, 1.08, 0.9, null, null],
      [-0.22, 1, 0.3, 1.38, 0.8, 1.0, null], [-0.1, 1, 0.3, 1.46, 0.76, 0.99, 1.41], [0.08, 1, 0.3, 1.46, 0.76, 0.98, 1.41],
      [0.21, 0.99, 0.3, 1.12, 0.84, 0.97, null], [0.3, 0.98, 0.3, 0.99, 0.92, null, null], [0.45, 0.94, 0.33, 0.91, 0.95, null, null],
      [0.5, 0.86, 0.38, 0.82, 0.96, null, null],
    ],
  },
  // Tesla Model S: low cab-forward liftback, one smooth roof arc into a short deck, closed EV nose
  tesla: {
    n: 2.6, nb: 5, wheelR: 0.345, axles: [0.345, -0.345], hl: [0.46, 0.8], tl: 0.9, grille: 'ev',
    st: [
      [-0.5, 0.8, 0.33, 0.86, 0.95, null, null], [-0.45, 0.96, 0.27, 1.0, 0.9, null, null],
      [-0.36, 1.0, 0.26, 1.18, 0.86, 1.0, 1.15], [-0.2, 1.0, 0.26, 1.33, 0.8, 0.98, 1.29],
      [-0.02, 1.0, 0.26, 1.36, 0.78, 0.97, 1.32], [0.14, 1.0, 0.27, 1.28, 0.8, 0.96, null],
      [0.26, 0.99, 0.28, 1.0, 0.88, 0.93, null], [0.36, 0.97, 0.29, 0.9, 0.93, null, null],
      [0.46, 0.92, 0.31, 0.8, 0.95, null, null], [0.5, 0.8, 0.35, 0.72, 0.96, null, null],
    ],
  },
  // Lexus ES: formal three-box saloon, long hood, upright notchback, spindle grille
  lexus: {
    n: 3.2, nb: 6, wheelR: 0.355, axles: [0.33, -0.31], hl: [0.47, 0.82], tl: 0.95, grille: 'lexus',
    st: [
      [-0.5, 0.84, 0.36, 0.9, 0.95, null, null], [-0.42, 0.98, 0.31, 1.06, 0.92, null, null],
      [-0.34, 1.0, 0.3, 1.1, 0.9, 1.04, null], [-0.26, 1.0, 0.3, 1.4, 0.82, 1.02, 1.36],
      [-0.1, 1.0, 0.3, 1.47, 0.78, 1.0, 1.42], [0.08, 1.0, 0.3, 1.47, 0.78, 0.99, 1.42],
      [0.22, 0.99, 0.3, 1.14, 0.84, 0.97, null], [0.3, 0.98, 0.3, 1.0, 0.9, null, null],
      [0.42, 0.95, 0.33, 0.92, 0.94, null, null], [0.5, 0.85, 0.38, 0.84, 0.96, null, null],
    ],
  },
  // Modern SUV (Range Rover / Urus / everyday UK crossover): clean horizontal slatted grille
  suv: {
    n: 4.0, nb: 8, wheelR: 0.44, axles: [0.32, -0.31], hl: [0.49, 0.94], tl: 1.08, grille: 'suv',
    st: [
      [-0.5, 0.9, 0.44, 1.18, 0.92, null, null], [-0.46, 0.97, 0.36, 1.72, 0.85, 1.16, null], [-0.38, 1, 0.34, 1.80, 0.83, 1.15, 1.75],
      [0.02, 1, 0.34, 1.82, 0.83, 1.14, 1.77], [0.14, 1, 0.34, 1.76, 0.84, 1.13, 1.72], [0.24, 0.99, 0.35, 1.36, 0.88, 1.12, null],
      [0.31, 0.98, 0.35, 1.14, 0.93, null, null], [0.44, 0.96, 0.38, 1.06, 0.95, null, null], [0.5, 0.9, 0.44, 0.98, 0.96, null, null],
    ],
  },
  // Compact UK 5-door hatchback (Golf / Fiesta / Corsa): short overhang, upright tailgate
  hatch: {
    n: 3.1, nb: 6, wheelR: 0.33, axles: [0.32, -0.31], hl: [0.47, 0.74], tl: 0.94, grille: 'suv',
    st: [
      [-0.5, 0.88, 0.36, 0.92, 0.94, null, null], [-0.46, 0.96, 0.28, 1.38, 0.84, 0.96, null], [-0.36, 1, 0.26, 1.48, 0.8, 0.96, 1.43],
      [-0.08, 1, 0.26, 1.50, 0.79, 0.95, 1.45], [0.12, 1, 0.26, 1.45, 0.8, 0.94, 1.40], [0.24, 0.99, 0.27, 1.12, 0.86, 0.92, null],
      [0.33, 0.97, 0.28, 0.96, 0.92, null, null], [0.45, 0.92, 0.31, 0.84, 0.95, null, null], [0.5, 0.82, 0.36, 0.74, 0.96, null, null],
    ],
  },
  // UK commercial panel van (Transit / Sprinter): tall square cargo box, cab-only glass
  van: {
    n: 6.5, nb: 9, wheelR: 0.39, axles: [0.33, -0.31], hl: [0.49, 0.86], tl: 1.04, grille: 'van',
    st: [
      [-0.5, 0.96, 0.40, 2.12, 0.94, null, null], [-0.47, 1, 0.34, 2.18, 0.92, null, null], [0.08, 1, 0.34, 2.18, 0.92, null, null],
      [0.14, 1, 0.34, 2.14, 0.90, 1.24, 2.06], [0.25, 1, 0.35, 2.02, 0.88, 1.22, null], [0.33, 0.99, 0.35, 1.34, 0.92, 1.20, null],
      [0.42, 0.98, 0.38, 1.20, 0.95, null, null], [0.5, 0.92, 0.44, 1.06, 0.96, null, null],
    ],
  },
};

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/** Smooth body surface; returns geometry with groups 0 = paint, 1 = glass, and per-vertex colours for two-tone. */
function loftBody(def, L, W, { rings = 56, around = 40, accent = null, main = null } = {}) {
  const st = def.st;
  const pos = [], col = [], idx = [], isGlass = [];
  const cMain = new THREE.Color(main ?? 0xffffff), cAcc = new THREE.Color(accent ?? main ?? 0xffffff);
  for (let r = 0; r <= rings; r++) {
    const zf = -0.5 + r / rings;
    let k = 0;
    while (k < st.length - 2 && st[k + 1][0] < zf) k++;
    const a = st[Math.max(0, k - 1)], b = st[k], c = st[k + 1], d = st[Math.min(st.length - 1, k + 2)];
    const t = THREE.MathUtils.clamp((zf - b[0]) / (c[0] - b[0]), 0, 1);
    const P = (i) => catmull(a[i], b[i], c[i], d[i], t);
    const hw = P(1) * W / 2, y0 = P(2), y1 = P(3), tn = THREE.MathUtils.clamp(P(4), 0.3, 1);
    const near = t < 0.5 ? b : c;
    const belt = b[5] != null && c[5] != null ? b[5] + (c[5] - b[5]) * t : null;
    const roof = near[6];
    const mid = (y0 + y1) / 2, half = (y1 - y0) / 2;
    for (let i = 0; i < around; i++) {
      const th = (i / around) * Math.PI * 2;
      const cx = Math.cos(th), sy = Math.sin(th);
      const ex = sy < 0 ? def.nb : def.n;
      const px = Math.sign(cx) * Math.pow(Math.abs(cx), 2 / ex);
      const py = Math.sign(sy) * Math.pow(Math.abs(sy), 2 / ex);
      const narrow = sy > 0 ? 1 + (tn - 1) * Math.pow(sy, 1.3) : 1;
      const x = px * hw * narrow, y = mid + py * half, z = zf * L;
      pos.push(x, y, z);
      isGlass.push(belt != null && y > belt && (roof == null || y < roof) && sy > 0.05);
      const acc = def.twoTone && zf < 0.02 - 0.12 * Math.max(0, 1 - Math.abs(y - 0.75) * 2.2) && y < 0.98 && Math.abs(cx) > 0.25;
      const cc = acc ? cAcc : cMain;
      col.push(cc.r, cc.g, cc.b);
    }
  }
  const paintIdx = [], glassIdx = [];
  for (let r = 0; r < rings; r++) {
    for (let i = 0; i < around; i++) {
      const a = r * around + i, b = r * around + ((i + 1) % around);
      const c = a + around, d = b + around;
      const g1 = isGlass[a] && isGlass[b] && isGlass[c], g2 = isGlass[b] && isGlass[d] && isGlass[c];
      (g1 ? glassIdx : paintIdx).push(a, b, c);
      (g2 ? glassIdx : paintIdx).push(b, d, c);
    }
  }
  // end caps
  for (const [ring, flip] of [[0, true], [rings, false]]) {
    const base = ring * around;
    let cx = 0, cy = 0;
    for (let i = 0; i < around; i++) { cy += pos[(base + i) * 3 + 1]; }
    const ci = pos.length / 3;
    pos.push(cx, cy / around, pos[base * 3 + 2]);
    col.push(cMain.r, cMain.g, cMain.b);
    for (let i = 0; i < around; i++) {
      const a = base + i, b = base + ((i + 1) % around);
      if (flip) paintIdx.push(ci, b, a); else paintIdx.push(ci, a, b); // rear cap faces -z, front cap +z
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex([...paintIdx, ...glassIdx]);
  geo.addGroup(0, paintIdx.length, 0);
  geo.addGroup(paintIdx.length, glassIdx.length, 1);
  geo.computeVertexNormals();
  return geo;
}

/** Proper wheel: rounded tyre, 10-spoke rim, brake disc and caliper. Axle along X.
 *  Parts are merged per material (4 draw calls per wheel) and the geometry is cached per size. */
const wheelCache = new Map();
const caliperMats = new Map();
function wheelGeos(r) {
  const key = r.toFixed(3);
  if (wheelCache.has(key)) return wheelCache.get(key);
  const tw = r * 0.72;
  const bake = (geo, { px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0 } = {}) => {
    const o = new THREE.Object3D();
    o.position.set(px, py, pz);
    o.rotation.set(rx, ry, rz);
    o.updateMatrix();
    return geo.applyMatrix4(o.matrix);
  };
  const tyreGeo = new THREE.TorusGeometry(r - tw * 0.28, tw * 0.42, 10, 28);
  tyreGeo.scale(1, 1, 0.95);
  const tyre = bake(tyreGeo, { ry: Math.PI / 2 });
  const dark = mergeGeometries([
    bake(new THREE.CylinderGeometry(r * 0.66, r * 0.66, tw * 0.9, 24, 1, true), { rz: Math.PI / 2 }),
    bake(new THREE.CylinderGeometry(r * 0.5, r * 0.5, 0.03, 24), { rz: Math.PI / 2 }),
  ]);
  const rimParts = [];
  for (const side of [-1, 1]) {
    const x = side * tw * 0.42;
    for (let i = 0; i < 10; i++) rimParts.push(bake(new THREE.BoxGeometry(0.03, r * 0.6, i % 2 ? r * 0.07 : r * 0.11), { px: x, rx: (i / 10) * Math.PI }));
    rimParts.push(bake(new THREE.TorusGeometry(r * 0.64, 0.018, 6, 28), { px: x, ry: Math.PI / 2 }));
    rimParts.push(bake(new THREE.CylinderGeometry(r * 0.11, r * 0.11, 0.04, 14), { px: x + side * 0.01, rz: Math.PI / 2 }));
  }
  // strip uv/normal differences so everything merges cleanly
  const clean = (g) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k); return n; };
  const rim = mergeGeometries(rimParts.map(clean));
  const caliper = new THREE.BoxGeometry(0.08, r * 0.32, r * 0.42).translate(0, r * 0.32, r * 0.18);
  const out = { tyre, dark: mergeGeometries([clean(dark)]), rim, caliper };
  wheelCache.set(key, out);
  return out;
}

function wheel(r, { rim = M.rim } = {}) {
  const geos = wheelGeos(r);
  const g = new THREE.Group();
  g.add(mesh(geos.tyre, M.tire, { receive: true }));
  g.add(mesh(geos.dark, M.darkRim, { cast: false, receive: true }));
  g.add(mesh(geos.rim, rim, { cast: false, receive: true }));
  return g;
}
function caliperMesh(r, caliper = 0xb3121b) {
  const geos = wheelGeos(r);
  if (!caliperMats.has(caliper)) caliperMats.set(caliper, new THREE.MeshStandardMaterial({ color: caliper, roughness: 0.4 }));
  return mesh(geos.caliper, caliperMats.get(caliper), { cast: false, receive: true });
}

/** Subtle 3D dynamic brake / indicator / reverse light overlays attached to a player car's body. */
function makeDynamicLights(body, L, W, { ry = 0.72, fy = 0.62, rzOff = 0, fzOff = 0 } = {}) {
  const matBrake = new THREE.MeshStandardMaterial({ color: 0xcc0000, emissive: 0xdd0000, emissiveIntensity: 1.55, roughness: 0.2 });
  const matInd = new THREE.MeshStandardMaterial({ color: 0xff9800, emissive: 0xff8000, emissiveIntensity: 1.85, roughness: 0.2 });
  const matRev = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xf4f8ff, emissiveIntensity: 1.6, roughness: 0.2 });
  const brake = new THREE.Group(), indL = new THREE.Group(), indR = new THREE.Group(), rev = new THREE.Group();
  const rz = -L / 2 - 0.012 + rzOff, fz = L / 2 + 0.012 + fzOff;
  const hw = W * 0.29;
  const bGeo = new THREE.BoxGeometry(W * 0.19, 0.06, 0.025);
  const iGeo = new THREE.BoxGeometry(0.10, 0.055, 0.028);
  const rGeo = new THREE.BoxGeometry(0.12, 0.042, 0.024);
  for (const s of [-1, 1]) {
    const bm = new THREE.Mesh(bGeo, matBrake);
    bm.position.set(s * hw, ry, rz);
    brake.add(bm);
    // +X is the car's left, -X is the car's right (facing +Z); tucked inside fender edges
    const grp = s > 0 ? indL : indR;
    const ir = new THREE.Mesh(iGeo, matInd);
    ir.position.set(s * Math.min(W * 0.42, hw + 0.14), ry, rz);
    const ifront = new THREE.Mesh(iGeo, matInd);
    ifront.position.set(s * Math.min(W * 0.41, hw + 0.13), fy, fz);
    grp.add(ir, ifront);
    const rm = new THREE.Mesh(rGeo, matRev);
    rm.position.set(s * (hw * 0.62), ry - 0.06, rz);
    rev.add(rm);
  }
  brake.visible = indL.visible = indR.visible = rev.visible = false;
  body.add(brake, indL, indR, rev);
  return { brake, indL, indR, rev };
}

export function buildCar(spec) {
  if (spec.gltf === 'ferrari') {
    if (REAL_FERRARI) return buildGltfCar(spec);
  } else if (spec.gltf) return buildFittedCar(spec);
  const def = LOFTS[spec.loft] || LOFTS.sedan;
  const { L, W } = spec.dims;
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const paint = new THREE.MeshPhysicalMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.28, roughness: 0.4, clearcoat: 0.9, clearcoatRoughness: 0.08, envMapIntensity: 0.72 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x020304, metalness: 0.1, roughness: 0.05, clearcoat: 1, envMapIntensity: 0.45 });
  const shell = mesh(loftBody(def, L, W, { main: spec.color, accent: spec.accent }), [paint, glass], { receive: true });
  body.add(shell);

  const topAt = (zf) => {
    const st = def.st;
    let k = 0;
    while (k < st.length - 2 && st[k + 1][0] < zf) k++;
    const a = st[k], b = st[k + 1], t = THREE.MathUtils.clamp((zf - a[0]) / (b[0] - a[0]), 0, 1);
    return { y1: a[3] + (b[3] - a[3]) * t, hw: (a[1] + (b[1] - a[1]) * t) * W / 2, y0: a[2] + (b[2] - a[2]) * t };
  };
  // lights (parked cars keep headlights & taillights off)
  const hlMat = spec.parked ? M.headlightOff : M.headlight;
  const tlMat = spec.parked ? M.taillightOff : M.taillight;
  const front = topAt(def.hl[0]);
  for (const s of [-1, 1]) {
    if (def.round) {
      const hl = mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.05, 18), hlMat, { cast: false, receive: true });
      hl.rotation.x = Math.PI / 2;
      hl.position.set(s * W * 0.36, def.hl[1], L / 2 + 0.02);
      body.add(hl);
    } else {
      const hl = mesh(new THREE.BoxGeometry(W * 0.17, 0.035, 0.28), hlMat, { cast: false, receive: true });
      hl.position.set(s * front.hw * 0.6, front.y1 - 0.035, L * (def.hl[0] - 0.015));
      hl.rotation.x = -0.32;
      body.add(hl);
    }
    const mirror = mesh(new THREE.BoxGeometry(0.2, 0.1, 0.14), M.trim, { receive: true });
    const cab = def.st.find((x) => x[5] != null && x[6] == null && x[0] > 0) || def.st[Math.floor(def.st.length / 2)];
    mirror.position.set(s * (cab[1] * W / 2 + 0.08), (cab[5] ?? 1) + 0.06, L * (cab[0] - 0.02));
    body.add(mirror);
  }
  const rear = topAt(-0.49);
  const tl = mesh(new THREE.BoxGeometry(rear.hw * 1.75, 0.05, 0.06), tlMat, { cast: false, receive: true });
  tl.position.set(0, def.tl, -L / 2 + 0.02);
  body.add(tl);
  const diffuser = mesh(new THREE.BoxGeometry(W * 0.8, 0.14, 0.4), M.trim, { receive: true });
  diffuser.position.set(0, (def.st[0][2] + 0.05), -L / 2 + 0.25);
  body.add(diffuser);
  if (def.grille === 'rolls') {
    const gr = mesh(new THREE.BoxGeometry(W * 0.34, 0.42, 0.06), M.chrome, { receive: true });
    gr.position.set(0, 0.8, L / 2 + 0.02);
    body.add(gr);
  } else if (def.grille === 'g') {
    const gr = mesh(new THREE.BoxGeometry(W * 0.46, 0.34, 0.05), M.trim, { receive: true });
    gr.position.set(0, 0.86, L / 2 + 0.01);
    body.add(gr);
    for (let i = 0; i < 3; i++) {
      const slat = mesh(new THREE.BoxGeometry(W * 0.44, 0.03, 0.06), M.chrome, { cast: false, receive: true });
      slat.position.set(0, 0.76 + i * 0.1, L / 2 + 0.03);
      body.add(slat);
    }
  } else if (spec.loft === 'chiron') {
    const gr = mesh(new THREE.TorusGeometry(0.15, 0.022, 8, 24), M.chrome, { receive: true });
    gr.scale.set(1, 1.2, 0.4);
    gr.position.set(0, 0.42, L / 2 - 0.06);
    body.add(gr);
  } else if (def.grille === 'ev') {
    // Tesla: no grille — a body-colour nose with a slim black lower intake and a connected light bar
    const intake = mesh(new THREE.BoxGeometry(W * 0.5, 0.1, 0.05), M.trim, { cast: false, receive: true });
    intake.position.set(0, front.y0 + 0.14, L / 2 + 0.01);
    const bar = mesh(new THREE.BoxGeometry(W * 0.86, 0.03, 0.04), hlMat, { cast: false, receive: true });
    bar.position.set(0, front.y1 - 0.02, L / 2 - 0.02);
    body.add(intake, bar);
  } else if (def.grille === 'suv' || def.grille === 'van') {
    const gy = def.grille === 'van' ? 0.88 : Math.min(0.84, front.y1 - 0.16);
    const gh = def.grille === 'van' ? 0.34 : 0.24;
    const gr = mesh(new THREE.BoxGeometry(W * 0.46, gh, 0.05), M.trim, { cast: false, receive: true });
    gr.position.set(0, gy, L / 2 + 0.01);
    body.add(gr);
    for (let i = -1; i <= 1; i++) {
      const slat = mesh(new THREE.BoxGeometry(W * 0.42, 0.022, 0.06), def.grille === 'van' ? M.darkRim : M.chrome, { cast: false, receive: true });
      slat.position.set(0, gy + i * (gh * 0.28), L / 2 + 0.025);
      body.add(slat);
    }
  } else if (def.grille === 'lexus') {
    // Lexus spindle grille: a dark pinched panel with a chrome surround and fine slats
    const surround = mesh(new THREE.BoxGeometry(W * 0.44, 0.56, 0.05), M.chrome, { cast: false, receive: true });
    surround.position.set(0, 0.74, L / 2 + 0.005);
    const mouth = mesh(new THREE.BoxGeometry(W * 0.34, 0.46, 0.05), M.trim, { cast: false, receive: true });
    mouth.position.set(0, 0.74, L / 2 + 0.03);
    body.add(surround, mouth);
    for (let i = -3; i <= 3; i++) {
      const slat = mesh(new THREE.BoxGeometry(W * (0.3 - Math.abs(i) * 0.012), 0.012, 0.06), M.chrome, { cast: false, receive: true });
      slat.position.set(0, 0.74 + i * 0.065, L / 2 + 0.04);
      body.add(slat);
    }
  }
  if (def.spare) {
    const sp = wheel(def.wheelR * 0.95);
    sp.rotation.y = Math.PI / 2;
    sp.position.set(0, 1.05, -L / 2 - 0.22);
    body.add(sp);
  }

  // wheels + dark arch liners
  const wheels = [];
  const liner = new THREE.MeshStandardMaterial({ color: 0x0a0a0b, roughness: 0.9, side: THREE.DoubleSide });
  for (const [ax, frontAxle] of [[def.axles[0], true], [def.axles[1], false]]) {
    const at = topAt(ax);
    for (const s of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(s * (at.hw - def.wheelR * 0.3), def.wheelR, ax * L);
      const w = wheel(def.wheelR);
      pivot.add(w);
      // mount brake caliper on the non-spinning pivot so it steers with front hubs without rolling with tyres
      pivot.add(caliperMesh(def.wheelR, spec.caliper ?? (spec.type === 'super' ? 0xc0141c : 0x2a2a2a)));
      root.add(pivot);
      wheels.push({ pivot, spin: w, front: frontAxle });
      const arch = mesh(new THREE.TorusGeometry(def.wheelR + 0.07, 0.07, 6, 18, Math.PI), liner, { cast: false, receive: true });
      arch.rotation.y = Math.PI / 2;
      arch.position.set(s * (at.hw * 0.985), def.wheelR + 0.02, ax * L);
      body.add(arch);
    }
  }

  const lights = spec.parked ? null : makeDynamicLights(body, L, W, { ry: def.tl + 0.02, fy: Math.max(0.45, front.y1 - 0.04) });
  root.add(blobShadow(W * 1.5, L * 1.22));
  const top = Math.max(...def.st.map((x) => x[3]));
  return { root, body, wheels, lights, paintMats: [paint], wheelR: def.wheelR, radius: Math.max(L, W) * 0.48, length: L, width: W, height: top };
}

// ---------- jets ----------

export function buildJet(spec) {
  const { L, span, R } = spec;
  const airliner = spec.engines === 'wing2';
  const yc = R + (airliner ? 1.15 : 0.95); // fuselage centre height
  const root = new THREE.Group();
  const white = M.hull;
  const stripe = new THREE.MeshPhysicalMaterial({ color: spec.stripe, metalness: 0.55, roughness: 0.3, clearcoat: 1 });
  const tailMat = spec.tailColor != null ? new THREE.MeshPhysicalMaterial({ color: spec.tailColor, metalness: 0.4, roughness: 0.3, clearcoat: 1 }) : stripe;
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x2c2f33, metalness: 0.8, roughness: 0.35 });

  // fuselage: lathe through fractional profile (r of R, y of L), laid along +z
  const prof = [[0, -0.5], [0.16, -0.494], [0.4, -0.472], [0.66, -0.41], [0.88, -0.32], [0.99, -0.2], [1, -0.1], [1, 0.27], [0.97, 0.335], [0.87, 0.395], [0.68, 0.444], [0.4, 0.481], [0.12, 0.498], [0, 0.5]];
  const fus = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r * R, y * L)), 36);
  fus.rotateX(Math.PI / 2);
  const fuselage = mesh(fus, white);
  fuselage.position.y = yc;
  root.add(fuselage);

  // cockpit windscreen band
  const cockpit = mesh(new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), M.glass, { cast: false });
  cockpit.scale.set(R * 0.9, R * 0.42, R * 1.15);
  cockpit.position.set(0, yc + R * 0.18, L * 0.405);
  root.add(cockpit);

  // cabin windows (ovals)
  const winGeo = new THREE.CylinderGeometry(1, 1, 0.05, 18);
  winGeo.rotateZ(Math.PI / 2);
  const wins = new THREE.InstancedMesh(winGeo, M.glass, spec.win * 2);
  const o = new THREE.Object3D();
  const z0 = L * 0.27, z1 = L * (airliner ? -0.3 : -0.17);
  let k = 0;
  for (const s of [-1, 1]) for (let i = 0; i < spec.win; i++) {
    o.position.set(s * R * 0.985, yc + R * 0.14, z0 + (z1 - z0) * (i / Math.max(1, spec.win - 1)));
    o.scale.set(1, spec.winH / 2, spec.winW / 2);
    o.updateMatrix();
    wins.setMatrixAt(k++, o.matrix);
  }
  root.add(wins);
  // livery: cheatline + belly accent
  for (const s of [-1, 1]) {
    const st = mesh(new THREE.BoxGeometry(0.03, R * 0.12, L * 0.72), stripe, { cast: false });
    st.position.set(s * R * 0.99, yc - R * 0.22, -L * 0.02);
    root.add(st);
  }

  // wings (swept), winglets
  const sweep = airliner ? 0.47 : 0.55;
  const sh = span / 2 - R * 0.1, cr = L * (airliner ? 0.2 : 0.21), ct = L * 0.065;
  const zLE = L * (airliner ? 0.06 : 0.02);
  const tipLE = zLE - sh * Math.tan(sweep);
  const wingGeo = planExtrude([[0, zLE], [sh, tipLE], [sh, tipLE - ct], [0, zLE - cr]], airliner ? 0.38 : 0.28, 0.06);
  for (const s of [-1, 1]) {
    const w = mesh(wingGeo, white);
    w.scale.x = s;
    w.position.set(0, yc - R * 0.62, 0);
    w.rotation.z = s * 0.06;
    root.add(w);
    const winglet = mesh(new THREE.BoxGeometry(0.14, span * 0.07, ct * 0.85), tailMat);
    winglet.position.set(s * (sh + 0.05), yc - R * 0.62 + sh * 0.06 + span * 0.035, tipLE - ct * 0.5);
    winglet.rotation.set(-0.35, 0, s * 0.18);
    root.add(winglet);
  }

  // engines
  const nacelle = (nr, len, x, y, z) => {
    const g = new THREE.Group();
    const n = mesh(new THREE.CylinderGeometry(nr, nr * 0.82, len, 22), white);
    n.rotation.x = Math.PI / 2;
    const lip = mesh(new THREE.TorusGeometry(nr * 0.93, nr * 0.09, 8, 24), M.chrome, { cast: false });
    lip.position.z = len / 2;
    const fan = mesh(new THREE.CylinderGeometry(nr * 0.86, nr * 0.86, 0.05, 22), darkMetal, { cast: false });
    fan.rotation.x = Math.PI / 2;
    fan.position.z = len / 2 - 0.1;
    const exhaust = mesh(new THREE.CylinderGeometry(nr * 0.55, nr * 0.4, 0.5, 18), darkMetal);
    exhaust.rotation.x = Math.PI / 2;
    exhaust.position.z = -len / 2 - 0.2;
    g.add(n, lip, fan, exhaust);
    g.position.set(x, y, z);
    root.add(g);
    return g;
  };
  if (airliner) {
    const nr = 1.0, len = 4.0;
    for (const s of [-1, 1]) {
      const x = s * sh * 0.34;
      const zAt = zLE - Math.abs(x) * Math.tan(sweep);
      nacelle(nr, len, x, yc - R * 0.62 - nr - 0.15, zAt + 1.2);
      const py = mesh(new THREE.BoxGeometry(0.35, 0.8, 2.8), white);
      py.position.set(x, yc - R * 0.62 - 0.45, zAt);
      root.add(py);
    }
  } else {
    const nr = R * 0.5, len = L * 0.14, ez = -L * 0.3;
    for (const s of [-1, 1]) {
      nacelle(nr, len, s * (R + nr + 0.12), yc + R * 0.38, ez);
      const py = mesh(new THREE.BoxGeometry(nr * 1.6, 0.22, len * 0.5), white);
      py.position.set(s * (R + 0.1), yc + R * 0.34, ez);
      root.add(py);
    }
    if (spec.engines === 'rear3') nacelle(nr * 0.95, len * 0.9, 0, yc + R * 0.95, -L * 0.37);
  }

  // tail fin
  const finH = L * (airliner ? 0.22 : 0.19);
  const fb = -L * 0.5 + L * 0.035, ff = -L * 0.5 + L * (airliner ? 0.2 : 0.18);
  const fin = new THREE.Shape();
  const finBase = yc + R * 0.55;
  fin.moveTo(fb, finBase); fin.lineTo(ff, finBase); fin.lineTo(fb + L * 0.06, finBase + finH); fin.lineTo(fb - L * 0.015, finBase + finH);
  const finGeo = new THREE.ExtrudeGeometry(fin, { depth: 0.32, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05 });
  finGeo.translate(0, 0, -0.16);
  finGeo.rotateY(-Math.PI / 2);
  root.add(mesh(finGeo, tailMat));
  // horizontal stabiliser
  const stabSpan = span * (airliner ? 0.38 : 0.3);
  const stabY = spec.tail === 'T' ? finBase + finH - 0.1 : spec.tail === 'cross' ? finBase + finH * 0.42 : yc + R * 0.1;
  const stabZ = spec.tail === 'T' ? fb + L * 0.02 : spec.tail === 'cross' ? fb + L * 0.05 : -L * 0.42;
  const sc = L * 0.08;
  const stabGeo = planExtrude([[0, stabZ + sc * 0.5], [stabSpan / 2, stabZ - stabSpan * 0.32], [stabSpan / 2, stabZ - stabSpan * 0.32 - sc * 0.45], [0, stabZ - sc * 0.5]], 0.2);
  for (const s of [-1, 1]) {
    const st = mesh(stabGeo, white);
    st.scale.x = s;
    st.position.y = stabY;
    root.add(st);
  }

  // landing gear
  const mainX = airliner ? R * 1.5 : R * 1.15;
  for (const [x, z, front] of [[0, L * 0.37, true], [-mainX, zLE - cr * 0.62, false], [mainX, zLE - cr * 0.62, false]]) {
    const h = yc - R;
    const leg = mesh(new THREE.CylinderGeometry(0.09, 0.09, h), darkMetal);
    leg.position.set(x, h / 2 + 0.2, z);
    root.add(leg);
    for (const dx of front ? [-0.2, 0.2] : [-0.28, 0.28]) {
      const r = front ? 0.36 : (airliner ? 0.58 : 0.45);
      const tyre = mesh(new THREE.CylinderGeometry(r, r, 0.3, 16), M.tire);
      tyre.rotation.z = Math.PI / 2;
      tyre.position.set(x + dx, r, z);
      root.add(tyre);
    }
  }
  root.userData.dims = { L, span, R, yc };
  root.userData.blob = blobShadow(span * 0.9, L * 1.05, 0.32);
  root.add(root.userData.blob);
  return root;
}

// ---------- yacht ----------

// Superyacht: lofted hull (raked bow, flared topsides, transom), three-tier superstructure
// with dark glass bands and overhanging roofs, teak decks, helipad, radar arch, jacuzzi.
const HULL = [ // [zFrac, halfBeamFrac, deckY, keelY]
  [-0.5, 0.86, 2.55, -0.25], [-0.42, 0.96, 2.6, -0.95], [-0.2, 1, 2.66, -1.45], [0.08, 0.99, 2.78, -1.55],
  [0.28, 0.9, 2.98, -1.45], [0.4, 0.66, 3.18, -1.05], [0.47, 0.34, 3.36, -0.2], [0.5, 0.04, 3.46, 1.2],
];
const yachtDeck = { mat: null };
function hullAt(zf) {
  let k = 0;
  while (k < HULL.length - 2 && HULL[k + 1][0] < zf) k++;
  const a = HULL[Math.max(0, k - 1)], b = HULL[k], c = HULL[k + 1], d = HULL[Math.min(HULL.length - 1, k + 2)];
  const t = THREE.MathUtils.clamp((zf - b[0]) / (c[0] - b[0]), 0, 1);
  return { hw: catmull(a[1], b[1], c[1], d[1], t), deck: catmull(a[2], b[2], c[2], d[2], t), keel: catmull(a[3], b[3], c[3], d[3], t) };
}

function yachtHull(L, W, hullColor, bootColor) {
  const rings = 40, around = 36;
  const pos = [], col = [], idx = [];
  const cHull = new THREE.Color(hullColor), cBoot = new THREE.Color(bootColor);
  for (let r = 0; r <= rings; r++) {
    const zf = -0.5 + r / rings;
    const { hw: hwf, deck, keel } = hullAt(zf);
    const hw = hwf * W / 2;
    const bow = THREE.MathUtils.smoothstep(zf, 0.28, 0.5);
    const ctrl = [[0, keel], [hw * 0.72, keel * 0.42], [hw * 0.94, 0.05], [hw * 1.0, deck * 0.62], [hw, deck], [0, deck + 0.12], [-hw, deck], [-hw * 1.0, deck * 0.62], [-hw * 0.94, 0.05], [-hw * 0.72, keel * 0.42]]
      .map(([x, y]) => new THREE.Vector3(x, y, 0));
    const ring = new THREE.CatmullRomCurve3(ctrl, true, 'centripetal').getSpacedPoints(around);
    ring.pop();
    for (const p of ring) {
      const z = zf * L - bow * 1.4 * (deck - p.y) * 0.5; // raked stem: lower hull sits further aft
      pos.push(p.x, p.y, z);
      const c = p.y < 0.32 ? cBoot : cHull;
      col.push(c.r, c.g, c.b);
    }
  }
  for (let r = 0; r < rings; r++) for (let i = 0; i < around; i++) {
    const a = r * around + i, b = r * around + ((i + 1) % around), c = a + around, d = b + around;
    idx.push(a, b, c, b, d, c);
  }
  // transom cap (rear faces -z)
  const ci = pos.length / 3;
  let cy = 0;
  for (let i = 0; i < around; i++) cy += pos[i * 3 + 1];
  pos.push(0, cy / around, pos[2]);
  col.push(cHull.r, cHull.g, cHull.b);
  for (let i = 0; i < around; i++) idx.push(ci, (i + 1) % around, i);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Deck-house plan: straight sides, elliptical nose. zb/zf = back/front, w = width. */
function deckHousePlan(zb, zf, w, nose = 0.55) {
  const pts = [];
  const nl = Math.min(w * nose, (zf - zb) * 0.5);
  pts.push([-w / 2, zb], [w / 2, zb], [w / 2, zf - nl]);
  for (let i = 1; i < 12; i++) {
    const a = (i / 12) * Math.PI;
    pts.push([Math.cos(a) * w / 2, zf - nl + Math.sin(a) * nl]);
  }
  pts.push([-w / 2, zf - nl]);
  return pts;
}

export function buildYacht(L = 50, W = 9, accent = 0x14213d) {
  const root = new THREE.Group();
  const yacht = new THREE.Group();
  yacht.position.y = -0.55; // waterline sits on the sea
  root.add(yacht);
  const white = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08 });
  const hullMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.05 });
  const darkGlass = new THREE.MeshPhysicalMaterial({ color: 0x05080c, metalness: 0.2, roughness: 0.05, clearcoat: 1, envMapIntensity: 0.35 });
  if (!yachtDeck.mat) yachtDeck.mat = pbr('wood_floor_deck', { repeat: [2, 8], color: 0xc9b39a });
  const hullColor = accent === 0xffffff ? 0xf7f7f5 : (Math.random() < 0.35 ? accent : 0xf7f7f5);
  yacht.add(mesh(yachtHull(L, W, hullColor, accent === 0xffffff ? 0x1b2a40 : accent), hullMat));

  // teak main deck (aft half) + swim platform
  const aft = hullAt(-0.3);
  const teak = mesh(new THREE.BoxGeometry(aft.hw * W * 0.92, 0.08, L * 0.36), yachtDeck.mat, { cast: false });
  teak.position.set(0, aft.deck + 0.05, -L * 0.3);
  yacht.add(teak);
  const swim = mesh(new THREE.BoxGeometry(W * 0.78, 0.18, 2.2), yachtDeck.mat);
  swim.position.set(0, 0.45, -L / 2 - 0.9);
  yacht.add(swim);

  // hull windows
  const winGeo = new THREE.BoxGeometry(0.06, 0.42, 1.5);
  const hullWins = new THREE.InstancedMesh(winGeo, darkGlass, 16);
  const o = new THREE.Object3D();
  let k = 0;
  for (const s of [-1, 1]) for (let i = 0; i < 8; i++) {
    const zf = -0.3 + i * 0.07;
    const h = hullAt(zf);
    o.position.set(s * (h.hw * W / 2 * 0.995), 1.45, zf * L);
    o.updateMatrix();
    hullWins.setMatrixAt(k++, o.matrix);
  }
  yacht.add(hullWins);

  // three-tier superstructure: white base, long glass band, overhanging roof
  const tiers = [[-0.33, 0.27, 0.8], [-0.26, 0.17, 0.66], [-0.13, 0.07, 0.5]];
  let base = hullAt(0).deck - 0.05;
  tiers.forEach(([zb, zf, wf], t) => {
    const w = W * wf;
    const solid = mesh(planExtrude(deckHousePlan(zb * L, zf * L, w), 0.65), white);
    solid.position.y = base;
    const glass = mesh(planExtrude(deckHousePlan(zb * L + 0.2, zf * L - 0.15, w * 0.97), 1.55), darkGlass);
    glass.position.y = base + 0.65;
    const roof = mesh(planExtrude(deckHousePlan(zb * L - (t === 0 ? 3 : 2), zf * L + 0.35, w * 1.05), 0.26), white);
    roof.position.y = base + 2.2;
    yacht.add(solid, glass, roof);
    base += 2.46;
  });
  // sundeck: radar arch, domes, jacuzzi, loungers
  const archMat = white;
  for (const s of [-1, 1]) {
    const leg = mesh(new THREE.BoxGeometry(0.35, 2.6, 1.1), archMat);
    leg.position.set(s * W * 0.2, base + 1.1, -0.04 * L);
    leg.rotation.z = -s * 0.25;
    yacht.add(leg);
  }
  const bar = mesh(new THREE.BoxGeometry(W * 0.55, 0.35, 1.3), archMat);
  bar.position.set(0, base + 2.35, -0.04 * L);
  yacht.add(bar);
  for (const s of [-1, 1]) {
    const dome = mesh(new THREE.SphereGeometry(0.42, 14, 10), archMat);
    dome.position.set(s * 1.1, base + 2.85, -0.04 * L);
    yacht.add(dome);
  }
  const tub = mesh(new THREE.CylinderGeometry(1.25, 1.25, 0.45, 24), white);
  tub.position.set(0, base + 0.22, -0.11 * L);
  const tubWater = mesh(new THREE.CylinderGeometry(1.1, 1.1, 0.05, 24), M.pool, { cast: false });
  tubWater.position.set(0, base + 0.46, -0.11 * L);
  yacht.add(tub, tubWater);
  for (const s of [-1, 1]) for (let i = 0; i < 2; i++) {
    const l = mesh(new THREE.BoxGeometry(0.75, 0.3, 1.9), white);
    l.position.set(s * (W * 0.32), hullAt(-0.3).deck + 0.2, -L * (0.4 - i * 0.07));
    yacht.add(l);
  }
  // foredeck helipad
  const fd = hullAt(0.36);
  const pad = mesh(new THREE.CylinderGeometry(Math.min(3.2, fd.hw * W * 0.42), Math.min(3.2, fd.hw * W * 0.42), 0.06, 32), M.trim, { cast: false });
  pad.position.set(0, fd.deck + 0.14, 0.33 * L);
  const ring = mesh(new THREE.TorusGeometry(Math.min(3.0, fd.hw * W * 0.4), 0.06, 6, 40), new THREE.MeshStandardMaterial({ color: 0xe8c22a, emissive: 0x3a3000 }), { cast: false });
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(0, fd.deck + 0.18, 0.33 * L);
  yacht.add(pad, ring);
  for (const [w, d, x] of [[0.18, 1.6, -0.45], [0.18, 1.6, 0.45], [0.9, 0.18, 0]]) {
    const hb = mesh(new THREE.BoxGeometry(w, 0.02, d), M.white, { cast: false });
    hb.position.set(x, fd.deck + 0.18, 0.33 * L);
    yacht.add(hb);
  }
  return root;
}

// ---------- person ----------

export function buildPerson() {
  const root = new THREE.Group();
  const add = (geo, mat, x, y, z, parent = root) => {
    const m = mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  const limb = (w, h, d) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, -h / 2, 0);
    return g;
  };
  const legs = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(s * 0.11, 0.95, 0);
    root.add(hip);
    add(limb(0.16, 0.88, 0.18), M.suit, 0, 0, 0, hip);
    add(new THREE.BoxGeometry(0.16, 0.09, 0.3), M.shoe, 0, -0.9, 0.05, hip);
    legs.push(hip);
  }
  add(new THREE.BoxGeometry(0.46, 0.62, 0.26), M.suit, 0, 1.27, 0);
  add(new THREE.BoxGeometry(0.16, 0.42, 0.02), M.shirt, 0, 1.36, 0.135);
  add(new THREE.BoxGeometry(0.04, 0.3, 0.02), M.red, 0, 1.35, 0.15);
  const arms = [];
  for (const s of [-1, 1]) {
    const sh = new THREE.Group();
    sh.position.set(s * 0.3, 1.54, 0);
    root.add(sh);
    add(limb(0.13, 0.62, 0.15), M.suit, 0, 0, 0, sh);
    add(new THREE.BoxGeometry(0.1, 0.1, 0.1), M.skin, 0, -0.66, 0, sh);
    arms.push(sh);
  }
  add(new THREE.CylinderGeometry(0.07, 0.08, 0.1, 10), M.skin, 0, 1.62, 0);
  const head = add(new THREE.SphereGeometry(0.15, 18, 14), M.skin, 0, 1.79, 0);
  head.scale.set(0.95, 1.1, 1);
  const hair = add(new THREE.SphereGeometry(0.155, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2.4), M.hair, 0, 1.82, -0.01);
  hair.scale.set(0.97, 1, 1);
  root.add(blobShadow(0.9, 0.9, 0.5));

  let phase = 0;
  root.userData.animate = (speed, dt) => {
    phase += dt * speed * 2.2;
    const a = Math.min(1, speed / 4) * 0.6;
    legs[0].rotation.x = Math.sin(phase) * a;
    legs[1].rotation.x = -Math.sin(phase) * a;
    arms[0].rotation.x = -Math.sin(phase) * a * 0.8;
    arms[1].rotation.x = Math.sin(phase) * a * 0.8;
  };
  return root;
}

// ---------- palms (instanced) ----------

let palmGeos = null;
let palmMats = null;

function palmTextures() {
  const frond = document.createElement('canvas');
  frond.width = 256; frond.height = 1024;
  const f = frond.getContext('2d');
  f.clearRect(0, 0, 256, 1024);
  f.strokeStyle = '#6b6a2e';
  f.lineWidth = 6;
  f.beginPath(); f.moveTo(128, 1024); f.lineTo(128, 0); f.stroke();
  for (let y = 1010; y > 16; y -= 9) {
    const t = y / 1024; // 1 at base, 0 at tip
    const len = 34 + 90 * Math.sin(Math.PI * Math.min(1, t * 1.1));
    for (const side of [-1, 1]) {
      const g = 75 + Math.random() * 45;
      f.fillStyle = `rgb(${45 + Math.random() * 30},${g + 35},${28 + Math.random() * 22})`;
      f.beginPath();
      f.moveTo(128, y + 4);
      f.quadraticCurveTo(128 + side * len * 0.55, y - 30, 128 + side * len, y - 52 - Math.random() * 10);
      f.quadraticCurveTo(128 + side * len * 0.5, y - 6, 128, y - 9);
      f.fill();
    }
  }
  const bark = document.createElement('canvas');
  bark.width = 64; bark.height = 256;
  const b = bark.getContext('2d');
  b.fillStyle = '#8a7356'; b.fillRect(0, 0, 64, 256);
  for (let y = 0; y < 256; y += 16) {
    b.fillStyle = 'rgba(60,45,30,0.55)'; b.fillRect(0, y, 64, 4);
    b.fillStyle = 'rgba(190,170,140,0.35)'; b.fillRect(0, y + 5, 64, 3);
  }
  for (let i = 0; i < 400; i++) { b.fillStyle = `rgba(40,30,20,${Math.random() * 0.2})`; b.fillRect(Math.random() * 64, Math.random() * 256, 2, 2); }
  const ft = new THREE.CanvasTexture(frond); ft.colorSpace = THREE.SRGBColorSpace; ft.anisotropy = 8;
  const bt = new THREE.CanvasTexture(bark); bt.colorSpace = THREE.SRGBColorSpace; bt.wrapS = bt.wrapT = THREE.RepeatWrapping; bt.repeat.set(1, 6);
  palmMats = {
    leaves: new THREE.MeshStandardMaterial({ map: ft, alphaTest: 0.35, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.7 }),
    trunk: new THREE.MeshStandardMaterial({ map: bt, roughness: 0.95 }),
  };
}

function makePalmGeos() {
  // gently curved, tapered trunk
  const H = 9, segs = 14;
  const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.25, H * 0.35, 0), new THREE.Vector3(0.75, H * 0.7, 0), new THREE.Vector3(1.3, H, 0)]);
  const trunk = new THREE.TubeGeometry(curve, segs, 0.22, 9, false);
  const pos = trunk.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    // taper: shrink toward the top around the curve centre
    const ring = Math.floor(i / 10) / segs;
    const c = curve.getPoint(Math.min(1, ring));
    const k = 1.15 - ring * 0.45;
    pos.setXYZ(i, c.x + (pos.getX(i) - c.x) * k, pos.getY(i), c.z + (pos.getZ(i) - c.z) * k);
  }
  trunk.computeVertexNormals();
  const top = curve.getPoint(1);
  const leafParts = [];
  const n = 13;
  for (let i = 0; i < n; i++) {
    const g = new THREE.PlaneGeometry(2.0, 4.8, 4, 10);
    const p = g.attributes.position;
    for (let v = 0; v < p.count; v++) {
      const t = (p.getY(v) + 2.4) / 4.8; // 0 base -> 1 tip
      const x = p.getX(v);
      p.setZ(v, -t * t * 2.2 + Math.abs(x) * 0.35); // droop + V fold
    }
    g.translate(0, 2.4, 0);
    const up = i < 4 ? -0.55 : -1.25 - Math.random() * 0.35; // a few young fronds point up
    g.rotateX(up);
    g.rotateY((i / n) * Math.PI * 2 + Math.random() * 0.3);
    g.translate(top.x, top.y, top.z);
    leafParts.push(g);
  }
  const leaves = mergeGeometries(leafParts);
  leaves.computeVertexNormals();
  palmGeos = { trunk, leaves };
}

export function palms(positions) {
  if (!palmGeos) makePalmGeos();
  if (!palmMats) palmTextures();
  const g = new THREE.Group();
  const trunk = new THREE.InstancedMesh(palmGeos.trunk, palmMats.trunk, positions.length);
  const leaves = new THREE.InstancedMesh(palmGeos.leaves, palmMats.leaves, positions.length);
  trunk.castShadow = leaves.castShadow = true;
  const o = new THREE.Object3D();
  positions.forEach(([x, z, y = 0], i) => {
    o.position.set(x, y, z);
    o.rotation.y = Math.random() * Math.PI * 2;
    const s = 0.85 + Math.random() * 0.35;
    o.scale.setScalar(s);
    o.updateMatrix();
    trunk.setMatrixAt(i, o.matrix);
    leaves.setMatrixAt(i, o.matrix);
  });
  g.add(trunk, leaves);
  return g;
}

export { planExtrude, sideExtrude, mesh };

// ---------- cheap mass-placed scenery ----------

/** Low-poly rocks (~320 tris) wearing a scanned rock material. */
export function rocks(placements, material) {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = 1 + 0.22 * Math.sin(x * 3.1 + z * 1.7) + 0.15 * Math.sin(y * 4.3 + x * 2.2) + 0.08 * Math.sin(z * 7.1);
    p.setXYZ(i, x * n * 1.25, y * n * 0.75, z * n);
  }
  geo.computeVertexNormals();
  const im = new THREE.InstancedMesh(geo, material, placements.length);
  const o = new THREE.Object3D();
  placements.forEach((q, i) => {
    o.position.set(q.x, q.y || 0, q.z);
    o.rotation.set(Math.random() * 0.4, q.rot ?? 0, Math.random() * 0.4);
    o.scale.setScalar(q.scale ?? 1);
    o.updateMatrix();
    im.setMatrixAt(i, o.matrix);
  });
  im.castShadow = im.receiveShadow = true;
  im.computeBoundingSphere();
  return im;
}

/** Mediterranean stone pines: tall bare trunk, flat umbrella canopy (~600 tris). */
export function stonePines(placements) {
  const trunk = new THREE.CylinderGeometry(0.18, 0.32, 9, 7);
  trunk.translate(0, 4.5, 0);
  const parts = [];
  for (const [x, y, z, s] of [[0, 9.6, 0, 1], [1.6, 9.2, 0.8, 0.7], [-1.4, 9.3, -0.9, 0.75], [0.4, 9.1, -1.7, 0.6], [-0.6, 9.4, 1.6, 0.6]]) {
    const c = new THREE.IcosahedronGeometry(3.2 * s, 1);
    c.scale(1.25, 0.42, 1.25);
    c.translate(x, y, z);
    parts.push(c);
  }
  const canopy = mergeGeometries(parts);
  const cp = canopy.attributes.position;
  const colors = new Float32Array(cp.count * 3);
  const a = new THREE.Color(0x2f4a23), b = new THREE.Color(0x4f6b31), c = new THREE.Color();
  for (let i = 0; i < cp.count; i++) {
    cp.setY(i, cp.getY(i) + (Math.sin(cp.getX(i) * 2.3) + Math.cos(cp.getZ(i) * 1.9)) * 0.18);
    c.copy(a).lerp(b, THREE.MathUtils.clamp((cp.getY(i) - 8.6) / 2, 0, 1) * (0.6 + Math.random() * 0.4));
    colors.set([c.r, c.g, c.b], i * 3);
  }
  canopy.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  canopy.computeVertexNormals();
  const g = new THREE.Group();
  const tm = new THREE.InstancedMesh(trunk, new THREE.MeshStandardMaterial({ color: 0x6b5442, roughness: 1 }), placements.length);
  const cm = new THREE.InstancedMesh(canopy, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true }), placements.length);
  const o = new THREE.Object3D();
  placements.forEach((q, i) => {
    o.position.set(q.x, q.y || 0, q.z);
    o.rotation.set(0, q.rot ?? 0, (Math.random() - 0.5) * 0.12);
    o.scale.setScalar(q.scale ?? 1);
    o.updateMatrix();
    tm.setMatrixAt(i, o.matrix);
    cm.setMatrixAt(i, o.matrix);
  });
  tm.castShadow = cm.castShadow = true;
  tm.receiveShadow = cm.receiveShadow = true;
  tm.computeBoundingSphere();
  cm.computeBoundingSphere();
  g.add(tm, cm);
  return g;
}

// ---------- real glTF cars ----------

/** Ferrari 458 Italia (three.js example model). Same interface as the procedural cars. */
function buildGltfCar(spec) {
  const { scene } = loadGltf(spec.gltf);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const holder = new THREE.Group();
  holder.rotation.y = Math.PI; // the model faces -z; ours face +z
  body.add(holder);
  holder.add(scene);

  const paint = new THREE.MeshPhysicalMaterial({ color: spec.color, metalness: 0.45, roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.05 });
  const details = new THREE.MeshStandardMaterial({ color: 0xd8dce2, metalness: 0.85, roughness: 0.25 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x111418, metalness: 0.15, roughness: 0.04, transparent: true, opacity: 0.55, clearcoat: 1 });
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    if (o.name === 'body') o.material = paint;
    else if (/^rim_/.test(o.name)) o.material = details;
    else if (o.name === 'glass') o.material = glass;
  });

  // wheels: put each wheel node under a pivot so the fronts can steer and all can spin
  const wheels = [];
  for (const [name, front] of [['wheel_fl', true], ['wheel_fr', true], ['wheel_rl', false], ['wheel_rr', false]]) {
    const w = scene.getObjectByName(name);
    if (!w) continue;
    const pivot = new THREE.Group();
    pivot.position.copy(w.position);
    w.parent.add(pivot);
    pivot.add(w);
    w.position.set(0, 0, 0);
    // the pivot lives in the flipped model space, so spin runs the other way
    wheels.push({ pivot, spin: w, front, spinSign: -1 });
  }
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());

  // baked ambient-occlusion shadow that ships with the model
  const ao = new THREE.Mesh(
    new THREE.PlaneGeometry(0.655 * 4, 1.3 * 4),
    new THREE.MeshBasicMaterial({ map: misc('ferrariAO'), blending: THREE.MultiplyBlending, toneMapped: false, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })
  );
  ao.rotation.x = -Math.PI / 2;
  ao.position.y = 0.036;
  ao.renderOrder = 2;
  ao.userData.isBlobShadow = true;
  root.add(ao);

  const lights = makeDynamicLights(body, size.z, Math.min(size.x, spec.dims.W + 0.1), { ry: 0.68, fy: 0.56 });
  return { root, body, wheels, lights, paintMats: [paint], wheelR: 0.34, radius: Math.max(size.x, size.z) * 0.48, length: size.z, width: Math.min(size.x, spec.dims.W + 0.1), height: size.y };
}

/**
 * Any downloaded car (the Sketchfab models in catalog.js): spec.fit says how to fit it.
 *   yaw     rotation that puts the model's nose on +z (our cars face +z)
 *   wheels  regex for the wheel nodes (top-most match wins; children come along)
 *   split   true when one node holds both wheels of an axle (the G 63): split by side
 *   paint   regex for the body-paint material; recoloured to spec.color when it has no texture (tint: also over a texture)
 * The model is scaled so its length matches spec.dims.L, stood on the ground and centred.
 * Wheels get world-aligned pivots (steer about y, spin about x) whatever the model's own frame.
 */
function buildFittedCar(spec) {
  const { scene } = loadGltf(spec.gltf);
  const fit = spec.fit || {};
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const holder = new THREE.Group();
  holder.rotation.y = fit.yaw || 0;
  body.add(holder);
  holder.add(scene);

  // fit: yaw first so z is the length, then scale to the real length, then ground and centre
  holder.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(holder);
  holder.scale.setScalar(spec.dims.L / (box.max.z - box.min.z));
  holder.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(holder);
  holder.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
  holder.updateMatrixWorld(true);
  const size = box.getSize(new THREE.Vector3());

  // One shared per-car paint material so setCondition() scuffs every panel together, plus per-model
  // material fixes (clearcoat paint, glass transparency, alloy finish, emissive bloom clamping).
  const cloned = new Map(); // source material -> per-car clone
  const paintMats = [];
  const isPolo = spec.gltf === 'car_polo';
  const isG63 = spec.gltf === 'car_g63';
  const isCullinan = spec.gltf === 'car_cullinan';
  scene.traverse((o) => {
    // hide built-in German plate assemblies (Plate_0480 / Plate_048_ and all their children) on polo.glb
    if (isPolo && /^Plate[_ ]/i.test(o.name)) {
      o.visible = false;
      return;
    }
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const arr = Array.isArray(o.material) ? o.material : [o.material];
    if (isPolo && arr.some((m) => /^dbl_(Plate_|D1_001)/i.test(m?.name || ''))) {
      o.visible = false;
      return;
    }
    arr.forEach((m, i) => {
      if (!m) return;
      const isPaint = !!(fit.paint && fit.paint.test(m.name) && (!m.map || fit.tint)
        && (!fit.paintMesh || fit.paintMesh.test(o.name)));
      const key = isPaint ? `paint:${m.uuid}` : m.uuid;
      let mat = cloned.get(key);
      if (!mat) {
        if (isPaint) {
          // upgrade body paint to clearcoat physical material (fixes flat .3ds Polo & zero-specular G63)
          mat = new THREE.MeshPhysicalMaterial({
            color: spec.color,
            map: m.map || null,
            normalMap: m.normalMap || null,
            roughnessMap: m.roughnessMap || null,
            metalness: isG63 ? 0.32 : 0.38,
            roughness: isG63 ? 0.28 : 0.26,
            clearcoat: 1.0,
            clearcoatRoughness: 0.06,
            envMapIntensity: isG63 ? 1.35 : 1.1,
            side: m.side,
          });
          paintMats.push(mat);
        } else {
          mat = m.clone();
          mat.envMapIntensity = 1.05;
          // clamp overly hot GLB emissives (emissiveStrength=10 blows out daylight bloom)
          if (mat.emissiveIntensity > 1.45) mat.emissiveIntensity = 1.45;
          // G63: replace neon blue front emission with a calm white DRL halo and tone down bright rims
          if (isG63 && mat.name === 'blue_emission') {
            mat.color.setHex(0xeef3ff);
            mat.emissive.setHex(0xfff6e8);
            mat.emissiveIntensity = 1.0;
          }
          if (isG63 && mat.name === 'silver_rim') {
            mat.color.setHex(0xc4c8ce);
            mat.metalness = 0.78;
            mat.roughness = 0.26;
          }
          // fix metallic-mirror or milky-plastic transparent glass across GLBs
          const isGlass = mat.transparent || /^(Windows|Windshield|Glass|material_3|dbl_sides_rear_0)$/i.test(mat.name);
          if (isGlass && !/Vents-texture/i.test(mat.name)) {
            mat.metalness = 0.12;
            mat.roughness = 0.05;
            if (isPolo && mat.name === 'dbl_sides_rear_0') {
              mat.color.setHex(0x161d24);
              mat.opacity = 0.44;
              mat.transparent = true;
            } else if (isCullinan && mat.name === 'material_3') {
              mat.color.setHex(0x181f28);
              mat.opacity = 0.52;
              mat.transparent = true;
            }
          }
          // Polo .3ds export ships alloy rims & chrome at roughness 0.6 / metalness 0 (flat bright white)
          if (isPolo && mat.name === 'dbl_lights_009') {
            mat.color.setHex(0xbcc2ca);
            mat.metalness = 0.76;
            mat.roughness = 0.26;
          }
          // Cullinan: brighten its dark unlit taillights slightly so they read cleanly on dark paint
          if (isCullinan && /farz/i.test(o.name)) {
            mat.emissive = new THREE.Color(0x550608);
            mat.emissiveIntensity = 0.5;
          }
        }
        cloned.set(key, mat);
      }
      if (Array.isArray(o.material)) o.material[i] = mat; else o.material = mat;
    });
  });

  // wheels: the top-most nodes matching fit.wheels
  const found = [];
  scene.traverse((o) => { if (fit.wheels?.test(o.name) && !found.some((f) => f === o || isAncestor(f, o))) found.push(o); });
  const parts = found.flatMap((w) => (fit.split ? splitSides(w) : [w]));
  const wheels = [];
  let wheelR = 0.33;
  for (const part of parts) {
    const pb = new THREE.Box3().setFromObject(part);
    const c = pb.getCenter(new THREE.Vector3());
    // align: its axes match the car's (undoes the model's own frame); pivot: steer; spin: roll
    const align = new THREE.Group();
    part.parent.add(align);
    align.position.copy(part.parent.worldToLocal(c.clone()));
    align.quaternion.copy(part.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
    const pivot = new THREE.Group();
    const spin = new THREE.Group();
    align.add(pivot);
    pivot.add(spin);
    spin.attach(part);
    wheelR = Math.max(wheelR, (pb.max.y - pb.min.y) / 2);
    wheels.push({ pivot, spin, front: c.z > 0, spinSign: 1 });
  }
  const carW = Math.min(size.x, spec.dims.W + 0.1);
  const carH = fit.roofH ?? size.y;
  const pl = fit.plates || {};
  const lt = fit.lights || {};
  const lights = makeDynamicLights(body, size.z, carW, {
    ry: lt.ry ?? (pl.ry != null ? pl.ry + 0.26 : Math.min(carH * 0.56, 0.85)),
    fy: lt.fy ?? (pl.fy != null ? pl.fy + 0.18 : Math.min(carH * 0.45, 0.68)),
    rzOff: pl.rzOff || 0,
    fzOff: pl.fzOff || 0,
  });
  root.add(blobShadow(size.x * 1.15, size.z * 1.08, 0.45));
  return { root, body, wheels, lights, paintMats, wheelR, radius: Math.max(size.x, size.z) * 0.48, length: size.z, width: carW, height: carH };
}
const isAncestor = (a, o) => { for (let p = o.parent; p; p = p.parent) if (p === a) return true; return false; };

/** One node holding both wheels of an axle: rebuild it as a left and a right group, splitting every mesh by triangle side. */
function splitSides(node) {
  node.updateMatrixWorld(true);
  const sides = [new THREE.Group(), new THREE.Group()]; // [right (x < 0), left (x > 0)]
  for (const g of sides) { node.parent.add(g); g.matrix.copy(node.matrix); g.matrix.decompose(g.position, g.quaternion, g.scale); g.updateMatrixWorld(true); }
  const meshes = [];
  node.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const v = new THREE.Vector3();
  for (const m of meshes) {
    let geo = m.geometry;
    if (!geo.index) { geo = geo.clone(); geo.setIndex([...Array(geo.attributes.position.count).keys()]); }
    const pos = geo.attributes.position, idx = geo.index.array, side = [[], []];
    for (let i = 0; i < idx.length; i += 3) {
      let x = 0;
      for (let k = 0; k < 3; k++) x += v.fromBufferAttribute(pos, idx[i + k]).applyMatrix4(m.matrixWorld).x;
      side[x > 0 ? 1 : 0].push(idx[i], idx[i + 1], idx[i + 2]);
    }
    side.forEach((tri, si) => {
      if (!tri.length) return;
      const g2 = geo.clone();
      g2.setIndex(tri);
      const m2 = new THREE.Mesh(g2, m.material);
      m2.castShadow = m2.receiveShadow = true;
      m2.applyMatrix4(m.matrixWorld);
      sides[si].attach(m2);
    });
  }
  node.removeFromParent();
  return sides;
}

// ---------- animated character (Mixamo, via the three.js examples) ----------

/**
 * Speed-matched locomotion: clips sit at their real ground speeds (m/s); the two clips that bracket
 * the current speed are blended and played at speed / clipSpeed, so feet don't slide.
 * gaits: [{ clip, speed }] in increasing speed order (the first is the idle, speed 0).
 */
function locomotion(scene, gaits) {
  const mixer = new THREE.AnimationMixer(scene);
  const list = gaits.filter((g) => g.clip);
  const actions = list.map((g) => { const a = mixer.clipAction(g.clip); a.play(); a.setEffectiveWeight(0); return a; });
  const weights = list.map((_, i) => (i === 0 ? 1 : 0));
  let smooth = 0;
  return (speed, dt) => {
    smooth += (speed - smooth) * Math.min(1, dt * 10);
    const v = smooth;
    const target = list.map(() => 0);
    if (v < 0.25 || list.length === 1) target[0] = 1;
    else {
      let i = 1;
      while (i < list.length - 1 && v > list[i + 1].speed) i++;
      if (i === list.length - 1 || v <= list[i].speed) target[i] = 1;
      else { const t = (v - list[i].speed) / (list[i + 1].speed - list[i].speed); target[i] = 1 - t; target[i + 1] = t; }
    }
    list.forEach((g, i) => {
      weights[i] += (target[i] - weights[i]) * Math.min(1, dt * 8);
      actions[i].setEffectiveWeight(weights[i]);
      if (i > 0) actions[i].timeScale = THREE.MathUtils.clamp(Math.max(v, 0.5) / g.speed, 0.55, 1.7);
    });
    mixer.update(dt);
  };
}

/**
 * The realistic soldier (Microsoft Rocketbox Military_Male_06, MIT): his own idle / walk / run /
 * sprint clips, textures assigned by material name (the FBX's own materials are black).
 */
function buildRocketboxSoldier() {
  const rb = misc('rocketbox');
  if (!rb) return null;
  const scene = cloneSkinned(rb.model);
  scene.scale.setScalar(0.01); // centimetres -> metres
  const body = new THREE.MeshStandardMaterial({ map: rb.tex.bodyC, normalMap: rb.tex.bodyN, roughness: 0.82, metalness: 0 });
  const head = new THREE.MeshStandardMaterial({ map: rb.tex.headC, normalMap: rb.tex.headN, roughness: 0.55, metalness: 0 });
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    const pick = (m) => (/head/i.test(m.name) ? head : body);
    o.material = Array.isArray(o.material) ? o.material.map(pick) : pick(o.material);
  });
  const c = rb.clips;
  const g = new THREE.Group();
  g.add(scene);
  g.userData.animate = locomotion(scene, [
    { clip: c.idle, speed: 0 },
    { clip: c.walk, speed: c.walk?.userData?.speed || 1.4 },
    { clip: c.run, speed: c.run?.userData?.speed || 3.07 },
    { clip: c.sprint, speed: c.sprint?.userData?.speed || 5.84 },
  ]);
  return g;
}

/**
 * A civilian (Microsoft Rocketbox adult, MIT): the soldier's clips on a shared rig, textures assigned by
 * material name (body / head / the hair's alpha cards). sel: an index (pedestrians cycle through the six)
 * or an outfit name / folder id from character.js CIVILIANS. Null until the avatars have loaded.
 */
const civMats = new Map();
function civilianMaterials(c) {
  let m = civMats.get(c.id);
  if (!m) {
    m = {
      body: new THREE.MeshStandardMaterial({ map: c.tex.bodyC, normalMap: c.tex.bodyN, roughness: 0.85, metalness: 0 }),
      head: new THREE.MeshStandardMaterial({ map: c.tex.headC, normalMap: c.tex.headN, roughness: 0.55, metalness: 0 }),
      hair: new THREE.MeshStandardMaterial({ map: c.tex.hair, transparent: true, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.7, metalness: 0 }),
    };
    civMats.set(c.id, m);
  }
  return m;
}
export function buildCivilian(sel = 0) {
  const list = misc('civilians'), rb = misc('rocketbox');
  if (!list?.length || !rb) return null;
  const c = typeof sel === 'number' ? list[((sel % list.length) + list.length) % list.length] : list.find((x) => x.name === sel || x.id === sel);
  if (!c) return null;
  const scene = cloneSkinned(c.model);
  scene.scale.setScalar(0.01); // centimetres -> metres
  const m = civilianMaterials(c);
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    // one skinned mesh per avatar ("<id>_hipoly_81_bones_opacity") with three material groups: body, head, opacity (the hair cards)
    const pick = (mat) => (/opacity/i.test(mat.name || '') ? m.hair : /head/i.test(mat.name || '') ? m.head : m.body);
    o.material = Array.isArray(o.material) ? o.material.map(pick) : pick(o.material);
  });
  const k = rb.clips;
  const g = new THREE.Group();
  g.add(scene);
  g.userData.animate = locomotion(scene, [
    { clip: k.idle, speed: 0 },
    { clip: k.walk, speed: k.walk?.userData?.speed || 1.4 },
    { clip: k.run, speed: k.run?.userData?.speed || 3.07 },
    { clip: k.sprint, speed: k.sprint?.userData?.speed || 5.84 },
  ]);
  return g;
}

/**
 * The built-in body (character.js) on the Soldier's skeleton and Idle/Walk/Run clips, the armour hidden.
 */
export function buildCasual(look = DEFAULT_LOOK) {
  const loaded = loadGltf('soldier');
  if (!loaded) return null;
  const { scene, animations } = loaded;
  const root = new THREE.Group();
  scene.rotation.y = Math.PI; // model faces -z; ours face +z
  root.add(scene);
  let src = null;
  scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    if (o.name === 'vanguard_Mesh') src = o;
    o.visible = false; // the armour and visor
  });
  const body = buildCasualBody(src.skeleton, src.bindMatrix, look);
  body.mesh.position.copy(src.position);
  body.mesh.quaternion.copy(src.quaternion);
  body.mesh.scale.copy(src.scale);
  src.parent.add(body.mesh);
  const clip = (n) => animations.find((a) => a.name === n);
  root.userData.animate = locomotion(scene, [{ clip: clip('Idle'), speed: 0 }, { clip: clip('Walk'), speed: 1.6 }, { clip: clip('Run'), speed: 5.2 }]);
  root.userData.setLook = body.setLook;
  return root;
}


/**
 * You: the realistic soldier by default, or (Wardrobe) the built-in body in a beret uniform or
 * jeans and a sweatshirt. root.userData.setLook(look) switches; animate(speed, dt) drives the one shown.
 */
export function buildPlayer(look = DEFAULT_LOOK) {
  const root = new THREE.Group();
  const real = buildRocketboxSoldier();
  const built = real ? null : buildCasual(look);
  if (real) root.add(real);
  if (built) root.add(built);
  root.add(blobShadow(0.9, 0.9, 0.45));
  const civs = new Map(); // everyday outfits (civilian avatars), each built the first time it's worn
  let active = real || built;
  root.userData.setLook = (l) => {
    const o = l.outfit ?? DEFAULT_LOOK.outfit;
    let civ = null;
    if (CIVILIANS.some((c) => c.name === o)) {
      civ = civs.get(o) || null;
      if (!civ && (civ = buildCivilian(o))) { civs.set(o, civ); root.add(civ); }
    }
    for (const c of civs.values()) c.visible = c === civ;
    const useReal = !civ && !!real && (o === 'Realistic soldier' || !built);
    if (real) real.visible = useReal;
    if (built) built.visible = !civ && !useReal;
    active = civ || (useReal ? real : built);
    if (built && active === built) built.userData.setLook(l);
  };
  root.userData.animate = (speed, dt) => active?.userData?.animate?.(speed, dt);
  root.userData.setLook(look);
  return root;
}

// ---------- pedestrians: the Rocketbox civilians, or Khronos "Cesium Man" (CC-BY 4.0) if they failed to load ----------

const PED_TINTS = [0x1f2a40, 0xcbbd9f, 0xeeeeea, 0x1a1a1c, 0x6d727a, 0x7a3b32, 0x3e5a4a, 0xb9a48a];
const pedMats = new Map();
export function buildPedestrian(i = 0) {
  const civ = buildCivilian(i);
  if (civ) {
    civ.add(blobShadow(0.8, 0.8, 0.4));
    civ.userData.animate(1.3, 0.3 + Math.random() * 1.2); // start mid-stride, so a crowd never marches in step
    return civ;
  }
  const { scene, animations } = loadGltf('cesiumman');
  const root = new THREE.Group();
  const holder = new THREE.Group();
  holder.scale.setScalar(1.17); // 1.5 m model -> ~1.75 m
  holder.add(scene);
  root.add(holder);
  const tint = PED_TINTS[i % PED_TINTS.length];
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.frustumCulled = false;
    const key = `${o.material.uuid}-${tint}`;
    // drop the logo-pattern texture: plain clothing colours read as people at street distance
    if (!pedMats.has(key)) pedMats.set(key, new THREE.MeshStandardMaterial({ color: tint, roughness: 0.75 }));
    o.material = pedMats.get(key);
  });
  root.add(blobShadow(0.8, 0.8, 0.4));
  const mixer = new THREE.AnimationMixer(scene);
  const walk = mixer.clipAction(animations[0]);
  walk.play();
  walk.time = Math.random() * animations[0].duration;
  root.userData.animate = (speed, dt) => {
    walk.timeScale = speed / 1.3;
    mixer.update(dt);
  };
  return root;
}

// ---------- cyclists: a Rocketbox civilian posed on a bicycle ----------

const BIKE = { r: 0.34, rear: -0.52, front: 0.53, bb: [0.29, -0.06], crank: 0.17, hip: [0.96, -0.29], bars: [1.03, 0.37] }; // [y, z], metres; it faces +z
const BIKE_PAINT = [0x1d4e89, 0xb3261e, 0x1e1e20, 0x2f6b46, 0xd9d9d4, 0xc96a14];
const HELMETS = [0xf2f2ee, 0x1b1b1d, 0xd7e021, 0xc2201c, 0x2a6fb5];
const LEG_FRAMES = 24; // leg positions kept for one turn of the pedals
let bikeGeos = null;
const bikePaint = new Map();
const paintOf = (color) => { if (!bikePaint.has(color)) bikePaint.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.25 })); return bikePaint.get(color); };

function bikeParts() {
  if (bikeGeos) return bikeGeos;
  const { r, rear, front, bb, crank, hip, bars } = BIKE;
  const up = new THREE.Vector3(0, 1, 0);
  const tube = (a, b, t, x0 = 0, x1 = x0) => { // from [y, z] to [y, z]
    const p = new THREE.Vector3(x0, a[0], a[1]), q = new THREE.Vector3(x1, b[0], b[1]), d = q.clone().sub(p), L = d.length();
    const g = new THREE.CylinderGeometry(t, t, L, 8);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, d.normalize()));
    return g.translate((x0 + x1) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2);
  };
  const seat = [hip[0] - 0.13, hip[1] + 0.02], head = [0.86, 0.34], headLow = [0.7, 0.39], cluster = [0.76, -0.23];
  const frame = mergeGeometries([
    tube(bb, cluster, 0.017), tube(cluster, head, 0.016), tube(bb, headLow, 0.02), tube(head, headLow, 0.021),
    ...[-0.05, 0.05].flatMap((x) => [tube([r, rear], bb, 0.009, x, x * 0.6), tube([r, rear], cluster, 0.008, x, x * 0.3)]),
  ]);
  const dark = mergeGeometries([
    tube(cluster, seat, 0.013), tube(head, [bars[0] - 0.02, bars[1] - 0.07], 0.014), tube([bars[0] - 0.02, bars[1] - 0.07], bars, 0.014),
    tube(bars, bars, 0.012), new THREE.CylinderGeometry(0.012, 0.012, 0.5, 8).rotateZ(Math.PI / 2).translate(0, bars[0], bars[1]),
    ...[-1, 1].map((s) => new THREE.CylinderGeometry(0.018, 0.018, 0.11, 8).rotateZ(Math.PI / 2).translate(s * 0.22, bars[0], bars[1])),
    new THREE.SphereGeometry(1, 12, 8).scale(0.07, 0.03, 0.13).translate(0, seat[0] + 0.01, seat[1]),
  ].filter((g, i) => i !== 3));
  // the fork, about the front hub
  const fork = mergeGeometries([-0.045, 0.045].map((x) => tube([0, 0], [headLow[0] - r, headLow[1] - front], 0.011, x, x * 0.7)));
  const clean = (g) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k); return n; };
  const tyre = new THREE.TorusGeometry(r - 0.018, 0.018, 8, 36).rotateY(Math.PI / 2);
  const metal = [clean(new THREE.TorusGeometry(r - 0.04, 0.009, 6, 36).rotateY(Math.PI / 2)), clean(new THREE.CylinderGeometry(0.022, 0.022, 0.09, 10).rotateZ(Math.PI / 2))];
  for (let i = 0; i < 9; i++) metal.push(clean(new THREE.CylinderGeometry(0.0022, 0.0022, 2 * (r - 0.04), 4).rotateX((i / 9) * Math.PI)));
  const cranks = mergeGeometries([
    clean(new THREE.CylinderGeometry(0.085, 0.085, 0.008, 20).rotateZ(Math.PI / 2).translate(-0.06, 0, 0)),
    // the left pedal (+x) is at angle 0, straight ahead; the right is opposite
    ...[1, -1].flatMap((s) => [clean(new THREE.BoxGeometry(0.018, 0.026, crank).translate(s * 0.08, 0, s * crank / 2))]),
  ]);
  const pedal = new THREE.BoxGeometry(0.09, 0.02, 0.08);
  const helmet = new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.52).scale(0.12, 0.143, 0.155);
  const lamp = new THREE.BoxGeometry(0.04, 0.04, 0.03);
  return (bikeGeos = { frame, dark, fork, tyre, metal: mergeGeometries(metal), cranks, pedal, helmet, lamp });
}

/** point a bone's child at a target: both in world space, the bone's roll carried with it */
function aimBone(bone, child, target) {
  const a = bone.getWorldPosition(new THREE.Vector3()), b = child.getWorldPosition(new THREE.Vector3()).sub(a).normalize(), c = target.clone().sub(a).normalize();
  turnBone(bone, new THREE.Quaternion().setFromUnitVectors(b, c));
}
/** turn a bone by a world-space rotation */
function turnBone(bone, q) {
  const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(parent.invert().multiply(q.clone().multiply(bone.getWorldQuaternion(new THREE.Quaternion()))));
  bone.updateMatrixWorld(true);
}
/** two bones reaching for a target, the joint between them bent towards `pole` */
function reachFor(upper, lower, end, target, pole) {
  const A = upper.getWorldPosition(new THREE.Vector3()), B = lower.getWorldPosition(new THREE.Vector3()), C = end.getWorldPosition(new THREE.Vector3());
  const l1 = A.distanceTo(B), l2 = B.distanceTo(C), to = target.clone().sub(A), d = Math.min(to.length(), (l1 + l2) * 0.998);
  to.normalize();
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d), off = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const side = pole.clone().addScaledVector(to, -pole.dot(to)).normalize();
  aimBone(upper, lower, A.clone().addScaledVector(to, along).addScaledVector(side, off));
  aimBone(lower, end, A.clone().addScaledVector(to, d));
}

/**
 * Someone riding a bicycle: buildCar's record (root, wheels, wheelR, length, width, radius), plus
 * animate(v, dt, steer), which turns the pedals and legs, leans into bends and puts a foot down when
 * stopped. The legs' positions round one turn are worked out here, once, and only blended while riding.
 * Null until the avatars have loaded.
 */
export function buildCyclist(i = 0) {
  const civ = buildCivilian(i);
  if (!civ) return null;
  const G = bikeParts(), { r, rear, front, bb, crank, hip, bars } = BIKE;
  const root = new THREE.Group(), lean = new THREE.Group();
  root.add(lean, blobShadow(0.75, 1.9, 0.4));
  lean.add(mesh(G.frame, paintOf(BIKE_PAINT[i % BIKE_PAINT.length])), mesh(G.dark, M.trim));
  const wheels = [];
  for (const [z, isFront] of [[rear, false], [front, true]]) {
    const pivot = new THREE.Group(), spin = new THREE.Group();
    pivot.position.set(0, r, z);
    spin.add(mesh(G.tyre, M.tire), mesh(G.metal, M.chrome, { cast: false }));
    pivot.add(spin);
    if (isFront) pivot.add(mesh(G.fork, paintOf(BIKE_PAINT[i % BIKE_PAINT.length])));
    lean.add(pivot);
    wheels.push({ pivot, spin, front: isFront });
  }
  const tail = mesh(G.lamp, M.taillight, { cast: false }), headlamp = mesh(G.lamp, M.headlight, { cast: false });
  tail.position.set(0, 0.74, -0.31); headlamp.position.set(0, bars[0], bars[1] + 0.025);
  const cranks = new THREE.Group();
  cranks.position.set(0, bb[0], bb[1]);
  cranks.add(mesh(G.cranks, M.chrome));
  const pedals = [1, -1].map((s) => { const p = mesh(G.pedal, M.trim); p.position.set(s * 0.135, 0, s * crank); cranks.add(p); return p; });
  lean.add(tail, headlamp, cranks, civ);

  // ---- the rider: sat on the saddle, hands on the bars ----
  const B = (n) => civ.getObjectByName(`Bip01_${n}`);
  const V = (x, y, z) => new THREE.Vector3(x, y, z), X = V(1, 0, 0);
  const pitch = (deg) => new THREE.Quaternion().setFromAxisAngle(X, THREE.MathUtils.degToRad(deg)); // + = forwards
  root.updateMatrixWorld(true);
  const helmet = mesh(G.helmet, paintOf(HELMETS[(i * 3 + 1) % HELMETS.length]));
  B('Head').getWorldPosition(helmet.position).add(V(0, 0.112, 0.005));
  root.add(helmet); helmet.updateMatrixWorld(true);
  B('Head').attach(helmet);
  const footQ = ['L', 'R'].map((s) => B(`${s}_Foot`).getWorldQuaternion(new THREE.Quaternion()));
  turnBone(civ.getObjectByName('Bip01'), pitch(14));
  turnBone(B('Spine1'), pitch(14)); turnBone(B('Spine2'), pitch(10)); turnBone(B('Neck'), pitch(-12)); turnBone(B('Head'), pitch(-16));
  const mid = B('L_Thigh').getWorldPosition(V()).add(B('R_Thigh').getWorldPosition(V())).multiplyScalar(0.5);
  civ.position.add(V(0, hip[0], hip[1]).sub(mid));
  root.updateMatrixWorld(true);
  for (const [s, k] of [['L', 1], ['R', -1]]) reachFor(B(`${s}_UpperArm`), B(`${s}_Forearm`), B(`${s}_Hand`), V(k * 0.235, bars[0] + 0.05, bars[1] - 0.045), V(k * 0.7, -1, -0.3));

  // ---- the legs, at each of LEG_FRAMES positions of the pedals, and the left one with its foot down ----
  const legs = [['L', 1, 0], ['R', -1, 1]].map(([s, k, n]) => {
    const bones = [B(`${s}_Thigh`), B(`${s}_Calf`), B(`${s}_Foot`)];
    const pose = (x, y, z, toe) => {
      reachFor(...bones, V(x, y, z), V(k * 0.12, 0.3, 1));
      turnBone(bones[2], pitch(toe).multiply(footQ[n]).multiply(bones[2].getWorldQuaternion(new THREE.Quaternion()).invert()));
      return bones.map((b) => b.quaternion.clone());
    };
    const frames = Array.from({ length: LEG_FRAMES }, (_, f) => {
      const a = (f / LEG_FRAMES) * Math.PI * 2, y = bb[0] - k * crank * Math.sin(a), z = bb[1] + k * crank * Math.cos(a); // + a: rolling forwards
      return pose(k * 0.125, y + 0.115, z - 0.1, 8 + 10 * (y < bb[0] ? 1 : 0.4));
    });
    return { bones, frames, down: k > 0 ? pose(0.27, 0.13, -0.16, 12) : null };
  });

  let angle = (i * 2.4) % (Math.PI * 2), stood = 0, tilt = 0;
  const animate = (v, dt, steer = 0) => {
    angle = (angle + v * 1.35 * dt) % (Math.PI * 2);
    const to = v < 0.35 ? 1 : 0, step = dt * 3;
    stood += Math.max(-step, Math.min(step, to - stood));
    tilt += (THREE.MathUtils.clamp(-steer * v * 0.12, -0.2, 0.2) - tilt) * Math.min(1, dt * 4);
    lean.rotation.z = tilt - 0.07 * stood; // (over to the left, onto the foot that is down)
    cranks.rotation.x = angle;
    pedals[0].rotation.x = pedals[1].rotation.x = -angle;
    const f = (angle / (Math.PI * 2)) * LEG_FRAMES, f0 = Math.floor(f) % LEG_FRAMES, f1 = (f0 + 1) % LEG_FRAMES, t = f - Math.floor(f);
    for (const leg of legs) for (let b = 0; b < 3; b++) {
      const q = leg.bones[b].quaternion.copy(leg.frames[f0][b]).slerp(leg.frames[f1][b], t);
      if (leg.down && stood > 0) q.slerp(leg.down[b], stood);
    }
  };
  animate(0, 0);
  return { root, body: lean, wheels, lights: null, wheelR: r, radius: 0.95, length: 1.8, width: 0.6, height: 1.75, animate };
}
