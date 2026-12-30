// Diegetic 3D road-guidance ribbon painted onto the tarmac for lessons & coached mocks.
// Gliding forward chevrons + subtle lane rails + semantic colour zones:
//   0 = cyan    (hold lane / approach)
//   1 = amber   (signal / junction / roundabout / pull-up decision zone)
//   2 = emerald (exit / completion / target bay or pull-up)
// Fades cleanly from just past the car's nose out to ~76 m ahead; hidden in the real exam.
import * as THREE from 'three';

const VERT = /* glsl */ `
  attribute float aTone;
  varying vec2 vUv;
  varying float vTone;
  void main() {
    vUv = uv;
    vTone = aTone;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uCarS;
  uniform float uFade;
  uniform float uAlert;
  varying vec2 vUv;
  varying float vTone;

  void main() {
    float ahead = vUv.y - uCarS;
    if (ahead < 1.2 || ahead > 78.0 || uFade <= 0.005) discard;

    float nearFade = smoothstep(1.6, 5.2, ahead);
    float farFade = 1.0 - smoothstep(46.0, 76.0, ahead);
    float env = nearFade * farFade * uFade;

    float x = abs(vUv.x);
    float fill = (1.0 - smoothstep(0.76, 0.98, x)) * 0.16;
    float rail = smoothstep(0.78, 0.89, x) * (1.0 - smoothstep(0.94, 1.0, x));

    // Forward-pointing chevrons gliding smoothly down the lane
    float phase = fract((vUv.y - uTime * 7.2 + x * 1.45) / 4.2);
    float chev = smoothstep(0.16, 0.27, phase)
               * (1.0 - smoothstep(0.36, 0.49, phase))
               * (1.0 - smoothstep(0.56, 0.78, x));

    vec3 cyan = vec3(0.22, 0.74, 0.97);
    vec3 amber = vec3(0.98, 0.66, 0.10);
    vec3 emerald = vec3(0.18, 0.84, 0.50);
    vec3 crimson = vec3(0.96, 0.27, 0.25);

    vec3 col = vTone < 1.0
      ? mix(cyan, amber, clamp(vTone, 0.0, 1.0))
      : mix(amber, emerald, clamp(vTone - 1.0, 0.0, 1.0));
    if (uAlert > 0.01) {
      float pulse = 0.72 + 0.28 * sin(uTime * 11.0);
      col = mix(col, crimson, uAlert * pulse);
    }

    vec3 lit = col * (1.0 + 0.36 * chev + 0.20 * rail);
    float alpha = clamp(fill + rail * 0.46 + chev * 0.66, 0.0, 0.86) * env;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(lit, alpha);
  }
`;

const DECISION_KINDS = new Set(['turn', 'emerge', 'cross', 'mini', 'rb', 'merge', 'diverge', 'laneChange', 'stop', 'pullright', 'pullup', 'baypark', 'parallel']);

/** Compute semantic tone (0 cyan, 1 amber, 2 emerald) at arc length s along the route. */
function toneAt(s, events) {
  if (!events?.length) return 0;
  let tone = 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!DECISION_KINDS.has(e.kind)) continue;
    if (e.kind === 'rb') {
      const entry = e.entryS ?? e.s, exit = e.exitS ?? e.s + 24, sigL = e.signalLeftS ?? (entry + exit) * 0.5;
      if (s >= sigL - 4 && s <= exit + 22) tone = Math.max(tone, 2);
      else if (s >= entry - 52 && s < sigL - 4) tone = Math.max(tone, 1);
      continue;
    }
    const start = e.lineS ?? e.entryS ?? e.s;
    const end = e.stopS ?? e.exitS ?? e.s;
    if (e.kind === 'baypark' || e.kind === 'parallel' || e.kind === 'stop' || e.kind === 'pullup' || e.kind === 'pullright') {
      if (s >= end - 14 && s <= end + 16) tone = Math.max(tone, 2);
      else if (s >= start - 48 && s < end - 14) tone = Math.max(tone, 1);
      continue;
    }
    // Turns, emerges, crossings, lane changes, merges, diverges
    if (s >= end - 2 && s <= end + 18) tone = Math.max(tone, 2);
    else if (s >= start - 48 && s < end - 2) tone = Math.max(tone, 1);
  }
  return tone;
}

/** Build the ground-projected animated road-guidance ribbon mesh for a route. */
export function buildGuideRibbon(pts, heightAt = null, events = null) {
  if (!pts || pts.length < 2) return null;
  const n = pts.length;
  const pos = new Float32Array(n * 2 * 3);
  const uv = new Float32Array(n * 2 * 2);
  const tones = new Float32Array(n * 2);
  const rawTone = new Float32Array(n);
  const idx = [];

  for (let i = 0; i < n; i++) rawTone[i] = toneAt(pts[i].s ?? i * 1.5, events);
  // Smooth transitions across 4-point windows so cyan -> amber -> emerald blends like liquid paint
  const smoothTone = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0, cnt = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) { sum += rawTone[j]; cnt++; }
    smoothTone[i] = sum / cnt;
  }

  let prevY = null;
  let accS = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (i > 0) accS += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
    const sVal = p.s ?? accS;
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let dx = b.x - a.x, dz = b.z - a.z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const hw = p.park || p.man || p.tail ? 0.58 : 0.84;
    const y = (heightAt ? (prevY = heightAt(p.x, p.z, prevY)) : 0) + 0.055;
    const v0 = i * 2, v1 = v0 + 1;
    pos[v0 * 3] = p.x + dz * hw; pos[v0 * 3 + 1] = y; pos[v0 * 3 + 2] = p.z - dx * hw;
    pos[v1 * 3] = p.x - dz * hw; pos[v1 * 3 + 1] = y; pos[v1 * 3 + 2] = p.z + dx * hw;
    uv[v0 * 2] = -1; uv[v0 * 2 + 1] = sVal;
    uv[v1 * 2] = 1; uv[v1 * 2 + 1] = sVal;
    tones[v0] = tones[v1] = smoothTone[i];
    if (i < n - 1) idx.push(v0, v1, v0 + 2, v1, v1 + 2, v0 + 2);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('aTone', new THREE.BufferAttribute(tones, 1));
  g.setIndex(idx);

  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      uTime: { value: 0 },
      uCarS: { value: 0 },
      uFade: { value: 1 },
      uAlert: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const m = new THREE.Mesh(g, mat);
  m.renderOrder = 2;
  m.frustumCulled = false;
  return m;
}

/** Update per-frame animation uniforms on a guide ribbon built by buildGuideRibbon. */
export function updateGuideRibbon(mesh, { s = 0, t = 0, visible = true, alert = false, dt = 1 / 60 } = {}) {
  const u = mesh?.material?.uniforms;
  if (!u) return;
  u.uCarS.value = s;
  u.uTime.value = t;
  const targetFade = visible ? 1 : 0;
  u.uFade.value += (targetFade - u.uFade.value) * (1 - Math.exp(-dt * 6));
  const targetAlert = alert ? 1 : 0;
  u.uAlert.value += (targetAlert - u.uAlert.value) * (1 - Math.exp(-dt * 10));
  mesh.visible = u.uFade.value > 0.005;
}
