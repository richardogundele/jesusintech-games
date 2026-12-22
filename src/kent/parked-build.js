// The parked cars' bodies and colliders, one tile at a time, from the catalogue in kent/parked.js.
// A car built by models.js buildCar is thirty-odd meshes; a street has thirty cars and a tile has
// ten streets, so the bodies are instanced: each catalogue body (loft and colour) is built once,
// collapsed to one geometry per material, and drawn as that many InstancedMeshes per tile.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PARKED_W, PARKED_L, SPACE_L } from './parked.js';

/**
 * net: RoadNet (net.parked is the catalogue); buildCar(spec) -> { root }; bodies: the catalog's
 * TRAFFIC list; groundY(x, z) -> y for the hills, or null.
 */
const lineGeo = new THREE.BoxGeometry(1, 0.02, 1);
const lineMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });

/** offStreet(tile) -> [{ x, z, yaw, way }]: cars on drives and in car parks (scenery.js), drawn and
 *  made solid here with the rest. They are not in the catalogue: nothing on the road steers round them. */
export function makeParkedBuilder({ net, buildCar, bodies, groundY = null, colliders: world = null, offStreet = null }) {
  const protos = new Map(); // loft -> [{ geometry, material, isBlob, tint }]
  const specs = [];
  for (const b of bodies) for (const color of b.colors || [0x888888]) specs.push({ ...b, color });
  // One body per loft, not per loft and colour: the paint is a vertex colour (models.js loftBody)
  // under a white material, so the body is built in white and each car's colour goes on as an
  // instance colour: the same pixels from a quarter of the meshes (some 2,000 across the built tiles
  // of a town, now some 500; parked cars had been a quarter of the frame on a laptop).
  const proto = (k) => {
    const spec = specs[k % specs.length], key = spec.loft;
    let p = protos.get(key);
    if (p) return p;
    const white = bodyParts({ ...spec, color: 0xffffff, accent: null });
    const other = bodyParts({ ...spec, color: 0x204060, accent: null });
    // a part whose vertex colours change with the paint is the paint: it takes the instance colour
    if (white.length === other.length) {
      white.forEach((w, i) => {
        const a = w.geometry.attributes.color?.array, b = other[i].geometry.attributes.color?.array;
        w.tint = !!(a && b && a.length === b.length && a.some((v, j) => Math.abs(v - b[j]) > 1e-4));
      });
    } else console.warn('parked: the two builds of a body differ; its cars are left white');
    p = white;
    for (const q of other) q.geometry.dispose();
    protos.set(key, p);
    return p;
  };
  function bodyParts(spec) {
    const p = [];
    try {
      const car = buildCar({ ...spec, parked: true });
      const root = car.root;
      root.updateMatrixWorld(true);
      const byMat = new Map();
      const isBlobMat = new Set();
      root.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
        for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color', 'uv'].includes(k)) g.deleteAttribute(k);
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        if (o.userData?.isBlobShadow && mats[0]) isBlobMat.add(mats[0]);
        if (mats.length === 1 || !g.groups?.length) {
          const m = mats[0];
          if (!byMat.has(m)) byMat.set(m, []);
          byMat.get(m).push(g.index ? g.toNonIndexed() : g);
        } else {
          // a shell drawn with a material array: split it by group so paint and glass stay apart
          const ni = g.index ? g.toNonIndexed() : g;
          for (const grp of g.groups) {
            const m = mats[grp.materialIndex] || mats[0];
            const part = new THREE.BufferGeometry();
            for (const name of Object.keys(ni.attributes)) {
              const a = ni.attributes[name], item = a.itemSize, arr = a.array.slice(grp.start * item, (grp.start + grp.count) * item);
              part.setAttribute(name, new THREE.BufferAttribute(arr, item));
            }
            if (!byMat.has(m)) byMat.set(m, []);
            byMat.get(m).push(part);
          }
        }
      });
      for (const [material, list] of byMat) {
        // every piece needs the same attributes for a merge: drop any a piece lacks
        const names = ['position', 'normal', 'color', 'uv'].filter((n) => list.every((g) => g.attributes[n]));
        for (const g of list) for (const k of Object.keys(g.attributes)) if (!names.includes(k)) g.deleteAttribute(k);
        const merged = mergeGeometries(list, false);
        if (merged) p.push({ geometry: merged, material, isBlob: isBlobMat.has(material) });
      }
      // the build's own meshes are not wanted in the scene
      root.traverse((o) => { if (o.isMesh && o.geometry) o.geometry.dispose(); });
    } catch (e) { console.warn('parked: could not build a body', e); }
    return p;
  }
  const tintCol = new THREE.Color();

  return {
    name: 'parked',
    build(tile, lod) {
      if (lod !== 'near') return null;
      const kerbside = net.parked ? net.parked.inRect(tile.x0, tile.z0, tile.x1, tile.z1) : [];
      const cars = offStreet ? kerbside.concat(offStreet(tile)) : kerbside;
      if (!cars.length) return null;
      const group = new THREE.Group();
      const colliders = [];
      const byProto = new Map();
      const deckOf = (c) => {
        if (!c.way || !net.ways || !net.deckAt) return 0;
        const w = net.ways.get(c.way);
        return w?.hasDeck ? net.deckAt(w, c.s != null ? c.s : net.sAlong(w, c.x, c.z)) : 0;
      };
      const surfaceY = (c, x = c.x, z = c.z) => (groundY ? groundY(x, z) : 0) + deckOf(c);
      for (const c of cars) {
        const k = (Math.abs(Math.round(c.x * 7 + c.z * 13)) + c.way) % specs.length;
        const loft = specs[k].loft;
        if (!byProto.has(loft)) byProto.set(loft, { k, list: [] });
        byProto.get(loft).list.push({ ...c, color: specs[k].color });
        const y0 = surfaceY(c);
        colliders.push({ cx: c.x, cz: c.z, w: PARKED_W, d: PARKED_L, yaw: c.yaw, carOnly: false, minY: y0, maxY: y0 + 1.8 });
      }
      const o = new THREE.Object3D();
      o.rotation.order = 'YXZ';
      const slopeAt = (x, z, yaw, span = 1.8, wayId = null) => {
        if (!groundY) return 0;
        const fx = Math.sin(yaw) * span, fz = Math.cos(yaw) * span;
        const w = wayId && net.ways ? net.ways.get(wayId) : null;
        const dA = w?.hasDeck && net.deckAt ? net.deckAt(w, net.sAlong(w, x + fx, z + fz)) : 0;
        const dB = w?.hasDeck && net.deckAt ? net.deckAt(w, net.sAlong(w, x - fx, z - fz)) : 0;
        return -Math.atan(((groundY(x + fx, z + fz) + dA) - (groundY(x - fx, z - fz) + dB)) / (2 * span));
      };
      // the marked spaces: a white outline on the road, a car and a half by a car's width
      const spaces = [];
      const seenWays = new Set();
      for (const c of kerbside) { if (seenWays.has(c.way)) continue; seenWays.add(c.way); for (const sp of net.parked.spacesOn(net.ways.get(c.way))) if (sp.x >= tile.x0 && sp.x < tile.x1 && sp.z >= tile.z0 && sp.z < tile.z1) spaces.push(sp); }
      if (spaces.length) {
        const lines = new THREE.InstancedMesh(lineGeo, lineMat, spaces.length * 4);
        spaces.forEach((sp, i) => {
          const fx = Math.sin(sp.yaw), fz = Math.cos(sp.yaw), lx = fz, lz = -fx;
          const W = PARKED_W + 0.3, L = sp.len || SPACE_L;
          const seg = (j, cx, cz, yaw, len) => {
            const y = surfaceY(sp, cx, cz) + 0.025;
            o.position.set(cx, y, cz);
            o.rotation.set(slopeAt(cx, cz, yaw, Math.max(0.8, len * 0.4), sp.way), yaw, 0);
            o.scale.set(0.1, 1, len);
            o.updateMatrix();
            lines.setMatrixAt(i * 4 + j, o.matrix);
          };
          seg(0, sp.x + lx * W / 2, sp.z + lz * W / 2, sp.yaw, L);
          seg(1, sp.x - lx * W / 2, sp.z - lz * W / 2, sp.yaw, L);
          seg(2, sp.x + fx * L / 2, sp.z + fz * L / 2, sp.yaw + Math.PI / 2, W);
          seg(3, sp.x - fx * L / 2, sp.z - fz * L / 2, sp.yaw + Math.PI / 2, W);
        });
        lines.castShadow = false;
        lines.receiveShadow = true;
        group.add(lines);
      }
      for (const { k, list } of byProto.values()) {
        const parts = proto(k);
        for (const { geometry, material, isBlob, tint } of parts) {
          const im = new THREE.InstancedMesh(geometry, material, list.length);
          list.forEach((c, i) => {
            o.position.set(c.x, surfaceY(c), c.z);
            o.rotation.set(slopeAt(c.x, c.z, c.yaw, 1.8, c.way), c.yaw, 0);
            o.scale.setScalar(1);
            o.updateMatrix();
            im.setMatrixAt(i, o.matrix);
            if (tint) im.setColorAt(i, tintCol.setHex(c.color));
          });
          im.castShadow = !isBlob;
          im.receiveShadow = !isBlob;
          if (isBlob) im.renderOrder = 1;
          im.computeBoundingSphere();
          group.add(im);
        }
      }
      // the world's collider set is kept here, not by the TileManager (kent.js's has none): a car
      // the learner can hit, and the traffic can be bumped off
      const handles = world ? colliders.map((c) => world.obb(c.cx, c.cz, c.w, c.d, c.yaw, false, c.minY, c.maxY)).filter(Boolean) : [];
      return { group, colliders, dispose() { for (const m of group.children) m.dispose?.(); for (const h of handles) world.remove(h); } };
    },
  };
}
