import * as THREE from 'three';

// Moving ships in the sea (Herne Bay / North Sea & Thames Estuary).
// Builds a varied fleet (container ships, cross-Channel ferries, superyachts, coastal trawlers,
// sailboats) that continuously cruise along coastline-following closed shipping loops, staying
// strictly inside data.sea, riding scenery.seaLevelAt(x), and steering clear of piers/harbour arms.
// Coordinates: x east, z south, y up, metres. All vessels are authored with +Z = bow, y = 0 = waterline.

const hasDOM = typeof document !== 'undefined';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/** Plan-view polygon (x, zForward) extruded upward from y = 0 to y = height. */
function planExtrude(points, height) {
  const shape = new THREE.Shape();
  points.forEach(([x, zf], i) => (i ? shape.lineTo(x, -zf) : shape.moveTo(x, -zf)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 6 });
  g.rotateX(-Math.PI / 2);
  return g;
}

/** Rounded-nose deckhouse footprint from stern zb to bow zf, width w. */
function deckPlan(zb, zf, w, nose = 0.45) {
  const pts = [];
  const nl = Math.min(w * nose, (zf - zb) * 0.45);
  pts.push([-w / 2, zb], [w / 2, zb], [w / 2, zf - nl]);
  for (let i = 1; i < 8; i++) {
    const a = (i / 8) * Math.PI;
    pts.push([Math.cos(a) * (w / 2), zf - nl + Math.sin(a) * nl]);
  }
  pts.push([-w / 2, zf - nl]);
  return pts;
}

/**
 * Lofted steel/fibreglass ship hull along Z (-L/2 stern to +L/2 bow), y = 0 at waterline.
 * stations: array of [zFrac, halfBeamFrac, deckY, keelY, flare] from -0.5 to +0.5.
 */
function loftShipHull(stations, L, W, hullColor, bootColor, bootY = 0.9, deckColor = 0x3f4750) {
  const rings = 24, around = 16;
  const pos = [], col = [], idx = [];
  const cHull = new THREE.Color(hullColor);
  const cBoot = new THREE.Color(bootColor);
  const cDeck = new THREE.Color(deckColor);

  function sample(zf) {
    let k = 0;
    while (k < stations.length - 2 && stations[k + 1][0] < zf) k++;
    const a = stations[Math.max(0, k - 1)], b = stations[k];
    const c = stations[k + 1], d = stations[Math.min(stations.length - 1, k + 2)];
    const t = THREE.MathUtils.clamp((zf - b[0]) / (c[0] - b[0] || 1), 0, 1);
    return {
      hw: Math.max(0.015, catmull(a[1], b[1], c[1], d[1], t)),
      deck: catmull(a[2], b[2], c[2], d[2], t),
      keel: catmull(a[3], b[3], c[3], d[3], t),
      flare: catmull(a[4] ?? 1, b[4] ?? 1, c[4] ?? 1, d[4] ?? 1, t),
    };
  }

  for (let r = 0; r <= rings; r++) {
    const zf = -0.5 + r / rings;
    const { hw: hwf, deck, keel, flare } = sample(zf);
    const hw = hwf * (W / 2);
    const bowRake = THREE.MathUtils.smoothstep(zf, 0.25, 0.5);
    const ctrl = [
      [0, keel],
      [hw * 0.72, keel * 0.55],
      [hw * 0.94, 0.0],
      [hw * 0.98, deck * 0.55],
      [hw * flare, deck],
      [0, deck + 0.08],
      [-hw * flare, deck],
      [-hw * 0.98, deck * 0.55],
      [-hw * 0.94, 0.0],
      [-hw * 0.72, keel * 0.55],
    ].map(([x, y]) => new THREE.Vector3(x, y, 0));
    const ring = new THREE.CatmullRomCurve3(ctrl, true, 'centripetal').getSpacedPoints(around);
    ring.pop();
    for (const p of ring) {
      const z = zf * L - bowRake * (W * 0.22) * Math.max(0, (deck - p.y) / Math.max(1, deck - keel));
      pos.push(p.x, p.y, z);
      const c = p.y >= deck - 0.06 ? cDeck : (p.y < bootY ? cBoot : cHull);
      col.push(c.r, c.g, c.b);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let i = 0; i < around; i++) {
      const a = r * around + i, b = r * around + ((i + 1) % around);
      const c = a + around, d = b + around;
      idx.push(a, b, c, b, d, c);
    }
  }
  // transom cap at stern (faces -z)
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

// ---------- shared materials & wake textures ----------

function makeWakeTexture() {
  if (!hasDOM) return null;
  const w = 128, h = 256;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // central prop wash fading from stern (top y=0) to tail (y=h)
  const wash = ctx.createLinearGradient(0, 0, 0, h);
  wash.addColorStop(0.0, 'rgba(244, 250, 255, 0.72)');
  wash.addColorStop(0.18, 'rgba(232, 244, 252, 0.44)');
  wash.addColorStop(0.55, 'rgba(220, 238, 248, 0.16)');
  wash.addColorStop(1.0, 'rgba(220, 238, 248, 0.0)');
  ctx.fillStyle = wash;
  ctx.beginPath();
  ctx.moveTo(w * 0.42, 0);
  ctx.lineTo(w * 0.58, 0);
  ctx.lineTo(w * 0.72, h);
  ctx.lineTo(w * 0.28, h);
  ctx.closePath();
  ctx.fill();

  // twin Kelvin V-arms fanning outward
  for (const side of [-1, 1]) {
    for (let k = 0; k < 2; k++) {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0.0, `rgba(255, 255, 255, ${k === 0 ? 0.62 : 0.34})`);
      grad.addColorStop(0.35, `rgba(235, 247, 255, ${k === 0 ? 0.32 : 0.18})`);
      grad.addColorStop(0.8, 'rgba(225, 242, 252, 0.06)');
      grad.addColorStop(1.0, 'rgba(225, 242, 252, 0.0)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = k === 0 ? 7 : 13;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(w * 0.5 + side * 6, 4);
      ctx.quadraticCurveTo(w * 0.5 + side * (w * 0.24), h * 0.45, w * 0.5 + side * (w * 0.46), h * 0.96);
      ctx.stroke();
    }
  }

  // foam stipple along the centre wash
  for (let i = 0; i < 160; i++) {
    const t = Math.random();
    const spread = 0.08 + t * 0.34;
    const x = w * (0.5 + (Math.random() - 0.5) * 2 * spread);
    const y = t * h * 0.9;
    const r = 1.2 + Math.random() * 2.8;
    ctx.fillStyle = `rgba(255, 255, 255, ${(1 - t) * 0.26})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSharedShipMaterials() {
  const wakeTex = makeWakeTexture();
  return {
    hull: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.14 }),
    white: new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.36, metalness: 0.06 }),
    cream: new THREE.MeshStandardMaterial({ color: 0xebe6da, roughness: 0.44, metalness: 0.04 }),
    darkGlass: new THREE.MeshStandardMaterial({ color: 0x0c1926, roughness: 0.12, metalness: 0.55 }),
    steel: new THREE.MeshStandardMaterial({ color: 0x3b444e, roughness: 0.55, metalness: 0.32 }),
    sail: new THREE.MeshStandardMaterial({ color: 0xfaf7ef, roughness: 0.65, metalness: 0.0, side: THREE.DoubleSide }),
    redLight: new THREE.MeshBasicMaterial({ color: 0xff3b30 }),
    greenLight: new THREE.MeshBasicMaterial({ color: 0x34e065 }),
    whiteLight: new THREE.MeshBasicMaterial({ color: 0xfff8dc }),
    orange: new THREE.MeshStandardMaterial({ color: 0xe8611a, roughness: 0.45 }),
    wake: new THREE.MeshBasicMaterial({
      map: wakeTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };
}

function addNavLights(root, portX, y, z, mastY, mastZ, SM) {
  const g = new THREE.SphereGeometry(0.32, 6, 5);
  const port = new THREE.Mesh(g, SM.redLight);
  port.position.set(-portX, y, z);
  const stbd = new THREE.Mesh(g, SM.greenLight);
  stbd.position.set(portX, y, z);
  const mast = new THREE.Mesh(g, SM.whiteLight);
  mast.position.set(0, mastY, mastZ);
  root.add(port, stbd, mast);
}

function attachWake(root, L, W, SM) {
  const wakeLen = Math.max(32, L * 1.15);
  const wakeW = Math.max(9, W * 2.1);
  const wakeMat = SM.wake.clone();
  const wakeGeo = new THREE.PlaneGeometry(wakeW, wakeLen);
  // Rotate so normal faces +Y, UV v=1 (canvas top y=0, narrow stern apex) sits at +Z (stern),
  // and UV v=0 (canvas bottom y=h, wide fading V-tail) trails aft along -Z.
  wakeGeo.rotateZ(Math.PI);
  wakeGeo.rotateX(-Math.PI / 2);
  const wake = new THREE.Mesh(wakeGeo, wakeMat);
  wake.position.set(0, 0.09, -L * 0.48 - wakeLen * 0.46);
  wake.renderOrder = 2;
  root.add(wake);
  root.userData.wake = wake;
  root.userData.wakeMat = wakeMat;
  root.userData.wakeBaseOp = 0.48;
  return wake;
}

// ---------- vessel builders (+Z = bow, y = 0 = waterline) ----------

const CARGO_STATIONS = [
  [-0.50, 0.78, 5.2, -1.5, 1.0],
  [-0.42, 0.94, 5.2, -2.2, 1.0],
  [-0.22, 1.00, 5.1, -2.4, 1.0],
  [0.18, 1.00, 5.1, -2.4, 1.0],
  [0.36, 0.78, 5.6, -2.0, 1.04],
  [0.45, 0.42, 6.4, -1.4, 1.08],
  [0.50, 0.04, 7.0, 0.6, 1.1],
];

const CONTAINER_PALETTE = [
  0xb9382c, // Hamburg red
  0x24588a, // Maersk / CMA blue
  0x2b6e44, // Evergreen green
  0xd47a22, // Hapag orange
  0xc89a2c, // MSC ochre
  0x5a6872, // weathered grey
  0x8a3b3b, // oxide
  0x366d8c, // sea blue
  0xd8d5cc, // reefer white
];

function buildContainerShip({ L = 112, W = 19, hullColor = 0x1a2838, funnelColor = 0xc93b2b, seed = 1 }, SM) {
  const rng = mulberry32(seed);
  const root = new THREE.Group();

  // hull
  const hull = new THREE.Mesh(loftShipHull(CARGO_STATIONS, L, W, hullColor, 0x8d2b24, 1.35, 0x454e56), SM.hull);
  root.add(hull);

  // white coaming / sheer rail along sides
  const railGeo = new THREE.BoxGeometry(0.32, 0.55, L * 0.74);
  for (const s of [-1, 1]) {
    const rail = new THREE.Mesh(railGeo, SM.white);
    rail.position.set(s * (W * 0.49), 5.38, -L * 0.02);
    root.add(rail);
  }

  // forecastle deckhouse at bow + mast
  const fcastle = new THREE.Mesh(planExtrude(deckPlan(L * 0.34, L * 0.48, W * 0.55, 0.7), 1.4), SM.white);
  fcastle.position.y = 5.4;
  root.add(fcastle);
  const foreMast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 7.5, 6), SM.white);
  foreMast.position.set(0, 10.2, L * 0.43);
  root.add(foreMast);

  // stacked shipping containers across bays using one InstancedMesh
  const bays = Math.max(4, Math.floor((L * 0.58) / 12.8));
  const cols = Math.max(4, Math.floor((W * 0.84) / 2.65));
  const cLen = 11.4, cWid = 2.42, cH = 2.55;
  const bayStart = -L * 0.16;
  const boxes = [];
  for (let b = 0; b < bays; b++) {
    const bz = bayStart + b * 12.6;
    const maxTiers = b === 0 || b === bays - 1 ? 3 : 4 + (rng() > 0.55 ? 1 : 0);
    for (let col = 0; col < cols; col++) {
      const cx = (col - (cols - 1) / 2) * (cWid + 0.14);
      const tiers = Math.max(2, maxTiers - Math.floor(rng() * 2));
      for (let tier = 0; tier < tiers; tier++) {
        boxes.push({
          x: cx,
          y: 5.2 + cH * 0.5 + tier * (cH + 0.06),
          z: bz,
          color: CONTAINER_PALETTE[Math.floor(rng() * CONTAINER_PALETTE.length)],
        });
      }
    }
  }
  const cGeo = new THREE.BoxGeometry(cWid, cH, cLen);
  const cMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.18 });
  const cInst = new THREE.InstancedMesh(cGeo, cMat, boxes.length);
  const dummy = new THREE.Object3D();
  const tmpCol = new THREE.Color();
  boxes.forEach((b, i) => {
    dummy.position.set(b.x, b.y, b.z);
    dummy.updateMatrix();
    cInst.setMatrixAt(i, dummy.matrix);
    tmpCol.setHex(b.color);
    cInst.setColorAt(i, tmpCol);
  });
  cInst.instanceMatrix.needsUpdate = true;
  if (cInst.instanceColor) cInst.instanceColor.needsUpdate = true;
  root.add(cInst);

  // aft accommodation superstructure & bridge tower
  const acZ = -L * 0.34;
  const acW = W * 0.78;
  const acBlock = new THREE.Mesh(new THREE.BoxGeometry(acW, 13.5, L * 0.14), SM.white);
  acBlock.position.set(0, 5.1 + 6.75, acZ);
  root.add(acBlock);

  // tiered cabin windows on front of superstructure
  for (let row = 0; row < 3; row++) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(acW * 0.84, 0.8, 0.2), SM.darkGlass);
    win.position.set(0, 9.2 + row * 2.5, acZ + L * 0.07 + 0.08);
    root.add(win);
  }

  // wide bridge wings overhanging hull
  const bridgeY = 5.1 + 14.5;
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(W * 1.12, 2.5, 4.6), SM.white);
  bridge.position.set(0, bridgeY, acZ + 1.4);
  const bridgeGlass = new THREE.Mesh(new THREE.BoxGeometry(W * 1.06, 1.15, 4.78), SM.darkGlass);
  bridgeGlass.position.set(0, bridgeY + 0.25, acZ + 1.45);
  const bridgeRoof = new THREE.Mesh(new THREE.BoxGeometry(W * 1.16, 0.35, 5.2), SM.white);
  bridgeRoof.position.set(0, bridgeY + 1.38, acZ + 1.4);
  root.add(bridge, bridgeGlass, bridgeRoof);

  // funnel behind bridge
  const funnelMat = new THREE.MeshStandardMaterial({ color: funnelColor, roughness: 0.45 });
  const funnel = new THREE.Mesh(new THREE.BoxGeometry(3.2, 7.2, 4.4), funnelMat);
  funnel.position.set(0, bridgeY + 1.2, acZ - 4.4);
  const funnelCap = new THREE.Mesh(new THREE.BoxGeometry(3.3, 1.4, 4.5), SM.steel);
  funnelCap.position.set(0, bridgeY + 5.1, acZ - 4.4);
  root.add(funnel, funnelCap);

  // radar mast + rotating scanner
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.32, 6.2, 6), SM.white);
  mast.position.set(0, bridgeY + 4.4, acZ + 1.6);
  const scanner = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.28, 0.35), SM.white);
  scanner.position.set(0, bridgeY + 6.4, acZ + 1.6);
  root.add(mast, scanner);
  root.userData.scanner = scanner;

  // bright orange lifeboats on davits
  for (const s of [-1, 1]) {
    const lb = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 5.2), SM.orange);
    lb.position.set(s * (acW * 0.5 + 0.65), 11.2, acZ - 0.5);
    root.add(lb);
  }

  addNavLights(root, W * 0.56, bridgeY + 0.4, acZ + 2.2, bridgeY + 7.5, acZ + 1.6, SM);
  attachWake(root, L, W, SM);
  return root;
}

const FERRY_STATIONS = [
  [-0.50, 0.86, 4.4, -1.6, 1.0],
  [-0.38, 0.98, 4.5, -2.1, 1.0],
  [0.12, 1.00, 4.6, -2.1, 1.0],
  [0.34, 0.80, 5.2, -1.8, 1.05],
  [0.45, 0.40, 6.0, -1.0, 1.1],
  [0.50, 0.04, 6.6, 0.8, 1.12],
];

function buildFerry({ L = 98, W = 19, hullColor = 0x12325c, stripeColor = 0xc92c34 }, SM) {
  const root = new THREE.Group();

  // dark navy lower hull + red boot-top
  const hull = new THREE.Mesh(loftShipHull(FERRY_STATIONS, L, W, hullColor, 0x8c2824, 1.0, 0xd8dee4), SM.hull);
  root.add(hull);

  // car deck + two passenger decks (crisp white multi-tier superstructure)
  const deck1 = new THREE.Mesh(planExtrude(deckPlan(-L * 0.46, L * 0.40, W * 0.96, 0.55), 4.8), SM.white);
  deck1.position.y = 4.4;
  const stripeMat = new THREE.MeshStandardMaterial({ color: stripeColor, roughness: 0.35 });
  const stripe = new THREE.Mesh(planExtrude(deckPlan(-L * 0.462, L * 0.402, W * 0.975, 0.55), 1.15), stripeMat);
  stripe.position.y = 5.4;

  const deck2 = new THREE.Mesh(planExtrude(deckPlan(-L * 0.38, L * 0.35, W * 0.90, 0.58), 3.6), SM.white);
  deck2.position.y = 9.2;
  const win1 = new THREE.Mesh(planExtrude(deckPlan(-L * 0.35, L * 0.32, W * 0.915, 0.55), 1.35), SM.darkGlass);
  win1.position.y = 10.3;

  const deck3 = new THREE.Mesh(planExtrude(deckPlan(-L * 0.28, L * 0.28, W * 0.78, 0.55), 3.1), SM.white);
  deck3.position.y = 12.8;
  const win2 = new THREE.Mesh(planExtrude(deckPlan(-L * 0.24, L * 0.25, W * 0.795, 0.55), 1.15), SM.darkGlass);
  win2.position.y = 13.7;
  root.add(deck1, stripe, deck2, win1, deck3, win2);

  // panoramic forward bridge with overhanging wings
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(W * 1.06, 2.3, 6.2), SM.white);
  bridge.position.set(0, 15.6, L * 0.26);
  const bridgeGlass = new THREE.Mesh(new THREE.BoxGeometry(W * 1.01, 1.1, 6.4), SM.darkGlass);
  bridgeGlass.position.set(0, 15.85, L * 0.265);
  root.add(bridge, bridgeGlass);

  // sculpted swept ferry funnel
  const funnel = new THREE.Mesh(new THREE.BoxGeometry(4.6, 5.8, 9.2), stripeMat);
  funnel.position.set(0, 18.2, -L * 0.06);
  funnel.rotation.x = -0.18;
  const funnelTop = new THREE.Mesh(new THREE.BoxGeometry(4.8, 1.1, 9.4), SM.steel);
  funnelTop.position.set(0, 21.1, -L * 0.06 - 0.5);
  funnelTop.rotation.x = -0.18;
  root.add(funnel, funnelTop);

  // radar mast + scanner
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.3, 5.5, 6), SM.white);
  mast.position.set(0, 19.2, L * 0.16);
  const scanner = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.24, 0.3), SM.white);
  scanner.position.set(0, 20.8, L * 0.16);
  root.add(mast, scanner);
  root.userData.scanner = scanner;

  addNavLights(root, W * 0.53, 16.0, L * 0.28, 22.0, L * 0.16, SM);
  attachWake(root, L, W, SM);
  return root;
}

const SAIL_STATIONS = [
  [-0.50, 0.62, 1.5, -0.5, 1.0],
  [-0.25, 0.96, 1.55, -1.1, 1.02],
  [0.08, 1.00, 1.65, -1.15, 1.04],
  [0.34, 0.65, 1.85, -0.75, 1.06],
  [0.50, 0.03, 2.05, 0.35, 1.08],
];

function buildSailboat({ L = 20, W = 5.2, hullColor = 0xf4f6f8, stripeColor = 0x16385c }, SM) {
  const root = new THREE.Group();
  const hull = new THREE.Mesh(loftShipHull(SAIL_STATIONS, L, W, hullColor, stripeColor, 0.45, 0xeae5dc), SM.hull);
  root.add(hull);

  // sleek coachroof
  const cabin = new THREE.Mesh(planExtrude(deckPlan(-L * 0.22, L * 0.18, W * 0.62, 0.65), 1.05), SM.white);
  cabin.position.y = 1.5;
  const ports = new THREE.Mesh(planExtrude(deckPlan(-L * 0.18, L * 0.12, W * 0.64, 0.6), 0.36), SM.darkGlass);
  ports.position.y = 1.92;
  root.add(cabin, ports);

  // mast, boom & billowing triangular sails
  const mastH = L * 1.08;
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.17, mastH, 8), SM.steel);
  mast.position.set(0, 1.8 + mastH / 2, L * 0.08);
  const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, L * 0.44, 6), SM.steel);
  boom.rotation.x = Math.PI / 2;
  boom.position.set(0, 3.3, -L * 0.14);
  root.add(mast, boom);

  // mainsail (slightly angled to port/starboard to catch the breeze)
  const mainShape = new THREE.Shape();
  mainShape.moveTo(0, 0);
  mainShape.lineTo(L * 0.43, 0);
  mainShape.quadraticCurveTo(L * 0.22, mastH * 0.48, 0, mastH * 0.92);
  mainShape.closePath();
  const mainGeo = new THREE.ShapeGeometry(mainShape, 8);
  // map shape +x -> -z (aft along boom), +y -> +y
  mainGeo.rotateY(Math.PI / 2);
  const mainSail = new THREE.Mesh(mainGeo, SM.sail);
  mainSail.position.set(0.08, 3.35, L * 0.06);
  mainSail.rotation.y = 0.14;
  root.add(mainSail);

  // foresail (jib) from masthead to bowsprit
  const jibShape = new THREE.Shape();
  jibShape.moveTo(0, 0);
  jibShape.lineTo(-L * 0.40, -1.1);
  jibShape.lineTo(0, mastH * 0.86);
  jibShape.closePath();
  const jibGeo = new THREE.ShapeGeometry(jibShape, 6);
  jibGeo.rotateY(Math.PI / 2);
  const jibSail = new THREE.Mesh(jibGeo, SM.sail);
  jibSail.position.set(0.06, 3.1, L * 0.10);
  jibSail.rotation.y = 0.16;
  root.add(jibSail);

  addNavLights(root, W * 0.45, 2.0, L * 0.24, 1.8 + mastH, L * 0.08, SM);
  attachWake(root, L, W, SM);
  root.userData.baseHeel = 0.095; // subtle sailing heel in the breeze
  return root;
}

const TRAWLER_STATIONS = [
  [-0.50, 0.82, 2.4, -1.0, 1.0],
  [-0.25, 0.98, 2.4, -1.3, 1.02],
  [0.12, 1.00, 2.6, -1.3, 1.05],
  [0.36, 0.72, 3.1, -0.9, 1.08],
  [0.50, 0.04, 3.6, 0.4, 1.12],
];

function buildTrawler({ L = 27, W = 7.4, hullColor = 0x1b3a5c }, SM) {
  const root = new THREE.Group();
  const hull = new THREE.Mesh(loftShipHull(TRAWLER_STATIONS, L, W, hullColor, 0x8e2b24, 0.7, 0x585f66), SM.hull);
  root.add(hull);

  // forward wheelhouse + bridge windows
  const house = new THREE.Mesh(new THREE.BoxGeometry(W * 0.64, 3.4, L * 0.28), SM.cream);
  house.position.set(0, 2.5 + 1.7, L * 0.10);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(W * 0.66, 0.95, L * 0.16), SM.darkGlass);
  glass.position.set(0, 4.9, L * 0.17);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(W * 0.70, 0.28, L * 0.30), SM.white);
  roof.position.set(0, 6.0, L * 0.10);
  const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.52, 2.6, 8), SM.orange);
  funnel.position.set(0, 6.8, -L * 0.02);
  root.add(house, glass, roof, funnel);

  // mast & aft fishing gantry A-frame
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.18, 6.8, 6), SM.white);
  mast.position.set(0, 8.8, L * 0.12);
  const gantryTop = new THREE.Mesh(new THREE.BoxGeometry(W * 0.82, 0.28, 0.32), SM.steel);
  gantryTop.position.set(0, 6.6, -L * 0.34);
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.26, 4.4, 0.26), SM.steel);
    leg.position.set(s * (W * 0.38), 4.5, -L * 0.34);
    root.add(leg);
  }
  root.add(mast, gantryTop);

  addNavLights(root, W * 0.36, 5.4, L * 0.18, 12.2, L * 0.12, SM);
  attachWake(root, L, W, SM);
  return root;
}

function buildSuperyacht({ L = 48, W = 8.8, accent = 0x14213d }, buildYacht, SM) {
  const root = new THREE.Group();
  const y = buildYacht(L, W, accent);
  y.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
  root.add(y);
  addNavLights(root, W * 0.38, 6.6, L * 0.08, 12.2, -L * 0.04, SM);
  attachWake(root, L, W, SM);
  return root;
}

// ---------- shipping lane geometry from coast + sea + pier landmarks ----------

function pointInPoly(poly, x, z) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Build a smooth closed rounded-rectangle ring in XZ around an island shore (direction: +1 CW, -1 CCW). */
function makeIslandRing({ minX, maxX, minZ, maxZ, cornerR = 520, dir = 1, inSea }) {
  const r = Math.min(cornerR, (maxX - minX) * 0.2, (maxZ - minZ) * 0.2);
  const pts = [];
  const addLine = (x0, z0, x1, z1, steps) => {
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      pts.push(new THREE.Vector3(x0 + (x1 - x0) * t, 0, z0 + (z1 - z0) * t));
    }
  };
  const addArc = (cx, cz, a0, a1, steps = 5) => {
    for (let i = 0; i < steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      pts.push(new THREE.Vector3(cx + Math.cos(a) * r, 0, cz + Math.sin(a) * r));
    }
  };
  // north edge (W -> E), NE corner, east edge (N -> S), SE corner, south edge (E -> W), SW corner, west edge (S -> N), NW corner
  addLine(minX + r, minZ, maxX - r, minZ, 12);
  addArc(maxX - r, minZ + r, -Math.PI / 2, 0);
  addLine(maxX, minZ + r, maxX, maxZ - r, 10);
  addArc(maxX - r, maxZ - r, 0, Math.PI / 2);
  addLine(maxX - r, maxZ, minX + r, maxZ, 12);
  addArc(minX + r, maxZ - r, Math.PI / 2, Math.PI);
  addLine(minX, maxZ - r, minX, minZ + r, 10);
  addArc(minX + r, minZ + r, Math.PI, Math.PI * 1.5);
  if (dir < 0) pts.reverse();

  const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
  const samples = 96;
  for (let i = 0; i < samples; i++) {
    const p = curve.getPointAt(i / samples);
    if (!inSea(p.x, p.z)) return null;
  }
  return { curve, length: curve.getLength() };
}

/** Build a smooth closed stadium/racetrack loop inside a rectangular bay [x0..x1] x [zNorth..zSouth]. */
function makeBayLoop({ x0, x1, zNorth, zSouth, dir = 1, inSea }) {
  if (x1 - x0 < 500 || zSouth - zNorth < 100) return null;
  const r = (zSouth - zNorth) / 2;
  const zMid = (zNorth + zSouth) / 2;
  const xIn0 = x0 + r, xIn1 = x1 - r;
  if (xIn1 <= xIn0 + 200) return null;
  const pts = [];
  const steps = Math.max(6, Math.round((xIn1 - xIn0) / 240));
  for (let i = 0; i <= steps; i++) pts.push(new THREE.Vector3(xIn0 + ((xIn1 - xIn0) * i) / steps, 0, zSouth));
  pts.push(new THREE.Vector3(x1, 0, zMid));
  for (let i = steps; i >= 0; i--) pts.push(new THREE.Vector3(xIn0 + ((xIn1 - xIn0) * i) / steps, 0, zNorth));
  pts.push(new THREE.Vector3(x0, 0, zMid));
  if (dir < 0) pts.reverse();

  const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
  const samples = 64;
  for (let i = 0; i < samples; i++) {
    const p = curve.getPointAt(i / samples);
    if (!inSea(p.x, p.z)) return null;
  }
  return { curve, length: curve.getLength() };
}

/** Build a smooth closed racetrack loop (Curve3 in XZ) parallel to a single coastline inside one flat-water x-span. */
function makeCoastalLoop({ x0, x1, nearOff, farOff, seaDirZ, coastZAt, seaFarZ, inSea, obstacles }) {
  if (x1 - x0 < 900) return null;
  const span = x1 - x0;
  const step = Math.min(240, Math.max(120, span / 26));
  const xs = [];
  for (let x = x0; x <= x1; x += step) xs.push(x);
  if (xs[xs.length - 1] < x1 - 40) xs.push(x1);

  // sample and smooth coastline Z along this span so shipping lanes glide cleanly without tiny kinks
  const rawZ = xs.map((x) => coastZAt(x));
  if (rawZ.some((z) => z == null)) return null;
  let smoothZ = rawZ.slice();
  for (let pass = 0; pass < 6; pass++) {
    const next = smoothZ.slice();
    for (let i = 1; i < smoothZ.length - 1; i++) next[i] = 0.25 * smoothZ[i - 1] + 0.5 * smoothZ[i] + 0.25 * smoothZ[i + 1];
    smoothZ = next;
  }

  // place one leg at `off` metres seaward of the coastline, safely inside seaFarZ and outside obstacles
  const buildLeg = (off) => xs.map((x, i) => {
    const cz = seaDirZ < 0 ? Math.min(rawZ[i], smoothZ[i]) : Math.max(rawZ[i], smoothZ[i]);
    let z = cz + off * seaDirZ;

    for (const ob of obstacles) {
      const dx = Math.abs(x - ob.x);
      if (dx > ob.halfW + 180) continue;
      const w = dx <= ob.halfW + 70 ? 1 : 0.5 * (1 + Math.cos(Math.PI * (dx - (ob.halfW + 70)) / 110));
      if (ob.attached) {
        const targetZ = ob.seaTipZ + 85 * seaDirZ;
        if ((seaDirZ < 0 && z > targetZ) || (seaDirZ > 0 && z < targetZ)) {
          z = z + (targetZ - z) * w;
        }
      } else {
        const pad = ob.halfD + 75;
        if (Math.abs(z - ob.z) < pad) {
          const inshoreZ = ob.z - pad * seaDirZ;
          const offshoreZ = ob.z + pad * seaDirZ;
          const inshoreOk = (seaDirZ < 0 ? inshoreZ < cz - 140 : inshoreZ > cz + 140);
          const offshoreOk = (seaDirZ < 0 ? offshoreZ > seaFarZ + 95 : offshoreZ < seaFarZ - 95);
          const pick = (Math.abs(z - inshoreZ) <= Math.abs(z - offshoreZ) && inshoreOk) || !offshoreOk ? inshoreZ : offshoreZ;
          z = z + (pick - z) * w;
        }
      }
    }

    const farLimit = seaFarZ - 95 * seaDirZ;
    if ((seaDirZ < 0 && z < farLimit) || (seaDirZ > 0 && z > farLimit)) z = farLimit;
    return [x, z];
  });

  const inner = buildLeg(nearOff);
  const outer = buildLeg(farOff);
  const minGap = 65;
  for (let i = 0; i < xs.length; i++) {
    const gap = (outer[i][1] - inner[i][1]) * seaDirZ;
    if (gap < minGap) {
      const shift = minGap - gap;
      const cz = seaDirZ < 0 ? Math.min(rawZ[i], smoothZ[i]) : Math.max(rawZ[i], smoothZ[i]);
      const cand = inner[i][1] - shift * seaDirZ;
      if ((cand - cz) * seaDirZ >= 145) inner[i][1] = cand;
    }
  }

  const pts = [];
  for (const [x, z] of inner) pts.push(new THREE.Vector3(x, 0, z));
  const eIn = inner[inner.length - 1], eOut = outer[outer.length - 1];
  const eMidZ = (eIn[1] + eOut[1]) / 2, eRad = Math.max(55, Math.abs(eOut[1] - eIn[1]) * 0.5);
  pts.push(new THREE.Vector3(eIn[0] + eRad * 0.85, 0, eMidZ));
  for (let i = outer.length - 1; i >= 0; i--) pts.push(new THREE.Vector3(outer[i][0], 0, outer[i][1]));
  const wIn = inner[0], wOut = outer[0];
  const wMidZ = (wIn[1] + wOut[1]) / 2, wRad = Math.max(55, Math.abs(wOut[1] - wIn[1]) * 0.5);
  pts.push(new THREE.Vector3(wIn[0] - wRad * 0.85, 0, wMidZ));

  const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
  const samples = 64;
  for (let i = 0; i < samples; i++) {
    const p = curve.getPointAt(i / samples);
    if (!inSea(p.x, p.z)) return null;
  }
  return { curve, length: curve.getLength() };
}

/**
 * Create and animate a fleet of moving ships in the sea.
 * Supports both Driving City's island sea (data.seaParts + Herne Bay inlet) and classic single-coast regions (kent).
 * Returns null if this world has no sea/coastline.
 */
export function buildSeaShips({ scene, data, scenery, buildYacht = null }) {
  const seaPoly = data?.sea && data.sea.length >= 3 ? data.sea : null;
  const seaParts = Array.isArray(data?.seaParts) && data.seaParts.length >= 4 ? data.seaParts : null;
  const coast = (data?.coastline || []).filter((p) => Array.isArray(p) && p.length === 2);
  if (!seaPoly && !seaParts) return null;
  if (!seaParts && coast.length < 2) return null;

  const inSea = seaParts
    ? (x, z) => seaParts.some((p) => pointInPoly(p, x, z))
    : (scenery?.inSea || ((x, z) => pointInPoly(seaPoly, x, z)));
  const flatLevel = typeof data?.seaLevel === 'number' ? data.seaLevel : null;
  const seaLevelAt = flatLevel != null ? () => flatLevel : (scenery?.seaLevelAt || (() => -0.3));

  const coastZAt = (x, nearZ = null) => {
    let best = null;
    for (let i = 0; i < coast.length - 1; i++) {
      const a = coast[i], b = coast[i + 1];
      if ((a[0] - x) * (b[0] - x) <= 0 && a[0] !== b[0]) {
        const z = a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
        if (nearZ == null) return z;
        if (best == null || Math.abs(z - nearZ) < Math.abs(best - nearZ)) best = z;
      }
    }
    return best;
  };

  // gather marine obstacles (pier, harbour arm, detached pier head) from landmarks
  const obstacles = [];
  for (const lm of data.landmarks || []) {
    const name = lm.name || '', cat = lm.cat || lm.category || '';
    if (cat !== 'pier') continue;
    if (/^herne bay pier$/i.test(name)) {
      const zc = coastZAt(lm.x, lm.z) ?? lm.z;
      const dirZ = inSea(lm.x, zc - 60) ? -1 : 1;
      obstacles.push({ name, x: lm.x, z: zc + 150 * dirZ, seaTipZ: zc + 302 * dirZ, halfW: 12, halfD: 155, attached: true, dirZ });
    } else if (/neptune/i.test(name)) {
      const zc = coastZAt(lm.x, lm.z) ?? lm.z;
      const dirZ = inSea(lm.x, zc - 60) ? -1 : 1;
      const tip = dirZ < 0 ? Math.min(zc, lm.z) : Math.max(zc, lm.z);
      obstacles.push({ name, x: lm.x + 18, z: (zc + lm.z) / 2, seaTipZ: tip, halfW: 36, halfD: Math.abs(zc - lm.z) / 2 + 12, attached: true, dirZ });
    } else if (/pier head|remains of the end/i.test(name)) {
      obstacles.push({ name, x: lm.x, z: lm.z, halfW: 28, halfD: 22, attached: false });
    }
  }

  const builtLoops = []; // { name, curve, length, vessels }

  if (seaParts) {
    // ---- Island mode (Driving City): 4 ocean strips around the island + optional Herne Bay sea inlet ----
    // Derive the island's rectangular shore box from the coastline polygon
    let shoreMinX = Infinity, shoreMaxX = -Infinity, shoreMinZ = Infinity, shoreMaxZ = -Infinity;
    for (const [x, z] of coast) {
      if (x < shoreMinX) shoreMinX = x;
      if (x > shoreMaxX) shoreMaxX = x;
      if (z < shoreMinZ) shoreMinZ = z;
      if (z > shoreMaxZ) shoreMaxZ = z;
    }

    // 3 concentric shipping rings circling all four coasts of the island (alternating directions)
    const islandSpecs = [
      {
        name: 'island-inshore', off: 340, cornerR: 480, dir: 1,
        vessels: Array.from({ length: 12 }, (_, i) => {
          const sFrac = (i + 0.15) / 12;
          if (i % 3 === 0) return { kind: 'sail', L: 20, W: 5.2, hullColor: i % 2 ? 0xf4f6f8 : 0x1c3d5e, stripeColor: i % 2 ? 0x16385c : 0xd93829, speed: 6.2, sFrac };
          if (i % 3 === 1) return { kind: 'yacht', L: 48, W: 8.8, accent: i % 2 ? 0x14213d : 0x204860, speed: 9.8, sFrac };
          return { kind: 'trawler', L: 26, W: 7.4, hullColor: i % 2 ? 0x1b3a5c : 0x7c2321, speed: 7.6, sFrac };
        }),
      },
      {
        name: 'island-mid', off: 660, cornerR: 620, dir: -1,
        vessels: Array.from({ length: 10 }, (_, i) => {
          const sFrac = (i + 0.35) / 10;
          if (i % 3 === 0) return { kind: 'ferry', L: 102, W: 19.5, hullColor: 0x112f58, stripeColor: i % 2 ? 0xc92c34 : 0x1d70b8, speed: 11.2, sFrac };
          if (i % 3 === 1) return { kind: 'yacht', L: 52, W: 9.2, accent: 0xffffff, speed: 10.4, sFrac };
          return { kind: 'container', L: 98, W: 18.0, hullColor: 0x1f3640, funnelColor: 0xd47a22, seed: 10 + i * 7, speed: 8.6, sFrac };
        }),
      },
      {
        name: 'island-outer', off: 1040, cornerR: 780, dir: 1,
        vessels: Array.from({ length: 8 }, (_, i) => {
          const sFrac = (i + 0.5) / 8;
          if (i % 4 === 2) return { kind: 'ferry', L: 108, W: 20.0, hullColor: 0x142c4c, stripeColor: 0xdf5826, speed: 10.6, sFrac };
          const hulls = [0x172536, 0x1c3d32, 0x2d2428, 0x1b3044];
          const funnels = [0xc93b2b, 0x2b6e44, 0x24588a, 0xd47a22];
          return { kind: 'container', L: 116 + (i % 3) * 6, W: 20.5, hullColor: hulls[i % 4], funnelColor: funnels[i % 4], seed: 30 + i * 13, speed: 8.2, sFrac };
        }),
      },
    ];
    for (const sp of islandSpecs) {
      const loop = makeIslandRing({
        minX: shoreMinX - sp.off, maxX: shoreMaxX + sp.off,
        minZ: shoreMinZ - sp.off, maxZ: shoreMaxZ + sp.off,
        cornerR: sp.cornerR, dir: sp.dir, inSea,
      });
      if (loop) builtLoops.push({ name: sp.name, ...loop, vessels: sp.vessels });
    }

    // Herne Bay sea inlet (seaParts[4], nested inside the island between Canterbury and Herne Bay)
    for (let pi = 4; pi < seaParts.length; pi++) {
      const bay = seaParts[pi];
      let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
      for (const [x, z] of bay) {
        if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
        if (z < bz0) bz0 = z; if (z > bz1) bz1 = z;
      }
      // find any flyover/viaduct crossing this inlet so tall ship masts never clip a 6 m bridge
      const zMidBay = (bz0 + bz1) / 2;
      const bridgeXs = [];
      for (const w of data.ways || []) {
        if (!w.flyover || !w.pts) continue;
        for (let i = 0; i < w.pts.length - 1; i++) {
          const [ax, az] = w.pts[i], [bx, bz] = w.pts[i + 1];
          if ((az - zMidBay) * (bz - zMidBay) <= 0 && ax > bx0 + 100 && ax < bx1 - 100) {
            bridgeXs.push((ax + bx) / 2);
          }
        }
      }
      const bridgeMinX = bridgeXs.length ? Math.min(...bridgeXs) : null;
      const bridgeMaxX = bridgeXs.length ? Math.max(...bridgeXs) : null;

      // West Herne Bay basin (off Herne Bay seafront, Clock Tower, Pier & Pier Head)
      const westEnd = bridgeMinX != null ? bridgeMinX - 210 : bx1 - 240;
      const westStart = bx0 + 240;
      if (westEnd - westStart > 1000) {
        // Inner basin loop: smoothly clears Herne Bay Pier tip (z ~ 3780) & Pier Head (z ~ 3059)
        const hbSouth = makeBayLoop({ x0: westStart, x1: westEnd, zNorth: 3320, zSouth: 3630, dir: 1, inSea });
        if (hbSouth) {
          builtLoops.push({
            name: 'herne-bay-inshore', ...hbSouth,
            vessels: [
              { kind: 'sail', L: 20, W: 5.2, hullColor: 0xf4f6f8, stripeColor: 0x16385c, speed: 6.0, sFrac: 0.08 },
              { kind: 'yacht', L: 46, W: 8.6, accent: 0x14213d, speed: 9.2, sFrac: 0.33 },
              { kind: 'trawler', L: 26, W: 7.4, hullColor: 0x1b3a5c, speed: 7.4, sFrac: 0.58 },
              { kind: 'sail', L: 18, W: 4.8, hullColor: 0x1c3d5e, stripeColor: 0xd93829, speed: 5.6, sFrac: 0.83 },
            ],
          });
        }
        // North channel loop: between Pier Head (z ~ 3059) and Canterbury's south shore (z = 2580)
        const hbNorth = makeBayLoop({ x0: westStart + 60, x1: westEnd - 40, zNorth: bz0 + 180, zSouth: bz0 + 335, dir: -1, inSea });
        if (hbNorth) {
          builtLoops.push({
            name: 'herne-bay-channel', ...hbNorth,
            vessels: [
              { kind: 'ferry', L: 96, W: 18.5, hullColor: 0x12325c, stripeColor: 0xc92c34, speed: 10.4, sFrac: 0.12 },
              { kind: 'yacht', L: 50, W: 9.0, accent: 0xffffff, speed: 9.8, sFrac: 0.45 },
              { kind: 'trawler', L: 27, W: 7.6, hullColor: 0x7c2321, speed: 7.8, sFrac: 0.78 },
            ],
          });
        }
      }

      // East Herne Bay mouth (east of Orbital Road viaduct, off Beltinge/Reculver looking out to the East Ocean)
      if (bridgeMaxX != null && bx1 - (bridgeMaxX + 210) > 1000) {
        const eastStart = bridgeMaxX + 210;
        const eastEnd = bx1 - 160;
        const hbEast = makeBayLoop({ x0: eastStart, x1: eastEnd, zNorth: bz0 + 260, zSouth: bz0 + 910, dir: 1, inSea });
        if (hbEast) {
          builtLoops.push({
            name: 'herne-bay-east', ...hbEast,
            vessels: [
              { kind: 'container', L: 108, W: 19.0, hullColor: 0x1a2c3e, funnelColor: 0xc93b2b, seed: 71, speed: 8.4, sFrac: 0.10 },
              { kind: 'sail', L: 20, W: 5.2, hullColor: 0xf4f6f8, stripeColor: 0x234c70, speed: 6.0, sFrac: 0.35 },
              { kind: 'ferry', L: 96, W: 18.5, hullColor: 0x12325c, stripeColor: 0x1d70b8, speed: 10.2, sFrac: 0.60 },
              { kind: 'yacht', L: 48, W: 8.8, accent: 0x14213d, speed: 9.4, sFrac: 0.85 },
            ],
          });
        }
      }
    }
  } else {
    // ---- Classic single-coast mode (standalone kent region) ----
    let seaMinX = Infinity, seaMaxX = -Infinity, seaMinZ = Infinity, seaMaxZ = -Infinity;
    for (const [x, z] of seaPoly) {
      if (x < seaMinX) seaMinX = x; if (x > seaMaxX) seaMaxX = x;
      if (z < seaMinZ) seaMinZ = z; if (z > seaMaxZ) seaMaxZ = z;
    }
    const midX = (seaMinX + seaMaxX) / 2;
    const midCoastZ = coastZAt(midX) ?? ((seaMinZ + seaMaxZ) / 2);
    const seaDirZ = inSea(midX, midCoastZ - 120) ? -1 : 1;
    const seaFarZ = seaDirZ < 0 ? seaMinZ : seaMaxZ;

    const CLIFF_X0 = 2400, CLIFF_X1 = 2700;
    const westX0 = seaMinX + 240, westX1 = Math.min(seaMaxX - 240, CLIFF_X0 - 150);
    const eastX0 = Math.max(seaMinX + 240, CLIFF_X1 + 150), eastX1 = seaMaxX - 240;

    const loopSpecs = [];
    if (westX1 - westX0 > 1200) {
      loopSpecs.push(
        {
          name: 'west-inshore', x0: westX0, x1: westX1, nearOff: 270, farOff: 425,
          vessels: [
            { kind: 'sail', L: 20, W: 5.2, hullColor: 0xf4f6f8, stripeColor: 0x16385c, speed: 6.2, sFrac: 0.06 },
            { kind: 'yacht', L: 46, W: 8.6, accent: 0x14213d, speed: 9.4, sFrac: 0.24 },
            { kind: 'trawler', L: 26, W: 7.4, hullColor: 0x1b3a5c, speed: 7.4, sFrac: 0.43 },
            { kind: 'sail', L: 18, W: 4.8, hullColor: 0x1c3d5e, stripeColor: 0xd93829, speed: 5.8, sFrac: 0.62 },
            { kind: 'yacht', L: 52, W: 9.2, accent: 0x204860, speed: 10.2, sFrac: 0.81 },
          ],
        },
        {
          name: 'west-mid', x0: westX0 + 80, x1: westX1 - 80, nearOff: 545, farOff: 695,
          vessels: [
            { kind: 'ferry', L: 102, W: 19.5, hullColor: 0x112f58, stripeColor: 0xc92c34, speed: 11.2, sFrac: 0.08 },
            { kind: 'container', L: 96, W: 17.5, hullColor: 0x1f3640, funnelColor: 0xd47a22, seed: 11, speed: 8.6, sFrac: 0.28 },
            { kind: 'yacht', L: 50, W: 9.0, accent: 0xffffff, speed: 10.6, sFrac: 0.49 },
            { kind: 'ferry', L: 94, W: 18.5, hullColor: 0x173c66, stripeColor: 0x1d70b8, speed: 10.8, sFrac: 0.69 },
            { kind: 'trawler', L: 28, W: 7.8, hullColor: 0x7c2321, speed: 7.8, sFrac: 0.88 },
          ],
        },
        {
          name: 'west-outer', x0: westX0 + 140, x1: westX1 - 140, nearOff: 830, farOff: 985,
          vessels: [
            { kind: 'container', L: 124, W: 21.0, hullColor: 0x172536, funnelColor: 0xc93b2b, seed: 21, speed: 8.2, sFrac: 0.05 },
            { kind: 'container', L: 112, W: 19.5, hullColor: 0x1c3d32, funnelColor: 0x2b6e44, seed: 37, speed: 7.6, sFrac: 0.30 },
            { kind: 'ferry', L: 108, W: 20.0, hullColor: 0x142c4c, stripeColor: 0xdf5826, speed: 10.4, sFrac: 0.56 },
            { kind: 'container', L: 118, W: 20.5, hullColor: 0x2d2428, funnelColor: 0x24588a, seed: 53, speed: 8.0, sFrac: 0.80 },
          ],
        },
      );
    }
    if (eastX1 - eastX0 > 1200) {
      loopSpecs.push({
        name: 'east-reculver', x0: eastX0, x1: eastX1, nearOff: 225, farOff: 390,
        vessels: [
          { kind: 'container', L: 110, W: 19.0, hullColor: 0x1a2c3e, funnelColor: 0xc93b2b, seed: 71, speed: 8.4, sFrac: 0.08 },
          { kind: 'sail', L: 20, W: 5.2, hullColor: 0xf4f6f8, stripeColor: 0x234c70, speed: 6.0, sFrac: 0.33 },
          { kind: 'ferry', L: 96, W: 18.5, hullColor: 0x12325c, stripeColor: 0xc92c34, speed: 10.5, sFrac: 0.58 },
          { kind: 'yacht', L: 48, W: 8.8, accent: 0x14213d, speed: 9.6, sFrac: 0.83 },
        ],
      });
    }
    for (const spec of loopSpecs) {
      const loop = makeCoastalLoop({
        x0: spec.x0, x1: spec.x1, nearOff: spec.nearOff, farOff: spec.farOff,
        seaDirZ, coastZAt, seaFarZ, inSea, obstacles,
      });
      if (loop) builtLoops.push({ name: spec.name, ...loop, vessels: spec.vessels });
    }
  }

  const SM = makeSharedShipMaterials();
  const group = new THREE.Group();
  group.name = 'sea-ships';
  const ships = [];
  const loops = [];

  for (const bl of builtLoops) {
    loops.push({ name: bl.name, curve: bl.curve, length: bl.length });
    bl.vessels.forEach((v, idx) => {
      let mesh;
      if (v.kind === 'container') mesh = buildContainerShip(v, SM);
      else if (v.kind === 'ferry') mesh = buildFerry(v, SM);
      else if (v.kind === 'yacht' && buildYacht) mesh = buildSuperyacht(v, buildYacht, SM);
      else if (v.kind === 'sail') mesh = buildSailboat(v, SM);
      else mesh = buildTrawler(v, SM);

      const isLarge = v.kind === 'container' || v.kind === 'ferry';
      group.add(mesh);
      ships.push({
        kind: v.kind,
        loopName: bl.name,
        mesh,
        curve: bl.curve,
        length: bl.length,
        s0: v.sFrac * bl.length,
        speed: v.speed,
        phase: (idx * 1.9 + ships.length * 0.7) % (Math.PI * 2),
        heaveAmp: isLarge ? 0.14 : 0.24,
        rollAmp: isLarge ? 0.014 : 0.036,
        pitchAmp: isLarge ? 0.008 : 0.018,
        waveFreq: isLarge ? 0.65 : 1.05,
        baseHeel: mesh.userData.baseHeel || 0,
      });
    });
  }

  if (!ships.length) return null;
  if (scene) scene.add(group);

  const tmpPos = new THREE.Vector3();
  const tmpTan = new THREE.Vector3();
  const tmpNext = new THREE.Vector3();
  const SHIP_CULL_SQ = 4800 * 4800; // fogDensity 0.0011 fades everything past ~2.5 km; 4.8 km leaves wide margin

  function tick(t, px = null, pz = null) {
    const cull = px != null && pz != null;
    for (const s of ships) {
      const dist = ((s.s0 + t * s.speed) % s.length + s.length) % s.length;
      const u = dist / s.length;
      s.curve.getPointAt(u, tmpPos);

      if (cull) {
        const dx = tmpPos.x - px, dz = tmpPos.z - pz;
        const vis = (dx * dx + dz * dz) <= SHIP_CULL_SQ;
        s.mesh.visible = vis;
        if (!vis) continue;
      } else {
        s.mesh.visible = true;
      }

      s.curve.getTangentAt(u, tmpTan);
      const uNext = (u + 0.004) % 1;
      s.curve.getTangentAt(uNext, tmpNext);
      const turn = THREE.MathUtils.clamp((tmpTan.x * tmpNext.z - tmpTan.z * tmpNext.x) * 3.5, -0.04, 0.04);

      const ySea = seaLevelAt(tmpPos.x);
      const heave = Math.sin(t * s.waveFreq + s.phase) * s.heaveAmp;
      s.mesh.position.set(tmpPos.x, ySea + heave, tmpPos.z);
      s.mesh.rotation.order = 'YXZ';
      s.mesh.rotation.y = Math.atan2(tmpTan.x, tmpTan.z);
      s.mesh.rotation.x = Math.sin(t * (s.waveFreq * 0.78) + s.phase * 1.7) * s.pitchAmp;
      s.mesh.rotation.z = s.baseHeel + turn + Math.sin(t * (s.waveFreq * 0.92) + s.phase * 0.6) * s.rollAmp;

      if (s.mesh.userData.scanner) {
        s.mesh.userData.scanner.rotation.y = t * 2.4 + s.phase;
      }
      if (s.mesh.userData.wakeMat) {
        const pulse = 0.88 + 0.12 * Math.sin(t * 2.1 + s.phase);
        s.mesh.userData.wakeMat.opacity = s.mesh.userData.wakeBaseOp * pulse;
      }
    }
  }

  // populate initial frame
  tick(0);

  return { group, ships, loops, obstacles, tick };
}
