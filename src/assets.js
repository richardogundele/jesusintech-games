import * as THREE from 'three';
import { CIVILIANS } from './character.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

// Everything from Poly Haven (CC0). Raw downloads live in assets-src/ (not served);
// models here were simplified + meshopt/webp compressed with gltf-transform.
const BASE = `${import.meta.env.BASE_URL}assets`; // the game lives at jesusintech.com/games/
// Boot downloads only what a world actually draws: on a slow connection every megabyte here is
// time staring at the title screen. Anything the game never names by hand lives in LAZY_* below
// and is fetched when something asks for it (the dev labs), not before the Enter button lights up.
const HDRIS = {
  monaco: 'ph/hdri/kloofendal_48d_partly_cloudy_puresky_2k.hdr', // 2K HDRI: 5.2 MB instead of 20 MB, identical PMREM lighting
};
const LAZY_HDRIS = {
  dubai: 'ph/hdri/kloofendal_43d_clear_puresky_4k.hdr', // lab.html?sky=dubai only: 11 MB off the boot
};
const TEXTURES = ['clean_asphalt', 'asphalt_02', 'rectangular_paving', 'marble_01', 'painted_plaster_wall', 'clay_roof_tiles_02',
  'white_sandstone_blocks_02', 'coast_sand_01', 'leafy_grass', 'wood_floor_deck', 'dark_wood', 'concrete_floor_02'];
// Every model the game plants or builds with. The scanned cliffs, boulders, coast rocks, the spare
// trees and shrubs and the indoor furniture are still in public/assets and still open in the lab
// (lab.html?m=<name>), but nothing places them, so they are not downloaded to play.
export const MODEL_NAMES = ['shrub2_lo', 'shrub_01', 'potted_plant_01', 'potted_plant_02', 'street_lamp_01'];
export const LAB_MODEL_NAMES = ['lamp_lo', 'island_tree_01', 'island_tree_02', 'island_tree_03', 'shrub_02', 'shrub_04', 'coastal_cliff_01', 'coastal_cliff_02',
  'mountainside', 'coast_rocks_01', 'coast_rocks_02', 'boulder_01', 'modern_arm_chair_01', 'sofa_03', 'modern_coffee_table_01', 'outdoor_table_chair_set_01'];

const store = { hdri: {}, tex: {}, model: {}, gltf: {}, misc: {} };
// full glTFs (keep animations / named parts): three.js example models, see README credits
// The Ferrari model's licence is unconfirmed, so it only loads in local dev; the public build
// gives the 458 a lofted body instead (see CARS.f458) and the files are stripped from dist.
export const REAL_FERRARI = import.meta.env.DEV;
// Load the home fleet car models on boot (Draco/WebP compressed, ~2.7 MB total)
const SF_CARS = ['revuelto', 'chiron', 'cullinan', 'g63'];
const GLTFS = {
  ...(REAL_FERRARI ? { ferrari: 'models/ferrari.glb' } : {}),
  ...Object.fromEntries(SF_CARS.map((k) => [`car_${k}`, `models/cars/${k}.glb`])) };
let renderer = null;

/**
 * One download, retried. On a slow or flaky connection a request is far more likely to be dropped
 * than to be merely slow, and a bare Promise.all leaves the title screen stuck on "Loading 47%"
 * for ever when one of 200 files never arrives. Each attempt backs off (0.6s, 1.8s, 5.4s) so a
 * blip costs a moment, not the session; after the last try the error carries the file's name so
 * the player is told what to retry instead of watching a frozen percentage.
 */
const RETRIES = 3;
async function withRetry(what, run) {
  let last;
  for (let i = 0; i < RETRIES; i++) {
    try { return await run(); } catch (e) {
      last = e;
      if (i < RETRIES - 1) await new Promise((r) => setTimeout(r, 600 * 3 ** i));
    }
  }
  throw new Error(`could not download ${what}: ${last?.message || last}`);
}
/** fetch + JSON with the same retry; null only when the server really says no (a missing region) */
async function fetchJson(url, what, compressed) {
  return withRetry(what, async () => {
    const r = await fetch(url);
    if (r.status === 404 && !compressed) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if (!compressed) return r.json();
    if (typeof DecompressionStream === 'function') {
      return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json();
    }
    const { gunzipSync } = await import('three/examples/jsm/libs/fflate.module.js');
    return new Response(gunzipSync(new Uint8Array(await r.arrayBuffer()))).json();
  });
}

export async function loadAll(r, onProgress = () => {}) {
  renderer = r;
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_url, loaded, total) => onProgress(loaded / total);
  const texLoader = new THREE.TextureLoader(manager);
  const hdrLoader = new RGBELoader(manager);
  const gltfLoader = new GLTFLoader(manager);
  gltfLoader.setMeshoptDecoder(MeshoptDecoder);
  const draco = new DRACOLoader(manager);
  draco.setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
  gltfLoader.setDRACOLoader(draco);

  const jobs = [];
  for (const [k, p] of Object.entries(HDRIS)) {
    jobs.push(withRetry('the sky', () => hdrLoader.loadAsync(`${BASE}/${p}`)).then((t) => {
      t.mapping = THREE.EquirectangularReflectionMapping;
      store.hdri[k] = t;
    }));
  }
  for (const name of TEXTURES) {
    const set = (store.tex[name] = {});
    for (const ch of ['diff', 'nor', 'arm']) {
      jobs.push(withRetry(`${name}/${ch}`, () => texLoader.loadAsync(`${BASE}/ph/tex/${name}/${ch}.webp`)).then((t) => {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = renderer.capabilities.getMaxAnisotropy();
        if (ch === 'diff') t.colorSpace = THREE.SRGBColorSpace;
        set[ch] = t;
      }));
    }
  }
  for (const name of MODEL_NAMES) {
    jobs.push(withRetry(name, () => gltfLoader.loadAsync(`${BASE}/models/${name}.glb`)).then((g) => { store.model[name] = g.scene; }));
  }
  for (const [k, p] of Object.entries(GLTFS)) {
    jobs.push(withRetry(k, () => gltfLoader.loadAsync(`${BASE}/${p}`)).then((g) => { store.gltf[k] = g; }));
  }
  if (REAL_FERRARI) jobs.push(texLoader.loadAsync(`${BASE}/models/ferrari_ao.png`).then((t) => { store.misc.ferrariAO = t; }));
  jobs.push(loadRocketbox(manager, texLoader));
  await Promise.all(jobs);
  // (Kent's road network is no longer fetched here: home is the city, and Kent loads on the way
  //  there like every other area — loadRegion('kent') writes the same misc('kentRegion') key.)
  labLoaders = { gltfLoader, hdrLoader };
}

/** a city's real-map road network (public/assets/<id>/region.json), fetched once, on the way there */
const regionJobs = {};
export function loadRegion(id) {
  if (!regionJobs[id]) {
    const compressed = import.meta.env.PROD && id === 'city';
    const file = compressed ? 'region.bin' : 'region.json';
    regionJobs[id] = fetchJson(`${BASE}/${id}/${file}`, `the ${id} map`, compressed)
      .then((d) => { store.misc[`${id}Region`] = d; return d; })
      .catch((e) => { regionJobs[id] = null; throw e; }); // let a retry start a fresh download
  }
  return regionJobs[id];
}

// ---------- dev labs: loaded on demand so playing never pays for them ----------
let labLoaders = null;
/** lab.html?sky=dubai — the spare HDRI, 11 MB, fetched only when the lab asks for it */
export async function loadHdri(k) {
  if (store.hdri[k]) return store.hdri[k];
  const p = HDRIS[k] || LAZY_HDRIS[k];
  if (!p || !labLoaders) return store.hdri.monaco;
  const t = await labLoaders.hdrLoader.loadAsync(`${BASE}/${p}`);
  t.mapping = THREE.EquirectangularReflectionMapping;
  store.hdri[k] = t;
  return t;
}
/** lab.html?m=<name> — a model the game never plants, fetched only to look at it */
export async function loadModel(name) {
  if (store.model[name]) return store.model[name];
  if (!labLoaders) return null;
  const g = await labLoaders.gltfLoader.loadAsync(`${BASE}/models/${name}.glb`);
  store.model[name] = g.scene;
  return g.scene;
}

export const hdri = (k) => store.hdri[k];

/** PBR material from a Poly Haven texture set. repeat = tiles per UV unit. */
export function pbr(name, { repeat = [1, 1], color = 0xffffff, ...opts } = {}) {
  const s = store.tex[name];
  const clone = (t) => {
    const c = t.clone();
    c.repeat.set(...repeat);
    c.needsUpdate = true;
    return c;
  };
  const arm = clone(s.arm);
  return new THREE.MeshStandardMaterial({
    color,
    map: clone(s.diff),
    normalMap: clone(s.nor),
    aoMap: arm,
    roughnessMap: arm,
    metalnessMap: arm,
    metalness: 1, // the arm map's blue channel decides (0 for all of these)
    roughness: 1,
    ...opts,
  });
}

/** Raw texture set (for custom shaders that tile in world space). */
export const texSet = (name) => store.tex[name];

/** A fresh copy of a model's scene graph. */
export function model(name) {
  const m = store.model[name].clone(true);
  m.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      fixFoliage(o.material);
    }
  });
  return m;
}

function fixFoliage(mat) {
  // leaves: cut-out alpha (no sorting flicker), visible from both sides
  if (mat.map && (mat.transparent || mat.alphaTest > 0 || /leaf|leaves|alpha/i.test(mat.name))) {
    mat.transparent = false;
    mat.alphaTest = 0.45;
    mat.side = THREE.DoubleSide;
    mat.depthWrite = true;
  }
}

// distance culling for chunked instances (updated once per frame from main.js)
const cullCells = [];
export function removeCulling(group) {
  for (let i = cullCells.length - 1; i >= 0; i--) {
    if (cullCells[i].group === group) cullCells.splice(i, 1);
  }
}
export function updateCulling(cameraPos) {
  for (const c of cullCells) {
    const d = c.center.distanceTo(cameraPos);
    const vis = d < c.maxDist + c.radius;
    for (const m of c.meshes) m.visible = vis;
  }
}

/**
 * Instanced copies of a model, split into spatial chunks so the camera and the
 * shadow camera can skip whole chunks, plus optional distance culling.
 * placements: [{x, y?, z, rot?, scale?}]
 */
export function instanced(name, placements, { shadows = true, chunk = 120, maxDist = Infinity } = {}) {
  const group = new THREE.Group();
  const src = store.model[name];
  src.updateMatrixWorld(true);
  const tmp = new THREE.Object3D();
  const m = new THREE.Matrix4();
  const cells = new Map();
  for (const p of placements) {
    const key = `${Math.floor(p.x / chunk)},${Math.floor(p.z / chunk)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(p);
  }
  for (const list of cells.values()) {
    const meshes = [];
    src.traverse((o) => {
      if (!o.isMesh) return;
      // meshopt-quantized geometry keeps its scale/offset on the node, so fold the node
      // transform into each instance matrix rather than into the (integer) vertex data
      fixFoliage(o.material);
      const im = new THREE.InstancedMesh(o.geometry, o.material, list.length);
      list.forEach((p, i) => {
        tmp.position.set(p.x, p.y || 0, p.z);
        tmp.rotation.set(0, p.rot ?? 0, 0);
        tmp.scale.setScalar(p.scale ?? 1);
        tmp.updateMatrix();
        im.setMatrixAt(i, m.multiplyMatrices(tmp.matrix, o.matrixWorld));
      });
      im.castShadow = shadows;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      group.add(im);
      meshes.push(im);
    });
    if (maxDist < Infinity && meshes.length) {
      const sphere = meshes[0].boundingSphere;
      cullCells.push({ group, center: sphere.center.clone(), radius: sphere.radius, maxDist, meshes });
    }
  }
  group.userData.disposeCull = () => removeCulling(group);
  return group;
}

/** Material of a model's first mesh (to reuse its scanned textures on cheap geometry). */
export function modelMaterial(name) {
  let mat = null;
  store.model[name].traverse((o) => { if (!mat && o.isMesh) mat = o.material; });
  return mat;
}

/** Bounding box size of a model (metres), to scale things sensibly. */
export function modelSize(name) {
  return new THREE.Box3().setFromObject(store.model[name]).getSize(new THREE.Vector3());
}

/** A full glTF: { scene (fresh clone, skinning-safe), animations }, or null if not loaded. */
export function gltf(name) {
  const g = store.gltf[name];
  if (!g) return null;
  return { scene: cloneSkinned(g.scene), animations: g.animations };
}
export const misc = (k) => store.misc[k];

/**
 * The realistic soldier: Microsoft Rocketbox "Military_Male_06" (MIT licence, see
 * public/assets/character/ROCKETBOX-LICENSE.md) with Rocketbox idle / walk / run / sprint clips.
 * 3ds Max Biped rig ("Bip01"); the clips bind by bone name. Walk/run clips carry root motion,
 * so the root's horizontal movement is pinned (the game moves the player) and each clip's real
 * ground speed is kept in clip.userData.speed (m/s) so the feet don't slide.
 */
async function loadRocketbox(manager, texLoader) {
  const base = `${BASE}/character`;
  try {
    const head = await fetch(`${base}/rocketbox.fbx`, { method: 'HEAD' });
    if (!head.ok || (head.headers.get('content-type') || '').includes('text/html')) return;
  } catch { return; }
  // the FBX references .tga files we don't ship; register a THREE.Loader subclass so FBXLoader can call setPath/load silently
  const tgaRe = /\.tga$/i;
  class SilentTgaLoader extends THREE.Loader { load() { return new THREE.Texture(); } }
  manager.addHandler(tgaRe, new SilentTgaLoader(manager));
  const loader = new FBXLoader(manager);
  manager.setURLModifier((url) => (tgaRe.test(url) ? 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' : url));
  const [model, idle, walk, run, sprint, tex] = await Promise.all([
    loader.loadAsync(`${base}/rocketbox.fbx`),
    loader.loadAsync(`${base}/rb_idle.fbx`),
    loader.loadAsync(`${base}/rb_walk.fbx`),
    loader.loadAsync(`${base}/rb_run.fbx`),
    loader.loadAsync(`${base}/rb_sprint.fbx`),
    Promise.all(['body_color', 'body_normal', 'head_color', 'head_normal'].map((n) => texLoader.loadAsync(`${base}/${n}.jpg`))),
  ]);
  // the civilians share the Bip01 rig, so the soldier's clips drive them too
  const civilians = (await Promise.all(CIVILIANS.map(async (c) => {
    const dir = `${base}/${c.id}`;
    try {
      const [cm, bodyC, bodyN, headC, headN, hair] = await Promise.all([
        loader.loadAsync(`${dir}/avatar.fbx`),
        ...['body_color', 'body_normal', 'head_color', 'head_normal'].map((n) => texLoader.loadAsync(`${dir}/${n}.jpg`)),
        texLoader.loadAsync(`${dir}/opacity.png`), // hair cards and eyelashes, alpha in the png
      ]);
      bodyC.colorSpace = headC.colorSpace = hair.colorSpace = THREE.SRGBColorSpace;
      for (const t of [bodyC, bodyN, headC, headN, hair]) t.anisotropy = 8;
      return { ...c, model: cm, tex: { bodyC, bodyN, headC, headN, hair } };
    } catch (e) { console.warn(`civilian ${c.id} missing`, e); return null; }
  }))).filter(Boolean);
  manager.setURLModifier(undefined);
  manager.removeHandler(tgaRe);
  const clips = {};
  for (const [k, src] of Object.entries({ idle, walk, run, sprint })) {
    const c = src.animations[0];
    if (!c) continue;
    c.name = k;
    c.tracks = c.tracks.filter((t) => model.getObjectByName(t.name.slice(0, t.name.lastIndexOf('.'))));
    const root = c.tracks.find((t) => /^Bip01\.position$/.test(t.name));
    if (root) {
      const v = root.values, n = v.length / 3;
      const dist = Math.hypot(v[(n - 1) * 3] - v[0], v[(n - 1) * 3 + 2] - v[2]);
      c.userData = { speed: dist / 100 / Math.max(0.001, c.duration) };
      if (k !== 'idle') for (let i = 0; i < v.length; i += 3) { v[i] = v[0]; v[i + 2] = v[2]; }
    }
    clips[k] = c;
  }
  const [bodyC, bodyN, headC, headN] = tex;
  bodyC.colorSpace = headC.colorSpace = THREE.SRGBColorSpace;
  for (const t of tex) t.anisotropy = 8;
  store.misc.rocketbox = { model, clips, tex: { bodyC, bodyN, headC, headN } };
  store.misc.civilians = civilians;
}
