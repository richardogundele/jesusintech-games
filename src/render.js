import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

// Film-style grade, applied after tone mapping (display space).
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    // Daylight UK grade: a little contrast and saturation for a sunny day, warm gain against the
    // blue sky's cast, and a light vignette. Saturation stays near 1 so traffic lights, brake
    // lights and signs read true rather than turning to candy.
    uContrast: { value: 1.07 },
    uSaturation: { value: 1.08 },
    uVignette: { value: 0.12 },
    uLift: { value: new THREE.Vector3(0.002, 0.003, 0.005) },
    uGain: { value: new THREE.Vector3(1.01, 1.0, 0.98) },
    // Whisper-light dither (prevents sky/asphalt banding without noisy film static).
    uGrain: { value: 0.007 },
    uTime: { value: 0 },
  },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uContrast, uSaturation, uVignette, uGrain, uTime; uniform vec3 uLift, uGain;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = c.rgb * uGain + uLift;
      col = (col - 0.5) * uContrast + 0.5;
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, uSaturation);
      vec2 d = vUv - 0.5;
      col *= 1.0 - uVignette * smoothstep(0.25, 0.85, dot(d, d) * 2.2);
      float g = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
      col += g * uGrain * (1.0 - abs(l - 0.5) * 1.2);
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a);
    }`,
};

export function createPipeline(renderer, camera) {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(renderer.getPixelRatio());
  const renderPass = new RenderPass(new THREE.Scene(), camera);
  // Threshold 1.12 lets HDR brake lights, amber indicators, traffic lenses, beacons and guide chevrons
  // carry a clean soft halo while keeping daylight white road markings razor-sharp.
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.24, 0.55, 1.12);
  // glow is soft anyway: run it at half the composer size (a quarter of the pixels)
  const bloomSetSize = bloom.setSize.bind(bloom);
  bloom.setSize = (w, h) => bloomSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
  const output = new OutputPass();
  const grade = new ShaderPass(GradeShader);
  composer.addPass(renderPass);
  // (GTAO ambient occlusion was tried: 6-17 ms on an M5 because it re-renders the scene for normals. Not worth it.)
  composer.addPass(bloom);
  composer.addPass(output);
  composer.addPass(grade);
  const css = renderer.getSize(new THREE.Vector2());
  composer.setSize(css.x, css.y); // sizes every pass's targets consistently up front

  return {
    composer, bloom, grade,
    render(scene) {
      renderPass.scene = scene;
      grade.uniforms.uTime.value = (performance.now() / 1000) % 1000;
      composer.render();
    },
    setSize(w, h) {
      composer.setSize(w, h);
    },
  };
}
