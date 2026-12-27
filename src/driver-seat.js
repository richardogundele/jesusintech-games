// The driver's seat view: where the eyes are, and the simple right-hand-drive cabin round them.
// One cabin fits every car. It is laid out from the driver's eye, so what matters for learning to
// drive (how high you sit, how far the left kerb is, what the pillars hide) is the same whatever the
// car model's own inside is like; only its width, the eye height and the bonnet's paint come from the car.
// It stands in for the car's body while the main picture is drawn (main.js draw): the mirrors still
// see the real one. Its three mirrors show what main.js's mirror cameras see, so a
// mirror check is a look at the glass, as it is in a real car. Car frame: +z forward, +x to the driver's
// left, y up from the road.
import * as THREE from 'three';

const DEG = Math.PI / 180;
export const LOOK_SIDE = 75 * DEG;                       // a look along the road at a junction
export const LOOK_BACK = { left: 125 * DEG, right: 112 * DEG }; // over the shoulder: the left one is out past the far door pillar
const LOCK = 5;          // turns of the steering wheel for each radian at the front wheels
const PITCH = -8 * DEG;  // eyes a little down the road

const plastic = new THREE.MeshStandardMaterial({ color: 0x1b1d21, roughness: 0.92 });
const softer = new THREE.MeshStandardMaterial({ color: 0x2b2e34, roughness: 0.95 });
const lining = new THREE.MeshStandardMaterial({ color: 0x6d6b67, roughness: 1 });
const rim = new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.6 });
const cream = new THREE.MeshStandardMaterial({ color: 0xcdbd9b, roughness: 0.62 });   // the lower dash fascia
const screen = new THREE.MeshStandardMaterial({ color: 0x090b0f, roughness: 0.25, metalness: 0.3 }); // a dark infotainment screen
const chrome = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.9, roughness: 0.35 });  // vent slats, trim
const gold = new THREE.MeshStandardMaterial({ color: 0xb9975b, metalness: 0.6, roughness: 0.4 });     // the gear knob top
const mirrorGlass = new THREE.MeshStandardMaterial({ color: 0xaab4bf, metalness: 1, roughness: 0.08 }); // a car without working mirrors
const GOLD = new THREE.Color(0xe8c77a), DARK = new THREE.Color(0x0e0f12); // the mirror's rim lights gold on a mirror check (Q), as the HUD frames did

/** the driver's eye in the car's frame: on the right, a couple of metres back from the nose */
export function eyeOf(model) {
  const halfIn = THREE.MathUtils.clamp(model.width / 2 - 0.09, 0.72, 0.9);
  return {
    x: -(halfIn - 0.48),
    // (a supercar's real eye line is under a metre; a learner's hatchback is what this is teaching)
    y: THREE.MathUtils.clamp(model.height * 0.86, 1.16, 1.75),
    z: THREE.MathUtils.clamp(model.length / 2 - 2.15, -0.4, 0.6),
    halfIn,
  };
}

/** vertical field of view that keeps about 100 degrees from side to side, within reason, on any screen
 *  shape: wide enough that the near pillar, the door and the roof header are all in shot from the seat */
export function seatFov(aspect) {
  return THREE.MathUtils.clamp(2 * Math.atan(Math.tan(50 * DEG) / aspect) / DEG, 48, 70);
}

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
/** camera position and rotation for an eye looking `yaw` to the left (+) or right (-) of straight ahead */
export function seatPose(model, yaw, pos, quat) {
  const eye = eyeOf(model);
  model.root.updateMatrixWorld();
  pos.set(eye.x, eye.y, eye.z).applyMatrix4(model.root.matrixWorld);
  _q.setFromEuler(_e.set(PITCH, Math.PI + yaw, 0)); // a camera looks down its own -z; the car faces +z
  return quat.copy(model.root.quaternion).multiply(_q);
}

function bar(a, b, w, d, mat) { // a straight pillar from a to b
  const from = new THREE.Vector3(...a), to = new THREE.Vector3(...b), len = from.distanceTo(to);
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, len, d), mat);
  m.position.copy(from).lerp(to, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.sub(from).normalize());
  return m;
}
/** a closed outline through corners (in order round it) with each corner rounded by r, grown outward by pad */
function roundedShape(corners, r, pad) {
  // grow each corner outward, away from the middle: a fair stand-in for an offset at these sizes
  const cx = corners.reduce((a, c) => a + c[0], 0) / corners.length, cy = corners.reduce((a, c) => a + c[1], 0) / corners.length;
  const pts = corners.map(([x, y]) => {
    return new THREE.Vector2(x + Math.sign(x - cx) * pad, y + Math.sign(y - cy) * pad);
  });
  const shape = new THREE.Shape(), n = pts.length, rr = r + pad;
  const toward = (a, b, len) => a.clone().add(b.clone().sub(a).setLength(Math.min(len, a.distanceTo(b) / 2)));
  for (let i = 0; i < n; i++) {
    const prev = pts[(i + n - 1) % n], cur = pts[i], next = pts[(i + 1) % n];
    const a = toward(cur, prev, rr), b = toward(cur, next, rr);
    if (i === 0) shape.moveTo(a.x, a.y); else shape.lineTo(a.x, a.y);
    shape.quadraticCurveTo(cur.x, cur.y, b.x, b.y);
  }
  shape.closePath();
  return shape;
}
function box(w, h, d, x, y, z, mat) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

export class DriverSeat {
  constructor() {
    this.group = null; this.model = null; this.wheel = null; this.glass = {};
    this.paint = new THREE.MeshStandardMaterial({ color: 0x888888, metalness: 0.25, roughness: 0.4 });
    this.rim = new THREE.MeshBasicMaterial({ color: DARK });
    this.live = new Map(); // a picture's material, one for each mirror camera's target
  }

  /** a mirror at p (car frame) w wide and h high, its glass turned to the driver's eye; it is drawn into
   *  from the HUD's mirror cameras. A door mirror (outer: +1 when its outer edge is on your right, -1 on
   *  your left) is taller at its outer edge, as real ones are; the rear-view mirror has rounded ends. */
  #mirror(g, eye, name, w, h, p, outer = 0) {
    const m = new THREE.Group();
    m.position.set(...p);
    // corners of the glass, from your side of it (+x to your right), and how round they are
    const corners = outer
      ? [[-1, 0.3], [1, 0.5], [1, -0.5], [-1, -0.38]].map(([u, v]) => [u * outer * w / 2, v * h])
      : [[-w / 2, h / 2], [w / 2, h / 2], [w / 2, -h / 2], [-w / 2, -h / 2]];
    const round = outer ? h * 0.32 : h * 0.42;
    const glass = new THREE.ShapeGeometry(roundedShape(corners, round, 0), 16), uv = glass.attributes.uv, gp = glass.attributes.position;
    glass.computeBoundingBox();
    // a camera looking back has your left on its right: the glass flips it back
    for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5 - gp.getX(i) / w, 0.5 + gp.getY(i) / h);
    this.glass[name] = new THREE.Mesh(glass, mirrorGlass);
    const rim = new THREE.Mesh(new THREE.ShapeGeometry(roundedShape(corners, round, 0.003), 16), this.rim);
    rim.position.z = -0.002;
    const shell = new THREE.Mesh(new THREE.ExtrudeGeometry(roundedShape(corners, round, 0.006), { depth: 0.05, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.005, bevelSegments: 2, curveSegments: 16 }), plastic);
    shell.position.z = -0.065;
    m.add(this.glass[name], rim, shell);
    g.add(m);
    m.lookAt(eye.x, eye.y, eye.z); // (the group is not placed yet, so this is in the car's frame)
    return m;
  }

  #build(model) {
    this.group?.traverse((o) => o.geometry?.dispose());
    this.group?.removeFromParent();
    const { x, y, z, halfIn: hw } = eyeOf(model);
    const g = new THREE.Group(), add = (...m) => { g.add(...m); };
    const FLOOR = 0.28, SILL = y - 0.33, ROOF = y + 0.26, GLASS = z + 1.22, HEAD = z + 0.4, BACK = z - 1.75;

    // dashboard: a padded black top falling away to the windscreen, a cream fascia below it, and the
    // front of the lower dash where the vents, the screen and the dial hood sit (FACE is its front plane)
    const FACE = z + 0.7;
    const dash = box(hw * 2, 0.1, 0.62, 0, y - 0.47, z + 0.93, plastic); dash.rotation.x = 0.05;
    add(dash, box(hw * 2, y - 0.5 - FLOOR, 0.5, 0, (y - 0.5 + FLOOR) / 2, z + 0.95, softer));
    // two tone: a cream band across the middle of the fascia, a thin chrome line along its top
    add(box(hw * 1.94, 0.17, 0.03, 0, y - 0.66, FACE + 0.002, cream));
    add(box(hw * 1.94, 0.008, 0.032, 0, y - 0.575, FACE + 0.004, chrome));
    // air vents: two slatted louvres on the black brow, either side of centre
    const vent = (cx) => {
      add(box(0.19, 0.075, 0.03, cx, y - 0.53, FACE + 0.003, rim));
      for (let i = -1; i <= 1; i++) add(box(0.17, 0.006, 0.034, cx, y - 0.53 + i * 0.022, FACE + 0.006, chrome));
    };
    vent(-0.17); vent(0.17);
    // a trim inlay along the visible top of the dash: a cream strip with a chrome line, so the two-tone
    // reads from the driver's seat even though the fascia face is tucked under the lip out of sight
    add(box(hw * 1.7, 0.014, 0.1, 0, y - 0.425, z + 0.66, cream));
    add(box(hw * 1.72, 0.016, 0.014, 0, y - 0.43, z + 0.61, chrome));
    // the centre stack: an infotainment screen set into the cream, toward the middle of the car
    add(box(0.2, 0.15, 0.012, 0.02, y - 0.66, FACE + 0.012, plastic));
    add(box(0.17, 0.12, 0.012, 0.02, y - 0.66, FACE + 0.016, screen));
    // the hood over the dials, in front of the driver
    const hood = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.2, 24, 1, false, -Math.PI / 2, Math.PI), plastic);
    hood.rotation.x = -Math.PI / 2; hood.scale.z = 0.42; hood.position.set(x, y - 0.44, z + 0.76);
    add(hood);

    // the steering wheel, tipped towards you: a rim, a central airbag pad and three spokes (two up, one down)
    const wheel = new THREE.Group();
    wheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.195, 0.019, 14, 48), rim));
    for (const a of [34 * DEG, 146 * DEG, 270 * DEG]) { // where each spoke leaves the pad, round the clock
      const spoke = box(0.028, 0.14, 0.02, 0, 0.09, 0, rim); // a bar reaching out from the centre
      spoke.position.set(Math.cos(a) * 0.09, Math.sin(a) * 0.09, 0);
      spoke.rotation.z = a - Math.PI / 2;
      wheel.add(spoke);
    }
    const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.045, 24), softer); boss.rotation.x = Math.PI / 2; wheel.add(boss);
    const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.012, 16), chrome); badge.rotation.x = Math.PI / 2; badge.position.z = 0.03; wheel.add(badge);
    const column = new THREE.Group();
    column.position.set(x, y - 0.35, z + 0.62); column.rotation.x = 24 * DEG;
    column.add(wheel); add(column);
    this.wheel = wheel;

    // the bonnet: a shallow curve of the car's own paint beyond the glass
    const len = Math.max(0.5, model.length / 2 - GLASS - 0.12), bonnet = new THREE.PlaneGeometry(hw * 2, len, 16, 8);
    bonnet.rotateX(-Math.PI / 2);
    const bp = bonnet.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const u = bp.getX(i) / hw, v = bp.getZ(i) / len + 0.5; // v: 0 at the glass, 1 at the nose
      bp.setY(i, -0.07 * u ** 4 - 0.1 * v * v);
    }
    bonnet.computeVertexNormals();
    const bon = new THREE.Mesh(bonnet, this.paint); bon.position.set(0, y - 0.4, GLASS + 0.04 + len / 2);
    add(bon);

    // roof, and what holds it up: windscreen, door and rear pillars. The driver sits on the right, so the
    // left pillar and door are off to the far side; the left side is brought forward (its pillar steeper)
    // so that the left door mirror, which has to come in from where it really sits out of shot, stands
    // against a door and a pillar you can see rather than floating in the field.
    add(box((hw - 0.12) * 2, 0.04, HEAD - BACK - 0.2, 0, ROOF + 0.03, (HEAD + BACK + 0.2) / 2, lining));
    // the windscreen header: a strip of trim across the top of the glass, with the rear-view mirror on it
    const headZ = HEAD + 0.1;
    add(box((hw - 0.1) * 2, 0.06, 0.12, 0, ROOF - 0.03, headZ, lining));
    for (const s of [1, -1]) {
      const left = s > 0;
      const top = s * (hw - 0.13), side = s * hw;
      // the door mirror. Its forward position is set from a target angle round from straight ahead, so it
      // lands in the same place whatever the car's width, rather than a fixed z. The left one has to be
      // brought in from where it really sits (out of shot), so the left door and pillar come forward to it.
      const out = s * (hw + 0.16), my = SILL + (left ? 0.16 : 0.11), angle = (left ? 41 : 36) * DEG;
      const mz = z + Math.abs(out - x) / Math.tan(angle);
      const front = left ? mz + 0.22 : GLASS; // the foot of the windscreen pillar and the front of the door
      const pTop = left ? front - 0.42 : HEAD;  // where that pillar meets the roof (steeper on the left)
      add(bar([side, y - 0.44, front], [top, ROOF + 0.02, pTop], 0.055, 0.085, softer));
      add(bar([side, SILL, z - 0.47], [top, ROOF + 0.02, z - 0.42], 0.05, 0.1, softer));
      add(bar([side, SILL, BACK + 0.1], [top, ROOF + 0.02, BACK + 0.4], 0.06, 0.2, softer));
      add(box(0.05, 0.05, pTop - BACK - 0.3, top, ROOF + 0.02, (pTop + BACK + 0.3) / 2, lining)); // the rail along the top of the doors
      // doors: the sill you see over, and the panel under it
      add(box(0.07, 0.04, front - BACK, side, SILL, (front + BACK) / 2, plastic));
      add(box(0.05, SILL - FLOOR, front - BACK, side, (SILL + FLOOR) / 2, (front + BACK) / 2, softer));
      // the arm, from the door out to the housing, kept short so it doesn't poke back inside the cabin
      // Join the underside of the housing so the mounting arm never crosses the glass.
      add(bar([side, SILL, mz], [out, my - 0.055, mz + 0.02], 0.032, 0.034, plastic));
      this.#mirror(g, { x, y, z }, left ? 'left' : 'right', left ? 0.21 : 0.19, left ? 0.125 : 0.115, [out, my, mz], left ? -1 : 1);
    }
    // the rear-view mirror, hung under the header; a little nearer the driver than the middle of the car,
    // on a short, thin mount, so the whole of it shows and it reads as fixed to the glass
    const ix = x + 0.125;
    add(box(0.013, 0.09, 0.02, ix, ROOF - 0.079, headZ + 0.07, plastic));
    this.#mirror(g, { x, y, z }, 'inside', 0.26, 0.064, [ix, ROOF - 0.125, headZ + 0.05]);

    // the centre console between the seats, with the gear stick and the handbrake on it (to the driver's left)
    const conTop = FLOOR + 0.22;
    add(box(0.34, conTop - FLOOR, 1.15, 0, (conTop + FLOOR) / 2, z - 0.1, plastic)); // the raised console
    add(box(0.3, 0.02, 0.44, 0, conTop + 0.005, z + 0.26, softer));                   // a soft top panel at the front
    // gear stick: a gaitered lever with a rounded knob, the top capped in gold like the reference
    const gearZ = z + 0.33;
    add(box(0.12, 0.07, 0.12, 0, conTop + 0.03, gearZ, rim));                          // the gaiter
    add(box(0.028, 0.16, 0.028, 0, conTop + 0.13, gearZ, rim));                        // the stalk
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.038, 16, 12), rim); knob.position.set(0, conTop + 0.21, gearZ); add(knob);
    const knobTop = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.034, 0.02, 16), gold); knobTop.position.set(0, conTop + 0.235, gearZ); add(knobTop);
    // handbrake: a lever rising from the console behind the gear stick
    const hb = box(0.03, 0.03, 0.26, 0, conTop + 0.08, z - 0.02, rim); hb.rotation.x = 38 * DEG; add(hb);
    const hbGrip = box(0.035, 0.05, 0.12, 0, conTop + 0.17, z + 0.08, softer); hbGrip.rotation.x = 38 * DEG; add(hbGrip);

    // behind: the passenger's seat, the back seat and the panel under the rear window
    const seat = (sx, sz) => {
      const back = box(0.46, 0.6, 0.12, sx, y - 0.52, sz, softer); back.rotation.x = -0.15;
      add(back, box(0.24, 0.15, 0.08, sx, y - 0.12, sz - 0.07, softer));
    };
    seat(-x, z - 0.28);
    add(box(hw * 2 - 0.1, 0.55, 0.14, 0, y - 0.58, z - 1.2, softer));
    add(box(hw * 2, 0.06, 0.5, 0, SILL, BACK + 0.22, plastic), box(hw * 2, SILL - FLOOR, 0.05, 0, (SILL + FLOOR) / 2, BACK, plastic));
    add(box(hw * 2, 0.04, GLASS - BACK, 0, FLOOR, (GLASS + BACK) / 2, plastic));

    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } });
    this.group = g; this.model = model;
  }

  /** Use the HUD if any part of the glass is clipped, or the angle makes it too thin to read. */
  inView(name, camera) {
    const glass = this.glass[name];
    glass.updateWorldMatrix(true, false);
    const { min, max } = glass.geometry.boundingBox;
    let left = 1;
    let right = -1;
    for (const x of [min.x, max.x]) {
      for (const y of [min.y, max.y]) {
        const p = _v.set(x, y, 0).applyMatrix4(glass.matrixWorld).project(camera);
        if (p.z < -1 || p.z > 1 || Math.abs(p.x) > 0.985 || Math.abs(p.y) > 0.985) return false;
        left = Math.min(left, p.x);
        right = Math.max(right, p.x);
      }
    }
    return right - left >= 0.07;
  }

  /** swap the car's body for the cabin, for one drawing of the scene; returns the way back. views: the
   *  mirror cameras' pictures { inside, left, right } (textures) and flash (a mirror check), or null in a
   *  scene where the driving view is inactive */
  show(car, views = null) {
    const m = car.model;
    if (this.model !== m) this.#build(m);
    for (const name of ['inside', 'left', 'right']) {
      const tex = views?.[name];
      if (tex && !this.live.has(tex)) this.live.set(tex, new THREE.MeshBasicMaterial({ map: tex }));
      this.glass[name].material = tex ? this.live.get(tex) : mirrorGlass;
    }
    this.rim.color.copy(views?.flash ? GOLD : DARK);
    if (this.group.parent !== m.root) m.root.add(this.group);
    const paint = m.paintMats?.[0]?.color; if (paint) this.paint.color.copy(paint);
    this.wheel.rotation.z = car.steer * LOCK; // clockwise from behind it for a right turn
    this.group.visible = true;
    const wasBody = m.body.visible; m.body.visible = false;
    const wheels = m.wheels || [];
    const wheelsWere = wheels.map((w) => (w.spin || w).visible);
    for (const w of wheels) (w.spin || w).visible = false; // the front wheels poke through the flat bonnet
    return () => {
      m.body.visible = wasBody;
      wheels.forEach((w, i) => { (w.spin || w).visible = wheelsWere[i]; });
      this.group.visible = false;
    };
  }
}
