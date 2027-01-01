import * as THREE from "three";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const BEST_KEY = "coastline-best-lap";
const LAPS = 3;
const ROAD_HALF = 8.4;
const CAR_COLORS = [0xc4452d, 0xe7e1d6, 0x1d4f78, 0xd7a441, 0x2f6b4f, 0x6d3d78, 0x2a2e36];
const STAMP = "20270101o";

const canvas = document.getElementById("view");
const $ = (id) => document.getElementById(id);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.98;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xcbb89a, 0.00092);
const camera = new THREE.PerspectiveCamera(58, 1, 0.15, 14000);

const keys = new Set();
const touch = { left: false, right: false, gas: false, brake: false, nitro: false, drift: false };
let quality = "high";
try { quality = localStorage.getItem("coastline-quality") === "low" ? "low" : "high"; } catch (err) { quality = "high"; }
let soundOn = true;
let musicOn = false;
let mode = "title";
let countdown = 0;
let raceTime = 0;
let lapClock = 0;
let bestLap = readBest();
let last = performance.now();
let fps = 0;
let fpsFrames = 0;
let fpsClock = 0;
let composer = null;
let bloom = null;
let sun = null;
let curve = null;
let trackLength = 1;
let samples = [];
const cars = [];
let audio = null;
const sunDir = new THREE.Vector3();
let waterMat = null;
let palmSwayMats = [];
let carTemplates = [];
let envMap = null;
let skyYaw = 2.55;
let speedBlur = null;
const clock = { t: 0 };

function asset(path) {
  return `${path}?v=${STAMP}`;
}
function readBest() {
  try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch (err) { return 0; }
}
function writeBest(value) {
  try { localStorage.setItem(BEST_KEY, String(value)); } catch (err) { /* private mode */ }
}
function formatTime(seconds) {
  if (!seconds || seconds < 0) return "—";
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, "0")}`;
}
function ordinal(n) {
  const teen = n % 100;
  if (teen >= 11 && teen <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] || "th"}`;
}

function loadTexture(url, color) {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(asset(url), (tex) => {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.anisotropy = quality === "high" ? 8 : 2;
      resolve(tex);
    }, undefined, reject);
  });
}

function pbr(diff, nor, rough, ao, tileMeters, extras = {}) {
  const maps = [diff, nor, rough, ao].map((tex) => {
    if (!tex) return null;
    const copy = tex.clone();
    copy.wrapS = copy.wrapT = THREE.RepeatWrapping;
    copy.repeat.set(1 / tileMeters, 1 / tileMeters);
    copy.needsUpdate = true;
    return copy;
  });
  return new THREE.MeshStandardMaterial({
    map: maps[0],
    normalMap: maps[1],
    roughnessMap: maps[2],
    aoMap: maps[3],
    roughness: 1,
    metalness: 0.04,
    envMapIntensity: 0.55,
    ...extras,
  });
}

function makeCurve() {
  const pts = [
    [0, 0], [0, 110], [1, 220], [4, 320],
    [28, 378], [92, 414], [168, 408],
    [214, 356], [222, 268], [196, 176],
    [148, 92], [78, 24], [22, -8],
  ].map(([x, z]) => new THREE.Vector3(x, 0, z));
  return new THREE.CatmullRomCurve3(pts, true, "catmullrom", 0.12);
}

function sampleTrack(count) {
  const list = [];
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).setY(0).normalize();
    const side = new THREE.Vector3(tan.z, 0, -tan.x);
    list.push({ t, p, tan, side });
  }
  return list;
}

function ribbon(halfInner, halfOuter, y, material, uvScale = 1) {
  const pos = [];
  const uv = [];
  const idx = [];
  const n = samples.length;
  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const a = s.p.clone().addScaledVector(s.side, halfInner);
    const b = s.p.clone().addScaledVector(s.side, halfOuter);
    pos.push(a.x, y, a.z, b.x, y, b.z);
    const v = (i / n) * trackLength * uvScale;
    uv.push(halfInner, v, halfOuter, v);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("uv2", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  material.side = THREE.DoubleSide;
  return mesh;
}

function promenade(halfInner, halfOuter, y, material) {
  const pos = [];
  const uv = [];
  const idx = [];
  const n = samples.length;
  const width = Math.abs(halfOuter - halfInner) || 1;
  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const a = s.p.clone().addScaledVector(s.side, halfInner);
    const b = s.p.clone().addScaledVector(s.side, halfOuter);
    pos.push(a.x, y, a.z, b.x, y, b.z);
    const v = (i / n) * trackLength / 5.4;
    uv.push(0, v, width / 5.4, v);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("uv2", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  material.side = THREE.DoubleSide;
  return mesh;
}

function nearestSample(x, z) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i].p;
    const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
    if (d < bestD) { bestD = d; best = i; }
  }
  return { sample: samples[best], dist: Math.sqrt(bestD), index: best };
}

function hash(n) {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
}

function makeLoader() {
  const draco = new DRACOLoader();
  draco.setDecoderPath("./vendor/addons/libs/draco/");
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

function cloneModel(src) {
  const root = src.clone(true);
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    if (Array.isArray(obj.material)) obj.material = obj.material.map((m) => m.clone());
    else if (obj.material) obj.material = obj.material.clone();
  });
  return root;
}

function paintMaterial(src, color) {
  const mat = new THREE.MeshPhysicalMaterial({
    color,
    map: src.map || null,
    normalMap: src.normalMap || null,
    roughnessMap: src.roughnessMap || null,
    metalness: 0.22,
    roughness: 0.34,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.55,
  });
  return mat;
}

function dressCar(root, color) {
  const brakes = [];
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const next = mats.map((mat) => {
      const name = (mat.name || "").toLowerCase();
      if (/paint|body_color|body/.test(name) && !/glass|hoodunder|interior/.test(name)) {
        return paintMaterial(mat, color);
      }
      if (/glass/.test(name)) {
        mat.transparent = true;
        mat.opacity = 0.62;
        mat.metalness = 0.1;
        mat.roughness = 0.04;
        mat.envMapIntensity = 1.6;
        mat.color = new THREE.Color(0x1a242c);
      }
      if (/chrome|rim|metal|hardware|mirror/.test(name)) {
        mat.metalness = 1;
        mat.roughness = 0.18;
        mat.envMapIntensity = 1.5;
      }
      if (/brake|taillight|lights_red/.test(name) || /brakelight|taillight/.test(name)) {
        mat.emissive = new THREE.Color(0xff2a18);
        mat.emissiveIntensity = 0.35;
        brakes.push(mat);
      }
      if (/headlight|projector/.test(name)) {
        mat.emissive = new THREE.Color(0xfff1d0);
        mat.emissiveIntensity = 1.4;
      }
      mat.envMapIntensity = mat.envMapIntensity || 1.1;
      return mat;
    });
    obj.material = Array.isArray(obj.material) ? next : next[0];
  });
  root.userData.brakes = brakes;
  root.userData.wheels = collectWheels(root);
  return root;
}

function collectWheels(root) {
  const names = [
    ["wheel_fl", true], ["wheel_fr", true], ["wheel_rl", false], ["wheel_rr", false],
    ["WheelFrontL", true], ["WheelFrontR", true], ["WheelRearL", false], ["WheelRearR", false],
  ];
  const wheels = [];
  for (const [name, front] of names) {
    const pivot = root.getObjectByName(name);
    if (pivot) wheels.push({ pivot, wheel: pivot, front, radius: 0.33 });
  }
  return wheels;
}

function fitCar(root) {
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.z);
  const scale = 4.45 / Math.max(longest, 0.001);
  root.scale.setScalar(scale);
  box.setFromObject(root);
  root.position.y -= box.min.y;
  // Face +Z, matching the arcade heading.
  if (size.x > size.z) root.rotation.y = Math.PI / 2;
  const fitted = new THREE.Box3().setFromObject(root);
  const fittedSize = fitted.getSize(new THREE.Vector3());
  if (fittedSize.x > fittedSize.z) root.rotation.y += Math.PI / 2;
  return root;
}

function makeCar(color, index) {
  const template = carTemplates[index % carTemplates.length];
  const root = dressCar(cloneModel(template), color);
  const holder = new THREE.Group();
  holder.add(root);
  holder.userData.wheels = root.userData.wheels;
  holder.userData.brakes = root.userData.brakes;
  holder.userData.body = root;
  return holder;
}

function peakNoise(x, z) {
  const n = (px, pz) => {
    const s = Math.sin(px * 127.1 + pz * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = n(ix, iz);
  const b = n(ix + 1, iz);
  const c = n(ix, iz + 1);
  const d = n(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function peakFbm(x, z) {
  let v = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 5; i++) {
    v += (peakNoise(x * freq, z * freq) * 2 - 1) * amp;
    freq *= 2.07;
    amp *= 0.5;
  }
  return v;
}

function makePeaks(rockDiff, rockNor, rockRough, aerialDiff, aerialNor, grassDiff) {
  const geo = new THREE.PlaneGeometry(1280, 1080, quality === "high" ? 280 : 110, quality === "high" ? 236 : 92);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  // Sugarloaf and Dois Irmaos: steep granite walls, broken crowns, vegetated feet.
  const peaks = [
    [-268, -18, 348, 112, 0.32, 0.18],
    [-78, 42, 428, 128, 0.26, -0.12],
    [18, 96, 302, 76, 0.36, 0.22],
    [148, -4, 386, 120, 0.28, 0.08],
    [292, 86, 268, 98, 0.34, -0.16],
    [-168, 176, 246, 102, 0.38, 0.1],
    [52, 228, 214, 88, 0.4, -0.2],
    [236, 206, 192, 82, 0.42, 0.14],
  ];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    let h = 0;
    for (const [px, pz, ph, pr, sharp, skew] of peaks) {
      const dx = (x - px) / pr + skew * 0.15;
      const dz = (z - pz) / (pr * 0.66);
      const ang = Math.atan2(dz, dx);
      const warp = peakFbm(x * 0.01 + px, z * 0.011 + pz) * 0.28
        + Math.sin(ang * 4.0 + px * 0.03) * 0.06
        + Math.sin(ang * 9.0 - pz * 0.02) * 0.03;
      const r = Math.hypot(dx, dz) + warp;
      if (r >= 1.3) continue;
      const wall = Math.pow(Math.max(0, 1 - Math.min(r, 1)), sharp);
      const crown = Math.pow(Math.max(0, 1 - r * r), 0.5);
      const dome = ph * (wall * 0.62 + crown * 0.38);
      const shoulder = ph * 0.18 * Math.pow(Math.max(0, 1 - r / 1.3), 1.2);
      h = Math.max(h, dome + shoulder);
    }
    const ridge = Math.max(0, peakFbm(x * 0.006, z * 0.0054)) * 48;
    const gully = Math.abs(peakFbm(x * 0.016 + 8.0, z * 0.015)) * 36;
    const strata = Math.sin(x * 0.042 + peakFbm(x * 0.02, z * 0.018) * 2.6) * 9;
    const grit = peakFbm(x * 0.034, z * 0.031) * 16 + peakFbm(x * 0.1, z * 0.092) * 6.2;
    const mask = Math.min(1, h / 18);
    pos.setY(i, Math.max(0, h + (ridge - gully + strata + grit) * mask));
  }
  geo.computeVertexNormals();
  [rockDiff, rockNor, rockRough, aerialDiff, aerialNor, grassDiff].forEach((tex) => {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 1);
  });
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      rockMap: { value: rockDiff },
      rockNor: { value: rockNor },
      rockRough: { value: rockRough },
      aerialMap: { value: aerialDiff },
      aerialNor: { value: aerialNor },
      grassMap: { value: grassDiff },
      uSun: { value: sunDir },
      uSunColor: { value: new THREE.Color(0xffc089) },
      fogColor: { value: scene.fog.color },
      fogDensity: { value: scene.fog.density },
    },
    fog: false,
    vertexShader: `
      varying vec3 vPos;
      varying vec3 vNrm;
      varying float vFogDepth;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vPos = world.xyz;
        vNrm = normalize(mat3(modelMatrix) * normal);
        vec4 mv = viewMatrix * world;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform sampler2D rockMap;
      uniform sampler2D rockNor;
      uniform sampler2D rockRough;
      uniform sampler2D aerialMap;
      uniform sampler2D aerialNor;
      uniform sampler2D grassMap;
      uniform vec3 uSun;
      uniform vec3 uSunColor;
      uniform vec3 fogColor;
      uniform float fogDensity;
      varying vec3 vPos;
      varying vec3 vNrm;
      varying float vFogDepth;
      vec3 triplanar(sampler2D map, vec3 p, vec3 w, float scale) {
        vec3 x = texture2D(map, p.zy * scale).rgb;
        vec3 y = texture2D(map, p.xz * scale).rgb;
        vec3 z = texture2D(map, p.xy * scale).rgb;
        return x * w.x + y * w.y + z * w.z;
      }
      void main() {
        vec3 n = normalize(vNrm);
        vec3 w = pow(abs(n), vec3(4.0));
        w /= max(w.x + w.y + w.z, 0.0001);
        vec3 rock = triplanar(rockMap, vPos, w, 0.038);
        vec3 aerial = triplanar(aerialMap, vPos, w, 0.014);
        vec3 nTex = triplanar(rockNor, vPos, w, 0.046) * 2.0 - 1.0;
        vec3 nAir = triplanar(aerialNor, vPos, w, 0.016) * 2.0 - 1.0;
        n = normalize(n + vec3(nTex.x, nTex.z, nTex.y) * 0.95 + vec3(nAir.x, 0.0, nAir.z) * 0.55);
        float rough = triplanar(rockRough, vPos, w, 0.046).r;
        rock = mix(rock * vec3(1.04, 1.0, 0.94), aerial * vec3(1.06, 1.04, 0.94), 0.7);
        float slope = clamp(1.0 - n.y, 0.0, 1.0);
        float elev = vPos.y;
        float mottling = 0.5 + 0.5 * sin(vPos.x * 0.017 + vPos.z * 0.013) * sin(vPos.z * 0.011 - vPos.x * 0.009);
        float canopy = (1.0 - smoothstep(0.22, 0.62, slope)) * (1.0 - smoothstep(48.0, 210.0, elev));
        canopy = max(canopy, (1.0 - smoothstep(4.0, 150.0, elev)) * (1.0 - smoothstep(0.38, 0.78, slope)));
        canopy = max(canopy, (1.0 - smoothstep(0.4, 0.7, slope)) * mottling * 0.78);
        canopy *= clamp(0.42 + mottling * 0.85, 0.2, 1.0);
        vec3 grass = texture2D(grassMap, vPos.xz * 0.038).rgb;
        vec3 foliage = mix(vec3(0.14, 0.26, 0.09), grass * vec3(0.58, 0.88, 0.38), 0.72);
        foliage = mix(foliage, aerial * vec3(0.5, 0.74, 0.34), 0.32);
        vec3 albedo = mix(rock, foliage, clamp(canopy, 0.0, 1.0));
        float ndl = max(dot(n, normalize(uSun)), 0.0);
        float wrap = ndl * 0.7 + 0.22;
        float hemi = n.y * 0.28 + 0.24;
        float spec = pow(max(dot(reflect(-normalize(uSun), n), normalize(cameraPosition - vPos)), 0.0), mix(12.0, 36.0, 1.0 - rough));
        vec3 col = albedo * (vec3(0.34, 0.4, 0.46) * hemi + uSunColor * wrap * 1.55);
        col += uSunColor * spec * 0.12 * (1.0 - canopy);
        float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        col = mix(col, fogColor, clamp(fogFactor * 1.15, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(140, -8, 640);
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.userData.peakMat = mat;
  return mesh;
}

function oceanRibbon(halfInner, halfOuter, y, material, strips) {
  const pos = [];
  const shore = [];
  const idx = [];
  const n = samples.length;
  const cols = strips + 1;
  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    for (let c = 0; c < cols; c++) {
      const t = c / strips;
      const half = halfInner + (halfOuter - halfInner) * t;
      const p = s.p.clone().addScaledVector(s.side, half);
      pos.push(p.x, y, p.z);
      shore.push(1 - t);
    }
  }
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < strips; c++) {
      const a = i * cols + c;
      const b = a + cols;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("shore", new THREE.Float32BufferAttribute(shore, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = false;
  material.side = THREE.DoubleSide;
  return mesh;
}

function makeWater() {
  waterMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uEnv: { value: scene.background },
      uSun: { value: sunDir.clone() },
      uYaw: { value: skyYaw },
      uDeep: { value: new THREE.Color(0x042433) },
      uShore: { value: new THREE.Color(0x0c5c62) },
      fogColor: { value: scene.fog.color },
      fogDensity: { value: scene.fog.density },
    },
    fog: false,
    vertexShader: `
      uniform float uTime;
      attribute float shore;
      varying vec3 vWorld;
      varying vec3 vNrm;
      varying float vFogDepth;
      varying float vShore;
      void main() {
        vec3 p = position;
        float w1 = sin(p.x * 0.046 + uTime * 0.78) * 0.42;
        float w2 = sin(p.z * 0.033 - uTime * 0.58) * 0.3;
        float w3 = sin((p.x + p.z) * 0.074 + uTime * 1.2) * 0.16;
        float w4 = sin(p.x * 0.14 - p.z * 0.1 + uTime * 1.85) * 0.09;
        float shoreLift = shore * sin(p.x * 0.08 + p.z * 0.05 + uTime * 1.4) * 0.12;
        p.y += w1 + w2 + w3 + w4 + shoreLift;
        vec4 world = modelMatrix * vec4(p, 1.0);
        vWorld = world.xyz;
        vShore = shore;
        float dx = -0.046 * 0.28 * cos(p.x * 0.046 + uTime * 0.78) - 0.14 * 0.05 * cos(p.x * 0.14 - p.z * 0.1 + uTime * 1.85);
        float dz = -0.033 * 0.2 * cos(p.z * 0.033 - uTime * 0.58);
        vNrm = normalize(vec3(dx, 1.0, dz));
        vec4 mv = viewMatrix * world;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform sampler2D uEnv;
      uniform vec3 uSun;
      uniform vec3 uDeep;
      uniform vec3 uShore;
      uniform float uTime;
      uniform float uYaw;
      uniform vec3 fogColor;
      uniform float fogDensity;
      varying vec3 vWorld;
      varying vec3 vNrm;
      varying float vFogDepth;
      varying float vShore;
      vec3 rotateY(vec3 d, float a) {
        float c = cos(a); float s = sin(a);
        return vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
      }
      vec2 equirect(vec3 d) {
        return vec2(atan(d.z, d.x) / 6.2831853 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.1415926 + 0.5);
      }
      void main() {
        vec3 view = normalize(cameraPosition - vWorld);
        vec3 n = normalize(vNrm);
        float fres = pow(1.0 - max(dot(view, n), 0.0), 2.6);
        vec3 refl = reflect(-view, n);
        refl.y = abs(refl.y);
        vec3 env = texture2D(uEnv, equirect(rotateY(refl, -uYaw))).rgb;
        env = env / (env + vec3(1.35));
        env *= vec3(0.55, 0.64, 0.74);
        float shore = clamp(vShore, 0.0, 1.0);
        float depthTint = smoothstep(0.0, 0.78, shore);
        vec3 water = mix(uDeep, uShore, depthTint * 0.72);
        float sparkle = sin(vWorld.x * 1.7 + uTime * 2.2) * sin(vWorld.z * 1.3 - uTime * 1.6);
        float spec = pow(max(dot(reflect(-normalize(uSun), n), view), 0.0), 180.0);
        float foamBand = smoothstep(0.68, 0.96, shore);
        float foamWave = 0.45 + 0.55 * sin(vWorld.x * 0.22 + vWorld.z * 0.31 + uTime * 1.8);
        float foam = foamBand * foamWave * (0.55 + 0.45 * sin(vWorld.z * 0.9 + uTime * 2.4));
        vec3 col = mix(water, env, 0.08 + fres * 0.34);
        col += vec3(1.0, 0.84, 0.55) * spec * 2.4;
        col += vec3(0.22, 0.48, 0.52) * max(sparkle, 0.0) * 0.05 * (1.0 - shore);
        col = mix(col, vec3(0.82, 0.88, 0.86), clamp(foam, 0.0, 1.0) * 0.88);
        float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        col = mix(col, fogColor, clamp(fogFactor * 0.8, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const strips = quality === "high" ? 48 : 10;
  if (quality !== "high") {
    const simple = new THREE.MeshStandardMaterial({
      color: 0x0e5d72, roughness: 0.12, metalness: 0.58, envMapIntensity: 1.35,
    });
    return oceanRibbon(-(ROAD_HALF + 12.1), -(ROAD_HALF + 520), -0.3, simple, strips);
  }
  return oceanRibbon(-(ROAD_HALF + 12.1), -(ROAD_HALF + 560), -0.3, waterMat, strips);
}

function dressPalmMaterial(src) {
  const mat = src.clone();
  if (mat.alphaTest > 0 || mat.transparent || mat.alphaMap) {
    mat.transparent = false;
    mat.alphaTest = Math.max(mat.alphaTest || 0, 0.45);
    mat.depthWrite = true;
    mat.side = THREE.DoubleSide;
  }
  mat.envMapIntensity = 0.42;
  if (mat.color) mat.color.multiplyScalar(0.92);
  if (/frond|leaf/i.test(mat.name || "") && mat.color) mat.color.multiplyScalar(0.86);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = { value: 0 };
    mat.userData.shader = shader;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        float palmPhase = 0.0;
        #ifdef USE_INSTANCING
          palmPhase = instanceMatrix[3].x * 0.07 + instanceMatrix[3].z * 0.05;
        #endif
        float palmH = max(transformed.y, 0.0);
        float palmSway = sin(uTime * 1.18 + palmPhase + palmH * 1.6) * 0.055 * palmH;
        transformed.x += palmSway;
        transformed.z += palmSway * 0.52;`);
  };
  palmSwayMats.push(mat);
  return mat;
}

function collectPalmParts(root) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const material = Array.isArray(obj.material)
      ? obj.material.map(dressPalmMaterial)
      : dressPalmMaterial(obj.material);
    parts.push({ geo: obj.geometry, material, localMatrix: obj.matrixWorld.clone() });
  });
  return parts;
}

function instancePalmParts(parts, spots) {
  if (!spots.length) return;
  const dummy = new THREE.Object3D();
  const placed = new THREE.Matrix4();
  parts.forEach((part) => {
    const mesh = new THREE.InstancedMesh(part.geo, part.material, spots.length);
    spots.forEach((spot, i) => {
      dummy.position.set(spot.p.x, 0, spot.p.z);
      dummy.rotation.set(0.02 * ((i % 5) - 2), spot.yaw, 0.015 * ((i % 3) - 1));
      dummy.scale.setScalar(spot.scale);
      dummy.updateMatrix();
      placed.multiplyMatrices(dummy.matrix, part.localMatrix);
      mesh.setMatrixAt(i, placed);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    scene.add(mesh);
  });
}

function instancePalms(spots, coconutParts, royalParts) {
  instancePalmParts(coconutParts, spots.filter((spot) => spot.kind !== "royal"));
  instancePalmParts(royalParts, spots.filter((spot) => spot.kind === "royal"));
}

function facadeBox(spot, material) {
  const geo = new THREE.BoxGeometry(spot.sx, spot.sy, spot.sz);
  const uv = geo.attributes.uv;
  const tileW = spot.tile || 24;
  const tileH = spot.tile || 24;
  // BoxGeometry faces: +x, -x, +y, -y, +z, -z. Each face has 4 verts.
  const faceSize = [
    [spot.sz, spot.sy], [spot.sz, spot.sy],
    [spot.sx, spot.sz], [spot.sx, spot.sz],
    [spot.sx, spot.sy], [spot.sx, spot.sy],
  ];
  for (let f = 0; f < 6; f++) {
    const [fw, fh] = faceSize[f];
    const uScale = fw / tileW;
    const vScale = fh / tileH;
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * uScale, uv.getY(i) * vScale);
    }
  }
  uv.needsUpdate = true;
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.copy(spot.p);
  mesh.rotation.y = spot.yaw;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function makeBuildings(facades) {
  const colors = [0xf7f3ec, 0xefe4d4, 0xe4eef2, 0xf3ead8, 0xe7eee6, 0xf8f4ee, 0xe8ddd2, 0xd9e2de, 0xf1e6d6, 0xece3d8];
  const spots = [];
  const stride = quality === "high" ? 7 : 14;
  for (let i = 0; i < samples.length; i += stride) {
    const s = samples[i];
    const floors = 4 + Math.floor(hash(i * 3.1) * 22);
    const h = 3.15 * floors;
    const w = 11 + hash(i * 1.7) * 12;
    const d = 10 + hash(i * 2.3) * 8;
    const facade = facades[Math.floor(hash(i * 5.5) * facades.length) % facades.length];
    const p = s.p.clone().addScaledVector(s.side, ROAD_HALF + 15 + d * 0.5);
    spots.push({
      p: new THREE.Vector3(p.x, h / 2, p.z),
      yaw: Math.atan2(s.tan.x, s.tan.z),
      sx: w, sy: h, sz: d,
      facade,
      tile: facade.userData.tile,
      balconies: facade.userData.balconies,
      color: colors[Math.floor(hash(i * 2.8) * colors.length) % colors.length],
      floors,
    });
    if (quality === "high") {
      const floors2 = 6 + Math.floor(hash(i * 4.4) * 20);
      const h2 = 3.15 * floors2;
      const facade2 = facades[Math.floor(hash(i * 6.1) * facades.length) % facades.length];
      const p2 = s.p.clone().addScaledVector(s.side, ROAD_HALF + 30 + d);
      spots.push({
        p: new THREE.Vector3(p2.x, h2 / 2, p2.z),
        yaw: Math.atan2(s.tan.x, s.tan.z) + (hash(i) - 0.5) * 0.16,
        sx: w * 0.82, sy: h2, sz: d * 0.76,
        facade: facade2,
        tile: facade2.userData.tile,
        balconies: facade2.userData.balconies,
        color: colors[Math.floor(hash(i * 3.3) * colors.length) % colors.length],
        floors: floors2,
      });
    }
    if (quality === "high" && i % (stride * 2) === 0) {
      const floors3 = 14 + Math.floor(hash(i * 7.2) * 16);
      const h3 = 3.15 * floors3;
      const p3 = s.p.clone().addScaledVector(s.side, ROAD_HALF + 48 + d);
      spots.push({
        p: new THREE.Vector3(p3.x, h3 / 2, p3.z),
        yaw: Math.atan2(s.tan.x, s.tan.z) - 0.05,
        sx: w * 0.68, sy: h3, sz: d * 0.64,
        facade: facades[2],
        tile: facades[2].userData.tile,
        balconies: false,
        color: colors[(i + 3) % colors.length],
        floors: floors3,
      });
    }
    if (quality === "high" && i % stride === 0) {
      const floors4 = 10 + Math.floor(hash(i * 8.6) * 18);
      const h4 = 3.2 * floors4;
      const facade4 = facades[Math.floor(hash(i * 9.4) * facades.length) % facades.length];
      const p4 = s.p.clone().addScaledVector(s.side, ROAD_HALF + 68 + d * 0.4);
      spots.push({
        p: new THREE.Vector3(p4.x, h4 / 2, p4.z),
        yaw: Math.atan2(s.tan.x, s.tan.z) + (hash(i * 1.4) - 0.5) * 0.2,
        sx: 10 + hash(i * 2.1) * 8,
        sy: h4,
        sz: 9 + hash(i * 3.6) * 6,
        facade: facade4,
        tile: facade4.userData.tile,
        balconies: facade4.userData.balconies,
        color: colors[Math.floor(hash(i * 4.8) * colors.length) % colors.length],
        floors: floors4,
      });
    }
  }

  spots.forEach((spot) => {
    const mat = spot.facade.clone();
    mat.color = new THREE.Color(spot.color);
    if (mat.map) {
      mat.map = spot.facade.map;
      mat.normalMap = spot.facade.normalMap;
      mat.emissiveMap = spot.facade.emissiveMap;
    }
    scene.add(facadeBox(spot, mat));
  });

  const balconyMat = new THREE.MeshStandardMaterial({ color: 0xe8e0d4, roughness: 0.62, metalness: 0.04 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0x6f6a64, roughness: 0.35, metalness: 0.55 });
  const balconies = [];
  const rails = [];
  const roofs = [];
  const tanks = [];
  spots.forEach((spot) => {
    const street = new THREE.Vector3(-Math.cos(spot.yaw), 0, Math.sin(spot.yaw));
    if (spot.balconies) {
      const levels = Math.min(spot.floors - 1, quality === "high" ? 8 : 3);
      for (let f = 1; f <= levels; f += 1) {
        if (f % 2 === 0 && hash(spot.floors + f) < 0.35) continue;
        const y = (f / spot.floors) * spot.sy - spot.sy / 2 + 0.7;
        const base = new THREE.Vector3(spot.p.x, spot.p.y + y, spot.p.z).addScaledVector(street, spot.sz * 0.52);
        balconies.push({
          p: base,
          yaw: spot.yaw,
          sx: spot.sx * 0.72, sy: 0.12, sz: 1.15,
        });
        rails.push({
          p: base.clone().addScaledVector(street, 0.52).setY(base.y + 0.46),
          yaw: spot.yaw,
          sx: spot.sx * 0.72, sy: 0.78, sz: 0.05,
        });
      }
    }
    roofs.push({
      p: new THREE.Vector3(spot.p.x, spot.p.y + spot.sy / 2 + 0.22, spot.p.z),
      yaw: spot.yaw, sx: spot.sx * 1.02, sy: 0.28, sz: spot.sz * 1.02,
    });
    tanks.push({
      p: new THREE.Vector3(spot.p.x + Math.sin(spot.yaw) * 1.6, spot.p.y + spot.sy / 2 + 1.15, spot.p.z + Math.cos(spot.yaw) * 1.6),
      yaw: spot.yaw, sx: 1.7, sy: 1.45, sz: 1.7,
    });
    if (hash(spot.floors * 1.7) > 0.45) {
      tanks.push({
        p: new THREE.Vector3(spot.p.x - Math.sin(spot.yaw) * 2.1, spot.p.y + spot.sy / 2 + 0.85, spot.p.z - Math.cos(spot.yaw) * 2.1),
        yaw: spot.yaw, sx: 2.4, sy: 0.9, sz: 1.8,
      });
    }
  });
  scene.add(instanceBoxes(balconies, balconyMat, quality === "high"));
  scene.add(instanceBoxes(rails, railMat, false));
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x8a837c, roughness: 0.72, metalness: 0.08 });
  scene.add(instanceBoxes(roofs, roofMat, quality === "high"));
  const tankMat = new THREE.MeshStandardMaterial({ color: 0xb7b1a8, roughness: 0.45, metalness: 0.35 });
  scene.add(instanceBoxes(tanks, tankMat, quality === "high"));
}

function instanceBoxes(spots, material, cast) {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, Math.max(spots.length, 1));
  const dummy = new THREE.Object3D();
  spots.forEach((spot, i) => {
    dummy.position.copy(spot.p);
    dummy.rotation.set(0, spot.yaw || 0, 0);
    dummy.scale.set(spot.sx, spot.sy, spot.sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  mesh.count = spots.length;
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

function makeLamps(lampSpots) {
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 6.4, 8);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x2c2a28, roughness: 0.38, metalness: 0.62 });
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampSpots.length);
  const armGeo = new THREE.BoxGeometry(1.3, 0.07, 0.07);
  const arms = new THREE.InstancedMesh(armGeo, poleMat, lampSpots.length);
  const bulbGeo = new THREE.SphereGeometry(0.16, 10, 8);
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffe2b8, emissive: 0xffc27a, emissiveIntensity: 3.2, roughness: 0.3,
  });
  const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, lampSpots.length);
  const glowTex = makeGlowTexture();
  const glowMat = new THREE.SpriteMaterial({
    map: glowTex, color: 0xffc98a, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const dummy = new THREE.Object3D();
  lampSpots.forEach((spot, i) => {
    dummy.position.set(spot.p.x, 3.2, spot.p.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    dummy.position.y = 6.05;
    dummy.rotation.y = Math.atan2(spot.sample.side.x, spot.sample.side.z);
    dummy.updateMatrix();
    arms.setMatrixAt(i, dummy.matrix);
    dummy.position.set(spot.p.x - spot.sample.side.x * 0.7, 5.95, spot.p.z - spot.sample.side.z * 0.7);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    bulbs.setMatrixAt(i, dummy.matrix);
    if (quality === "high") {
      const sprite = new THREE.Sprite(glowMat);
      sprite.position.copy(dummy.position);
      sprite.scale.set(2.4, 2.4, 1);
      scene.add(sprite);
    }
  });
  poles.castShadow = quality === "high";
  scene.add(poles, arms, bulbs);
}

function makeGlowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grd.addColorStop(0, "rgba(255,220,160,0.95)");
  grd.addColorStop(0.4, "rgba(255,180,90,0.28)");
  grd.addColorStop(1, "rgba(255,160,60,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function facadeMaterial(diff, nor, emit, repeatY) {
  const map = diff.clone();
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1.4, repeatY);
  map.colorSpace = THREE.SRGBColorSpace;
  const normal = nor ? nor.clone() : null;
  if (normal) {
    normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
    normal.repeat.copy(map.repeat);
  }
  const emissiveMap = emit ? emit.clone() : map;
  if (emit) {
    emissiveMap.wrapS = emissiveMap.wrapT = THREE.RepeatWrapping;
    emissiveMap.repeat.copy(map.repeat);
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
  }
  map.repeat.set(1, 1);
  if (normal) normal.repeat.set(1, 1);
  if (emit) emissiveMap.repeat.set(1, 1);
  return new THREE.MeshStandardMaterial({
    map, normalMap: normal, emissive: 0xffc58a, emissiveMap, emissiveIntensity: emit ? 1.15 : 0.08,
    roughness: 0.58, metalness: 0.06, envMapIntensity: 0.85,
  });
}

async function buildWorld() {
  const [
    asphaltDiff, asphaltNor, asphaltRough, asphaltAo,
    sandDiff, sandNor, sandRough, sandAo,
    concreteDiff, concreteNor, concreteRough, concreteAo,
    graniteDiff, graniteNor, graniteRough,
    aerialDiff, aerialNor, aerialRough,
    grassDiff, mosaic, tirewear, bushTex,
    facadeA, facadeANor, facadeAEmit,
    facadeB, facadeBNor, facadeBEmit,
    facadeC, facadeCNor, facadeCEmit,
    facadeD, facadeDNor, facadeDEmit,
  ] = await Promise.all([
    loadTexture("assets/tex/asphalt_diff.webp", true),
    loadTexture("assets/tex/asphalt_nor.webp", false),
    loadTexture("assets/tex/asphalt_rough.webp", false),
    loadTexture("assets/tex/asphalt_ao.webp", false),
    loadTexture("assets/tex/sand_diff.webp", true),
    loadTexture("assets/tex/sand_nor.webp", false),
    loadTexture("assets/tex/sand_rough.webp", false),
    loadTexture("assets/tex/sand_ao.webp", false),
    loadTexture("assets/tex/concrete_diff.webp", true),
    loadTexture("assets/tex/concrete_nor.webp", false),
    loadTexture("assets/tex/concrete_rough.webp", false),
    loadTexture("assets/tex/concrete_ao.webp", false),
    loadTexture("assets/tex/granite_diff.webp", true),
    loadTexture("assets/tex/granite_nor.webp", false),
    loadTexture("assets/tex/granite_rough.webp", false),
    loadTexture("assets/tex/aerial_rock_diff.webp", true),
    loadTexture("assets/tex/aerial_rock_nor.webp", false),
    loadTexture("assets/tex/aerial_rock_rough.webp", false),
    loadTexture("assets/tex/grass_diff.webp", true),
    loadTexture("assets/tex/mosaic.webp", true),
    loadTexture("assets/tex/tirewear.webp", true),
    loadTexture("assets/tex/bush.webp", true),
    loadTexture("assets/tex/facade_a_diff.webp", true),
    loadTexture("assets/tex/facade_a_nor.webp", false),
    loadTexture("assets/tex/facade_a_emit.webp", true),
    loadTexture("assets/tex/facade_b_diff.webp", true),
    loadTexture("assets/tex/facade_b_nor.webp", false),
    loadTexture("assets/tex/facade_b_emit.webp", true),
    loadTexture("assets/tex/facade_c_diff.webp", true),
    loadTexture("assets/tex/facade_c_nor.webp", false),
    loadTexture("assets/tex/facade_c_emit.webp", true),
    loadTexture("assets/tex/facade_d_diff.webp", true),
    loadTexture("assets/tex/facade_d_nor.webp", false),
    loadTexture("assets/tex/facade_d_emit.webp", true),
  ]);

  const hdr = await new RGBELoader().loadAsync(asset("assets/hdr/qwantani_sunset_puresky_1k.hdr"));
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  envMap = pmrem.fromEquirectangular(hdr).texture;
  scene.environment = envMap;
  scene.background = hdr;
  scene.backgroundIntensity = 0.2;
  scene.environmentIntensity = 1.02;
  pmrem.dispose();

  const loader = makeLoader();
  const [coupe, concept, coconut, royal] = await Promise.all([
    loader.loadAsync(asset("assets/models/coupe.glb")),
    loader.loadAsync(asset("assets/models/concept.glb")),
    loader.loadAsync(asset("assets/models/palm_coconut.glb")),
    loader.loadAsync(asset("assets/models/palm_royal.glb")),
  ]);
  carTemplates = [fitCar(coupe.scene), fitCar(concept.scene)];
  palmSwayMats = [];
  const coconutParts = collectPalmParts(coconut.scene);
  const royalParts = collectPalmParts(royal.scene);

  // Qwantani sunset sun, rotated so the low sun sits over the ocean
  // and rakes warm light across the boulevard.
  skyYaw = 3.55;
  scene.backgroundRotation.y = skyYaw;
  scene.environmentRotation.y = skyYaw;
  scene.backgroundIntensity = 0.2;
  scene.environmentIntensity = 1.02;
  sunDir.set(0.804, 0.107, 0.585).applyAxisAngle(new THREE.Vector3(0, 1, 0), skyYaw).normalize();
  if (waterMat) {
    waterMat.uniforms.uYaw.value = skyYaw;
    waterMat.uniforms.uSun.value.copy(sunDir);
    waterMat.uniforms.uEnv.value = scene.background;
  }

  curve = makeCurve();
  trackLength = curve.getLength();
  samples = sampleTrack(quality === "high" ? 560 : 320);

  const asphalt = pbr(asphaltDiff, asphaltNor, asphaltRough, asphaltAo, 5.2, { color: 0x9a958e, roughness: 0.72, envMapIntensity: 0.55 });
  scene.add(ribbon(-ROAD_HALF, ROAD_HALF, 0.03, asphalt));

  const wear = new THREE.MeshStandardMaterial({
    map: tirewear, transparent: true, opacity: 0.72, roughness: 0.78, depthWrite: false,
  });
  tirewear.wrapS = tirewear.wrapT = THREE.RepeatWrapping;
  tirewear.repeat.set(0.18, 0.08);
  const wearMesh = ribbon(-3.6, 3.6, 0.038, wear, 1);
  scene.add(wearMesh);

  mosaic.wrapS = mosaic.wrapT = THREE.RepeatWrapping;
  mosaic.repeat.set(1, 1);
  const walk = new THREE.MeshStandardMaterial({
    map: mosaic, roughness: 0.78, metalness: 0.02, envMapIntensity: 0.38,
  });
  scene.add(promenade(ROAD_HALF, ROAD_HALF + 3.6, 0.12, walk));
  scene.add(promenade(-(ROAD_HALF + 4.4), -ROAD_HALF, 0.12, walk));

  const sand = pbr(sandDiff, sandNor, sandRough, sandAo, 5.5);
  scene.add(ribbon(-(ROAD_HALF + 12.4), -(ROAD_HALF + 4.2), -0.08, sand));

  const grass = pbr(grassDiff, concreteNor, concreteRough, concreteAo, 3.2, { color: 0xb7d27a });
  scene.add(ribbon(ROAD_HALF + 3.5, ROAD_HALF + 7.6, 0.04, grass));
  scene.add(ribbon(-(ROAD_HALF + 7.2), -(ROAD_HALF + 4.3), 0.02, grass));

  const curbMat = new THREE.MeshStandardMaterial({ color: 0xd8d1c6, roughness: 0.68, envMapIntensity: 0.3 });
  scene.add(ribbon(ROAD_HALF - 0.28, ROAD_HALF + 0.08, 0.13, curbMat));
  scene.add(ribbon(-(ROAD_HALF + 0.08), -(ROAD_HALF - 0.28), 0.13, curbMat));

  const dashMat = new THREE.MeshStandardMaterial({ color: 0xe8e0d2, roughness: 0.62 });
  const dashes = [];
  for (let d = 0; d < trackLength; d += 8) {
    const s = samples[Math.floor((d / trackLength) * samples.length) % samples.length];
    const worn = 0.72 + hash(d) * 0.28;
    dashes.push({
      p: new THREE.Vector3(s.p.x, 0.055, s.p.z),
      yaw: Math.atan2(s.tan.x, s.tan.z),
      sx: 0.15, sy: 0.018, sz: 3.0 * worn,
    });
  }
  scene.add(instanceBoxes(dashes, dashMat, false));
  const edgeMat = new THREE.MeshStandardMaterial({ color: 0xddd4c4, roughness: 0.7 });
  scene.add(ribbon(ROAD_HALF - 0.42, ROAD_HALF - 0.28, 0.048, edgeMat));
  scene.add(ribbon(-(ROAD_HALF - 0.28), -(ROAD_HALF - 0.42), 0.048, edgeMat));

  scene.add(makeWater());

  const inland = new THREE.Mesh(
    new THREE.PlaneGeometry(900, 1600),
    pbr(grassDiff, aerialNor, aerialRough, concreteAo, 7, { color: 0x7eae58 }),
  );
  inland.rotation.x = -Math.PI / 2;
  inland.position.set(520, -0.18, 200);
  inland.receiveShadow = true;
  scene.add(inland);

  scene.add(makePeaks(graniteDiff, graniteNor, graniteRough, aerialDiff, aerialNor, grassDiff));

  const palmStride = quality === "high" ? 5 : 10;
  const palmSpots = [];
  const lampSpots = [];
  const bushSpots = [];
  for (let i = 0; i < samples.length; i += palmStride) {
    const s = samples[i];
    const royalHere = quality === "high" && i % (palmStride * 3) === 0;
    palmSpots.push({
      p: s.p.clone().addScaledVector(s.side, -(ROAD_HALF + 7.6)),
      yaw: i * 0.73,
      scale: royalHere ? 0.88 + hash(i) * 0.16 : 1.02 + hash(i) * 0.28,
      kind: royalHere ? "royal" : "coconut",
    });
    if (quality === "high" && i % (palmStride * 2) === 0) {
      palmSpots.push({
        p: s.p.clone().addScaledVector(s.side, -(ROAD_HALF + 11.2)),
        yaw: i * 1.17,
        scale: 0.9 + hash(i + 9) * 0.2,
        kind: "coconut",
      });
    }
    if (quality === "high" && i % (palmStride * 4) === 0) {
      palmSpots.push({
        p: s.p.clone().addScaledVector(s.side, ROAD_HALF + 6.8),
        yaw: i * 0.51,
        scale: 0.8 + hash(i + 3) * 0.12,
        kind: "royal",
      });
    }
  }
  for (let i = 0; i < samples.length; i += quality === "high" ? 9 : 15) {
    const s = samples[i];
    lampSpots.push({ sample: s, p: s.p.clone().addScaledVector(s.side, ROAD_HALF + 1.85) });
  }
  for (let i = 0; i < samples.length; i += quality === "high" ? 5 : 9) {
    const s = samples[i];
    bushSpots.push({
      p: s.p.clone().addScaledVector(s.side, ROAD_HALF + 4.6),
      yaw: i * 0.4,
      scale: 0.8 + hash(i * 2.2) * 0.5,
    });
  }

  instancePalms(palmSpots, coconutParts, royalParts);
  makeLamps(lampSpots);

  bushTex.wrapS = bushTex.wrapT = THREE.ClampToEdgeWrapping;
  const bushMat = new THREE.MeshStandardMaterial({
    map: bushTex, alphaTest: 0.3, side: THREE.DoubleSide, roughness: 0.82, color: 0xd5e0a4,
  });
  const bushGeo = new THREE.PlaneGeometry(2.1, 1.7);
  bushGeo.translate(0, 0.65, 0);
  const bushes = new THREE.InstancedMesh(bushGeo, bushMat, bushSpots.length * 2);
  const dummy = new THREE.Object3D();
  bushSpots.forEach((spot, i) => {
    for (let k = 0; k < 2; k++) {
      dummy.position.set(spot.p.x, 0.02, spot.p.z);
      dummy.rotation.set(0, spot.yaw + k * 1.2, 0);
      dummy.scale.setScalar(spot.scale);
      dummy.updateMatrix();
      bushes.setMatrixAt(i * 2 + k, dummy.matrix);
    }
  });
  bushes.castShadow = quality === "high";
  scene.add(bushes);

  const facadeModern = facadeMaterial(facadeD, facadeDNor, facadeDEmit, 1);
  facadeModern.userData.tile = 25.2;
  facadeModern.userData.balconies = true;
  const facadeOffice = facadeMaterial(facadeB, facadeBNor, facadeBEmit, 1);
  facadeOffice.userData.tile = 27;
  facadeOffice.userData.balconies = true;
  const facadeGlass = facadeMaterial(facadeC, facadeCNor, facadeCEmit, 1);
  facadeGlass.userData.tile = 28.8;
  facadeGlass.userData.balconies = false;
  facadeGlass.metalness = 0.28;
  facadeGlass.roughness = 0.22;
  const facadeWarm = facadeMaterial(facadeA, facadeANor, facadeAEmit, 1);
  facadeWarm.userData.tile = 22;
  facadeWarm.userData.balconies = true;
  makeBuildings([facadeModern, facadeOffice, facadeGlass, facadeWarm]);

  const wallMat = new THREE.MeshStandardMaterial({
    map: concreteDiff, normalMap: concreteNor, roughnessMap: concreteRough,
    color: 0xe8e2d8, roughness: 0.74, metalness: 0.04, envMapIntensity: 0.4,
  });
  concreteDiff.wrapS = concreteDiff.wrapT = THREE.RepeatWrapping;
  const railMat = new THREE.MeshStandardMaterial({ color: 0x6f6a64, roughness: 0.32, metalness: 0.72, envMapIntensity: 0.8 });
  const walls = [];
  const rails = [];
  const span = trackLength / samples.length + 0.15;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const inlandWall = s.p.clone().addScaledVector(s.side, ROAD_HALF + 0.55);
    walls.push({
      p: new THREE.Vector3(inlandWall.x, 0.38, inlandWall.z),
      yaw: Math.atan2(s.tan.x, s.tan.z),
      sx: 0.38, sy: 0.76, sz: span,
    });
    rails.push({
      p: new THREE.Vector3(inlandWall.x, 0.86, inlandWall.z),
      yaw: Math.atan2(s.tan.x, s.tan.z),
      sx: 0.08, sy: 0.08, sz: span,
    });
    const seaCurb = s.p.clone().addScaledVector(s.side, -(ROAD_HALF + 0.42));
    walls.push({
      p: new THREE.Vector3(seaCurb.x, 0.16, seaCurb.z),
      yaw: Math.atan2(s.tan.x, s.tan.z),
      sx: 0.28, sy: 0.28, sz: span,
    });
  }
  scene.add(instanceBoxes(walls, wallMat, quality === "high"));
  scene.add(instanceBoxes(rails, railMat, false));

  sun = new THREE.DirectionalLight(0xffc48a, 2.85);
  sun.castShadow = true;
  const shadow = quality === "high" ? 4096 : 1024;
  sun.shadow.mapSize.set(shadow, shadow);
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 340;
  sun.shadow.camera.left = -90;
  sun.shadow.camera.right = 90;
  sun.shadow.camera.top = 90;
  sun.shadow.camera.bottom = -90;
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.035;
  sun.shadow.radius = 2.4;
  scene.add(sun);
  scene.add(sun.target);
  scene.add(new THREE.HemisphereLight(0xffe0b8, 0x2a4038, 0.34));
  scene.add(new THREE.AmbientLight(0xffe6c8, 0.06));

  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  if (quality === "high") {
    bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.06, 0.22, 0.92);
    composer.addPass(bloom);
    speedBlur = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null },
        uAmount: { value: 0 },
      },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform float uAmount;
        varying vec2 vUv;
        void main() {
          vec2 dir = vUv - vec2(0.5);
          vec4 col = vec4(0.0);
          float weight = 0.0;
          for (int i = 0; i < 6; i++) {
            float t = float(i) / 5.0;
            float w = 1.0 - t * 0.55;
            col += texture2D(tDiffuse, vUv - dir * uAmount * t) * w;
            weight += w;
          }
          gl_FragColor = col / weight;
        }
      `,
    });
    composer.addPass(speedBlur);
  }
  composer.addPass(new OutputPass());
}

function spawnCars() {
  for (const car of cars) scene.remove(car.mesh);
  cars.length = 0;
  for (let i = 0; i < 7; i++) {
    const mesh = makeCar(CAR_COLORS[i], i);
    scene.add(mesh);
    const lane = (i % 2 === 0 ? -1 : 1) * 2.5;
    const back = 6 + Math.floor(i / 2) * 7.2;
    cars.push({
      mesh, player: i === 0, name: i === 0 ? "You" : `Rival ${i}`,
      x: 0, z: 0, heading: 0, speed: 0, slip: 0, steer: 0,
      nitro: 0.45, lap: 0, progress: 0, lastT: 0, armed: false,
      finished: false, finishTime: 0, lane, back, skill: 0.86 + (i % 5) * 0.025, rubber: 1,
      braking: false,
    });
    gridCar(cars[i]);
  }
}

function gridCar(car) {
  const t = ((-car.back / trackLength) % 1 + 1) % 1;
  const p = curve.getPointAt(t);
  const tan = curve.getTangentAt(t).setY(0).normalize();
  const side = new THREE.Vector3(tan.z, 0, -tan.x);
  car.x = p.x + side.x * car.lane;
  car.z = p.z + side.z * car.lane;
  car.heading = Math.atan2(tan.x, tan.z);
  car.speed = 0;
  car.slip = 0;
  car.lap = 0;
  car.progress = 0;
  car.lastT = t;
  car.armed = false;
  car.finished = false;
  car.finishTime = 0;
  syncMesh(car, 0);
}

function syncMesh(car, dt) {
  car.mesh.position.set(car.x, 0, car.z);
  car.mesh.rotation.y = car.heading;
  const wheels = car.mesh.userData.wheels || [];
  for (const w of wheels) {
    w.wheel.rotateX((car.speed * dt) / (w.radius || 0.33));
    if (w.front) w.pivot.rotation.y = car.steer * 0.42;
  }
  const brakes = car.mesh.userData.brakes || [];
  for (const mat of brakes) mat.emissiveIntensity = car.braking ? 2.4 : 0.4;
}

function inputState() {
  const left = keys.has("ArrowLeft") || keys.has("a") || keys.has("A") || touch.left;
  const right = keys.has("ArrowRight") || keys.has("d") || keys.has("D") || touch.right;
  const gas = keys.has("ArrowUp") || keys.has("w") || keys.has("W") || touch.gas;
  const brake = keys.has("ArrowDown") || keys.has("s") || keys.has("S") || touch.brake;
  const nitro = keys.has("Shift") || touch.nitro;
  const drift = keys.has(" ") || touch.drift;
  return { steer: (right ? 1 : 0) - (left ? 1 : 0), gas, brake, nitro, drift };
}

function drive(car, dt, control) {
  const pace = car.player ? 1 : (car.rubber || 1);
  const maxSpeed = car.player ? 62 : 54 * car.skill * pace;
  const grip = control.drift ? 1.6 : 6.4;
  const steerLimit = 0.55 / (1 + car.speed * 0.028);
  car.steer += ((control.steer * steerLimit) - car.steer) * Math.min(1, dt * 8);
  let accel = 0;
  if (control.gas) accel += 16;
  if (control.brake) accel -= car.speed > 1 ? 28 : 8;
  if (!control.gas && !control.brake) accel -= 4.5;
  const boosting = control.nitro && car.nitro > 0.02 && car.speed > 8;
  if (boosting) {
    accel += 18;
    car.nitro = Math.max(0, car.nitro - dt * 0.28);
  }
  car.speed = THREE.MathUtils.clamp(car.speed + accel * dt, 0, boosting ? maxSpeed + 14 : maxSpeed);
  car.braking = !!control.brake;
  const yaw = car.steer * car.speed * (control.drift ? 0.085 : 0.055);
  car.heading += yaw * dt * 3.2;
  car.slip += (yaw * car.speed * 0.15 - car.slip) * Math.min(1, dt * grip);
  const fx = Math.sin(car.heading);
  const fz = Math.cos(car.heading);
  const rx = Math.cos(car.heading);
  const rz = -Math.sin(car.heading);
  car.x += (fx * car.speed + rx * car.slip) * dt;
  car.z += (fz * car.speed + rz * car.slip) * dt;

  const hit = nearestSample(car.x, car.z);
  const limit = ROAD_HALF - 1.15;
  if (hit.dist > limit) {
    const push = hit.dist - limit;
    const nx = (car.x - hit.sample.p.x) / (hit.dist || 1);
    const nz = (car.z - hit.sample.p.z) / (hit.dist || 1);
    car.x -= nx * push;
    car.z -= nz * push;
    car.speed *= 0.9;
    car.slip *= 0.4;
  }

  const t = hit.index / samples.length;
  if (t > 0.18 && t < 0.82) car.armed = true;
  if (car.armed && car.lastT > 0.9 && t < 0.1 && car.speed > 4) {
    car.armed = false;
    const lapTime = lapClock;
    if (car.player && car.lap > 0) {
      if (!bestLap || lapTime < bestLap) {
        bestLap = lapTime;
        writeBest(bestLap);
      }
    }
    car.lap += 1;
    if (car.player) lapClock = 0;
    if (car.lap >= LAPS && !car.finished) {
      car.finished = true;
      car.finishTime = raceTime;
    }
  }
  car.lastT = t;
  car.progress = car.lap + t;

  if (Math.abs(car.slip) > 2.2 || control.drift) car.nitro = Math.min(1, car.nitro + dt * 0.08);
  syncMesh(car, dt);
  return { boosting, slip: Math.abs(car.slip) };
}

function aiControl(car) {
  const look = (car.lastT + 0.02 + car.speed * 0.00028) % 1;
  const target = curve.getPointAt(look);
  const tan = curve.getTangentAt(look).setY(0).normalize();
  const side = new THREE.Vector3(tan.z, 0, -tan.x);
  let lane = car.lane * 0.4;
  const ahead = cars.find((other) => other !== car && other.progress > car.progress && other.progress - car.progress < 0.035);
  if (ahead) lane = ahead.lane > 0 ? -2.8 : 2.8;
  const aimX = target.x + side.x * lane;
  const aimZ = target.z + side.z * lane;
  const desired = Math.atan2(aimX - car.x, aimZ - car.z);
  let diff = desired - car.heading;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const player = cars[0];
  let rubber = 1;
  if (player.progress - car.progress > 0.08) rubber = 1.08;
  if (car.progress - player.progress > 0.12) rubber = 0.94;
  car.rubber = rubber;
  const bend = Math.abs(diff);
  return {
    steer: THREE.MathUtils.clamp(diff * 1.8, -1, 1),
    gas: bend < 0.55,
    brake: bend > 0.7 && car.speed > 28,
    nitro: car.nitro > 0.55 && bend < 0.12 && car.speed > 30,
    drift: bend > 0.85 && car.speed > 26,
  };
}

function bumpCars() {
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i];
      const b = cars[j];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.01 && d < 3.3) {
        const push = (3.3 - d) * 0.5;
        const nx = dx / d;
        const nz = dz / d;
        a.x -= nx * push;
        a.z -= nz * push;
        b.x += nx * push;
        b.z += nz * push;
        const closing = (a.speed - b.speed) * 0.15;
        a.speed = Math.max(0, a.speed - Math.abs(closing));
        b.speed = Math.max(0, b.speed - Math.abs(closing) * 0.6);
      }
    }
  }
}

function standings() {
  return cars.slice().sort((a, b) => b.progress - a.progress || a.finishTime - b.finishTime);
}

function followSun(x, z) {
  if (!sun) return;
  sun.target.position.set(x, 0, z);
  sun.position.set(x + sunDir.x * 160, Math.max(22, sunDir.y * 160), z + sunDir.z * 160);
}

function updateCamera(dt) {
  const car = cars[0];
  if (!car) return;
  const speed = car.speed || 0;
  const wantFov = mode === "race" ? 56 + Math.min(16, speed * 0.2) : 54;
  camera.fov += (wantFov - camera.fov) * Math.min(1, dt * 3);
  camera.updateProjectionMatrix();
  const vignette = $("speedfx");
  if (vignette) vignette.style.opacity = String(mode === "race" ? Math.min(0.38, speed / 110) : 0);
  if (speedBlur) speedBlur.uniforms.uAmount.value = mode === "race" ? Math.min(0.018, Math.max(0, speed - 18) * 0.00028) : 0;

  if (mode === "title") {
    const t = performance.now() * 0.00004;
    camera.position.set(7.4 + Math.sin(t) * 0.8, 3.35, -22.5 + Math.cos(t) * 0.6);
    camera.lookAt(-10.5, 2.4, 46);
    followSun(0, 20);
    return;
  }
  const fx = Math.sin(car.heading);
  const fz = Math.cos(car.heading);
  const side = new THREE.Vector3(fz, 0, -fx);
  if (mode === "countdown") {
    camera.position.set(car.x - fx * 6.6, 1.12, car.z - fz * 6.6);
    camera.lookAt(car.x + fx * 15 - side.x * 1.6, 0.78, car.z + fz * 15 - side.z * 1.6);
    followSun(car.x, car.z);
    return;
  }
  if (mode === "closeup") {
    camera.position.set(car.x - fx * 4.6 + side.x * 3.4, 1.35, car.z - fz * 4.6 + side.z * 3.4);
    camera.lookAt(car.x + fx * 0.4, 0.7, car.z + fz * 0.4);
    followSun(car.x, car.z);
    return;
  }
  const back = 5.15 + Math.min(1.2, speed * 0.012);
  const want = new THREE.Vector3(car.x - fx * back + side.x * 0.55, 1.22, car.z - fz * back + side.z * 0.55);
  camera.position.lerp(want, 1 - Math.pow(0.0008, dt));
  camera.lookAt(car.x + fx * 13 - side.x * 2.2, 0.82, car.z + fz * 13 - side.z * 2.2);
  followSun(car.x, car.z);
}

function drawMap() {
  const c = $("map");
  const g = c.getContext("2d");
  g.clearRect(0, 0, c.width, c.height);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const s of samples) {
    minX = Math.min(minX, s.p.x); maxX = Math.max(maxX, s.p.x);
    minZ = Math.min(minZ, s.p.z); maxZ = Math.max(maxZ, s.p.z);
  }
  const span = Math.max(maxX - minX, maxZ - minZ, 1);
  const scale = 128 / span;
  const ox = (168 - (maxX - minX) * scale) / 2;
  const oy = (168 - (maxZ - minZ) * scale) / 2;
  const mapX = (x) => ox + (x - minX) * scale;
  const mapY = (z) => 168 - oy - (z - minZ) * scale;
  g.strokeStyle = "rgba(246,239,228,0.92)";
  g.lineWidth = 3;
  g.beginPath();
  samples.forEach((s, i) => {
    if (i === 0) g.moveTo(mapX(s.p.x), mapY(s.p.z));
    else g.lineTo(mapX(s.p.x), mapY(s.p.z));
  });
  g.closePath();
  g.stroke();
  for (const car of cars) {
    g.fillStyle = car.player ? "#ff7a45" : "#f6efe4";
    g.beginPath();
    g.arc(mapX(car.x), mapY(car.z), car.player ? 4.2 : 3, 0, Math.PI * 2);
    g.fill();
  }
}

function paintHud() {
  if (mode === "title") return;
  const order = standings();
  const place = order.indexOf(cars[0]) + 1;
  $("place").textContent = `${place} / ${cars.length}`;
  $("lap").textContent = `${Math.min(LAPS, cars[0].lap + 1)} / ${LAPS}`;
  $("clock").textContent = formatTime(raceTime);
  $("speed").textContent = String(Math.round(cars[0].speed * 3.6));
  $("nitro").style.width = `${Math.round(cars[0].nitro * 100)}%`;
  $("best").textContent = bestLap ? `Best lap ${formatTime(bestLap)}` : "Best lap —";
  drawMap();
}

function showResults() {
  mode = "results";
  const order = standings();
  const place = order.indexOf(cars[0]) + 1;
  $("hud").hidden = true;
  $("touch").hidden = true;
  $("results").hidden = false;
  $("result-place").textContent = ordinal(place);
  $("result-time").textContent = `Race ${formatTime(cars[0].finishTime || raceTime)} · best lap ${formatTime(bestLap)}`;
  $("board").innerHTML = order.map((car) => `<li>${car.name} · ${car.finished ? formatTime(car.finishTime) : "on track"}</li>`).join("");
  hushEngine(true);
}

function beginRace() {
  $("title").hidden = true;
  $("results").hidden = true;
  $("hud").hidden = false;
  $("touch").hidden = false;
  $("load").hidden = true;
  spawnCars();
  mode = "countdown";
  countdown = 3.2;
  raceTime = 0;
  lapClock = 0;
  $("count").hidden = false;
  unlockAudio();
}

function ensureAudio() {
  if (audio) return audio;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx();
  const master = ctx.createGain();
  master.gain.value = 0.0001;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.ratio.value = 3;
  master.connect(comp);
  comp.connect(ctx.destination);
  const engine = ctx.createOscillator();
  engine.type = "sawtooth";
  const engineFilter = ctx.createBiquadFilter();
  engineFilter.type = "lowpass";
  engineFilter.frequency.value = 700;
  const engineGain = ctx.createGain();
  engineGain.gain.value = 0.0001;
  engine.connect(engineFilter);
  engineFilter.connect(engineGain);
  engineGain.connect(master);
  engine.start();
  const noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  let acc = 0;
  for (let i = 0; i < data.length; i++) {
    acc += ((Math.random() * 2 - 1) - acc) * 0.08;
    data[i] = acc;
  }
  function loopNoise(filterFreq) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = filterFreq;
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start();
    return gain;
  }
  audio = {
    ctx, master, engine, engineGain, engineFilter,
    squeal: loopNoise(1800),
    nitro: loopNoise(600),
    crowd: loopNoise(400),
    music: null,
  };
  return audio;
}

function unlockAudio() {
  const a = ensureAudio();
  if (!a) return;
  if (a.ctx.state === "suspended") a.ctx.resume().catch(() => {});
  const now = a.ctx.currentTime;
  a.master.gain.cancelScheduledValues(now);
  a.master.gain.setTargetAtTime(soundOn ? 0.7 : 0.0001, now, 0.05);
}

function setGain(param, value) {
  if (!audio) return;
  param.setTargetAtTime(Math.max(0.0001, value), audio.ctx.currentTime, 0.04);
}

function hushEngine(stop) {
  if (!audio) return;
  setGain(audio.engineGain.gain, stop ? 0.0001 : 0.03);
  setGain(audio.squeal.gain, 0.0001);
  setGain(audio.nitro.gain, 0.0001);
}

function tickAudio(car, boosting, slip) {
  if (!audio || !soundOn) return;
  const rpm = 0.25 + Math.min(1, car.speed / 62) * 0.75;
  audio.engine.frequency.setTargetAtTime(48 + rpm * 160, audio.ctx.currentTime, 0.05);
  audio.engineFilter.frequency.setTargetAtTime(400 + rpm * 900, audio.ctx.currentTime, 0.08);
  setGain(audio.engineGain.gain, mode === "race" ? 0.035 + rpm * 0.03 : 0.0001);
  setGain(audio.squeal.gain, slip > 2.4 ? 0.05 : 0.0001);
  setGain(audio.nitro.gain, boosting ? 0.06 : 0.0001);
  setGain(audio.crowd.gain, mode === "race" || mode === "countdown" ? 0.025 : 0.0001);
  if (musicOn && !audio.music) startMusic();
  if (audio.music) setGain(audio.music.gain, musicOn && soundOn ? 0.045 : 0.0001);
}

function startMusic() {
  if (!audio || audio.music) return;
  const ctx = audio.ctx;
  const gain = ctx.createGain();
  gain.gain.value = 0.0001;
  gain.connect(audio.master);
  const notes = [196, 247, 294, 330, 294, 247];
  let step = 0;
  const osc = ctx.createOscillator();
  osc.type = "triangle";
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 900;
  osc.connect(filter);
  filter.connect(gain);
  osc.frequency.value = notes[0];
  osc.start();
  audio.music = { gain, osc };
  const tick = () => {
    if (!audio || !audio.music) return;
    step = (step + 1) % notes.length;
    osc.frequency.setTargetAtTime(notes[step], ctx.currentTime, 0.03);
    audio.music.timer = setTimeout(tick, 420);
  };
  audio.music.timer = setTimeout(tick, 420);
}

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const ratio = Math.min(window.devicePixelRatio || 1, quality === "high" ? 1.15 : 1);
  renderer.setPixelRatio(ratio);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (composer) composer.setSize(w, h);
  if (bloom) bloom.setSize(w, h);
}

function frame(now) {
  const wall = Math.max(0, (now - last) / 1000);
  const dt = Math.min(0.05, wall);
  last = now;
  clock.t += dt;
  fpsFrames += 1;
  fpsClock += wall;
  if (fpsClock >= 0.5) {
    fps = fpsFrames / fpsClock;
    fpsFrames = 0;
    fpsClock = 0;
  }
  if (waterMat) waterMat.uniforms.uTime.value = clock.t;
  for (const mat of palmSwayMats) {
    if (mat.userData.shader) mat.userData.shader.uniforms.uTime.value = clock.t;
  }

  if (mode === "countdown") {
    countdown -= dt;
    $("count").hidden = false;
    $("count").textContent = countdown > 0.4 ? String(Math.ceil(countdown - 0.4)) : "GO";
    if (countdown <= 0) {
      mode = "race";
      $("count").hidden = true;
    }
  }

  let boosting = false;
  let slip = 0;
  if (mode === "race") {
    raceTime += dt;
    lapClock += dt;
    const playerDrive = drive(cars[0], dt, inputState());
    boosting = playerDrive.boosting;
    slip = playerDrive.slip;
    for (let i = 1; i < cars.length; i++) {
      if (!cars[i].finished) drive(cars[i], dt, aiControl(cars[i]));
    }
    bumpCars();
    const draft = cars.some((other) => other !== cars[0] && Math.hypot(other.x - cars[0].x, other.z - cars[0].z) < 14 && other.progress > cars[0].progress);
    if (draft) cars[0].nitro = Math.min(1, cars[0].nitro + dt * 0.12);
    if (cars[0].finished) showResults();
  } else if (mode === "countdown" || mode === "results" || mode === "closeup") {
    for (const car of cars) syncMesh(car, dt);
  }

  if (cars[0]) tickAudio(cars[0], boosting, slip);
  updateCamera(dt);
  paintHud();
  if (composer) composer.render();
  else renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

function bind() {
  window.addEventListener("keydown", (event) => {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(event.key)) event.preventDefault();
    keys.add(event.key);
  });
  window.addEventListener("keyup", (event) => keys.delete(event.key));
  window.addEventListener("resize", resize);
  $("start").addEventListener("click", beginRace);
  $("again").addEventListener("click", beginRace);
  $("quality").addEventListener("click", () => {
    quality = quality === "high" ? "low" : "high";
    try { localStorage.setItem("coastline-quality", quality); } catch (err) { /* private mode */ }
    $("quality").textContent = `Quality: ${quality}`;
    location.reload();
  });
  $("sound").addEventListener("click", () => {
    soundOn = !soundOn;
    $("sound").textContent = soundOn ? "Sound on" : "Sound off";
    unlockAudio();
  });
  $("music").addEventListener("click", () => {
    musicOn = !musicOn;
    $("music").textContent = musicOn ? "Music on" : "Music off";
    unlockAudio();
  });
  for (const button of $("touch").querySelectorAll("button")) {
    const name = button.dataset.hold;
    const set = (on) => { touch[name] = on; };
    button.addEventListener("pointerdown", (event) => { event.preventDefault(); set(true); });
    button.addEventListener("pointerup", () => set(false));
    button.addEventListener("pointerleave", () => set(false));
  }
}

function placeCar(car, t, lane) {
  const tt = ((t % 1) + 1) % 1;
  const p = curve.getPointAt(tt);
  const tan = curve.getTangentAt(tt).setY(0).normalize();
  const side = new THREE.Vector3(tan.z, 0, -tan.x);
  car.x = p.x + side.x * lane;
  car.z = p.z + side.z * lane;
  car.heading = Math.atan2(tan.x, tan.z);
  car.speed = 36;
  car.lastT = tt;
  car.armed = tt > 0.18;
  syncMesh(car, 0);
}

async function boot() {
  bind();
  resize();
  $("quality").textContent = `Quality: ${quality}`;
  $("best-title").textContent = bestLap ? `Best lap ${formatTime(bestLap)}` : "";
  try {
    await buildWorld();
    spawnCars();
    $("load").hidden = true;
    $("title").hidden = false;
  } catch (err) {
    $("load").textContent = "The seafront failed to load.";
    console.error(err);
  }
  requestAnimationFrame(frame);

  window.__coastline = {
    fps: () => fps,
    state: () => ({
      mode, raceTime, lap: cars[0] && cars[0].lap, speed: cars[0] && cars[0].speed,
      place: cars[0] && standings().indexOf(cars[0]) + 1, nitro: cars[0] && cars[0].nitro,
    }),
    start() { beginRace(); },
    drive(t) {
      if (!cars.length) spawnCars();
      if (mode === "title" || mode === "results") beginRace();
      mode = "race";
      countdown = 0;
      $("count").hidden = true;
      $("title").hidden = true;
      $("hud").hidden = false;
      placeCar(cars[0], t, 0);
      cars.forEach((car, i) => {
        if (!car.player) placeCar(car, t - 0.012 * i, car.lane);
      });
      updateCamera(1);
    },
    debug() {
      const palms = [];
      scene.traverse((obj) => {
        if (obj.isInstancedMesh && obj.count > 20 && obj.geometry && obj.geometry.attributes.position) {
          obj.geometry.computeBoundingBox();
          const box = obj.geometry.boundingBox;
          palms.push({
            count: obj.count,
            mats: Array.isArray(obj.material) ? obj.material.map((m) => m.name) : obj.material && obj.material.name,
            min: box && box.min.toArray(),
            max: box && box.max.toArray(),
          });
        }
      });
      return { sunDir: sunDir.toArray(), skyYaw, palms: palms.slice(0, 12) };
    },
    closeup() {
      if (!cars.length) spawnCars();
      mode = "closeup";
      $("title").hidden = true;
      $("hud").hidden = true;
      $("results").hidden = true;
      placeCar(cars[0], 0.02, 0);
      updateCamera(1);
    },
    finish() {
      if (!cars.length) spawnCars();
      placeCar(cars[0], 0.2, 0);
      cars.forEach((car, i) => {
        if (!car.player) placeCar(car, 0.2 - 0.012 * i, car.lane);
      });
      updateCamera(1);
      raceTime = 96.4;
      cars.forEach((car, i) => {
        car.finished = true;
        car.finishTime = 96.4 + i * 1.7;
        car.lap = 3;
        car.progress = 3 - i * 0.01;
      });
      if (!bestLap) {
        bestLap = 30.2;
        writeBest(bestLap);
      }
      $("title").hidden = true;
      showResults();
    },
  };
}

boot();
