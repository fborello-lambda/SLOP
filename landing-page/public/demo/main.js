// Two Gaggia Classic machines side by side, shown behind the pitch.
// Left: firmware v1 (the bug). Right: firmware v2 (the fix).
// Bug: a disconnected MAX31855 thermocouple reads the cold junction (about 25 C), so
// isErrorState() stays false and the heater never turns off. Found by SLOP, see issue #76.
//
// The page runs 30 s of real time (T):
//    0 to 3    both machines brew the same shot
//    3         the thermocouple is unplugged. v2 detects it and stops. v1 does not notice.
//    5         v1 starts to smoke, a little at first
//    5 to 25   v1 gets worse: dark smoke, red glow, shaking, embers, flames
//   25 to 30   the title S L O P, letter by letter
//
// The machines follow a script clock (t, 0 to 60). It is stretched so that script second 10
// falls at T = 3 and script second 15 at T = 5. See scriptTime().
//
// Served by the landing page as /demo/demo.html. The slides at /demo/ load it in a frame. Query options (T in real seconds):
//   ?t=20        start at second 20 (for screenshots)
//   ?loop=0      stop at the end instead of restarting
//   ?hud=0       hide the text
//   ?speed=2     playback speed, default 1
//   ?outro=0     no title at the end: with ?loop=0 the machines keep running after second 30
//   ?embed=1     for the slides: wait for a 'compare:play' message from the parent page, and stop
//                drawing on 'compare:sleep'. The page tells the parent 'compare:ready' once.
// Keys: space pause, R restart, H toggle text.
import * as THREE from './vendor/three.module.js';

// Script time, in seconds. The machine code below is written in these.
const FAULT_T = 10;
const SMOKE_T = 15;
const DURATION = 60;
// Real time, in seconds.
const REAL_FAULT = 3;
const REAL_SMOKE = 5;
const REAL_OUTRO = 25;
const REAL_TOTAL = 30;
const HOLD = 0.8; // seconds the last frame stays, fading out, before the loop restarts

// The v1 machine tips over a few seconds after it fails. Real seconds. It creaks and leans, then
// falls forward around the front edge of its tray and lands on its portafilter, with a small rebound.
const PIVOT_Z = 19.5; // front edge of the tray, in the machine's own coordinates
const FALL_T = 11;
const FALL_CREAK = 1.5;
const FALL_LEAN = 0.2; // radians reached at the end of the creak
const FALL_DOWN = 0.85; // radians when it lies on the counter: it rests on its portafilter
const FALL_G = 14; // rad/s^2
const FALL_FREE = Math.sqrt((2 * (FALL_DOWN - FALL_LEAN)) / FALL_G);
const FALL_IMPACT = FALL_T + FALL_CREAK + FALL_FREE;
function fallAngle(T) {
  const u = T - FALL_T;
  if (u <= 0) return 0;
  if (u < FALL_CREAK) {
    const k = u / FALL_CREAK;
    return FALL_LEAN * k * k * (3 - 2 * k) + Math.sin(u * 38) * 0.006 * k;
  }
  const v = u - FALL_CREAK;
  if (v < FALL_FREE) return FALL_LEAN + 0.5 * FALL_G * v * v;
  const w = v - FALL_FREE;
  return FALL_DOWN - 0.14 * Math.exp(-5 * w) * Math.abs(Math.sin(11 * w));
}

/** Real time T to script time t. */
function scriptTime(T) {
  if (T <= REAL_FAULT) return (T / REAL_FAULT) * FAULT_T;
  if (T <= REAL_SMOKE) return FAULT_T + ((T - REAL_FAULT) / (REAL_SMOKE - REAL_FAULT)) * (SMOKE_T - FAULT_T);
  if (T <= REAL_OUTRO) return SMOKE_T + ((T - REAL_SMOKE) / (REAL_OUTRO - REAL_SMOKE)) * (DURATION - SMOKE_T);
  return DURATION;
}
const X_OLD = -21.5;
const X_NEW = 21.5;
const SETPOINT = 93;
const LIMIT = 170; // the firmware overheat limit, in C

const params = new URLSearchParams(location.search);
// The slides load this page in a frame named 'compare-embed'. The name stands for
// ?embed=1&loop=0&outro=0, for hosts that drop the query string of a framed page.
const NAMED = window.name === 'compare-embed';
const LOOP = !NAMED && params.get('loop') !== '0';
const SPEED = Math.max(0.1, parseFloat(params.get('speed') || '1') || 1);
if (params.get('hud') === '0') document.body.classList.add('nohud');
const EMBED = NAMED || params.get('embed') === '1';
// Inside the slides the machines are shown larger and without the boxes and the timeline at the bottom.
if (EMBED) document.body.classList.add('embed');
const OUTRO = !NAMED && params.get('outro') !== '0';

// ---------- helpers ----------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rand = mulberry32(7);
const rr = (a, b) => a + (b - a) * rand();
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (a, b, x) => { const k = clamp01((x - a) / (b - a)); return k * k * (3 - 2 * k); };
const lerp = (a, b, k) => a + (b - a) * k;

// ---------- renderer, scene, camera ----------

const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;

const BG = 0xe9e4d9;
const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);

const camera = new THREE.PerspectiveCamera(30, 16 / 9, 1, 400);

// A bright kitchen for the steel to reflect: warm walls, a big window on the left, a light ceiling.
{
  const env = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(160, 120, 160), new THREE.MeshBasicMaterial({ color: 0xcfc8ba, side: THREE.BackSide }));
  env.add(room);
  const panel = (w, h, color, k, pos) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide });
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
    p.position.set(...pos);
    p.lookAt(0, 15, 0);
    env.add(p);
  };
  panel(120, 70, 0xffffff, 3.2, [0, 58, 10]); // ceiling light
  panel(30, 60, 0xfff4e0, 6, [-58, 25, 20]); // window
  panel(30, 50, 0xdfeaff, 2.4, [58, 20, 25]); // fill from the right
  panel(100, 40, 0xf3ede2, 1.6, [0, 15, -60]); // back wall
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(env, 0.03).texture;
  scene.environmentIntensity = 0.8;
  pmrem.dispose();
}

// Daylight from the window, front left. Soft shadows on the tiles.
const key = new THREE.DirectionalLight(0xfff3df, 2.6);
key.position.set(-40, 75, 55);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -60, right: 60, top: 60, bottom: -40, near: 10, far: 220 });
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.4;
key.shadow.radius = 3;
scene.add(key);
scene.add(new THREE.HemisphereLight(0xfff8ec, 0xb89d7c, 0.9));

// ---------- the kitchen ----------

function canvasTexture(w, h, draw, repeat) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  if (repeat) tex.repeat.set(repeat[0], repeat[1]);
  return tex;
}

function buildKitchen() {
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const put = (geo, mat, x, y, z, shadow = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = true;
    scene.add(m);
    return m;
  };

  // Butcher block counter. The top is at y = 0.
  const wood = canvasTexture(1024, 512, (g, w, h) => {
    const r = mulberry32(5);
    const planks = 4, ph = h / planks;
    for (let p = 0; p < planks; p++) {
      const y0 = p * ph;
      g.fillStyle = `hsl(${30 + r() * 5}, ${44 + r() * 8}%, ${57 + r() * 9}%)`;
      g.fillRect(0, y0, w, ph);
      for (let i = 0; i < 70; i++) {
        const y = y0 + r() * ph;
        g.strokeStyle = `rgba(95,58,26,${0.04 + r() * 0.1})`;
        g.lineWidth = 0.5 + r() * 1.6;
        g.beginPath();
        g.moveTo(0, y);
        for (let x = 0; x <= w; x += 64) g.lineTo(x, y + (r() - 0.5) * 3);
        g.stroke();
      }
      g.fillStyle = 'rgba(70,40,18,0.55)';
      g.fillRect(0, y0, w, 2);
    }
  }, [2.4, 1]);
  put(new THREE.BoxGeometry(260, 3, 80), std({ map: wood, roughness: 0.5, metalness: 0 }), 0, -1.5, 24, false);

  // Subway tile backsplash up to y = 37, sage paint above.
  const tile = canvasTexture(1024, 512, (g, w, h) => {
    const r = mulberry32(11);
    g.fillStyle = '#c9cdcb';
    g.fillRect(0, 0, w, h);
    const tw = 128, th = 64;
    for (let row = 0; row < h / th; row++) {
      for (let col = -1; col < w / tw + 1; col++) {
        const x = col * tw + (row % 2 ? tw / 2 : 0), y = row * th;
        const v = 244 + Math.floor(r() * 8);
        g.fillStyle = `rgb(${v},${v},${v - 2})`;
        g.fillRect(x + 2, y + 2, tw - 4, th - 4);
        g.fillStyle = 'rgba(255,255,255,0.7)';
        g.fillRect(x + 2, y + 2, tw - 4, 3);
        g.fillStyle = 'rgba(0,0,0,0.06)';
        g.fillRect(x + 2, y + th - 6, tw - 4, 4);
      }
    }
  }, [260 / 120, 37 / 60]);
  put(new THREE.PlaneGeometry(260, 37), std({ map: tile, roughness: 0.25, metalness: 0 }), 0, 18.5, -16, false);
  put(new THREE.PlaneGeometry(260, 90), std({ color: 0x9db4a2, roughness: 0.9 }), 0, 37 + 45, -16, false);
  put(new THREE.BoxGeometry(260, 1.2, 1.6), std({ color: 0xb98a5a, roughness: 0.5 }), 0, 37.2, -15.4, false);

  // Floating shelf with jars and mugs.
  put(new THREE.BoxGeometry(150, 1.6, 9), std({ map: wood, roughness: 0.5 }), 0, 41, -11.5);
  const jar = (x, h, r, body, lid) => {
    put(new THREE.CylinderGeometry(r, r, h, 24), std({ color: body, roughness: 0.25 }), x, 41.8 + h / 2, -11.5);
    put(new THREE.CylinderGeometry(r * 1.03, r * 1.03, 0.9, 24), std({ color: lid, roughness: 0.5 }), x, 41.8 + h + 0.45, -11.5);
  };
  jar(-34, 6.5, 2.6, 0xf2efe6, 0x8a5a33);
  jar(-28, 8.5, 2.3, 0xe8dcc6, 0x2a2d30);
  jar(-22, 5, 2.8, 0xf2efe6, 0x8a5a33);
  jar(30, 7.5, 2.7, 0xe8dcc6, 0x8a5a33);
  jar(36, 5.5, 2.4, 0xf2efe6, 0x2a2d30);
  const mug = (x, color) => {
    put(new THREE.CylinderGeometry(2.4, 2.1, 4.6, 24), std({ color, roughness: 0.2 }), x, 41.8 + 2.3, -11.5);
    const h = put(new THREE.TorusGeometry(1.4, 0.32, 8, 18), std({ color, roughness: 0.2 }), x + 2.7, 41.8 + 2.4, -11.5, false);
    h.rotation.y = 0;
  };
  mug(-12, 0xd9694a);
  mug(-6.5, 0xf2efe6);
  mug(24, 0x3b6b8f);

  // Potted plant, left.
  const px = -50, pz = -6;
  put(new THREE.CylinderGeometry(4.4, 3.3, 6.5, 24), std({ color: 0xc4673f, roughness: 0.8 }), px, 3.25, pz);
  put(new THREE.CylinderGeometry(4, 4, 0.4, 24), std({ color: 0x2e2118, roughness: 1 }), px, 6.4, pz, false);
  const leafMat = std({ color: 0x3f8a4a, roughness: 0.6, side: THREE.DoubleSide });
  for (let i = 0; i < 11; i++) {
    const a = (i / 11) * Math.PI * 2, tilt = 0.35 + (i % 3) * 0.28;
    const pivot = new THREE.Group();
    pivot.position.set(px, 6.6, pz);
    pivot.rotation.y = a;
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), leafMat);
    leaf.scale.set(1.5, 6.5 + (i % 4), 0.25);
    leaf.position.set(2.4, 5.5, 0);
    leaf.rotation.z = -tilt;
    leaf.castShadow = true;
    pivot.add(leaf);
    scene.add(pivot);
  }

  // Canisters, right.
  const cx = 50, cz = -9;
  [[-5.5, 13, 0xf2efe6], [0.5, 10, 0xe8dcc6], [6, 7.5, 0xf2efe6]].forEach(([dx, h, col], i) => {
    const r = 3.4 - i * 0.3;
    put(new THREE.CylinderGeometry(r, r, h, 28), std({ color: col, roughness: 0.3 }), cx + dx, h / 2, cz - i * 0.5);
    put(new THREE.CylinderGeometry(r * 1.04, r * 1.04, 1.2, 28), std({ color: 0xa8743f, roughness: 0.5 }), cx + dx, h + 0.6, cz - i * 0.5);
  });

  // Mug and jar in the gap between the machines.
  put(new THREE.CylinderGeometry(2.6, 2.3, 5, 24), std({ color: 0xf2efe6, roughness: 0.2 }), 0, 2.5, -13);
  put(new THREE.CylinderGeometry(2.2, 2.2, 8, 24), std({ color: 0x8aa6b8, roughness: 0.25 }), -5.5, 4, -13.5);
  put(new THREE.CylinderGeometry(2.3, 2.3, 0.9, 24), std({ color: 0x8a5a33, roughness: 0.5 }), -5.5, 8.45, -13.5);
}
buildKitchen();

// ---------- particles (smoke, steam, flames, embers) ----------

const VERT = /* glsl */ `
  attribute float aSize; attribute float aAlpha; attribute vec3 aColor; attribute float aRot;
  uniform float uScale;
  varying float vA; varying vec3 vC; varying float vR;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aSize * uScale / -mv.z;
    vA = aAlpha; vC = aColor; vR = aRot;
  }`;
const FRAG = /* glsl */ `
  uniform sampler2D uMap;
  varying float vA; varying vec3 vC; varying float vR;
  void main() {
    if (vA <= 0.001) discard;
    vec2 c = gl_PointCoord - 0.5;
    float s = sin(vR), co = cos(vR);
    c = vec2(co * c.x - s * c.y, s * c.x + co * c.y) + 0.5;
    float a = texture2D(uMap, c).a * vA;
    gl_FragColor = vec4(vC, a);
    #include <colorspace_fragment>
  }`;

function makeSmokeTexture() {
  const r = mulberry32(99);
  const s = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const g = cv.getContext('2d');
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2, d = r() * s * 0.2;
    const x = s / 2 + Math.cos(a) * d, y = s / 2 + Math.sin(a) * d, rad = s * (0.16 + r() * 0.17);
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, 'rgba(255,255,255,0.85)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
  }
  // Fade the edge so the sprite never shows a square.
  g.globalCompositeOperation = 'destination-in';
  const m = g.createRadialGradient(s / 2, s / 2, s * 0.12, s / 2, s / 2, s / 2);
  m.addColorStop(0, 'rgba(0,0,0,1)');
  m.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = m;
  g.fillRect(0, 0, s, s);
  return new THREE.CanvasTexture(cv);
}
function makeDotTexture() {
  const s = 64;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, s, s);
  return new THREE.CanvasTexture(cv);
}
const smokeTex = makeSmokeTexture();
const dotTex = makeDotTexture();

const P_DEFAULTS = {
  vx: 0, vy: 0, vz: 0, size0: 1, grow: 0, life: 1, a0: 0.3, fadeIn: 0.4, fadePow: 1.2,
  drag: 0.3, buoy: 0, r: 1, g: 1, b: 1, glow: 0, spin: 0, turb: 1,
};

class Particles {
  constructor(max, map, additive) {
    this.max = max;
    this.head = 0;
    this.pos = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.color = new Float32Array(max * 3);
    this.rot = new Float32Array(max);
    this.p = Array.from({ length: max }, () => ({ alive: false, age: 0, seed: 0, rot0: 0, ...P_DEFAULTS }));
    const geo = new THREE.BufferGeometry();
    const dyn = (arr, n) => new THREE.BufferAttribute(arr, n).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', dyn(this.pos, 3));
    geo.setAttribute('aSize', dyn(this.size, 1));
    geo.setAttribute('aAlpha', dyn(this.alpha, 1));
    geo.setAttribute('aColor', dyn(this.color, 3));
    geo.setAttribute('aRot', dyn(this.rot, 1));
    this.geo = geo;
    this.material = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: map }, uScale: { value: 1000 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 11 : 10;
    scene.add(this.points);
  }

  clear() {
    for (const p of this.p) p.alive = false;
    this.alpha.fill(0);
    this.size.fill(0);
    this.flag();
  }

  emit(o) {
    const i = this.head;
    this.head = (this.head + 1) % this.max;
    Object.assign(this.p[i], P_DEFAULTS, o, { alive: true, age: 0, seed: rand() * 6.28, rot0: rand() * 6.28 });
    this.pos[i * 3] = o.x;
    this.pos[i * 3 + 1] = o.y;
    this.pos[i * 3 + 2] = o.z;
  }

  update(dt) {
    for (let i = 0; i < this.max; i++) {
      const p = this.p[i];
      if (!p.alive) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.alive = false;
        this.alpha[i] = 0;
        this.size[i] = 0;
        continue;
      }
      const k = p.age / p.life;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp; p.vy *= damp; p.vz *= damp;
      p.vy += p.buoy * dt;
      p.vx += Math.sin(p.age * 1.3 + p.seed) * 0.9 * dt * p.turb;
      this.pos[i * 3] += p.vx * dt;
      this.pos[i * 3 + 1] += p.vy * dt;
      this.pos[i * 3 + 2] += p.vz * dt;
      this.size[i] = Math.max(0.02, p.size0 + p.grow * p.age);
      this.alpha[i] = p.a0 * Math.min(1, p.age / p.fadeIn) * Math.pow(1 - k, p.fadePow);
      const gl = p.glow * (1 - k) * (1 - k);
      this.color[i * 3] = Math.min(1, p.r + gl * 0.3);
      this.color[i * 3 + 1] = Math.min(1, p.g + gl * 0.07);
      this.color[i * 3 + 2] = Math.min(1, p.b + gl * 0.02);
      this.rot[i] = p.rot0 + p.spin * p.age;
    }
    this.flag();
  }

  flag() {
    const a = this.geo.attributes;
    a.position.needsUpdate = a.aSize.needsUpdate = a.aAlpha.needsUpdate = a.aColor.needsUpdate = a.aRot.needsUpdate = true;
  }
}

const smoke = new Particles(700, smokeTex, false);
const glowFx = new Particles(400, dotTex, true);

// ---------- the machine ----------

function roundedBox(w, h, d, r, bevel = 0.4) {
  const W = w - 2 * bevel, H = h - 2 * bevel, D = d - 2 * bevel;
  const x = -W / 2, y = -H / 2;
  const s = new THREE.Shape();
  s.moveTo(x + r, y);
  s.lineTo(x + W - r, y);
  s.absarc(x + W - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + W, y + H - r);
  s.absarc(x + W - r, y + H - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + H);
  s.absarc(x + r, y + H - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: D, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 10,
  });
  g.translate(0, 0, -D / 2);
  return g;
}

function textPlane(w, h, draw, opts = {}) {
  const cv = document.createElement('canvas');
  cv.width = opts.px?.[0] ?? 512;
  cv.height = opts.px?.[1] ?? 128;
  const ctx = cv.getContext('2d');
  draw(ctx, cv.width, cv.height);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = opts.basic
    ? new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })
    : new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.5, metalness: 0.3 });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  return { mesh, ctx, tex, cv };
}

class Machine {
  constructor(kind, x) {
    this.kind = kind; // 'old' or 'new'
    this.baseX = x;
    this.group = new THREE.Group();
    // The group sits in a pivot at the front edge of the tray, so the machine can tip forward around it.
    this.pivot = new THREE.Group();
    this.pivot.position.set(x, 0, PIVOT_Z);
    this.group.position.set(0, 0, -PIVOT_Z);
    this.pivot.add(this.group);
    scene.add(this.pivot);
    this.landed = false;

    const steel = new THREE.MeshStandardMaterial({ color: 0xc9ced5, metalness: 0.92, roughness: 0.3, emissive: 0xff2a00, emissiveIntensity: 0 });
    const steelDark = new THREE.MeshStandardMaterial({ color: 0x8e949c, metalness: 0.85, roughness: 0.42, emissive: 0xff2a00, emissiveIntensity: 0 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xe8ecf0, metalness: 1, roughness: 0.12 });
    const black = new THREE.MeshStandardMaterial({ color: 0x15181c, metalness: 0.3, roughness: 0.38 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x0c0d0f, metalness: 0, roughness: 0.7 });
    this.steel = steel;
    this.steelDark = steelDark;

    const add = (geo, mat, x, y, z, shadow = true) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = shadow;
      m.receiveShadow = true;
      this.group.add(m);
      return m;
    };

    // Body, drip tray, cup warmer.
    add(roundedBox(23, 28, 24, 1.8), steel, 0, 16.2, 0);
    add(new THREE.BoxGeometry(23, 2.2, 29), steelDark, 0, 1.1, 5);
    add(new THREE.BoxGeometry(21, 0.4, 26), black, 0, 2.4, 5, false);
    for (let i = 0; i < 13; i++) add(new THREE.BoxGeometry(21, 0.34, 0.55), chrome, 0, 2.7, -6.5 + i * 2, false);
    add(new THREE.BoxGeometry(22.6, 0.8, 23), steelDark, 0, 30.6, 0);
    for (const z of [-10.4, 10.4]) {
      const rail = add(new THREE.CylinderGeometry(0.28, 0.28, 22, 10), chrome, 0, 31.35, z, false);
      rail.rotation.z = Math.PI / 2;
    }

    // Front panel, switches, lamps.
    add(new THREE.BoxGeometry(22.2, 6.6, 0.8), black, 0, 27, 12.35);
    this.lamps = [];
    [-8.6, -5.8, -3].forEach((sx, i) => {
      add(new THREE.BoxGeometry(2.2, 3, 1.2), new THREE.MeshStandardMaterial({ color: 0x2b2f35, roughness: 0.35, metalness: 0.2 }), sx, 25.7, 12.9);
      const lampMat = new THREE.MeshStandardMaterial({ color: 0x101214, emissive: 0x000000, emissiveIntensity: 0, roughness: 0.3 });
      const lamp = add(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 16), lampMat, sx, 28.6, 12.8, false);
      lamp.rotation.x = Math.PI / 2;
      this.lamps.push(lampMat);
      void i;
    });
    // No maker's name on the machine or on its display: the pitch shows the fault, not a brand.

    // The controller display.
    add(new THREE.BoxGeometry(9.2, 5.8, 0.4), new THREE.MeshStandardMaterial({ color: 0x050607, roughness: 0.2, metalness: 0.5 }), 5.4, 27, 12.95, false);
    const disp = textPlane(8.4, 5.1, () => {}, { px: [336, 204], basic: true });
    disp.mesh.position.set(5.4, 27, 13.17);
    this.group.add(disp.mesh);
    this.disp = disp;
    this.dispTick = -1;

    // Group head, portafilter, spouts.
    add(new THREE.BoxGeometry(7.4, 3.8, 3.4), steelDark, 0, 19.2, 13.6);
    add(new THREE.CylinderGeometry(3.8, 3.8, 4.2, 40), chrome, 0, 19, 15.2);
    add(new THREE.CylinderGeometry(3.4, 3.1, 2.6, 40), new THREE.MeshStandardMaterial({ color: 0x2a2d31, metalness: 0.85, roughness: 0.3 }), 0, 15.7, 15.2);
    const handle = add(new THREE.CylinderGeometry(1.15, 0.95, 13, 20), rubber, 0, 15.7, 15.2 + 3.1 + 6);
    handle.rotation.x = Math.PI / 2;
    for (const sx of [-0.9, 0.9]) add(new THREE.CylinderGeometry(0.34, 0.28, 1.2, 10), chrome, sx, 14.0, 15.2, false);

    // Glass cup and coffee.
    const glass = new THREE.MeshStandardMaterial({ color: 0xdfeaf5, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false });
    const cup = add(new THREE.CylinderGeometry(3.6, 2.6, 6.5, 40, 1, true), glass, 0, 2.6 + 3.25, 15.2, false);
    cup.renderOrder = 5;
    const cupBase = add(new THREE.CylinderGeometry(2.6, 2.6, 0.2, 32), glass, 0, 2.7, 15.2, false);
    cupBase.renderOrder = 5;
    const handleRing = add(new THREE.TorusGeometry(1.5, 0.3, 10, 24), glass, 4.6, 6.1, 15.2, false);
    handleRing.renderOrder = 5;
    this.coffeeMat = new THREE.MeshStandardMaterial({ color: 0x4a2412, roughness: 0.25, metalness: 0.1 });
    this.coffee = add(new THREE.CylinderGeometry(1, 1, 1, 32), this.coffeeMat, 0, 3, 15.2, false);
    this.coffee.visible = false;
    this.stream = add(new THREE.CylinderGeometry(0.13, 0.13, 1, 8), this.coffeeMat, 0, 10, 15.2, false);
    this.stream.visible = false;
    this.puddle = add(new THREE.CylinderGeometry(1, 1, 0.12, 40), this.coffeeMat, 0, 3.0, 15.2, false);
    this.puddle.visible = false;

    // Steam wand and knob.
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(11.4, 12, 5), new THREE.Vector3(13.6, 12, 5.4), new THREE.Vector3(15.2, 9, 7.5),
      new THREE.Vector3(15.9, 4.8, 10.5), new THREE.Vector3(16, 3, 11.6),
    ]);
    add(new THREE.TubeGeometry(curve, 28, 0.45, 10), chrome, 0, 0, 0);
    const knob = add(new THREE.CylinderGeometry(1.4, 1.4, 1.8, 24), black, 12.3, 21.5, 5);
    knob.rotation.z = Math.PI / 2;

    // Water tank on the left side.
    const tankMat = new THREE.MeshStandardMaterial({ color: 0xcfe6ff, roughness: 0.08, transparent: true, opacity: 0.16, depthWrite: false });
    const tank = add(new THREE.BoxGeometry(5, 22, 18), tankMat, -14, 14.4, -2, false);
    tank.renderOrder = 5;
    this.waterMat = new THREE.MeshStandardMaterial({ color: 0x2f8fd8, roughness: 0.2, transparent: true, opacity: 0.55, depthWrite: false });
    this.water = add(new THREE.BoxGeometry(4.5, 1, 17.4), this.waterMat, -14, 14.4, -2, false);
    this.water.renderOrder = 4;

    // Light that makes the front glow when the machine runs hot.
    this.heatLight = new THREE.PointLight(0xff5a1a, 0, 75, 2);
    this.heatLight.position.set(0, 14, 24);
    this.group.add(this.heatLight);

    this.acc = { cup: 0, smoke: 0, flame: 0, ember: 0, burst: 0 };
  }

  // ---- state as a function of time ----

  /** Real boiler temperature in C. */
  boiler(t) {
    if (t < FAULT_T) return lerp(70, SETPOINT, smooth(0, 5, t)) + Math.sin(t * 2.1) * 0.25;
    const d = t - FAULT_T;
    if (this.kind === 'old') return SETPOINT + 2.4 * d + 0.01 * d * d;
    return 25 + (SETPOINT - 25) * Math.exp(-d / 45);
  }
  /** What the controller thinks the temperature is. null means a detected fault. */
  reading(t) {
    if (t < FAULT_T) return this.boiler(t);
    return this.kind === 'old' ? 25 : null;
  }
  heaterOn(t) {
    return this.kind === 'old' || t < FAULT_T;
  }
  /** Smoke level 0..1 (v1 only). */
  intensity(t) {
    if (this.kind !== 'old' || t < SMOKE_T) return 0;
    return 0.12 + 0.88 * Math.pow(clamp01((t - SMOKE_T) / (DURATION - SMOKE_T)), 0.8); // a visible puff from the first second
  }
  coffeeLevel(t) {
    return Math.min(6.0, Math.max(0, (t - 1) * 0.7));
  }
  streaming(t) {
    return t >= 1 && (this.kind === 'old' || t < FAULT_T);
  }

  /** Per frame, from time only. */
  applyVisuals(t, realTime, T) {
    const I = this.intensity(t);
    const heat = this.kind === 'old' ? smooth(18, 60, t) : 0;

    // Steel glows from the inside as it overheats.
    this.steel.emissiveIntensity = heat * 0.12;
    this.steelDark.emissiveIntensity = heat * 0.09;
    this.heatLight.intensity = heat * 200;

    // Shaking, until it falls.
    const fall = this.kind === 'old' ? fallAngle(T) : 0;
    const shake = this.kind === 'old' ? smooth(32, 60, t) * (1 - smooth(FALL_T, FALL_T + 0.8, T)) : 0;
    this.pivot.position.x = this.baseX + Math.sin(realTime * 61) * 0.16 * shake;
    this.pivot.position.y = Math.abs(Math.sin(realTime * 47)) * 0.1 * shake;
    this.pivot.rotation.x = fall;
    this.group.rotation.z = Math.sin(realTime * 53) * 0.006 * shake;

    // Coffee, stream and tray puddle.
    const lvl = this.coffeeLevel(t);
    this.coffee.visible = lvl > 0.05;
    if (this.coffee.visible) {
      const r = 2.3 + 0.9 * (lvl / 6.5) * 0.5;
      this.coffee.scale.set(r, lvl, r);
      this.coffee.position.y = 2.8 + lvl / 2;
    }
    const on = this.streaming(t);
    this.stream.visible = on;
    if (on) {
      const top = 13.4, bottom = 2.8 + Math.max(lvl, 0);
      const len = Math.max(0.1, top - bottom);
      this.stream.scale.set(1 + Math.sin(realTime * 40) * 0.12, len, 1 + Math.sin(realTime * 37) * 0.12);
      this.stream.position.y = top - len / 2;
    }
    const over = this.kind === 'old' ? Math.max(0, t - 9.6) : 0;
    this.puddle.visible = over > 0.2;
    if (this.puddle.visible) {
      const r = Math.min(9.5, 3.7 + over * 0.45);
      this.puddle.scale.set(r, 1, r * 0.8);
    }

    // Water boils away on v1.
    const wl = this.kind === 'old' ? 1 - 0.72 * smooth(SMOKE_T, 60, t) : 1;
    this.water.scale.set(1, 19 * wl + 0.01, 1);
    this.water.position.y = 3.5 + (19 * wl) / 2;

    // Lamps. Power green, heater amber.
    const [power, heater] = this.lamps;
    let powerColor = 0x39ff7a, powerOn = 1;
    let heaterOn = this.heaterOn(t) ? 1 : 0;
    if (this.kind === 'new' && t >= FAULT_T) {
      powerColor = 0xff2a2a;
      powerOn = t < FAULT_T + 3 ? (Math.floor(realTime * 4) % 2 ? 1 : 0.15) : 1;
    }
    if (this.kind === 'old' && t > 40) {
      const f = smooth(40, 60, t);
      if (rand() < f * 0.35) powerOn = 0.1;
      if (rand() < f * 0.35) heaterOn = 0.2;
    }
    power.emissive.setHex(powerColor);
    power.emissiveIntensity = powerOn * 2.2;
    heater.emissive.setHex(0xffa020);
    heater.emissiveIntensity = heaterOn * 2.2;

    // Display, ten times per second.
    const tick = Math.floor(realTime * 10);
    if (tick !== this.dispTick) {
      this.dispTick = tick;
      this.drawDisplay(t);
    }
    void I;
  }

  drawDisplay(t) {
    const { ctx, cv, tex } = this.disp;
    const w = cv.width, h = cv.height;
    const fault = this.kind === 'new' && t >= FAULT_T;
    const read = this.reading(t);
    const real = this.boiler(t);
    const hot = this.kind === 'old' && real > LIMIT;

    ctx.fillStyle = '#04070a';
    ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'alphabetic';
    ctx.font = '600 20px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#6f7d8a';
    ctx.textAlign = 'left';
    ctx.fillText('BOILER', 16, 30);
    ctx.textAlign = 'right';
    ctx.fillStyle = fault ? '#ff4a3a' : '#46e08a';
    ctx.fillText(fault ? 'FAULT' : t < FAULT_T ? 'BREW' : 'HEATING', w - 16, 30);

    ctx.textAlign = 'center';
    ctx.font = '700 84px ui-monospace, Consolas, monospace';
    ctx.fillStyle = fault ? '#ff4a3a' : '#f2f6fa';
    ctx.fillText(read === null ? '--.-' : read.toFixed(1), w / 2 - 14, 112);
    ctx.font = '600 30px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#8a97a5';
    ctx.fillText('°C', w - 44, 112);

    ctx.font = '600 22px ui-monospace, Consolas, monospace';
    ctx.fillStyle = fault ? '#ff4a3a' : '#ffb347';
    ctx.fillText(fault ? 'SENSOR FAULT · HEATER OFF' : 'HEATER ON', w / 2, 152);

    // Bar: the controller's reading against the setpoint.
    ctx.fillStyle = '#16202a';
    ctx.fillRect(16, 172, w - 32, 10);
    const frac = read === null ? 0 : clamp01(read / 130);
    ctx.fillStyle = fault ? '#ff4a3a' : hot ? '#ff4a3a' : '#46e08a';
    ctx.fillRect(16, 172, (w - 32) * frac, 10);
    ctx.fillStyle = '#e8edf2';
    ctx.fillRect(16 + (w - 32) * (SETPOINT / 130), 166, 2, 22);

    // Late glitches on v1.
    if (this.kind === 'old' && t > 38) {
      const f = smooth(38, 60, t);
      const n = Math.floor(f * 4);
      for (let i = 0; i < n; i++) {
        if (rand() > 0.5) continue;
        const y = Math.floor(rand() * h), hh = 4 + Math.floor(rand() * 14), dx = Math.floor((rand() - 0.5) * 40);
        ctx.drawImage(cv, 0, y, w, hh, dx, y, w, hh);
      }
      if (rand() < f * 0.12) { ctx.fillStyle = 'rgba(0,0,0,0.85)'; ctx.fillRect(0, 0, w, h); }
    }
    tex.needsUpdate = true;
  }

  // ---- emitters (called in fixed steps) ----

  /** A point of the machine, in world coordinates. The machine may be tipped over. */
  at(x, y, z) {
    return this.group.localToWorld(new THREE.Vector3(x, y, z));
  }

  step(t, dt, T) {
    this.pivot.updateMatrixWorld(true);
    const A = this.acc;

    // The landing: a cloud of dust and sparks along the counter, once.
    if (this.kind === 'old' && !this.landed && T >= FALL_IMPACT) {
      this.landed = true;
      for (let i = 0; i < 26; i++) {
        const a = rr(0, Math.PI * 2);
        smoke.emit({
          x: this.baseX + rr(-10, 10), y: 1, z: PIVOT_Z + rr(-3, 4),
          vx: Math.cos(a) * rr(4, 16), vy: rr(0.5, 3), vz: Math.sin(a) * rr(3, 12) + 4,
          size0: 4, grow: 9, life: rr(1.6, 2.6), a0: 0.55, fadeIn: 0.1, r: 0.55, g: 0.5, b: 0.45, drag: 1.6, buoy: 0.2,
        });
      }
      for (let i = 0; i < 40; i++) {
        glowFx.emit({
          x: this.baseX + rr(-8, 8), y: 2, z: PIVOT_Z + rr(-2, 3),
          vx: rr(-14, 14), vy: rr(6, 22), vz: rr(2, 16),
          size0: 0.6, grow: -0.3, life: rr(0.5, 1.4), a0: 1, fadeIn: 0.03, fadePow: 1, r: 1, g: 0.65, b: 0.25, drag: 0.5, buoy: -26, turb: 0,
        });
      }
    }

    // Steam from the cup. Gone five seconds after the stop on v2.
    let cupSteam = 0;
    if (t > 2) cupSteam = this.kind === 'old' ? 1 : t < FAULT_T ? 1 : 1 - smooth(FAULT_T, FAULT_T + 5, t);
    A.cup += cupSteam * 7 * dt;
    while (A.cup >= 1) {
      A.cup -= 1;
      const c = this.at(rr(-1.8, 1.8), 2.8 + this.coffeeLevel(t) + 0.3, 15.2 + rr(-1.5, 1.5));
      smoke.emit({
        x: c.x, y: c.y, z: c.z,
        vy: rr(3, 5), vx: rr(-0.3, 0.3), size0: 1.6, grow: 1.8, life: rr(1.8, 2.8), a0: 0.16, fadeIn: 0.3,
        r: 0.55, g: 0.57, b: 0.6, drag: 0.5, buoy: 0.3,
      });
    }

    if (this.kind !== 'old') return;
    const I = this.intensity(t);
    if (I <= 0) return;

    // Smoke from the top and the seams. Gets thicker and darker with I.
    A.smoke += (5 + 75 * I) * dt;
    while (A.smoke >= 1) {
      A.smoke -= 1;
      const dark = Math.max(0.004, lerp(0.6, 0.02, smooth(0, 0.55, I)) + rr(-0.01, 0.02));
      const where = rand();
      let x, y, z;
      if (where < 0.6) { x = rr(-10, 10); y = 31.4; z = rr(-10, 8); }
      else if (where < 0.8) { x = rr(-3.5, 3.5); y = 22; z = 13.5; }
      else { x = rand() < 0.5 ? -11.8 : 11.8; y = rr(14, 28); z = rr(-8, 6); }
      const p = this.at(x, y, z);
      smoke.emit({
        x: p.x, y: p.y, z: p.z,
        vx: rr(-0.7, 0.7) + (where >= 0.8 ? Math.sign(x) * 1.2 : 0), vy: 4.5 + 6 * I + rr(0, 2), vz: where >= 0.6 && where < 0.8 ? rr(1, 2.5) : rr(-0.4, 0.4),
        size0: 3 + 3.5 * I + rr(0, 1.5), grow: 2.6 + 4.2 * I, life: rr(4.5, 7.5),
        a0: 0.28 + 0.6 * I, fadePow: 0.8, fadeIn: 0.7, r: dark, g: dark, b: dark * 1.03,
        glow: I > 0.5 ? (I - 0.5) * 1.2 : 0, drag: 0.35, buoy: 1.4, spin: rr(-0.4, 0.4),
      });
    }

    // Black puffs now and then.
    if (I > 0.5) {
      A.burst += dt;
      if (A.burst > 3.6) {
        A.burst = 0;
        for (let i = 0; i < 9; i++) {
          const p = this.at(rr(-8, 8), 31.4, rr(-8, 6));
          smoke.emit({
            x: p.x, y: p.y, z: p.z, vx: rr(-1.5, 1.5), vy: rr(9, 14), vz: rr(-1, 1),
            size0: 5, grow: 6, life: rr(5, 7), a0: 0.7, fadeIn: 0.4, r: 0.03, g: 0.03, b: 0.035, glow: 0.6, drag: 0.4, buoy: 1,
          });
        }
      }
    }

    // Embers, then flames at the end.
    const emberK = smooth(38, 60, t);
    A.ember += 16 * emberK * dt;
    while (A.ember >= 1) {
      A.ember -= 1;
      const p = this.at(rr(-8, 8), 31.5, rr(-8, 6));
      glowFx.emit({
        x: p.x, y: p.y, z: p.z, vx: rr(-6, 6), vy: rr(8, 18), vz: rr(-4, 4),
        size0: 0.5, grow: -0.2, life: rr(0.8, 1.7), a0: 1, fadeIn: 0.05, fadePow: 1, r: 1, g: 0.6, b: 0.2, drag: 0.4, buoy: -22, turb: 0,
      });
    }
    const flameK = smooth(47, 60, t);
    A.flame += 42 * flameK * dt;
    while (A.flame >= 1) {
      A.flame -= 1;
      const p = this.at(rr(-5, 4), 31.2 + rr(0, 1), rr(-6, 3));
      glowFx.emit({
        x: p.x, y: p.y, z: p.z, vx: rr(-1, 1), vy: rr(10, 17), vz: rr(-0.8, 0.8),
        size0: 4.2, grow: -4, life: rr(0.5, 0.95), a0: 0.55, fadeIn: 0.08, fadePow: 1, r: 1, g: 0.42, b: 0.07, drag: 0.8, buoy: 6, turb: 2.5,
      });
    }
  }
}

const oldM = new Machine('old', X_OLD);
const newM = new Machine('new', X_NEW);
const machines = [oldM, newM];

// ---------- HUD ----------

const $ = (id) => document.getElementById(id);
const el = {
  clock: $('clock'), fill: $('fill'), fade: $('fade'), heat: $('heat'), timeline: document.querySelector('.timeline'),
  labelOld: $('labelOld'), labelNew: $('labelNew'),
  readOld: $('readOld'), readNew: $('readNew'), sayOld: $('sayOld'), sayNew: $('sayNew'),
  tickFault: $('tickFault'), tickSmoke: $('tickSmoke'), outro: $('outro'),
};

function cell(caption, value, cls = '') {
  return `<div><i>${caption}</i><b class="${cls}">${value}</b></div>`;
}
function readoutHtml(m, t) {
  const r = m.reading(t);
  const real = m.boiler(t);
  const heaterBad = m.kind === 'old' && t >= FAULT_T;
  return (
    cell('Sensor', r === null ? 'FALLA' : `${r.toFixed(1)} °C`, r === null ? 'bad' : '') +
    cell('Caldera', `${Math.round(real)} °C`, real > LIMIT ? 'bad' : '') +
    cell('Calentador', m.heaterOn(t) ? 'ON' : 'OFF', m.heaterOn(t) ? (heaterBad ? 'bad' : '') : 'good')
  );
}
// Short lines: each one has to fit on one line, in big letters. The HUD is in Spanish, like the slides.
function sayText(m, t) {
  if (t < FAULT_T) return 'Preparando café. Todo normal.';
  if (m.kind === 'new') return 'Detecta la falla y se apaga.';
  if (t < SMOKE_T) return 'Sin sensor. Sigue calentando.';
  if (m.boiler(t) > LIMIT) return `Más de ${LIMIT} °C. Nada la frena.`;
  return 'No ve la falla. Sigue calentando.';
}

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
el.tickFault.firstElementChild.textContent = `${fmt(REAL_FAULT)} falla`;
el.tickSmoke.firstElementChild.textContent = `${fmt(REAL_SMOKE)} humo`;
el.tickFault.style.left = `${(REAL_FAULT / REAL_TOTAL) * 100}%`;
el.tickSmoke.style.left = `${(REAL_SMOKE / REAL_TOTAL) * 100}%`;

// The title, lettered one character at a time, like the film. Times are seconds after REAL_OUTRO.
const CELL_AT = [0.0, 0.3, 0.6, 0.9];
const WORD_AT = [1.3, 1.5, 1.7, 1.9];
const outroCells = [...el.outro.querySelectorAll('.tc')];
const outroChars = [];
function lettering(node, at, cps) {
  const text = node.textContent;
  node.textContent = '';
  let i = 0;
  for (const part of text.split(/(\s+)/)) {
    if (!part) continue;
    if (/^\s+$/.test(part)) { node.append(' '); i += 1; continue; }
    const word = document.createElement('span');
    word.className = 'wd';
    for (const c of part) {
      const s = document.createElement('span');
      s.textContent = c;
      s.style.visibility = 'hidden';
      word.append(s);
      outroChars.push({ el: s, at: at + i * cps });
      i += 1;
    }
    node.append(word);
  }
}
outroCells.forEach((c, i) => lettering(c.querySelector('span'), WORD_AT[i], 0.04));
lettering(el.outro.querySelector('.tag'), 2.5, 0.022);
lettering(el.outro.querySelector('.url'), 3.9, 0.03);

function updateOutro(T) {
  const o = T - REAL_OUTRO;
  if (!OUTRO || o < -0.05) {
    if (el.outro.style.visibility !== 'hidden') el.outro.style.visibility = 'hidden';
    return;
  }
  el.outro.style.visibility = 'visible';
  el.outro.style.opacity = String(smooth(0, 0.4, o));
  outroCells.forEach((c, i) => {
    c.querySelector('b').style.visibility = o >= CELL_AT[i] ? 'visible' : 'hidden';
    c.classList.toggle('inv', o >= CELL_AT[i] && o < CELL_AT[i] + 0.13);
  });
  for (const ch of outroChars) ch.el.style.visibility = o >= ch.at ? 'visible' : 'hidden';
}

let hudTick = -1;
function updateHud(T, t, realTime) {
  const tick = Math.floor(realTime * 8);
  if (tick !== hudTick) {
    hudTick = tick;
    el.readOld.innerHTML = readoutHtml(oldM, t);
    el.readNew.innerHTML = readoutHtml(newM, t);
    el.sayOld.textContent = sayText(oldM, t);
    el.sayNew.textContent = sayText(newM, t);
    el.clock.textContent = OUTRO ? `${fmt(Math.min(T, REAL_TOTAL))} / ${fmt(REAL_TOTAL)}` : fmt(T);
  }
  el.fill.style.width = `${(Math.min(T, REAL_TOTAL) / REAL_TOTAL) * 100}%`;
  el.tickFault.classList.toggle('hit', T >= REAL_FAULT);
  el.tickSmoke.classList.toggle('hit', T >= REAL_SMOKE);
  el.heat.style.opacity = String(oldM.intensity(t) * 0.95);
  updateOutro(T);

  // Fade out at the end of the loop and in at the start.
  const fadeOut = LOOP ? smooth(REAL_TOTAL, REAL_TOTAL + HOLD, T) : 0;
  const fadeIn = 1 - smooth(0, 0.5, T);
  el.fade.style.opacity = String(Math.max(fadeOut, fadeIn));
}

// ---------- layout ----------

const tmp = new THREE.Vector3();
function screenX(x) {
  tmp.set(x, 0, 0).project(camera);
  return (tmp.x * 0.5 + 0.5) * window.innerWidth;
}
function layout() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const needH = EMBED ? 60 : 76, needW = EMBED ? 90 : 92;
  camera.userData.dist = Math.max(needH / (2 * half), needW / (camera.aspect * 2 * half));
  camera.updateProjectionMatrix();
  const scale = (h * renderer.getPixelRatio()) / (2 * half);
  smoke.material.uniforms.uScale.value = scale;
  glowFx.material.uniforms.uScale.value = scale;
  placeCamera(0);

  // Each box is as wide as the distance between the two machines, minus a gap, so they never touch.
  const xo = screenX(X_OLD), xn = screenX(X_NEW);
  const width = Math.max(220, Math.abs(xn - xo) - Math.max(16, w * 0.015));
  const limit = el.timeline.offsetTop - 8;
  for (const [label, x, sx] of [[el.labelOld, X_OLD, xo], [el.labelNew, X_NEW, xn]]) {
    tmp.set(x, 0, 24).project(camera);
    const sy = (-tmp.y * 0.5 + 0.5) * h;
    label.style.width = `${width}px`;
    label.style.left = `${sx}px`;
    label.style.top = `${Math.min(sy + 8, limit - label.offsetHeight)}px`;
  }
}
function placeCamera(realTime) {
  const d = camera.userData.dist || 100;
  // The landing of the v1 machine shakes the camera for a moment.
  const hit = T >= FALL_IMPACT ? Math.max(0, 1 - (T - FALL_IMPACT) / 0.7) : 0;
  const jx = Math.sin(realTime * 83) * 0.9 * hit * hit;
  const jy = Math.cos(realTime * 71) * 0.7 * hit * hit;
  // The camera backs off while the machine falls toward it, so the fallen machine stays in the picture.
  const pull = smooth(FALL_T + 0.6, FALL_T + 2.8, T);
  camera.position.set(Math.sin(realTime * 0.12) * 3 + jx, (EMBED ? 24 : 26) + 5 * pull + jy, d * (1 + 0.2 * pull));
  camera.lookAt(0, (EMBED ? 13 : 14) + 3 * pull, (EMBED ? 6 : 0) + 8 * pull);
  camera.updateMatrixWorld();
}
window.addEventListener('resize', layout);

// ---------- clock and loop ----------

let T = 0; // real time, seconds
let t = 0; // script time, seconds
let paused = false;
let acc = 0;
const H = 1 / 60;

function reset() {
  T = 0;
  t = 0;
  acc = 0;
  rand = mulberry32(7);
  smoke.clear();
  glowFx.clear();
  for (const m of machines) { m.acc = { cup: 0, smoke: 0, flame: 0, ember: 0, burst: 0 }; m.landed = false; }
}
function stepSim(dt) {
  T += dt;
  t = scriptTime(T);
  for (const m of machines) m.step(t, dt, T);
  smoke.update(dt);
  glowFx.update(dt);
}
function seek(target) {
  reset();
  while (T < target) stepSim(1 / 30);
}

const startAt = parseFloat(params.get('t') || '0');
if (startAt > 0) seek(Math.min(startAt, REAL_TOTAL));

window.addEventListener('keydown', (e) => {
  if (e.key === ' ') { paused = !paused; e.preventDefault(); }
  else if (e.key === 'r' || e.key === 'R') reset();
  else if (e.key === 'h' || e.key === 'H') document.body.classList.toggle('nohud');
});

// Inside the slides the page sleeps until its slide is shown, so it costs nothing behind the others.
let asleep = EMBED && params.get('play') !== '1'; // ?play=1: start awake, for a framed page that is opened on its own
let warmed = false; // one frame is drawn even asleep, so the shaders are compiled before the slide opens
window.addEventListener('message', (e) => {
  if (!EMBED || e.source !== window.parent) return;
  if (e.data === 'compare:play') { reset(); asleep = false; }
  else if (e.data === 'compare:sleep') asleep = true;
});

let last = performance.now();
function frame(now) {
  if (asleep && warmed) { last = now; requestAnimationFrame(frame); return; }
  const real = now / 1000;
  const dt = Math.min(0.1, (now - last) / 1000) * SPEED;
  last = now;
  const frozen = !LOOP && OUTRO && T >= REAL_TOTAL;
  if (!paused && !frozen && !asleep) {
    acc += dt;
    let n = 0;
    while (acc >= H && n++ < 8) { stepSim(H); acc -= H; }
    if (T >= REAL_TOTAL + HOLD && LOOP) reset();
  }
  placeCamera(real);
  for (const m of machines) m.applyVisuals(t, real, T);
  updateHud(T, t, real);
  renderer.render(scene, camera);
  if (!warmed) {
    warmed = true;
    if (EMBED) window.parent.postMessage('compare:ready', '*');
  }
  requestAnimationFrame(frame);
}

layout();
requestAnimationFrame((now) => { last = now; frame(now); layout(); });
window.__compare = { seek, get T() { return T; }, get t() { return t; } };
