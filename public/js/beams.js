// The patch of light a window throws, as it is this moment: leaves moving in front of the sun, rain running down the
// glass. The layers are worked out ahead (tools/textures/light.py), each blurred as the sun's own disc blurs a thing at
// its distance; here the graphics chip moves them and puts them together, a small picture a few times a second.

import * as THREE from 'three';
import { roomLight } from './roomlight.js';

const VERT = 'varying vec2 u;\nvoid main() { u = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const NOISE = 'float n(float x) { float i = floor(x); float f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(fract(sin(i * 12.99) * 437.58), fract(sin((i + 1.0) * 12.99) * 437.58), f) - 0.5; }';
const FRAG = {
  sun: `uniform sampler2D map;
uniform float t;
uniform float live;
uniform float flip;
varying vec2 u;
${NOISE}
vec2 turn(vec2 p, vec2 o, float a) { vec2 d = p - o; float c = cos(a); float s = sin(a); return o + vec2(c * d.x - s * d.y, s * d.x + c * d.y); }
void main() {
  vec2 p = vec2(flip > 0.0 ? 1.0 - u.x : u.x, u.y);
  // a twig swings about where it grows from; its leaves tremble a little on their stalks; the breeze comes and goes
  float gust = live * (0.75 + 1.1 * n(t * 0.11 + 70.0));
  vec2 shiver = gust * 0.0035 * vec2(sin(t * 2.3 + p.y * 17.0) + sin(t * 1.1 + p.x * 9.0), sin(t * 1.9 + p.x * 15.0));
  vec2 a = turn(p, vec2(-0.02, 0.86), gust * (0.11 * n(t * 0.46) + 0.022 * sin(t * 1.35))) + shiver;
  vec2 b = turn(p, vec2(1.04, 0.48), gust * (0.12 * n(t * 0.39 + 20.0) + 0.02 * sin(t * 1.15 + 2.0))) + shiver.yx;
  vec2 c = p + gust * (vec2(n(t * 0.28 + 30.0), n(t * 0.24 + 50.0)) * 0.05 + 0.006 * vec2(sin(t * 1.1 + p.y * 7.0), sin(t * 0.9 + p.x * 6.0)));
  float twigs = texture2D(map, clamp(a, 0.003, 0.997)).g * texture2D(map, clamp(b, 0.003, 0.997)).b;
  float tree = texture2D(map, clamp(c, 0.003, 0.997)).a;
  gl_FragColor = vec4(vec3(texture2D(map, p).r * twigs * mix(1.0, tree, 0.5)), 1.0);
}`,
  rain: `uniform sampler2D map;
uniform float t;
uniform float live;
uniform float flip;
varying vec2 u;
${NOISE}
void main() {
  vec2 p = vec2(flip > 0.0 ? 1.0 - u.x : u.x, u.y);
  float drops = texture2D(map, p).g - 0.5;
  // the threads keep more or less to their ways down the pane, what runs in them doesn't
  vec2 near = vec2(p.x + 0.006 * sin(p.y * 11.0 + t * 0.5), p.y * 0.8 + t * 0.045);
  vec2 far = vec2(p.x * 0.9 + 0.31 + 0.008 * sin(p.y * 7.0 - t * 0.37), p.y * 0.7 + t * 0.028);
  float run = 1.05 * (texture2D(map, near).b - 0.5) + 0.8 * (texture2D(map, far).a - 0.5);
  gl_FragColor = vec4(vec3(texture2D(map, p).r * clamp(0.78 + min(1.2, live) * (0.42 * drops + run), 0.0, 1.0)), 1.0);
}`,
  moon: `uniform float t;
uniform float live;
uniform float flip;
varying vec2 u;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fbm(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 p = vec2(flip > 0.0 ? 1.0 - u.x : u.x, u.y);
  // Soft rounded windowpane sheen with delicate cross mullions
  vec2 q = p - 0.5;
  float pane = smoothstep(0.50, 0.36, abs(q.x)) * smoothstep(0.50, 0.34, abs(q.y));
  float mullV = smoothstep(0.012, 0.038, abs(q.x));
  float mullH = smoothstep(0.012, 0.042, abs(q.y - 0.05));
  float frame = pane * (0.48 + 0.52 * mullV * mullH);
  // Drifting night branch silhouettes & sheer curtain shimmer
  float drift = t * 0.045 * (0.35 + live * 0.65);
  float branch = smoothstep(0.32, 0.72, fbm(vec2(p.x * 5.2 + drift, p.y * 3.8 + sin(p.x * 4.0 + drift * 2.0) * 0.35)));
  float curtain = 0.88 + 0.12 * sin(p.x * 26.0 + sin(t * 0.45 + p.y * 3.0) * 0.65 * live);
  float cloud = 0.78 + 0.22 * fbm(vec2(p.x * 1.9 + drift * 0.8, p.y * 1.6));
  float v = frame * mix(1.0, 0.52 + 0.48 * branch, 0.55) * curtain * cloud;
  gl_FragColor = vec4(vec3(clamp(v * 1.18, 0.0, 1.0)), 1.0);
}`,
  sunset: `uniform float t;
uniform float live;
uniform float flip;
varying vec2 u;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fbm(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 p = vec2(flip > 0.0 ? 1.0 - u.x : u.x, u.y);
  // Low-angle diagonal late-afternoon sun shafts sweeping across shelves and pages
  vec2 q = p - 0.5;
  vec2 r = vec2(q.x * 0.88 - q.y * 0.47, q.x * 0.47 + q.y * 0.88);
  float env = smoothstep(0.54, 0.26, abs(q.x)) * smoothstep(0.54, 0.24, abs(q.y));
  float drift = t * 0.03 * (0.25 + live * 0.75);
  float slats = 0.56 + 0.44 * sin(r.y * 18.0 + drift * 3.0);
  float shafts = smoothstep(0.28, 0.78, slats) * (0.72 + 0.28 * fbm(vec2(r.x * 4.2 + drift, r.y * 2.1)));
  float dapple = 0.74 + 0.26 * fbm(vec2(p.x * 7.5 + sin(t * 0.3) * 0.4 * live, p.y * 6.5 - drift * 1.4));
  float v = env * mix(0.62, 1.15, shafts) * dapple;
  gl_FragColor = vec4(vec3(clamp(v, 0.0, 1.0)), 1.0);
}`,
  overcast: `uniform float t;
uniform float live;
uniform float flip;
varying vec2 u;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fbm(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 p = vec2(flip > 0.0 ? 1.0 - u.x : u.x, u.y);
  // Museum-grade diffused skylight: gentle vertical gradient, zero harsh streaks
  float sky = mix(0.76, 1.0, smoothstep(0.0, 0.9, p.y));
  float drift = t * 0.02 * (0.2 + live * 0.8);
  float cloud = 0.92 + 0.08 * fbm(vec2(p.x * 1.6 + drift, p.y * 1.2 + drift * 0.4));
  float edge = smoothstep(0.0, 0.14, p.x) * smoothstep(1.0, 0.86, p.x) * smoothstep(0.0, 0.12, p.y) * smoothstep(1.0, 0.88, p.y);
  gl_FragColor = vec4(vec3(clamp(mix(0.84, 1.0, edge) * sky * cloud, 0.0, 1.0)), 1.0);
}`,
};
const PROCEDURAL = new Set(['moon', 'sunset', 'overcast']);

export class Beams {
  constructor(app) {
    this.app = app;
    this.layers = {}; // light id → its layers' texture, or 'loading'
    this.target = new THREE.WebGLRenderTarget(512, 512, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.cam = new THREE.Camera();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.mats = {};
    this.shown = '';
    roomLight.beamT.value = this.target.texture;
  }

  /** Bring the pattern up to date for this light (just before a frame is drawn). */
  render(renderer, light) {
    const proc = PROCEDURAL.has(light.id);
    const map = proc ? true : this.layers[light.id];
    if (!map) this.load(renderer, light.id);
    if (!map || map === 'loading') return;
    const live = light.lively;
    const now = `${light.id}${light.side}${live > 0.01 ? Math.floor(light.time * 16) : live}`;
    if (now === this.shown) return;
    this.shown = now;
    const m = (this.mats[light.id] ||= new THREE.ShaderMaterial({
      uniforms: proc ? { t: { value: 0 }, live: { value: 1 }, flip: { value: -1 } } : { map: { value: map }, t: { value: 0 }, live: { value: 1 }, flip: { value: -1 } },
      vertexShader: VERT,
      fragmentShader: FRAG[light.id],
      depthTest: false,
      depthWrite: false,
    }));
    m.uniforms.t.value = light.time;
    m.uniforms.live.value = live;
    m.uniforms.flip.value = light.side;
    this.draw(renderer, m, this.target);
  }

  /** The graphics were reset: what was drawn is gone. */
  restore() {
    this.layers = {};
    for (const m of Object.values(this.mats)) m.dispose();
    this.mats = {};
    this.shown = '';
  }

  draw(renderer, material, target) {
    this.quad.material = material;
    const was = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(this.quad, this.cam);
    renderer.setRenderTarget(was);
  }

  /** The four layers come as one grey picture, one under the other: into one texture's four channels. */
  async load(renderer, id) {
    this.layers[id] = 'loading';
    const src = await new THREE.TextureLoader().loadAsync(`assets/light/${id}.webp`).catch(() => null);
    if (!src) return; // (no light through it, then: the room's own is left)
    src.minFilter = src.magFilter = THREE.NearestFilter;
    src.generateMipmaps = false;
    const n = src.image.width;
    const to = new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
    const m = new THREE.ShaderMaterial({
      uniforms: { src: { value: src } },
      vertexShader: VERT,
      fragmentShader: 'uniform sampler2D src;\nvarying vec2 u;\nfloat at(float k) { return texture2D(src, vec2(u.x, (3.0 - k + u.y) / 4.0)).r; }\nvoid main() { gl_FragColor = vec4(at(0.0), at(1.0), at(2.0), at(3.0)); }',
      depthTest: false,
      depthWrite: false,
    });
    this.draw(renderer, m, to);
    m.dispose();
    src.dispose();
    this.layers[id] = to.texture;
    this.app.invalidate();
  }
}
