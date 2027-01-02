import * as THREE from "three";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { Water } from "three/addons/objects/Water.js";
import { CSM } from "three/addons/csm/CSM.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import {
  EffectComposer, RenderPass, EffectPass, BloomEffect, SSAOEffect,
  SMAAEffect, VignetteEffect, BrightnessContrastEffect, HueSaturationEffect,
  ToneMappingEffect, ToneMappingMode, SMAAPreset, BlendFunction,
} from "postprocessing";

const BEST_KEY = "coastline-best-lap";
const LAPS = 3;
const ROAD_HALF = 8.4;
const CAR_COLORS = [0xc4452d, 0xe7e1d6, 0x1d4f78, 0xd7a441, 0x2f6b4f, 0x6d3d78, 0x2a2e36];
const STAMP = "20270102t";
const ROAD_Y = 0.03;

const canvas = document.getElementById("view");
const $ = (id) => document.getElementById(id);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.toneMappingExposure = 0.98;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xd8b07a, 0.00028);
const camera = new THREE.PerspectiveCamera(58, 1, 0.55, 14000);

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
let skyYaw = -0.18;
let skyDome = null;
let speedBlur = null;
let csm = null;
let oceanWater = null;
let photoMats = [];
let barkMap = null;
let terrainUpgrade = null;
let contactShadowTex = null;
const crowd = [];
const crowdMixers = [];
const clock = { t: 0 };
const ktx2Loader = new KTX2Loader().setTranscoderPath("./vendor/addons/libs/basis/");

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

function loadKtx(url, color) {
  return ktx2Loader.loadAsync(asset(url)).then((tex) => {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = quality === "high" ? 8 : 2;
    tex.name = url;
    tex.needsUpdate = true;
    return tex;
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
  const mat = new THREE.MeshStandardMaterial({
    map: maps[0],
    normalMap: maps[1],
    roughnessMap: maps[2],
    aoMap: maps[3],
    metalnessMap: maps[2] && maps[2] === maps[3] ? maps[2] : null,
    roughness: 1,
    metalness: maps[2] && maps[2] === maps[3] ? 1 : 0.04,
    envMapIntensity: 0.55,
    ...extras,
  });
  photoMats.push(mat);
  return mat;
}

function pbrArm(diff, nor, arm, tileMeters, extras = {}) {
  return pbr(diff, nor, arm, arm, tileMeters, extras);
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
    if (obj.geometry) obj.geometry = obj.geometry.clone();
    if (Array.isArray(obj.material)) obj.material = obj.material.map((m) => m.clone());
    else if (obj.material) obj.material = obj.material.clone();
  });
  return root;
}

function paintMaterial(src, color) {
  const mat = new THREE.MeshPhysicalMaterial({
    color,
    map: null,
    normalMap: null,
    roughnessMap: null,
    metalness: 0.22,
    roughness: 0.34,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.55,
  });
  return mat;
}

function badgeIsland(meshName, center, size) {
  const longest = Math.max(size.x, size.y, size.z);
  const ax = Math.abs(center.x);
  const name = (meshName || "").toLowerCase();
  if (/wheel|tire|rim|brake|glass|wiper|light|led|seat|steer|carpet|leather|nut|axle|mirror|handle/.test(name)) return false;
  if (ax > 0.98 && center.y > 0.78) return false;
  const hoodPlate = ax < 0.36 && center.y > 0.62 && center.z < -1.42 && center.z > -2.36 && longest < 0.46;
  const noseBadge = ax < 0.28 && center.y > 0.28 && center.y < 0.78 && center.z < -1.78 && center.z > -2.42 && longest < 0.42;
  const grilleEmblem = ax < 0.22 && center.y > 0.28 && center.y < 0.64 && center.z < -1.88 && longest < 0.32;
  const rearHorse = ax < 0.38 && center.y > 0.58 && center.y < 1.10 && center.z > 1.62 && center.z < 2.46 && longest < 0.46;
  const rearPlate = ax < 0.28 && center.y > 0.22 && center.y < 0.62 && center.z > 1.96 && center.z < 2.48 && longest < 0.42;
  const fenderShield = ax > 0.70 && ax < 1.00 && center.y > 0.50 && center.y < 1.00 && ((center.z > -1.86 && center.z < -0.28) || (center.z > 0.28 && center.z < 1.28)) && longest < 0.38;
  const fenderPin = ax > 0.74 && ax < 0.86 && center.y > 0.60 && center.y < 0.80 && center.z > -1.84 && center.z < -1.42 && longest < 0.03;
  const sideScript = ax > 0.76 && ax < 1.04 && center.y > 0.22 && center.y < 0.60 && center.z > 0.48 && center.z < 1.36 && longest < 0.42;
  const quarterHorse = ax > 0.56 && ax < 1.00 && center.y > 0.66 && center.y < 1.10 && center.z > 1.64 && center.z < 2.38 && longest < 0.36;
  const sideBadge = ax > 0.80 && ax < 1.00 && center.y > 0.62 && center.y < 0.92 && center.z > 0.22 && center.z < 0.70 && longest < 0.22;
  // Body badges are relief on a continuous painted shell. Cutting those
  // islands punches holes through the doors and fenders, so body marks
  // are flattened later instead of deleted.
  if (name === "body") return false;
  if (/grill/.test(name)) {
    const grilleMark = ax < 0.18 && center.y > 0.26 && center.y < 0.64 && center.z < -1.82 && longest < 0.26;
    return grilleMark || grilleEmblem;
  }
  if (/interior/.test(name)) {
    const round = Math.abs(size.x - size.y) < 0.05 && size.z < 0.10 && longest < 0.14;
    const rearRound = round && ax < 0.24 && center.z > 2.02 && center.y > 0.30 && center.y < 0.80;
    const rearTiny = longest < 0.09 && ax < 0.24 && center.z > 2.12 && center.y > 0.58;
    const rearMark = ax < 0.18 && center.z > 2.18 && center.y > 0.66 && longest < 0.08;
    const windshieldHorse = ax < 0.18 && center.y > 0.68 && center.y < 0.94 && center.z < -0.40 && center.z > -0.74 && longest < 0.24;
    return rearRound || rearTiny || rearMark || windshieldHorse;
  }
  return hoodPlate || noseBadge || grilleEmblem || rearHorse || rearPlate || fenderShield || fenderPin || sideScript || quarterHorse;
}

function stripChromeBadges(root) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const local = new THREE.Vector3();
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry || !obj.geometry.attributes.position) return;
    if (/wheel|tire|rim|brake|glass|wiper|seat|steer|carpet|leather|nut|axle/i.test(obj.name || "")) return;
    const source = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
    const pos = source.attributes.position;
    const parent = new Int32Array(pos.count);
    for (let i = 0; i < pos.count; i++) parent[i] = i;
    const find = (a) => {
      while (parent[a] !== a) {
        parent[a] = parent[parent[a]];
        a = parent[a];
      }
      return a;
    };
    const union = (a, b) => {
      a = find(a);
      b = find(b);
      if (a !== b) parent[b] = a;
    };
    const welded = new Map();
    const keyOf = (i) => `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    for (let i = 0; i < pos.count; i++) {
      const key = keyOf(i);
      if (welded.has(key)) union(i, welded.get(key));
      else welded.set(key, i);
    }
    for (let i = 0; i < pos.count; i += 3) {
      union(i, i + 1);
      union(i + 1, i + 2);
    }
    const groups = new Map();
    for (let i = 0; i < pos.count; i++) {
      const id = find(i);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(i);
    }
    const drop = new Set();
    for (const ids of groups.values()) {
      const min = new THREE.Vector3(9, 9, 9);
      const max = new THREE.Vector3(-9, -9, -9);
      for (const i of ids) {
        local.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld).applyMatrix4(inv);
        min.min(local);
        max.max(local);
      }
      center.copy(min).add(max).multiplyScalar(0.5);
      size.copy(max).sub(min);
      if (badgeIsland(obj.name, center, size)) ids.forEach((i) => drop.add(i));
    }
    if (!drop.size) return;
    const keep = [];
    for (let i = 0; i < pos.count; i += 3) {
      if (!drop.has(i) && !drop.has(i + 1) && !drop.has(i + 2)) keep.push(i, i + 1, i + 2);
    }
    const next = new THREE.BufferGeometry();
    for (const name of Object.keys(source.attributes)) {
      const attr = source.attributes[name];
      const array = new attr.array.constructor(keep.length * attr.itemSize);
      for (let n = 0; n < keep.length; n++) {
        const src = keep[n] * attr.itemSize;
        const dst = n * attr.itemSize;
        for (let c = 0; c < attr.itemSize; c++) array[dst + c] = attr.array[src + c];
      }
      next.setAttribute(name, new THREE.BufferAttribute(array, attr.itemSize, attr.normalized));
    }
    next.computeVertexNormals();
    obj.geometry = next;
  });
}

function carLocalWriter(root, obj) {
  root.updateMatrixWorld(true);
  obj.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert().multiply(obj.matrixWorld);
  const toMesh = toRoot.clone().invert();
  const local = new THREE.Vector3();
  return {
    read(i, pos) {
      return local.fromBufferAttribute(pos, i).applyMatrix4(toRoot);
    },
    write(i, pos, point) {
      local.copy(point).applyMatrix4(toMesh);
      pos.setXYZ(i, local.x, local.y, local.z);
    },
  };
}

function solve3(m, r) {
  const a = m.map((row, i) => row.concat(r[i]));
  for (let i = 0; i < 3; i++) {
    let piv = i;
    for (let k = i + 1; k < 3; k++) if (Math.abs(a[k][i]) > Math.abs(a[piv][i])) piv = k;
    if (Math.abs(a[piv][i]) < 1e-10) return null;
    [a[i], a[piv]] = [a[piv], a[i]];
    const div = a[i][i];
    for (let c = i; c < 4; c++) a[i][c] /= div;
    for (let k = 0; k < 3; k++) {
      if (k === i) continue;
      const f = a[k][i];
      for (let c = i; c < 4; c++) a[k][c] -= f * a[i][c];
    }
  }
  return [a[0][3], a[1][3], a[2][3]];
}

function fitQuadZ(samples) {
  if (samples.length < 10) return null;
  const ATA = Array.from({ length: 6 }, () => Array(6).fill(0));
  const ATz = Array(6).fill(0);
  for (const p of samples) {
    const row = [1, p.x, p.y, p.x * p.x, p.y * p.y, p.x * p.y];
    for (let i = 0; i < 6; i++) {
      ATz[i] += row[i] * p.z;
      for (let j = 0; j < 6; j++) ATA[i][j] += row[i] * row[j];
    }
  }
  const coef = solveN(ATA, ATz);
  if (!coef) return null;
  return (p) => coef[0] + coef[1] * p.x + coef[2] * p.y + coef[3] * p.x * p.x + coef[4] * p.y * p.y + coef[5] * p.x * p.y;
}

function fitQuadX(samples) {
  if (samples.length < 10) return null;
  const ATA = Array.from({ length: 6 }, () => Array(6).fill(0));
  const ATx = Array(6).fill(0);
  for (const p of samples) {
    const row = [1, p.y, p.z, p.y * p.y, p.z * p.z, p.y * p.z];
    for (let i = 0; i < 6; i++) {
      ATx[i] += row[i] * p.x;
      for (let j = 0; j < 6; j++) ATA[i][j] += row[i] * row[j];
    }
  }
  const coef = solveN(ATA, ATx);
  if (!coef) return null;
  return (p) => coef[0] + coef[1] * p.y + coef[2] * p.z + coef[3] * p.y * p.y + coef[4] * p.z * p.z + coef[5] * p.y * p.z;
}

function solveN(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.concat(b[i]));
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[piv][i])) piv = k;
    if (Math.abs(M[piv][i]) < 1e-12) return null;
    [M[i], M[piv]] = [M[piv], M[i]];
    const div = M[i][i];
    for (let c = i; c <= n; c++) M[i][c] /= div;
    for (let k = 0; k < n; k++) {
      if (k === i) continue;
      const f = M[k][i];
      for (let c = i; c <= n; c++) M[k][c] -= f * M[i][c];
    }
  }
  return M.map((row) => row[n]);
}

function fitPlane(samples, axis) {
  if (samples.length < 6) return null;
  let n = 0, s1 = 0, s2 = 0, s11 = 0, s22 = 0, s12 = 0, sv = 0, s1v = 0, s2v = 0;
  for (const p of samples) {
    const u = axis === "x" ? p.y : p.x;
    const v = axis === "x" ? p.z : axis === "y" ? p.z : p.y;
    const w = axis === "y" ? p.y : axis === "x" ? p.x : p.z;
    n += 1; s1 += u; s2 += v; s11 += u * u; s22 += v * v; s12 += u * v;
    sv += w; s1v += u * w; s2v += v * w;
  }
  const abc = solve3(
    [[n, s1, s2], [s1, s11, s12], [s2, s12, s22]],
    [sv, s1v, s2v],
  );
  if (!abc) return null;
  return (p) => {
    const u = axis === "x" ? p.y : p.x;
    const v = axis === "x" ? p.z : axis === "y" ? p.z : p.y;
    return abc[0] + abc[1] * u + abc[2] * v;
  };
}

function bodyMeshes(root) {
  const named = root.getObjectByName("body");
  return named && named.geometry ? [named] : [];
}

function flattenBodyMesh(root, body) {
  const pos = body.geometry.attributes.position;
  const io = carLocalWriter(root, body);
  const pts = [];
  for (let i = 0; i < pos.count; i++) pts.push(io.read(i, pos).clone());

  // Rear horse and script are raised relief on the painted shell. Settle
  // only those outliers toward nearby intact panel. Fender, door, hood,
  // and nose paint stay untouched so the arches and shut lines keep their
  // original shape.
  const horseMask = (p) => Math.abs(p.x) < 0.26 && p.z > 1.78 && p.z < 2.26 && p.y > 0.86;
  const horseRing = pts.filter((p) => p.z > 1.64 && p.z < 2.36 && p.y > 0.84 && p.y < 0.918 && Math.abs(p.x) < 0.54 && !(Math.abs(p.x) < 0.28 && p.z > 1.76 && p.z < 2.28));
  const horsePlane = fitPlane(horseRing, "y");
  const horseFallback = horseRing.length ? horseRing.reduce((s, p) => s + p.y, 0) / horseRing.length : 0.902;
  for (const p of pts) {
    if (!horseMask(p)) continue;
    const target = horsePlane ? horsePlane(p) : horseFallback;
    if (p.y > target) p.y = target;
  }

  const adj = Array.from({ length: pts.length }, () => []);
  const index = body.geometry.index;
  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const b = index.getX(i + 1);
      const c = index.getX(i + 2);
      adj[a].push(b, c);
      adj[b].push(a, c);
      adj[c].push(a, b);
    }
  } else {
    for (let i = 0; i < pts.length; i += 3) {
      for (const a of [i, i + 1, i + 2]) {
        for (const b of [i, i + 1, i + 2]) if (a !== b) adj[a].push(b);
      }
    }
  }
  const origin = pts.map((p) => p.clone());
  const settleOutliers = (mask, passes, mix, minDelta, maxDelta, maxMove) => {
    for (let pass = 0; pass < passes; pass++) {
      const next = pts.map((p) => p.clone());
      for (let i = 0; i < pts.length; i++) {
        if (!mask(pts[i]) || adj[i].length < 2) continue;
        const seen = new Set();
        const avg = new THREE.Vector3();
        for (const j of adj[i]) {
          if (seen.has(j)) continue;
          seen.add(j);
          avg.add(pts[j]);
        }
        if (seen.size < 2) continue;
        avg.multiplyScalar(1 / seen.size);
        const delta = avg.distanceTo(pts[i]);
        if (delta < minDelta || delta > maxDelta) continue;
        next[i].lerp(avg, mix);
        const moved = next[i].distanceTo(origin[i]);
        if (moved > maxMove) next[i].copy(origin[i]).lerp(next[i], maxMove / moved);
      }
      for (let i = 0; i < pts.length; i++) pts[i].copy(next[i]);
    }
  };
  settleOutliers(
    (p) => Math.abs(p.x) < 0.40 && p.y > 0.688 && p.y < 0.758 && p.z > 2.14,
    18,
    0.62,
    0.0012,
    0.028,
    0.026,
  );
  settleOutliers(
    (p) => Math.abs(p.x) > 0.70 && Math.abs(p.x) < 0.97 && p.y > 0.72 && p.y < 0.96 && p.z > 1.72 && p.z < 2.18,
    16,
    0.58,
    0.0012,
    0.030,
    0.028,
  );

  const weldMask = (p) => (
    (Math.abs(p.x) < 0.40 && p.y > 0.688 && p.y < 0.758 && p.z > 2.14)
    || (Math.abs(p.x) > 0.70 && Math.abs(p.x) < 0.97 && p.y > 0.72 && p.y < 0.96 && p.z > 1.72 && p.z < 2.18)
    || horseMask(p)
  );
  const buckets = new Map();
  for (let i = 0; i < pts.length; i++) {
    if (!weldMask(pts[i])) continue;
    const key = `${pts[i].x.toFixed(4)},${pts[i].y.toFixed(4)},${pts[i].z.toFixed(4)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(i);
  }
  for (const ids of buckets.values()) {
    if (ids.length < 2) continue;
    const avg = new THREE.Vector3();
    for (const i of ids) avg.add(pts[i]);
    avg.multiplyScalar(1 / ids.length);
    for (const i of ids) pts[i].copy(avg);
  }

  for (let i = 0; i < pos.count; i++) io.write(i, pos, pts[i]);
  pos.needsUpdate = true;
  body.geometry.computeVertexNormals();
}

function flattenBodyRelief(root) {
  if (root.userData.reliefFlattened) return;
  for (const body of bodyMeshes(root)) flattenBodyMesh(root, body);
  root.userData.reliefFlattened = true;
}

function stripWindshieldHorse(root) {
  const mesh = root.getObjectByName("interior_light");
  if (!mesh || !mesh.geometry || !mesh.geometry.attributes.position) return;
  root.updateMatrixWorld(true);
  const io = carLocalWriter(root, mesh);
  const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  const pos = source.attributes.position;
  const horse = (p) => Math.abs(p.x) < 0.08 && p.y > 0.69 && p.y < 0.78 && p.z < -0.43 && p.z > -0.54;
  const horseBit = (p) => Math.abs(p.x + 0.072) < 0.06 && p.y > 0.74 && p.y < 0.88 && p.z < -0.52 && p.z > -0.70;
  const drop = new Set();
  for (let i = 0; i < pos.count; i += 3) {
    const a = io.read(i, pos);
    const b = io.read(i + 1, pos);
    const c = io.read(i + 2, pos);
    const mid = a.clone().add(b).add(c).multiplyScalar(1 / 3);
    if (horse(mid) || horseBit(mid) || horse(a) || horse(b) || horse(c)) {
      drop.add(i);
      drop.add(i + 1);
      drop.add(i + 2);
    }
  }
  if (!drop.size) return;
  const keep = [];
  for (let i = 0; i < pos.count; i += 3) {
    if (!drop.has(i) && !drop.has(i + 1) && !drop.has(i + 2)) keep.push(i, i + 1, i + 2);
  }
  const next = new THREE.BufferGeometry();
  for (const name of Object.keys(source.attributes)) {
    const attr = source.attributes[name];
    const array = new attr.array.constructor(keep.length * attr.itemSize);
    for (let n = 0; n < keep.length; n++) {
      const src = keep[n] * attr.itemSize;
      const dst = n * attr.itemSize;
      for (let c = 0; c < attr.itemSize; c++) array[dst + c] = attr.array[src + c];
    }
    next.setAttribute(name, new THREE.BufferAttribute(array, attr.itemSize, attr.normalized));
  }
  next.computeVertexNormals();
  mesh.geometry = next;
}

function stripBrandMarks(root) {
  stripChromeBadges(root);
  stripWindshieldHorse(root);
  flattenBodyRelief(root);
  for (const body of bodyMeshes(root)) {
    if (body.material && body.material.color) {
      body.material.side = THREE.FrontSide;
      body.material.needsUpdate = true;
    }
  }
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const meshName = (obj.name || "").toLowerCase();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const branded = /yellow_trim|^centre|^blue$|steering_centre|steering.?emblem|license|emblem|logo|badge|ferrari|khronos|pininfarina|3dcommunes/.test(meshName)
      || mats.some((mat) => /license|ferrari_yellow|khronos/.test((mat && mat.name || "").toLowerCase()));
    if (branded) {
      obj.visible = false;
      obj.geometry = new THREE.BufferGeometry();
      return;
    }
    for (const mat of mats) {
      if (!mat) continue;
      const matName = (mat.name || "").toLowerCase();
      if (/ferrari_yellow|yellow/.test(matName) && mat.color) {
        mat.color.setHex(0xc5c9ce);
        mat.metalness = 0.82;
        mat.roughness = 0.28;
        mat.needsUpdate = true;
      }
      if (mat.color && !/paint|body_color|body/.test(matName)) {
        const { r, g, b } = mat.color;
        if (r > 0.52 && g > 0.38 && b < 0.28 && r > b * 1.8) {
          mat.color.setHex(0xb8bdc2);
          mat.metalness = 0.78;
          mat.roughness = 0.32;
          mat.needsUpdate = true;
        }
      }
      if (mat.emissiveMap && matName !== "dashboard") {
        mat.emissiveMap = null;
        if (mat.emissive) mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
        mat.needsUpdate = true;
      }
      if (mat.map && (matName === "license" || /khronos|logo|badge/.test(matName))) {
        mat.map = null;
        mat.color = new THREE.Color(0x1a1c1e);
        mat.needsUpdate = true;
      }
      if (/tireside/.test(matName)) {
        mat.map = null;
        mat.normalMap = null;
        mat.color = new THREE.Color(0x1a1b1d);
        mat.roughness = 0.86;
        mat.metalness = 0.04;
        mat.needsUpdate = true;
      }
      if (mat.emissiveMap) {
        mat.emissiveMap = null;
        if (mat.emissive) mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
        mat.needsUpdate = true;
      }
    }
  });
}

function dressCar(root, color) {
  const brakes = [];
  stripBrandMarks(root);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material || obj.visible === false) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const next = mats.map((mat) => {
      const name = (mat.name || "").toLowerCase();
      const meshName = (obj.name || "").toLowerCase();
      const paintable = /paint|body_color|body/.test(name) || /^(body|body.*color)/.test(meshName);
      if (paintable && !/glass|hoodunder|interior|light|wheel|tire|brake|windshield|window/.test(name + " " + meshName)) {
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

function markerPoint(root, names) {
  const point = new THREE.Vector3();
  let count = 0;
  const acc = new THREE.Vector3();
  for (const name of names) {
    const obj = root.getObjectByName(name);
    if (!obj) continue;
    obj.getWorldPosition(point);
    acc.add(point);
    count += 1;
  }
  return count ? acc.multiplyScalar(1 / count) : null;
}

function faceNoseForward(root) {
  root.updateMatrixWorld(true);
  const front = markerPoint(root, ["wheel_fl", "wheel_fr", "WheelFrontL", "WheelFrontR", "lights", "BodyHeadlights"]);
  const rear = markerPoint(root, ["wheel_rl", "wheel_rr", "WheelRearL", "WheelRearR", "lights_red", "BodyTaillights"]);
  if (front && rear && front.z < rear.z) root.rotateY(Math.PI);
  root.updateMatrixWorld(true);
}

function fitCar(root) {
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.z);
  const scale = 4.45 / Math.max(longest, 0.001);
  root.scale.setScalar(scale);
  if (size.x > size.z) root.rotation.y = Math.PI / 2;
  root.updateMatrixWorld(true);
  const fitted = new THREE.Box3().setFromObject(root);
  const fittedSize = fitted.getSize(new THREE.Vector3());
  if (fittedSize.x > fittedSize.z) root.rotation.y += Math.PI / 2;
  faceNoseForward(root);
  root.updateMatrixWorld(true);
  box.setFromObject(root);
  root.position.y -= box.min.y;
  return root;
}

function makeContactShadowTexture() {
  if (contactShadowTex) return contactShadowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 256, 256);
  const grd = g.createRadialGradient(128, 128, 10, 128, 128, 118);
  grd.addColorStop(0, "rgba(28,24,20,1)");
  grd.addColorStop(0.34, "rgba(62,54,46,1)");
  grd.addColorStop(0.68, "rgba(168,156,140,1)");
  grd.addColorStop(1, "rgba(255,255,255,1)");
  g.fillStyle = grd;
  g.beginPath();
  g.ellipse(128, 128, 108, 118, 0, 0, Math.PI * 2);
  g.fill();
  contactShadowTex = new THREE.CanvasTexture(c);
  contactShadowTex.colorSpace = THREE.SRGBColorSpace;
  contactShadowTex.needsUpdate = true;
  return contactShadowTex;
}

function makeCar(color, index) {
  const template = carTemplates[index % carTemplates.length];
  const root = dressCar(cloneModel(template), color);
  const holder = new THREE.Group();
  holder.add(root);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(5.6, 7.8),
    new THREE.MeshBasicMaterial({
      map: makeContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.MultiplyBlending,
      premultipliedAlpha: true,
      polygonOffset: true,
      polygonOffsetFactor: -8,
      polygonOffsetUnits: -8,
      toneMapped: false,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.012;
  shadow.renderOrder = 4;
  shadow.frustumCulled = false;
  holder.add(shadow);
  holder.userData.wheels = root.userData.wheels;
  holder.userData.brakes = root.userData.brakes;
  holder.userData.body = root;
  holder.userData.contact = shadow;
  holder.updateMatrixWorld(true);
  let wheelBottom = Infinity;
  for (const wheel of root.userData.wheels || []) {
    const box = new THREE.Box3().setFromObject(wheel.wheel);
    wheelBottom = Math.min(wheelBottom, box.min.y);
  }
  if (!Number.isFinite(wheelBottom)) {
    const box = new THREE.Box3().setFromObject(root);
    wheelBottom = box.min.y;
  }
  holder.userData.ride = ROAD_Y - wheelBottom + 0.004;
  if (csm) {
    holder.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (mat && mat.isMeshStandardMaterial) csm.setupMaterial(mat);
      }
    });
  }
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

function makeDomeGeometry(radius, height, seed, segs) {
  const rings = segs;
  const slices = segs * 2;
  const positions = [];
  const indices = [];
  const squash = 0.86 + 0.05 * Math.sin(seed * 1.7);
  const lean = 0.012 * Math.sin(seed * 0.9);
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    // Sugarloaf: broad rounded crown, steep granite flanks, gentler forested foot.
    const ang = t * Math.PI * 0.5;
    const y0 = height * Math.pow(Math.max(0, Math.cos(ang)), 0.58);
    const r0 = radius * (0.28 + 0.58 * Math.pow(Math.sin(ang), 0.78));
    const foot = radius * Math.pow(t, 1.72) * 0.36;
    for (let j = 0; j < slices; j++) {
      const a = (j / slices) * Math.PI * 2;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const warp = peakFbm(nx * 1.15 + seed, nz * 1.15 - seed * 0.7);
      const ridge = 0.5 + 0.5 * Math.sin(a * 2.0 + seed) * Math.sin(a * 3.0 - seed * 0.4);
      const gully = Math.pow(Math.abs(Math.sin(a * 2.0 + seed * 0.6)), 2.4);
      const crag = peakFbm(nx * 3.2 - seed, nz * 3.2 + seed * 0.4);
      const cliff = peakFbm(nx * 6.4 + seed * 0.3, nz * 6.1 - seed);
      const fracture = peakFbm(nx * 9.2 - seed * 0.5, nz * 8.7 + seed);
      const chip = peakFbm(nx * 14.0 + t * 5.2 + seed, nz * 13.4 - t * 4.6);
      const scar = peakFbm(nx * 4.4 + t * 2.8 + seed, nz * 4.1 - t * 3.1);
      const steep = Math.pow(Math.sin(ang), 0.82);
      const crownCalm = Math.min(1, Math.max(0, (t - 0.06) / 0.38));
      const r = (r0 + foot) * (1 + warp * 0.052 + (ridge - 0.5) * 0.048 * t - gully * 0.058 * t + crag * 0.072 * steep * crownCalm + cliff * 0.084 * steep + fracture * 0.048 * steep + chip * 0.024 * steep + scar * 0.038 * steep);
      const y = i === rings ? 0 : Math.max(0, y0
        + (warp * 6.2 + (ridge - 0.5) * 5.4 - gully * 7.0) * Math.sin(t * Math.PI) * (0.22 + 0.78 * crownCalm)
        + crag * 10.2 * Math.sin(t * Math.PI) * crownCalm
        + cliff * 12.4 * steep * Math.sin(t * Math.PI)
        + fracture * 7.0 * steep * Math.sin(t * Math.PI)
        + chip * 3.4 * steep * Math.sin(t * Math.PI)
        + scar * 5.6 * steep * Math.sin(t * Math.PI)
        - gully * 6.2 * Math.sin(t * Math.PI));
      positions.push(nx * r + lean * y, y, nz * r * squash);
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < slices; j++) {
      const a = i * slices + j;
      const b = a + slices;
      const a1 = i * slices + ((j + 1) % slices);
      const b1 = (i + 1) * slices + ((j + 1) % slices);
      indices.push(a, b, a1, a1, b, b1);
    }
  }
  const apex = positions.length / 3;
  positions.push(0, height * 1.008, 0);
  for (let j = 0; j < slices; j++) indices.push(apex, j, (j + 1) % slices);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function makeTreeCardTexture() {
  const tex = new THREE.TextureLoader().load(asset("assets/tex/tree_card.webp"));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = quality === "high" ? 4 : 1;
  return tex;
}

function makePeakMaterial(rockDiff, rockNor, rockRough, aerialDiff, aerialNor, grassDiff) {
  [rockDiff, rockNor, rockRough, aerialDiff, aerialNor, grassDiff].forEach((tex) => {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 1);
  });
  return new THREE.ShaderMaterial({
    uniforms: {
      rockMap: { value: rockDiff },
      rockNor: { value: rockNor },
      rockRough: { value: rockRough },
      aerialMap: { value: aerialDiff },
      aerialNor: { value: aerialNor },
      grassMap: { value: grassDiff },
      uSun: { value: sunDir },
      uSunColor: { value: new THREE.Color(0xffd2a0) },
      fogColor: { value: new THREE.Color(0xd8b07a) },
      fogDensity: { value: scene.fog.density },
    },
    fog: false,
    toneMapped: true,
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
        vec3 nGeo = normalize(vNrm);
        vec3 w = pow(abs(nGeo), vec3(5.0));
        w /= max(w.x + w.y + w.z, 0.0001);
        vec3 rockTex = triplanar(rockMap, vPos, w, 0.028);
        vec3 rockTexB = triplanar(rockMap, vPos + vec3(17.0, 9.0, 13.0), w, 0.013);
        vec3 aerialTex = triplanar(aerialMap, vPos, w, 0.022);
        vec3 nTex = triplanar(rockNor, vPos, w, 0.042) * 2.0 - 1.0;
        vec3 nAir = triplanar(aerialNor, vPos, w, 0.022) * 2.0 - 1.0;
        vec3 n = normalize(nGeo + vec3(nTex.x, nTex.z, nTex.y) * 1.7 + vec3(nAir.x, 0.0, nAir.z) * 0.85);
        float rough = triplanar(rockRough, vPos, w, 0.034).g;
        float slope = clamp(1.0 - nGeo.y, 0.0, 1.0);
        float elev = vPos.y;
        vec3 photoRock = mix(rockTex, aerialTex, 0.28);
        photoRock = mix(photoRock, rockTexB, 0.26);
        float rockGray = dot(photoRock, vec3(0.30, 0.52, 0.18));
        photoRock = mix(photoRock, vec3(rockGray), 0.78);
        photoRock *= vec3(1.08, 1.09, 1.12);
        float streak = pow(abs(sin(vPos.x * 0.018 + vPos.z * 0.007 + sin(elev * 0.006) * 1.4)), 0.32);
        streak = max(streak, pow(abs(sin(vPos.z * 0.024 + elev * 0.004)), 0.36));
        float crack = smoothstep(0.16, 0.70, abs(nTex.x) + abs(nTex.y));
        photoRock *= 1.0 - crack * 0.16;
        photoRock = mix(photoRock, photoRock * vec3(0.38, 0.39, 0.41), streak * smoothstep(0.22, 0.68, slope) * 0.62);
        float rockMask = smoothstep(0.16, 0.42, slope);
        rockMask = max(rockMask, smoothstep(78.0, 150.0, elev));
        vec3 grassTex = texture2D(grassMap, vPos.xz * 0.034).rgb;
        vec3 forestTex = triplanar(aerialMap, vPos, w, 0.024);
        vec3 foliage = mix(grassTex, forestTex, 0.55);
        foliage *= vec3(0.28, 0.42, 0.22);
        foliage = mix(foliage, vec3(0.03, 0.10, 0.04), 0.38);
        photoRock = mix(photoRock, vec3(rockGray * 0.92, rockGray * 0.93, rockGray * 0.96), 0.48);
        vec3 albedo = mix(foliage, photoRock, clamp(rockMask, 0.0, 1.0));
        float ndl = max(dot(n, normalize(uSun)), 0.0);
        float wrap = ndl * 0.62 + 0.22;
        float hemi = n.y * 0.20 + 0.30;
        float spec = pow(max(dot(reflect(-normalize(uSun), n), normalize(cameraPosition - vPos)), 0.0), mix(14.0, 42.0, 1.0 - rough));
        vec3 col = albedo * (vec3(0.52, 0.55, 0.58) * hemi + vec3(1.08, 0.96, 0.78) * wrap);
        col += uSunColor * spec * 0.06 * rockMask;
        float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        float haze = smoothstep(780.0, 2400.0, vFogDepth);
        vec3 hazeCol = mix(fogColor, vec3(0.72, 0.70, 0.66), 0.38);
        col = mix(col, hazeCol, clamp(fogFactor * 0.10 + haze * 0.28, 0.0, 0.42));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function makeRioTerrain(heightTex, rockDiff, rockNor, rockArm, forestDiff, forestNor, forestArm, grassDiff, aerialDiff, aerialNor) {
  const img = heightTex.image;
  const cols = quality === "high" ? 480 : 180;
  const rows = quality === "high" ? 320 : 120;
  const width = 1280;
  const depth = 980;
  const geo = new THREE.PlaneGeometry(width, depth, cols, rows);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const pix = ctx.getImageData(0, 0, img.width, img.height).data;
  const sampleH = (u, v) => {
    const x = Math.min(img.width - 1, Math.max(0, u * (img.width - 1)));
    const y = Math.min(img.height - 1, Math.max(0, (1 - v) * (img.height - 1)));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(img.width - 1, x0 + 1);
    const y1 = Math.min(img.height - 1, y0 + 1);
    const tx = x - x0;
    const ty = y - y0;
    const h00 = pix[(y0 * img.width + x0) * 4] / 255;
    const h10 = pix[(y0 * img.width + x1) * 4] / 255;
    const h01 = pix[(y1 * img.width + x0) * 4] / 255;
    const h11 = pix[(y1 * img.width + x1) * 4] / 255;
    return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
  };
  const heightAt = (h, fade) => Math.pow(Math.max(0, h * fade), 0.74) * 340;
  const gridW = cols + 1;
  const gridH = rows + 1;
  const heights = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) / width + 0.5;
    const v = pos.getZ(i) / depth + 0.5;
    const h = sampleH(u, v);
    const edge = Math.min(u, 1 - u, v, 1 - v);
    const fade = Math.min(1, Math.max(0, edge / 0.16));
    heights[i] = heightAt(h, fade);
  }
  const blurred = new Float32Array(heights.length);
  const blurPass = (src, dst, axis) => {
    const radius = 4;
    for (let z = 0; z < gridH; z++) {
      for (let x = 0; x < gridW; x++) {
        let sum = 0;
        let n = 0;
        for (let k = -radius; k <= radius; k++) {
          const xx = axis === 0 ? x + k : x;
          const zz = axis === 1 ? z + k : z;
          if (xx < 0 || zz < 0 || xx >= gridW || zz >= gridH) continue;
          const w = 1 - Math.abs(k) / (radius + 1);
          sum += src[zz * gridW + xx] * w;
          n += w;
        }
        dst[z * gridW + x] = sum / Math.max(1e-4, n);
      }
    }
  };
  for (let pass = 0; pass < 5; pass++) {
    blurPass(heights, blurred, 0);
    blurPass(blurred, heights, 1);
  }
  let peak = 1;
  for (let i = 0; i < heights.length; i++) peak = Math.max(peak, heights[i]);
  for (let i = 0; i < heights.length; i++) {
    const t = heights[i] / peak;
    const dome = Math.pow(t, 0.78);
    heights[i] = peak * (1 - Math.exp(-dome * 2.1)) / (1 - Math.exp(-2.1));
  }
  for (let i = 0; i < pos.count; i++) pos.setY(i, heights[i]);
  const heightLut = new Float32Array(gridW * gridH);
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) / width + 0.5;
    const v = pos.getZ(i) / depth + 0.5;
    const ix = Math.min(cols, Math.max(0, Math.round(u * cols)));
    const iz = Math.min(rows, Math.max(0, Math.round(v * rows)));
    heightLut[iz * gridW + ix] = heights[i];
  }
  geo.computeVertexNormals();
  const mat = makePeakMaterial(rockDiff, rockNor, rockArm, aerialDiff, aerialNor, grassDiff);
  forestDiff.wrapS = forestDiff.wrapT = THREE.RepeatWrapping;
  forestNor.wrapS = forestNor.wrapT = THREE.RepeatWrapping;
  forestArm.wrapS = forestArm.wrapT = THREE.RepeatWrapping;
  const mesh = new THREE.Mesh(geo, mat);
  // DEM peaks sit on the left of the heightmap. Place that mass inland of the
  // boulevard so the granite skyline rises behind the towers and stays off the road.
  // Keep the DEM inland of the boulevard. A tighter footprint lets the
  // rounded granite sit just behind the Zona Sul towers instead of a far brown blob.
  mesh.position.set(1240, -22, 1240);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.userData.terrain = true;
  photoMats.push(mat);
  terrainUpgrade = mat;

  const group = new THREE.Group();
  group.add(mesh);

  const impostorMat = new THREE.MeshLambertMaterial({
    map: makeTreeCardTexture(), alphaTest: 0.28, side: THREE.DoubleSide, color: 0x243820, emissive: 0x061008,
  });
  const trunk = new THREE.CylinderGeometry(0.28, 0.46, 7.2, 5);
  trunk.translate(0, 3.6, 0);
  const canopyBits = [trunk];
  for (let k = 0; k < 7; k++) {
    const leaf = new THREE.PlaneGeometry(12.4, 10.6);
    leaf.translate(0, 8.8 + (k % 3) * 0.8, 0);
    leaf.rotateY((k / 7) * Math.PI);
    leaf.rotateX(0.18 * ((k % 2) * 2 - 1));
    canopyBits.push(leaf);
  }
  const card = mergeGeometries(canopyBits);
  const count = quality === "high" ? 12000 : 2600;
  const trees = new THREE.InstancedMesh(card, impostorMat, count);
  const dummy = new THREE.Object3D();
  let placed = 0;
  for (let i = 0; i < count * 8 && placed < count; i++) {
    const u = hash(i * 3.1);
    const v = hash(i * 7.7 + 2.2);
    const h = sampleH(u, v);
    if (h < 0.02 || h > 0.52) continue;
    const hx = sampleH(Math.min(1, u + 0.012), v) - sampleH(Math.max(0, u - 0.012), v);
    const hz = sampleH(u, Math.min(1, v + 0.012)) - sampleH(u, Math.max(0, v - 0.012));
    if (Math.hypot(hx, hz) > 0.16) continue;
    const edge = Math.min(u, 1 - u, v, 1 - v);
    if (edge < 0.10) continue;
    const cluster = 1 + (hash(i * 1.9) > 0.45 ? 2 : 0);
    for (let c = 0; c < cluster && placed < count; c++) {
      const uu = Math.min(1, Math.max(0, u + (hash(i * 2.7 + c) - 0.5) * 0.018));
      const vv = Math.min(1, Math.max(0, v + (hash(i * 3.3 + c) - 0.5) * 0.018));
      const x = mesh.position.x + (uu - 0.5) * width;
      const z = mesh.position.z + (vv - 0.5) * depth;
      const ix = Math.min(gridW - 1, Math.max(0, Math.round(uu * cols)));
      const iz = Math.min(gridH - 1, Math.max(0, Math.round(vv * rows)));
      const y = mesh.position.y + heightLut[iz * gridW + ix];
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, hash(i + c) * Math.PI * 2, 0);
      dummy.scale.setScalar(1.35 + hash(i + 9 + c) * 1.85);
      dummy.updateMatrix();
      trees.setMatrixAt(placed++, dummy.matrix);
    }
  }
  trees.count = placed;
  trees.castShadow = quality === "high";
  group.add(trees);
  group.userData.peakMat = mat;
  return group;
}

function makePeaks(rockDiff, rockNor, rockRough, aerialDiff, aerialNor, grassDiff) {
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
      uSunColor: { value: new THREE.Color(0xffd2a0) },
      fogColor: { value: new THREE.Color(0xd8b07a) },
      fogDensity: { value: scene.fog.density },
    },
    fog: false,
    toneMapped: true,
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
      float hash21(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      vec3 toLinear(vec3 c) {
        return pow(max(c, vec3(0.0)), vec3(2.2));
      }
      void main() {
        vec3 n = normalize(vNrm);
        vec3 w = pow(abs(n), vec3(4.0));
        w /= max(w.x + w.y + w.z, 0.0001);
        vec3 rockTex = triplanar(rockMap, vPos, w, 0.032);
        vec3 rockTexB = triplanar(rockMap, vPos + vec3(17.0, 9.0, 13.0), w, 0.015);
        vec3 aerialTex = triplanar(aerialMap, vPos, w, 0.017);
        vec3 nGeo = n;
        vec3 nTex = triplanar(rockNor, vPos, w, 0.040) * 2.0 - 1.0;
        vec3 nAir = triplanar(aerialNor, vPos, w, 0.019) * 2.0 - 1.0;
        n = normalize(n + vec3(nTex.x, nTex.z, nTex.y) * 1.95 + vec3(nAir.x, 0.0, nAir.z) * 1.20);
        float rough = triplanar(rockRough, vPos, w, 0.038).r;
        float slope = clamp(1.0 - nGeo.y, 0.0, 1.0);
        float elev = vPos.y;
        float streak = pow(abs(sin(vPos.x * 0.028 + vPos.z * 0.011 + sin(elev * 0.009) * 1.8)), 0.26);
        streak = max(streak, pow(abs(sin(vPos.x * 0.014 - vPos.z * 0.010 + elev * 0.006)), 0.34));
        streak = max(streak, pow(abs(sin(vPos.z * 0.036 + elev * 0.007)), 0.38) * 0.98);
        float crack = smoothstep(0.12, 0.68, abs(sin(vPos.x * 0.078 + vPos.z * 0.052 + elev * 0.022)));
        float broken = smoothstep(0.08, 0.60, abs(sin(vPos.x * 0.13 + vPos.z * 0.078) * sin(elev * 0.046)));
        vec3 rockMix = mix(rockTex, rockTexB, 0.42);
        vec3 cliffTex = mix(rockMix, aerialTex, 0.34);
        vec3 granite = mix(cliffTex, rockMix, 0.40);
        granite = mix(granite, vec3(0.54, 0.55, 0.57), 0.68);
        granite *= vec3(0.92, 0.93, 0.95);
        float darkFace = smoothstep(0.12, 0.50, slope);
        float streakMask = clamp(0.06 + 0.94 * streak, 0.0, 1.0);
        granite = mix(granite, granite * vec3(0.16, 0.17, 0.19), darkFace * streakMask * 0.96);
        granite = mix(granite, granite * vec3(0.26, 0.27, 0.28), crack * darkFace * 0.66);
        granite = mix(granite, granite * vec3(0.30, 0.30, 0.29), broken * darkFace * 0.62);
        float mottling = 0.5 + 0.5 * sin(vPos.x * 0.018 + vPos.z * 0.014) * sin(vPos.z * 0.012 - vPos.x * 0.010);
        float gentle = smoothstep(0.00, 0.46, nGeo.y);
        float canopy = gentle * (1.0 - smoothstep(360.0, 600.0, elev));
        canopy = max(canopy, (1.0 - smoothstep(6.0, 500.0, elev)) * smoothstep(-0.10, 0.28, nGeo.y));
        float baseForest = 1.0 - smoothstep(0.0, 340.0, elev);
        canopy = max(canopy, baseForest * smoothstep(-0.18, 0.18, nGeo.y));
        canopy *= clamp(0.84 + mottling * 0.24, 0.70, 1.0);
        canopy *= 1.0 - darkFace * 0.36;
        canopy *= 1.0 - smoothstep(580.0, 710.0, elev);
        vec3 grassTex = texture2D(grassMap, vPos.xz * 0.026).rgb;
        vec3 aerialGrass = triplanar(aerialMap, vPos, w, 0.015);
        float grassLuma = dot(grassTex, vec3(0.30, 0.50, 0.20));
        vec3 foliage = mix(vec3(0.07, 0.34, 0.08), vec3(0.18, 0.56, 0.12), grassLuma);
        foliage = mix(foliage, aerialGrass * vec3(0.32, 0.82, 0.24), 0.20);
        foliage = mix(foliage, vec3(0.04, 0.20, 0.05), 0.05 + 0.08 * mottling);
        vec3 albedo = mix(granite, foliage, clamp(canopy, 0.0, 1.0));
        float ndl = max(dot(n, normalize(uSun)), 0.0);
        float wrap = ndl * 0.56 + 0.28;
        float hemi = n.y * 0.26 + 0.40;
        float spec = pow(max(dot(reflect(-normalize(uSun), n), normalize(cameraPosition - vPos)), 0.0), mix(12.0, 34.0, 1.0 - rough));
        vec3 col = albedo * (vec3(0.62, 0.66, 0.72) * hemi + vec3(1.00, 0.92, 0.78) * wrap);
        col += uSunColor * spec * 0.06 * (1.0 - canopy);
        float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        float haze = smoothstep(980.0, 2600.0, vFogDepth);
        vec3 hazeCol = mix(fogColor, vec3(0.74, 0.66, 0.52), 0.22);
        col = mix(col, hazeCol, clamp(fogFactor * 0.08 + haze * 0.22, 0.0, 0.28));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const group = new THREE.Group();
  const segs = quality === "high" ? 96 : 64;
  // Sugarloaf domes sit inland of the city, high enough to rise above the
  // skyline with haze, and well clear of the boulevard. Track max is about
  // x=222, z=414. The near cluster is framed by the title and seafront
  // cameras; the farther range stays off the road.
  const peaks = [
    [700, 900, 286, 196, 1.2],
    [820, 980, 258, 172, 1.9],
    [760, 1060, 248, 164, 1.7],
    [940, 1040, 312, 208, 2.5],
    [900, 1160, 254, 168, 2.4],
    [1040, 1180, 328, 214, 3.6],
    [1120, 1100, 276, 184, 4.8],
    [1000, 1280, 242, 160, 5.5],
  ];
  peaks.forEach(([x, z, height, radius, seed]) => {
    const mesh = new THREE.Mesh(makeDomeGeometry(radius, height, seed, segs), mat);
    mesh.position.set(x, -2, z);
    mesh.receiveShadow = false;
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    group.add(mesh);
  });
  const impostorMat = new THREE.MeshLambertMaterial({
    map: makeTreeCardTexture(), alphaTest: 0.28, side: THREE.DoubleSide, color: 0x243820, emissive: 0x061008,
  });
  const trunk = new THREE.CylinderGeometry(0.28, 0.46, 7.2, 5);
  trunk.translate(0, 3.6, 0);
  const canopyBits = [trunk];
  for (let k = 0; k < 7; k++) {
    const leaf = new THREE.PlaneGeometry(12.4, 10.6);
    leaf.translate(0, 8.8 + (k % 3) * 0.8, 0);
    leaf.rotateY((k / 7) * Math.PI);
    leaf.rotateX(0.18 * ((k % 2) * 2 - 1));
    canopyBits.push(leaf);
  }
  const card = mergeGeometries(canopyBits);
  const perPeak = quality === "high" ? 160 : 36;
  const trees = new THREE.InstancedMesh(card, impostorMat, peaks.length * perPeak);
  const dummy = new THREE.Object3D();
  let placed = 0;
  peaks.forEach(([x, z, height, radius], pi) => {
    for (let i = 0; i < perPeak; i++) {
      const a = hash(pi * 19.1 + i * 1.7) * Math.PI * 2;
      const r = radius * (0.70 + hash(pi * 7.3 + i) * 0.46);
      const y = Math.max(0, (1 - r / (radius * 1.16)) * height * 0.22);
      dummy.position.set(x + Math.cos(a) * r, y, z + Math.sin(a) * r * 0.86);
      dummy.rotation.set(0, hash(pi + i) * Math.PI * 2, 0);
      dummy.scale.setScalar(1.2 + hash(pi * 3 + i) * 1.6);
      dummy.updateMatrix();
      trees.setMatrixAt(placed++, dummy.matrix);
    }
  });
  trees.count = placed;
  trees.castShadow = false;
  group.add(trees);
  group.userData.peakMat = mat;
  return group;
}

function makeSunsetSky(hdr) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: true,
    uniforms: {
      uMap: { value: hdr },
      uYaw: { value: skyYaw },
      uSun: { value: sunDir },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uYaw;
      uniform vec3 uSun;
      varying vec3 vDir;
      vec3 rotateY(vec3 d, float a) {
        float c = cos(a); float s = sin(a);
        return vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
      }
      vec2 equirect(vec3 d) {
        return vec2(atan(d.z, d.x) / 6.2831853 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.1415926 + 0.5);
      }
      vec3 toLinear(vec3 c) {
        return pow(c, vec3(2.2));
      }
      void main() {
        vec3 dir = normalize(vDir);
        vec3 hdr = texture2D(uMap, equirect(rotateY(dir, -uYaw))).rgb;
        vec3 col = hdr / (hdr + vec3(1.45));
        col *= vec3(1.06, 0.98, 0.90);
        float up = smoothstep(0.06, 0.58, dir.y);
        col = mix(col, vec3(0.38, 0.54, 0.74), up * 0.36);
        float horizon = 1.0 - smoothstep(-0.04, 0.26, dir.y);
        col = mix(col, vec3(1.04, 0.68, 0.36), horizon * 0.42);
        float hazeBand = 1.0 - smoothstep(0.0, 0.15, abs(dir.y));
        col = mix(col, vec3(1.00, 0.72, 0.42), hazeBand * 0.38);
        float sunGlow = pow(max(dot(dir, normalize(uSun)), 0.0), 18.0);
        col += vec3(1.0, 0.74, 0.36) * sunGlow * 0.36;
        float dither = fract(sin(dot(dir.xz * 90.0 + dir.y * 40.0, vec2(12.9898, 78.233))) * 43758.5453);
        col += (dither - 0.5) * 0.0016;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(9000, 48, 32), mat);
  mesh.frustumCulled = false;
  mesh.userData.skyMat = mat;
  return mesh;
}

function oceanRibbon(halfInner, halfOuter, y, material, strips) {
  const pos = [];
  const shore = [];
  const idx = [];
  const n = samples.length;
  const along = quality === "high" ? 3 : 2;
  const rows = n * along;
  const cols = strips + 1;
  for (let i = 0; i <= rows; i++) {
    const f = (i / along) % n;
    const i0 = Math.floor(f) % n;
    const i1 = (i0 + 1) % n;
    const u = f - Math.floor(f);
    const a = samples[i0];
    const b = samples[i1];
    const px = a.p.x + (b.p.x - a.p.x) * u;
    const pz = a.p.z + (b.p.z - a.p.z) * u;
    const sx = a.side.x + (b.side.x - a.side.x) * u;
    const sz = a.side.z + (b.side.z - a.side.z) * u;
    const sl = Math.hypot(sx, sz) || 1;
    for (let c = 0; c < cols; c++) {
      const t = c / strips;
      const half = halfInner + (halfOuter - halfInner) * Math.pow(t, 0.82);
      pos.push(px + (sx / sl) * half, y, pz + (sz / sl) * half);
      shore.push(Math.max(0, 1 - Math.abs(half - halfInner) / 78));
    }
  }
  for (let i = 0; i < rows; i++) {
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

function makePhotoWater(normalMap) {
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  const strips = quality === "high" ? 56 : 28;
  const ribbon = oceanRibbon(-(ROAD_HALF + 11.4), -(ROAD_HALF + 980), -0.02, new THREE.MeshBasicMaterial(), strips);
  const geo = ribbon.geometry;
  const pos = geo.attributes.position;
  // Three.js Water mirrors across the mesh local +Z axis. Store the ribbon
  // in XY, then rotate the mesh so that axis becomes world up.
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    pos.setXYZ(i, x, -z, y);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  const water = new Water(geo, {
    textureWidth: quality === "high" ? 512 : 256,
    textureHeight: quality === "high" ? 512 : 256,
    waterNormals: normalMap,
    sunDirection: sunDir.clone().normalize(),
    sunColor: 0xffe0b0,
    waterColor: 0x02101f,
    distortionScale: 0.72,
    fog: false,
    side: THREE.DoubleSide,
  });
  water.rotation.x = -Math.PI / 2;
  water.material.side = THREE.DoubleSide;
  water.material.uniforms.size.value = 0.28;
  water.material.vertexShader = water.material.vertexShader
    .replace("varying vec4 worldPosition;", "varying vec4 worldPosition;\nvarying float vShore;\nattribute float shore;")
    .replace("worldPosition = mirrorCoord.xyzw;", "worldPosition = mirrorCoord.xyzw;\nvShore = shore;");
  water.material.fragmentShader = water.material.fragmentShader
    .replace("varying vec4 worldPosition;", "varying vec4 worldPosition;\nvarying float vShore;")
    .replace("float rf0 = 0.3;", "float rf0 = 0.10;")
    .replace(
      "( vec3( 0.1 ) + reflectionSample * 0.9 + reflectionSample * specularLight )",
      "( vec3( 0.012 ) + reflectionSample * 0.55 + reflectionSample * specularLight )",
    )
    .replace(
      "vec3 outgoingLight = albedo;",
      `float shore = clamp(vShore, 0.0, 1.0);
     vec3 shallowCol = vec3(0.015, 0.07, 0.14);
     vec3 deepCol = vec3(0.004, 0.022, 0.07);
     vec3 depthCol = mix(deepCol, shallowCol, pow(shore, 1.15));
     float foamBand = smoothstep(0.70, 0.96, shore);
     float foam = foamBand * (0.48 + 0.52 * abs(noise.x));
     albedo = min(albedo, vec3(0.12));
     vec3 outgoingLight = mix(albedo, depthCol, 0.84);
     outgoingLight += reflectionSample * 0.10;
     outgoingLight += specularLight * 0.48;
     outgoingLight = mix(outgoingLight, vec3(0.86, 0.88, 0.86), clamp(foam, 0.0, 0.78));`,
    );
  water.material.needsUpdate = true;
  oceanWater = water;
  waterMat = water.material;
  return water;
}

function makeWater() {
  waterMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uEnv: { value: scene.background },
      uSun: { value: sunDir.clone() },
      uYaw: { value: skyYaw },
      uDeep: { value: new THREE.Color(0x04182e) },
      uShore: { value: new THREE.Color(0x1cb8b4) },
      fogColor: { value: scene.fog.color },
      fogDensity: { value: scene.fog.density },
    },
    fog: false,
    toneMapped: true,
    vertexShader: `
      uniform float uTime;
      attribute float shore;
      varying vec3 vWorld;
      varying vec3 vNrm;
      varying float vFogDepth;
      varying float vShore;
      void main() {
        vec3 p = position;
        float w1 = sin(p.x * 0.017 + p.z * 0.013 + uTime * 0.62) * 0.07;
        float w2 = sin(p.z * 0.015 - p.x * 0.011 - uTime * 0.48) * 0.055;
        float w3 = sin((p.x * 0.6 + p.z) * 0.039 + uTime * 1.05) * 0.034;
        float w4 = sin(p.x * 0.09 - p.z * 0.07 + uTime * 1.6) * 0.022;
        float w5 = sin(p.x * 0.19 + p.z * 0.16 - uTime * 2.1) * 0.014;
        float w6 = sin(p.x * 0.33 - p.z * 0.27 + uTime * 2.4) * 0.009;
        float w7 = sin(p.x * 0.051 + p.z * 0.073 - uTime * 0.77) * 0.018;
        float w8 = sin(p.x * 0.127 - p.z * 0.094 + uTime * 1.33) * 0.012;
        float shoreLift = shore * sin(p.x * 0.08 + p.z * 0.05 + uTime * 1.4) * 0.1;
        p.y += w1 + w2 + w3 + w4 + w5 + w6 + w7 + w8 + shoreLift;
        vec4 world = modelMatrix * vec4(p, 1.0);
        vWorld = world.xyz;
        vShore = shore;
        float dx = -0.017 * 0.09 * cos(p.x * 0.017 + p.z * 0.013 + uTime * 0.62)
          - 0.09 * 0.022 * cos(p.x * 0.09 - p.z * 0.07 + uTime * 1.6)
          - 0.19 * 0.012 * cos(p.x * 0.19 + p.z * 0.16 - uTime * 2.1);
        float dz = -0.015 * 0.07 * cos(p.z * 0.015 - p.x * 0.011 - uTime * 0.48)
          - 0.039 * 0.04 * cos((p.x * 0.6 + p.z) * 0.039 + uTime * 1.05);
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
      vec3 toLinear(vec3 c) {
        return pow(max(c, vec3(0.0)), vec3(2.2));
      }
      void main() {
        vec3 view = normalize(cameraPosition - vWorld);
        vec3 n = normalize(vNrm);
        float nJitter = sin(vWorld.x * 0.21 + vWorld.z * 0.27 + uTime * 0.85) * 0.028;
        float nJitter2 = sin(vWorld.x * 0.47 - vWorld.z * 0.39 - uTime * 1.25) * 0.022;
        float nJitter3 = sin(vWorld.x * 0.93 + vWorld.z * 0.81 + uTime * 1.9) * 0.018;
        float nJitter4 = sin(vWorld.x * 1.67 - vWorld.z * 1.41 - uTime * 2.4) * 0.014;
        float nJitter5 = sin(vWorld.x * 2.9 + vWorld.z * 2.4 + uTime * 3.1) * 0.011;
        float nJitter6 = sin(vWorld.x * 4.8 - vWorld.z * 4.1 + uTime * 3.8) * 0.008;
        n = normalize(n + vec3(nJitter + nJitter2 + nJitter3 + nJitter5, 0.0, nJitter * 0.55 - nJitter2 + nJitter4 + nJitter6));
        float fres = pow(1.0 - max(dot(view, n), 0.0), 3.8);
        vec3 refl = reflect(-view, n);
        refl.y = abs(refl.y);
        vec3 hdr = texture2D(uEnv, equirect(rotateY(refl, -uYaw))).rgb;
        vec3 env = hdr / (hdr + vec3(1.15));
        env = mix(env, toLinear(vec3(0.015, 0.08, 0.18)), 0.34);
        env = mix(env, toLinear(vec3(1.00, 0.86, 0.56)), pow(max(dot(refl, normalize(uSun)), 0.0), 36.0) * 0.74);
        float shore = clamp(vShore, 0.0, 1.0);
        float depthJitter = sin(vWorld.x * 0.011 + vWorld.z * 0.009) * 0.078
          + sin(vWorld.x * 0.029 - vWorld.z * 0.021) * 0.054
          + sin(vWorld.x * 0.067 + vWorld.z * 0.057) * 0.038
          + sin(vWorld.x * 0.15 - vWorld.z * 0.13) * 0.026
          + sin(vWorld.x * 0.33 + vWorld.z * 0.29) * 0.018
          + sin(vWorld.x * 0.71 - vWorld.z * 0.63) * 0.012
          + sin(vWorld.x * 1.27 + vWorld.z * 1.11) * 0.008;
        float depthTint = smoothstep(0.0, 1.0, clamp(shore + depthJitter * 0.70, 0.0, 1.0));
        depthTint = depthTint * depthTint * (3.0 - 2.0 * depthTint);
        depthTint = pow(depthTint, 0.66);
        vec3 water = mix(toLinear(vec3(0.001, 0.012, 0.052)), toLinear(vec3(0.02, 0.78, 0.86)), depthTint);
        water = mix(water, toLinear(vec3(0.03, 0.64, 0.78)), depthTint * 0.28);
        water += (sin(vWorld.x * 0.08 + vWorld.z * 0.06) * 0.014 + sin(vWorld.x * 0.19 - vWorld.z * 0.14) * 0.012) * vec3(0.02, 0.09, 0.12);
        water = mix(water, toLinear(vec3(0.0003, 0.0035, 0.018)), (1.0 - depthTint) * 0.96);
        float hash = fract(sin(dot(floor(vWorld.xz * 22.4), vec2(127.1, 311.7))) * 43758.5453);
        float sparkle = step(0.972, hash) * (0.55 + 0.45 * sin(uTime * 8.0 + hash * 22.0));
        float spec = pow(max(dot(reflect(-normalize(uSun), n), view), 0.0), 220.0);
        float mid = pow(max(dot(reflect(-normalize(uSun), n), view), 0.0), 48.0);
        float broad = pow(max(dot(reflect(-normalize(uSun), n), view), 0.0), 14.0);
        vec3 sunRef = reflect(-normalize(uSun), n);
        float path = pow(max(dot(normalize(vec3(sunRef.x, 0.0, sunRef.z)), normalize(vec3(view.x, 0.0, view.z) + vec3(0.0001))), 0.0), 8.0);
        float foamBand = smoothstep(0.90, 0.998, shore);
        float foamWave = 0.45 + 0.55 * sin(vWorld.x * 0.18 + vWorld.z * 0.27 + uTime * 1.6);
        float foam = foamBand * foamWave * (0.55 + 0.45 * sin(vWorld.z * 0.7 + uTime * 2.1));
        float dither = fract(sin(dot(vWorld.xz, vec2(12.9898, 78.233))) * 43758.5453);
        float dither2 = fract(sin(dot(vWorld.xz * 2.7, vec2(39.346, 11.135))) * 23421.631);
        float dither3 = fract(sin(dot(vWorld.xz * 0.41, vec2(19.19, 47.77))) * 19341.17);
        float dither4 = fract(sin(dot(vWorld.xz * 5.3, vec2(27.17, 61.91))) * 17431.53);
        float dither5 = fract(sin(dot(vWorld.xz * 0.17, vec2(8.17, 33.41))) * 12543.21);
        vec3 col = mix(water, env, 0.022 + fres * 0.26 * (0.16 + 0.84 * (1.0 - depthTint)));
        col += toLinear(vec3(1.0, 0.95, 0.78)) * spec * 54.0;
        col += toLinear(vec3(1.0, 0.88, 0.56)) * mid * 18.4;
        col += toLinear(vec3(0.98, 0.82, 0.50)) * broad * 2.45;
        col += toLinear(vec3(1.0, 0.88, 0.54)) * path * (mid * 8.4 + spec * 15.2);
        col += toLinear(vec3(1.0, 0.96, 0.82)) * sparkle * (5.2 + spec * 7.2);
        col += toLinear(vec3(1.0, 0.90, 0.62)) * path * broad * 2.50;
        float dither6 = fract(sin(dot(vWorld.xz * 0.07, vec2(5.17, 19.41))) * 9751.13);
        float dither7 = fract(sin(dot(vWorld.xz * 9.1, vec2(41.3, 17.9))) * 15731.77);
        col += ((dither - 0.5) * 0.128 + (dither2 - 0.5) * 0.096 + (dither3 - 0.5) * 0.082 + (dither4 - 0.5) * 0.066 + (dither5 - 0.5) * 0.070 + (dither6 - 0.5) * 0.054 + (dither7 - 0.5) * 0.040);
        col = mix(col, toLinear(vec3(0.62, 0.90, 0.92)), clamp(foam, 0.0, 1.0) * 0.28);
        float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        float horizonFade = smoothstep(520.0, 1600.0, vFogDepth);
        col = mix(col, mix(fogColor, toLinear(vec3(0.06, 0.18, 0.28)), 0.62), clamp(fogFactor * 0.03 + horizonFade * 0.16, 0.0, 0.28));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const strips = quality === "high" ? 220 : 120;
  const group = new THREE.Group();
  const material = waterMat;
  group.add(oceanRibbon(-(ROAD_HALF + 11.4), -(ROAD_HALF + 860), -0.28, material, strips));
  const fillGeo = new THREE.PlaneGeometry(2200, 2600, quality === "high" ? 160 : 80, quality === "high" ? 180 : 90);
  fillGeo.rotateX(-Math.PI / 2);
  const fillShore = new Float32Array(fillGeo.attributes.position.count);
  const fillPos = fillGeo.attributes.position;
  const fillX = -1180;
  for (let i = 0; i < fillPos.count; i++) {
    const worldX = fillPos.getX(i) + fillX;
    const dist = Math.max(0, -worldX - (ROAD_HALF + 11.4));
    fillShore[i] = Math.max(0, 1 - dist / 78);
  }
  fillGeo.setAttribute("shore", new THREE.BufferAttribute(fillShore, 1));
  const fill = new THREE.Mesh(fillGeo, material);
  fill.position.set(fillX, -0.30, 420);
  fill.receiveShadow = false;
  group.add(fill);
  return group;
}

function dressPalmMaterial(src) {
  const mat = src.clone();
  if (mat.alphaTest > 0 || mat.transparent || mat.alphaMap) {
    mat.transparent = false;
    mat.alphaTest = Math.max(mat.alphaTest || 0, 0.22);
    mat.depthWrite = true;
    mat.side = THREE.DoubleSide;
  }
  mat.envMapIntensity = 0.14;
  mat.roughness = Math.max(mat.roughness || 0.7, 0.82);
  const trunkMat = /trunk|bark|stem/i.test(mat.name || "");
  if (!trunkMat) {
    mat.color = new THREE.Color(0x2c4526);
    mat.roughness = 0.92;
    mat.metalness = 0;
  }
  if (trunkMat && barkMap) {
    mat.map = barkMap;
    mat.color = new THREE.Color(0xc4b09a);
    mat.roughness = 0.92;
  }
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
    if (!trunkMat) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <color_fragment>",
        "#include <color_fragment>\ndiffuseColor.rgb *= vec3(0.52, 0.68, 0.44);",
      );
    }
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
      dummy.rotation.set(0.03 * ((i % 5) - 2), spot.yaw, 0.02 * ((i % 3) - 1));
      const trunk = /trunk|bark|stem/i.test(part.material.name || "");
      dummy.scale.set(spot.scale * (trunk ? 1.52 : 1.78), spot.scale * (trunk ? 1.12 : 1.22), spot.scale * (trunk ? 1.52 : 1.78));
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
  const stride = quality === "high" ? 5 : 12;
  for (let i = 0; i < samples.length; i += stride) {
    if (i < 16) continue;
    if (hash(i * 1.13) < 0.12) continue;
    const s = samples[i];
    const floors = 6 + Math.floor(hash(i * 3.1) * 28);
    const h = 3.15 * floors;
    const w = 8 + hash(i * 1.7) * 16;
    const d = 8 + hash(i * 2.3) * 12;
    const facade = facades[Math.floor(hash(i * 5.5) * facades.length) % facades.length];
    const p = s.p.clone().addScaledVector(s.side, ROAD_HALF + 52 + d * 0.5 + hash(i * 2.2) * 12);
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
      const floors2 = 5 + Math.floor(hash(i * 4.4) * 10);
      const h2 = 3.15 * floors2;
      const facade2 = facades[Math.floor(hash(i * 6.1) * facades.length) % facades.length];
      const p2 = s.p.clone().addScaledVector(s.side, ROAD_HALF + 64 + d + hash(i * 3.8) * 12);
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
      const floors3 = 10 + Math.floor(hash(i * 7.2) * 6);
      const h3 = 3.15 * floors3;
      const p3 = s.p.clone().addScaledVector(s.side, ROAD_HALF + 96 + d);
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
      const floors4 = 12 + Math.floor(hash(i * 8.6) * 22);
      const h4 = 3.2 * floors4;
      const facade4 = facades[Math.floor(hash(i * 9.4) * facades.length) % facades.length];
      const p4 = s.p.clone().addScaledVector(s.side, ROAD_HALF + 108 + d * 0.4 + hash(i * 4.1) * 14);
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
    mat.color = new THREE.Color(spot.color).lerp(new THREE.Color(0xffffff), 0.55);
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

function makeLaneTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d");
  g.clearRect(0, 0, 256, 256);
  g.fillStyle = "rgba(236, 228, 210, 0.92)";
  g.fillRect(18, 0, 10, 256);
  g.fillRect(228, 0, 10, 256);
  g.fillRect(122, 18, 12, 118);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1 / ((ROAD_HALF - 0.2) * 2), 1 / 8);
  tex.offset.set(0.5, 0);
  tex.anisotropy = quality === "high" ? 8 : 2;
  tex.needsUpdate = true;
  return tex;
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
    map, normalMap: normal, emissive: 0xffc58a, emissiveMap, emissiveIntensity: emit ? 0.42 : 0.04,
    roughness: 0.62, metalness: 0.04, envMapIntensity: 0.7,
  });
}

async function buildWorld() {
  ktx2Loader.detectSupport(renderer);
  const texRoot = quality === "high" ? "assets/tex2k" : "assets/tex1k";
  const [
    asphaltDiff, asphaltNor, asphaltArm,
    sandDiff, sandNor, sandArm,
    concreteDiff, concreteNor, concreteArm,
    rockDiff, rockNor, rockArm,
    forestDiff, forestNor, forestArm,
    grassDiff, grassNor, grassArm,
    pavementDiff, pavementNor, pavementArm,
    waterNor, barkDiff, mosaicDiff, tirewear, bushTex, demTex,
    aerialDiff, aerialNor, aerialArm,
    facadeA, facadeANor, facadeARough, facadeAEmit,
    facadeB, facadeBNor, facadeBRough, facadeBEmit,
    facadeC, facadeCNor, facadeCRough, facadeCEmit,
    facadeD, facadeDNor, facadeDRough, facadeDEmit,
  ] = await Promise.all([
    loadKtx(`${texRoot}/asphalt_diff.ktx2`, true),
    loadKtx(`${texRoot}/asphalt_nor.ktx2`, false),
    loadKtx(`${texRoot}/asphalt_arm.ktx2`, false),
    loadKtx(`${texRoot}/sand_diff.ktx2`, true),
    loadKtx(`${texRoot}/sand_nor.ktx2`, false),
    loadKtx(`${texRoot}/sand_arm.ktx2`, false),
    loadKtx(`${texRoot}/concrete_diff.ktx2`, true),
    loadKtx(`${texRoot}/concrete_nor.ktx2`, false),
    loadKtx(`${texRoot}/concrete_arm.ktx2`, false),
    loadKtx(`${texRoot}/rock_diff.ktx2`, true),
    loadKtx(`${texRoot}/rock_nor.ktx2`, false),
    loadKtx(`${texRoot}/rock_arm.ktx2`, false),
    loadKtx(`${texRoot}/forest_diff.ktx2`, true),
    loadKtx(`${texRoot}/forest_nor.ktx2`, false),
    loadKtx(`${texRoot}/forest_arm.ktx2`, false),
    loadKtx(`${texRoot}/grass_diff.ktx2`, true),
    loadKtx(`${texRoot}/grass_nor.ktx2`, false),
    loadKtx(`${texRoot}/grass_arm.ktx2`, false),
    loadKtx(`${texRoot}/pavement_diff.ktx2`, true),
    loadKtx(`${texRoot}/pavement_nor.ktx2`, false),
    loadKtx(`${texRoot}/pavement_arm.ktx2`, false),
    loadKtx(`${texRoot}/water_nor.ktx2`, false),
    loadKtx(`${texRoot}/bark_diff.ktx2`, true),
    loadKtx(`${texRoot}/mosaic_diff.ktx2`, true),
    loadTexture("assets/tex/tirewear.webp", true),
    loadTexture("assets/tex/bush.webp", true),
    loadTexture("assets/terrain/rio_sugarloaf_dem.png", false),
    loadKtx(`${texRoot}/aerial_diff.ktx2`, true),
    loadKtx(`${texRoot}/aerial_nor.ktx2`, false),
    loadKtx(`${texRoot}/aerial_arm.ktx2`, false),
    loadKtx(`${texRoot}/facade_a_diff.ktx2`, true),
    loadKtx(`${texRoot}/facade_a_nor.ktx2`, false),
    loadKtx(`${texRoot}/facade_a_rough.ktx2`, false),
    loadTexture("assets/tex/facade_a_emit.webp", true),
    loadKtx(`${texRoot}/facade_b_diff.ktx2`, true),
    loadKtx(`${texRoot}/facade_b_nor.ktx2`, false),
    loadKtx(`${texRoot}/facade_b_rough.ktx2`, false),
    loadTexture("assets/tex/facade_b_emit.webp", true),
    loadKtx(`${texRoot}/facade_c_diff.ktx2`, true),
    loadKtx(`${texRoot}/facade_c_nor.ktx2`, false),
    loadKtx(`${texRoot}/facade_c_rough.ktx2`, false),
    loadTexture("assets/tex/facade_c_emit.webp", true),
    loadKtx(`${texRoot}/facade_d_diff.ktx2`, true),
    loadKtx(`${texRoot}/facade_d_nor.ktx2`, false),
    loadKtx(`${texRoot}/facade_d_rough.ktx2`, false),
    loadTexture("assets/tex/facade_d_emit.webp", true),
  ]);

  const hdr = await new RGBELoader().loadAsync(asset("assets/hdr/qwantani_sunset_puresky_1k.hdr"));
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  envMap = pmrem.fromEquirectangular(hdr).texture;
  scene.environment = envMap;
  scene.background = null;
  scene.environmentIntensity = 1.02;
  pmrem.dispose();
  skyDome = makeSunsetSky(hdr);
  skyDome.material.toneMapped = false;
  scene.add(skyDome);

  const loader = makeLoader();
  const [coupe, concept, coconut, royal] = await Promise.all([
    loader.loadAsync(asset("assets/models/coupe.glb")),
    loader.loadAsync(asset("assets/models/concept.glb")),
    loader.loadAsync(asset("assets/models/palm_coconut.glb")),
    loader.loadAsync(asset("assets/models/palm_royal.glb")),
  ]);
  carTemplates = [fitCar(coupe.scene), fitCar(concept.scene)];
  carTemplates.forEach((template) => stripBrandMarks(template));
  palmSwayMats = [];
  barkMap = barkDiff;
  barkMap.wrapS = barkMap.wrapT = THREE.RepeatWrapping;
  const coconutParts = collectPalmParts(coconut.scene);
  const royalParts = collectPalmParts(royal.scene);

  // Qwantani sunset sun, rotated so the low sun sits in the title
  // and seafront views and rakes warm light across the boulevard.
  skyYaw = -0.18;
  scene.environmentRotation.y = skyYaw;
  scene.environmentIntensity = 1.16;
  if (skyDome) skyDome.material.uniforms.uYaw.value = skyYaw;
  sunDir.set(0.804, 0.118, 0.585).applyAxisAngle(new THREE.Vector3(0, 1, 0), skyYaw).normalize();
  if (skyDome) skyDome.material.uniforms.uSun.value.copy(sunDir);

  curve = makeCurve();
  trackLength = curve.getLength();
  samples = sampleTrack(quality === "high" ? 560 : 320);

  const asphalt = pbrArm(asphaltDiff, asphaltNor, asphaltArm, 3.8, {
    color: 0xe6d3b8, roughness: 0.58, metalness: 0.06, envMapIntensity: 0.62,
  });
  asphalt.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
      diffuseColor.rgb = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(0.84));
      diffuseColor.rgb *= vec3(1.16, 1.08, 0.96);`,
    );
  };
  scene.add(ribbon(-ROAD_HALF, ROAD_HALF, ROAD_Y, asphalt));

  const wear = new THREE.MeshStandardMaterial({
    map: tirewear, transparent: true, opacity: 0.34, roughness: 0.78, depthWrite: false,
  });
  tirewear.wrapS = tirewear.wrapT = THREE.RepeatWrapping;
  tirewear.repeat.set(0.18, 0.08);
  const wearMesh = ribbon(-3.6, 3.6, 0.038, wear, 1);
  scene.add(wearMesh);

  mosaicDiff.wrapS = mosaicDiff.wrapT = THREE.RepeatWrapping;
  const walk = new THREE.MeshStandardMaterial({
    map: mosaicDiff, roughness: 0.78, metalness: 0.02, envMapIntensity: 0.42,
  });
  photoMats.push(walk);
  scene.add(promenade(ROAD_HALF, ROAD_HALF + 3.6, 0.12, walk));
  scene.add(promenade(-(ROAD_HALF + 4.4), -ROAD_HALF, 0.12, walk));

  const sand = pbrArm(sandDiff, sandNor, sandArm, 5.5);
  scene.add(ribbon(-(ROAD_HALF + 12.4), -(ROAD_HALF + 4.2), -0.08, sand));

  const grass = pbrArm(grassDiff, grassNor, grassArm, 3.2, { color: 0xb7c49a });
  scene.add(ribbon(ROAD_HALF + 3.5, ROAD_HALF + 7.6, 0.04, grass));
  scene.add(ribbon(-(ROAD_HALF + 7.2), -(ROAD_HALF + 4.3), 0.02, grass));

  const laneTex = makeLaneTexture();
  const laneMat = new THREE.MeshStandardMaterial({
    map: laneTex, transparent: true, depthWrite: false, roughness: 0.58, metalness: 0.02, polygonOffset: true, polygonOffsetFactor: -1,
  });
  scene.add(ribbon(-ROAD_HALF + 0.2, ROAD_HALF - 0.2, 0.046, laneMat, 1));
  const gutterMat = pbrArm(concreteDiff, concreteNor, concreteArm, 1.4, { color: 0x8d8680, roughness: 0.82, metalness: 0.02 });
  scene.add(ribbon(ROAD_HALF - 0.62, ROAD_HALF - 0.22, 0.038, gutterMat));
  scene.add(ribbon(-(ROAD_HALF - 0.22), -(ROAD_HALF - 0.62), 0.038, gutterMat));
  const curbMatHigh = pbrArm(concreteDiff, concreteNor, concreteArm, 1.6, { color: 0xf3eee6, roughness: 0.7, metalness: 0.02, envMapIntensity: 0.35 });
  scene.add(ribbon(ROAD_HALF - 0.22, ROAD_HALF + 0.16, 0.15, curbMatHigh));
  scene.add(ribbon(-(ROAD_HALF + 0.16), -(ROAD_HALF - 0.22), 0.15, curbMatHigh));

  scene.add(makePhotoWater(waterNor));

  const inland = new THREE.Mesh(
    new THREE.PlaneGeometry(900, 1600),
    pbrArm(forestDiff, forestNor, forestArm, 7, { color: 0xc5d8a0 }),
  );
  inland.rotation.x = -Math.PI / 2;
  inland.position.set(620, -0.22, 520);
  inland.receiveShadow = true;
  scene.add(inland);

  const island = new THREE.Mesh(
    new THREE.PlaneGeometry(260, 460),
    pbrArm(grassDiff, grassNor, grassArm, 6.5, { color: 0xd5e4b4 }),
  );
  island.rotation.x = -Math.PI / 2;
  island.position.set(112, -0.16, 204);
  island.receiveShadow = true;
  scene.add(island);

  scene.add(makeRioTerrain(demTex, rockDiff, rockNor, rockArm, forestDiff, forestNor, forestArm, grassDiff, aerialDiff, aerialNor));
  scene.add(makePeaks(rockDiff, rockNor, rockArm, aerialDiff, aerialNor, grassDiff));

  const palmStride = quality === "high" ? 4 : 9;
  const palmSpots = [];
  const lampSpots = [];
  const bushSpots = [];
  for (let i = 0; i < samples.length; i += palmStride) {
    const s = samples[i];
    const royalHere = quality === "high" && i % (palmStride * 3) === 0;
    palmSpots.push({
      p: s.p.clone().addScaledVector(s.side, -(ROAD_HALF + 7.6)),
      yaw: i * 0.73,
      scale: royalHere ? 0.78 + hash(i) * 0.55 : 0.84 + hash(i) * 0.70,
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

  const wallMat = pbrArm(concreteDiff, concreteNor, concreteArm, 2.2, {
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

  sun = new THREE.DirectionalLight(0xffc48a, 3.15);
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
  scene.add(new THREE.HemisphereLight(0xffd8b0, 0x3a4a40, 0.78));
  scene.add(new THREE.AmbientLight(0xffd4aa, 0.20));

  if (quality === "high") {
    csm = new CSM({
      camera,
      parent: scene,
      cascades: 3,
      maxFar: 280,
      mode: "practical",
      shadowMapSize: 2048,
      lightDirection: sunDir.clone().multiplyScalar(-1),
      lightIntensity: 2.95,
    });
    csm.fade = true;
    sun.castShadow = false;
  }

  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (csm && mat && mat.isMeshStandardMaterial) csm.setupMaterial(mat);
    }
  });
  {
    const prev = asphalt.onBeforeCompile;
    asphalt.onBeforeCompile = (shader, renderer) => {
      if (prev) prev(shader, renderer);
      if (!shader.fragmentShader.includes("asphaltLift")) {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          diffuseColor.rgb = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(0.84));
          diffuseColor.rgb *= vec3(1.16, 1.08, 0.96); // asphaltLift`,
        );
      }
    };
    asphalt.customProgramCacheKey = () => `asphalt-lift-${quality}`;
    asphalt.needsUpdate = true;
  }

  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const effects = [];
  if (quality === "high") {
    effects.push(new SSAOEffect(camera, null, {
      blendFunction: BlendFunction.MULTIPLY,
      samples: 9,
      rings: 4,
      radius: 0.12,
      intensity: 1.15,
      luminanceInfluence: 0.55,
    }));
  }
  effects.push(new BloomEffect({
    intensity: quality === "high" ? 0.16 : 0.08,
    luminanceThreshold: 0.90,
    luminanceSmoothing: 0.18,
    mipmapBlur: true,
  }));
  effects.push(new HueSaturationEffect({ hue: -0.02, saturation: -0.08 }));
  effects.push(new BrightnessContrastEffect({ brightness: 0.035, contrast: 0.09 }));
  effects.push(new VignetteEffect({ offset: 0.34, darkness: 0.26 }));
  effects.push(new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
  if (quality === "high") effects.push(new SMAAEffect({ preset: SMAAPreset.MEDIUM }));
  composer.addPass(new EffectPass(camera, ...effects));

  await placeCoastProps(loader);
  await placePeople(loader);
  if (quality === "high") { /* high quality already loads the 2k maps */ }
}

async function placeCoastProps(loader) {
  const ids = [
    ["assets/models/ph/painted_wooden_bench.glb", 0.9],
    ["assets/models/ph/street_lamp_01.glb", 1.0],
    ["assets/models/ph/shrub_02.glb", 1.1],
    ["assets/models/ph/fern_02.glb", 1.0],
    ["assets/models/ph/planter_box_01.glb", 1.0],
    ["assets/models/ph/fire_hydrant.glb", 1.0],
    ["assets/models/ph/metal_trash_can.glb", 1.0],
    ["assets/models/ph/outdoor_table_chair_set_01.glb", 1.0],
    ["assets/models/cc0/parasol.glb", 1.15],
    ["assets/models/cc0/bike_rack.glb", 1.0],
    ["assets/models/cc0/kiosk.glb", 1.0],
    ["assets/models/cc0/beach_bench.glb", 1.0],
  ];
  const loaded = {};
  await Promise.all(ids.map(async ([url]) => {
    try { loaded[url] = await loader.loadAsync(asset(url)); } catch (err) { console.warn(url, err); }
  }));
  const put = (url, x, z, yaw, scale) => {
    const src = loaded[url];
    if (!src) return;
    const root = src.scene.clone(true);
    root.position.set(x, 0, z);
    root.rotation.y = yaw;
    root.scale.setScalar(scale);
    root.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = quality === "high";
      obj.receiveShadow = true;
      if (csm && obj.material && obj.material.isMeshStandardMaterial) csm.setupMaterial(obj.material);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (mat && (mat.alphaTest > 0 || mat.transparent || /leaf|shrub|fern/i.test(mat.name || ""))) {
          mat.transparent = false;
          mat.alphaTest = Math.max(mat.alphaTest || 0, 0.4);
          mat.side = THREE.DoubleSide;
        }
        if (mat && mat.color && /person|body|skin|human/i.test((obj.name || "") + (mat.name || ""))) {
          mat.color.set(0xc68642);
        }
      }
    });
    scene.add(root);
  };
  const step = quality === "high" ? 8 : 16;
  for (let i = 0; i < samples.length; i += step) {
    const s = samples[i];
    const inland = s.p.clone().addScaledVector(s.side, ROAD_HALF + 2.4);
    const beach = s.p.clone().addScaledVector(s.side, -(ROAD_HALF + 8.6));
    put("assets/models/ph/painted_wooden_bench.glb", inland.x, inland.z, Math.atan2(s.tan.x, s.tan.z), 0.9);
    if (i % (step * 2) === 0) put("assets/models/ph/street_lamp_01.glb", inland.x + s.side.x * 0.4, inland.z + s.side.z * 0.4, 0, 1);
    if (i % (step * 3) === 0) put("assets/models/ph/fire_hydrant.glb", inland.x - s.tan.x * 2, inland.z - s.tan.z * 2, 0, 1);
    if (i % (step * 3) === 1) put("assets/models/ph/metal_trash_can.glb", inland.x + s.tan.x * 2.2, inland.z + s.tan.z * 2.2, 0.4, 1);
    if (i % (step * 4) === 0) put("assets/models/ph/planter_box_01.glb", inland.x + s.side.x * 1.1, inland.z + s.side.z * 1.1, 0.2, 1);
    if (quality === "high" || i % (step * 2) === 0) {
      put("assets/models/ph/shrub_02.glb", inland.x + s.side.x * 2.2, inland.z + s.side.z * 2.2, i * 0.3, 1.05);
      put("assets/models/ph/fern_02.glb", inland.x + s.side.x * 2.8, inland.z + s.side.z * 2.8, i * 0.5, 1);
    }
    if (i % (step * 2) === 0) {
      put("assets/models/cc0/parasol.glb", beach.x, beach.z, i * 0.2, 1.35);
      put("assets/models/cc0/beach_bench.glb", beach.x - 1.6, beach.z, 1.2, 1);
      put("assets/models/ph/outdoor_table_chair_set_01.glb", beach.x + 2.1, beach.z - 0.4, 0.7, 1);
    }
    if (i % (step * 5) === 0) {
      put("assets/models/cc0/kiosk.glb", inland.x + s.side.x * 3.4, inland.z + s.side.z * 3.4, Math.atan2(s.tan.x, s.tan.z), 1);
      put("assets/models/ph/outdoor_table_chair_set_01.glb", inland.x + s.side.x * 4.6, inland.z + s.side.z * 4.6, 0.5, 1);
      put("assets/models/cc0/bike_rack.glb", inland.x - s.side.x * 0.2, inland.z - s.side.z * 0.2, Math.atan2(s.tan.x, s.tan.z), 1);
    }
  }
}

function fitPerson(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const height = Math.max(0.001, box.max.y - box.min.y);
  root.scale.setScalar(1.72 / height);
  root.updateMatrixWorld(true);
  box.setFromObject(root);
  root.position.y -= box.min.y;
  return root;
}

function dressPerson(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = quality === "high";
    obj.receiveShadow = true;
    obj.frustumCulled = false;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      if (csm && mat.isMeshStandardMaterial) csm.setupMaterial(mat);
      if (mat.map) mat.map.colorSpace = THREE.SRGBColorSpace;
      mat.envMapIntensity = 0.55;
    }
  });
}

async function placePeople(loader) {
  crowd.length = 0;
  crowdMixers.length = 0;
  const ids = quality === "high"
    ? ["f01", "f04", "f08", "f12", "m03", "m07", "m11", "m16"]
    : ["f01", "m03", "f08", "m11"];
  const loaded = {};
  await Promise.all(ids.map(async (id) => {
    try { loaded[id] = await loader.loadAsync(asset(`assets/models/people/${id}.glb`)); } catch (err) { console.warn(id, err); }
  }));
  let femaleAnims = null;
  let maleAnims = null;
  try { femaleAnims = await loader.loadAsync(asset("assets/models/people/anims_female.glb")); } catch (err) { console.warn(err); }
  try { maleAnims = await loader.loadAsync(asset("assets/models/people/anims_male.glb")); } catch (err) { console.warn(err); }
  const clipOf = (pack, name) => pack && pack.animations.find((clip) => clip.name === name);
  const spots = [];
  const step = quality === "high" ? 3 : 10;
  for (let i = 8; i < samples.length; i += step) {
    const s = samples[i];
    const beach = hash(i * 1.7) > 0.34;
    const lateral = beach ? -(ROAD_HALF + 6.8 + hash(i) * 4.0) : (ROAD_HALF + 2.4 + hash(i + 2) * 1.6);
    const along = (hash(i * 4.4) - 0.5) * 3.2;
    spots.push({
      p: s.p.clone().addScaledVector(s.side, lateral).addScaledVector(s.tan, along),
      yaw: Math.atan2(s.tan.x, s.tan.z) + (hash(i * 2.2) - 0.5) * 1.4,
      walk: hash(i * 5.1) > 0.62,
      beach,
      tan: s.tan.clone(),
      id: ids[Math.floor(hash(i * 8.8) * ids.length) % ids.length],
    });
  }
  spots.forEach((spot, i) => {
    const src = loaded[spot.id];
    if (!src) return;
    const root = fitPerson(cloneSkinned(src.scene));
    dressPerson(root);
    root.position.x = spot.p.x;
    root.position.z = spot.p.z;
    root.position.y += spot.beach ? -0.06 : 0.12;
    root.rotation.y = spot.yaw;
    scene.add(root);
    const pack = spot.id.startsWith("f") ? femaleAnims : maleAnims;
    const clip = clipOf(pack, spot.walk ? (hash(i) > 0.5 ? "walk" : "stroll") : (hash(i + 3) > 0.5 ? "idle" : "idle_look_around"));
    let mixer = null;
    if (clip) {
      mixer = new THREE.AnimationMixer(root);
      const action = mixer.clipAction(clip);
      action.play();
      action.time = hash(i * 9.1) * clip.duration;
      crowdMixers.push(mixer);
    }
    crowd.push({ root, mixer, walk: spot.walk, tan: spot.tan, speed: 0.7 + hash(i) * 0.5 });
  });
}

function tickCrowd(dt) {
  for (const mixer of crowdMixers) mixer.update(dt);
  for (const person of crowd) {
    if (!person.walk) continue;
    person.root.position.x += person.tan.x * person.speed * dt;
    person.root.position.z += person.tan.z * person.speed * dt;
  }
}

async function upgradeHighResTextures() {
  const names = [
    "asphalt_diff", "asphalt_nor",
    "sand_diff", "sand_nor",
    "concrete_diff",
    "rock_diff", "rock_nor",
    "forest_diff",
    "grass_diff",
    "pavement_diff", "pavement_nor",
    "facade_a_diff", "facade_b_diff", "facade_c_diff", "facade_d_diff",
    "aerial_diff",
    "bark_diff",
    "mosaic_diff",
  ];
  try {
    const loaded = {};
    await Promise.all(names.map(async (name) => {
      loaded[name] = await loadKtx(`assets/tex2k/${name}.ktx2`, name.endsWith("_diff"));
    }));
    const upgradeMap = (tex) => {
      if (!tex || !tex.name || !tex.name.includes("/tex1k/")) return tex;
      const key = tex.name.split("/tex1k/")[1].replace(".ktx2", "");
      const hi = loaded[key];
      if (!hi) return tex;
      const next = hi.clone();
      next.wrapS = tex.wrapS;
      next.wrapT = tex.wrapT;
      next.repeat.copy(tex.repeat);
      next.colorSpace = tex.colorSpace;
      next.name = hi.name;
      next.needsUpdate = true;
      return next;
    };
    scene.traverse((obj) => {
      if (!obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        mat.map = upgradeMap(mat.map);
        mat.normalMap = upgradeMap(mat.normalMap);
        mat.roughnessMap = upgradeMap(mat.roughnessMap);
        mat.aoMap = upgradeMap(mat.aoMap);
        mat.metalnessMap = upgradeMap(mat.metalnessMap);
        mat.needsUpdate = true;
      }
    });
    if (terrainUpgrade && terrainUpgrade.uniforms) {
      const uniforms = terrainUpgrade.uniforms;
      if (loaded.rock_diff) uniforms.rockMap.value = loaded.rock_diff;
      if (loaded.rock_nor) uniforms.rockNor.value = loaded.rock_nor;
      if (loaded.rock_arm) uniforms.rockRough.value = loaded.rock_arm;
      if (loaded.aerial_diff) uniforms.aerialMap.value = loaded.aerial_diff;
      if (loaded.aerial_nor) uniforms.aerialNor.value = loaded.aerial_nor;
      if (loaded.grass_diff) uniforms.grassMap.value = loaded.grass_diff;
    }
  } catch (err) {
    console.warn("High-res texture upgrade skipped", err);
  }
}

function spawnCars() {
  for (const car of cars) scene.remove(car.mesh);
  cars.length = 0;
  for (let i = 0; i < 7; i++) {
    const mesh = makeCar(CAR_COLORS[i], i);
    scene.add(mesh);
    const slot = 6 - i;
    const lane = (slot % 2 === 0 ? -1 : 1) * 2.5;
    const back = 8 + Math.floor(slot / 2) * 7.6;
    cars.push({
      mesh, player: i === 0, name: i === 0 ? "You" : `Rival ${i}`,
      x: 0, z: 0, heading: 0, speed: 0, slip: 0, steer: 0,
      nitro: 0.45, lap: 0, progress: 0, lastT: 0, armed: false,
      finished: false, finishTime: 0, lane, back, skill: 0.86 + (i % 5) * 0.025, rubber: 1,
      braking: false, roll: 0, pitch: 0,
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
  const ride = car.mesh.userData.ride ?? ROAD_Y;
  car.mesh.position.set(car.x, ride, car.z);
  car.mesh.rotation.y = car.heading;
  const wantRoll = THREE.MathUtils.clamp(-car.steer * Math.min(0.09, car.speed * 0.0024) - car.slip * 0.012, -0.08, 0.08);
  const wantPitch = THREE.MathUtils.clamp((car.braking ? 0.028 : 0) - (car.speed > 8 ? 0.008 : 0), -0.03, 0.04);
  car.roll = (car.roll || 0) + (wantRoll - (car.roll || 0)) * Math.min(1, dt * 8);
  car.pitch = (car.pitch || 0) + (wantPitch - (car.pitch || 0)) * Math.min(1, dt * 7);
  car.mesh.rotation.z = car.roll;
  car.mesh.rotation.x = car.pitch;
  const shadow = car.mesh.userData.contact;
  if (shadow) {
    shadow.position.y = ROAD_Y + 0.014 - ride;
    shadow.rotation.x = -Math.PI / 2 - car.pitch;
    shadow.rotation.z = -car.roll;
  }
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
  if (csm) csm.lightDirection.copy(sunDir).multiplyScalar(-1);
  if (oceanWater) oceanWater.material.uniforms.sunDirection.value.copy(sunDir);
}

function keepCameraInCorridor(pos) {
  if (!samples.length) return;
  const hit = nearestSample(pos.x, pos.z);
  const s = hit.sample;
  const lateral = (pos.x - s.p.x) * s.side.x + (pos.z - s.p.z) * s.side.z;
  const maxInland = ROAD_HALF + 2.6;
  const maxSea = -(ROAD_HALF + 3.4);
  if (lateral > maxInland) {
    pos.x -= s.side.x * (lateral - maxInland);
    pos.z -= s.side.z * (lateral - maxInland);
  } else if (lateral < maxSea) {
    pos.x -= s.side.x * (lateral - maxSea);
    pos.z -= s.side.z * (lateral - maxSea);
  }
}

function keepCameraClear(pos) {
  pos.y = Math.max(pos.y, 1.12);
  for (let pass = 0; pass < 8; pass++) {
    for (const other of cars) {
      const dx = pos.x - other.x;
      const dz = pos.z - other.z;
      const fx = Math.sin(other.heading);
      const fz = Math.cos(other.heading);
      const rx = Math.cos(other.heading);
      const rz = -Math.sin(other.heading);
      const along = dx * fx + dz * fz;
      const side = dx * rx + dz * rz;
      const halfL = 3.25;
      const halfW = 1.78;
      const roof = 1.88;
      if (Math.abs(along) >= halfL || Math.abs(side) >= halfW || pos.y >= roof) continue;
      const pushL = halfL - Math.abs(along);
      const pushW = halfW - Math.abs(side);
      const pushY = roof - pos.y;
      if (other.player && along > -halfL) {
        pos.x -= fx * (along + halfL + 1.35);
        pos.z -= fz * (along + halfL + 1.35);
      } else if (pushY <= pushL && pushY <= pushW) {
        pos.y = roof + 0.42;
      } else if (pushW < pushL) {
        const sign = side >= 0 ? 1 : -1;
        pos.x += rx * sign * (pushW + 0.48);
        pos.z += rz * sign * (pushW + 0.48);
      } else {
        pos.x -= fx * (along + halfL + 0.72);
        pos.z -= fz * (along + halfL + 0.72);
      }
    }
  }
  const player = cars[0];
  if (player && mode !== "title" && mode !== "closeup") {
    const fx = Math.sin(player.heading);
    const fz = Math.cos(player.heading);
    const along = (pos.x - player.x) * fx + (pos.z - player.z) * fz;
    if (along > -5.2) {
      pos.x -= fx * (along + 6.2);
      pos.z -= fz * (along + 6.2);
    }
  }
  if (mode !== "title") keepCameraInCorridor(pos);
  pos.y = Math.max(pos.y, 1.12);
}

function applyCameraNear() {
  let nearest = 80;
  for (const car of cars) {
    const dx = camera.position.x - car.x;
    const dz = camera.position.z - car.z;
    nearest = Math.min(nearest, Math.hypot(dx, dz) - 2.4);
  }
  const nextNear = nearest < 1.8 ? Math.max(0.28, nearest * 0.42) : 0.55;
  if (Math.abs(camera.near - nextNear) > 0.01) {
    camera.near = nextNear;
    camera.updateProjectionMatrix();
  }
}

function updateCamera(dt) {
  const car = cars[0];
  if (!car) return;
  const speed = car.speed || 0;
  const wantFov = mode === "race" ? 62 + Math.min(12, speed * 0.16) : mode === "title" ? 58 : 56;
  camera.fov += (wantFov - camera.fov) * Math.min(1, dt * 3);
  camera.updateProjectionMatrix();
  const vignette = $("speedfx");
  if (vignette) vignette.style.opacity = String(mode === "race" ? Math.min(0.38, speed / 110) : 0);
  if (speedBlur) speedBlur.uniforms.uAmount.value = mode === "race" ? Math.min(0.018, Math.max(0, speed - 18) * 0.00028) : 0;

  if (mode === "peek" && window.__peek) {
    const p = window.__peek;
    camera.position.set(p.x, p.y, p.z);
    camera.lookAt(p.lx, p.ly, p.lz);
    followSun(p.x, p.z);
    return;
  }
  if (mode === "title") {
    const t = performance.now() * 0.00004;
    camera.position.set(-118.0 + Math.sin(t) * 0.35, 18.5, 8.0 + Math.cos(t) * 0.28);
    camera.lookAt(280.0, 38.0, 430.0);
    followSun(0, 20);
    return;
  }
  const fx = Math.sin(car.heading);
  const fz = Math.cos(car.heading);
  const side = new THREE.Vector3(fz, 0, -fx);
  if (mode === "countdown") {
    camera.position.set(car.x - fx * 13.8 - side.x * 1.8, 2.72, car.z - fz * 13.8 - side.z * 1.8);
    keepCameraClear(camera.position);
    applyCameraNear();
    camera.lookAt(car.x + fx * 28 + side.x * 10.5, 2.35, car.z + fz * 28 + side.z * 10.5);
    followSun(car.x, car.z);
    return;
  }
  if (mode === "results") {
    camera.position.set(car.x - fx * 7.85 + side.x * 4.55, 1.36, car.z - fz * 7.85 + side.z * 4.55);
    keepCameraClear(camera.position);
    applyCameraNear();
    camera.lookAt(car.x - fx * 0.55 + side.x * 0.12, 0.86, car.z - fz * 0.55 + side.z * 0.12);
    followSun(car.x, car.z);
    return;
  }
  if (mode === "closeup") {
    camera.position.set(car.x + fx * 3.15 + side.x * 4.05, 0.92, car.z + fz * 3.15 + side.z * 4.05);
    keepCameraClear(camera.position);
    applyCameraNear();
    camera.lookAt(car.x - side.x * 0.35, 0.42, car.z - side.z * 0.42);
    followSun(car.x, car.z);
    return;
  }
  const back = 7.15 + Math.min(1.4, speed * 0.012);
  const want = new THREE.Vector3(car.x - fx * back - side.x * 0.22, 1.86, car.z - fz * back - side.z * 0.22);
  camera.position.lerp(want, 1 - Math.pow(0.0008, dt));
  keepCameraClear(camera.position);
  applyCameraNear();
  camera.lookAt(car.x + fx * 26 + side.x * 2.6, 5.1, car.z + fz * 26 + side.z * 2.6);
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
  if (oceanWater) oceanWater.material.uniforms.time.value = clock.t;
  if (csm) csm.update();
  tickCrowd(dt);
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
  if (skyDome) skyDome.position.copy(camera.position);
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
    chase(t) {
      this.drive(t);
      mode = "peek";
      window.__peek = {
        x: camera.position.x, y: camera.position.y, z: camera.position.z,
        lx: cars[0].x + Math.sin(cars[0].heading) * 28 + Math.cos(cars[0].heading) * 10,
        ly: 4.2,
        lz: cars[0].z + Math.cos(cars[0].heading) * 28 - Math.sin(cars[0].heading) * 10,
      };
    },
    ground() {
      if (!cars.length) spawnCars();
      placeCar(cars[0], 0.08, 0);
      const car = cars[0];
      car.mesh.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(car.mesh.userData.body || car.mesh);
      const wheels = (car.mesh.userData.wheels || []).map((w) => {
        const p = new THREE.Vector3();
        w.wheel.getWorldPosition(p);
        const wb = new THREE.Box3().setFromObject(w.wheel);
        return {
          y: +p.y.toFixed(3),
          r: w.radius || 0.33,
          bottom: +(p.y - (w.radius || 0.33)).toFixed(3),
          meshMin: +wb.min.y.toFixed(3),
          meshMax: +wb.max.y.toFixed(3),
        };
      });
      const shadow = car.mesh.userData.contact;
      return {
        ride: car.mesh.position.y,
        bodyMin: +box.min.y.toFixed(3),
        bodyMax: +box.max.y.toFixed(3),
        shadowY: shadow ? +(car.mesh.position.y + shadow.position.y).toFixed(3) : null,
        wheels,
      };
    },
    peek(x, y, z, lx, ly, lz) {
      mode = "peek";
      camera.position.set(x, y, z);
      camera.lookAt(lx, ly, lz);
      window.__peek = { x, y, z, lx, ly, lz };
    },
    dumpFenderResidual() {
      const car = cars[0];
      if (!car) return null;
      const root = car.mesh.userData.body || car.mesh;
      root.updateMatrixWorld(true);
      const inv = root.matrixWorld.clone().invert();
      const body = root.getObjectByName("body");
      const pos = body.geometry.attributes.position;
      const local = new THREE.Vector3();
      const pts = [];
      for (let i = 0; i < pos.count; i++) {
        local.fromBufferAttribute(pos, i).applyMatrix4(body.matrixWorld).applyMatrix4(inv);
        if (local.x > 0.78 && local.y > 0.46 && local.y < 0.82 && local.z > -1.92 && local.z < -1.22) {
          pts.push({ x: local.x, y: local.y, z: local.z });
        }
      }
      const shield = pts.filter((p) => p.x > 0.84 && p.y > 0.52 && p.y < 0.74 && p.z > -1.78 && p.z < -1.38);
      const support = pts.filter((p) => !(p.y > 0.52 && p.y < 0.74 && p.z > -1.78 && p.z < -1.38));
      const plane = fitPlane(support, "x");
      const residuals = shield.map((p) => {
        const target = plane ? plane(p) : p.x;
        return { x: +p.x.toFixed(4), y: +p.y.toFixed(4), z: +p.z.toFixed(4), dx: +(p.x - target).toFixed(4) };
      }).sort((a, b) => Math.abs(b.dx) - Math.abs(a.dx));
      const top = pts.filter((p) => p.y > 0.72 && p.z > -1.70 && p.z < -1.34);
      return {
        n: pts.length,
        shieldN: shield.length,
        supportN: support.length,
        plane: !!plane,
        maxAbs: residuals[0] ? Math.abs(residuals[0].dx) : 0,
        worst: residuals.slice(0, 16),
        topN: top.length,
        topX: top.length ? [Math.min(...top.map((p) => p.x)), Math.max(...top.map((p) => p.x))] : null,
        yRange: pts.length ? [Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))] : null,
        zRange: pts.length ? [Math.min(...pts.map((p) => p.z)), Math.max(...pts.map((p) => p.z))] : null,
      };
    },
    dumpShield() {
      const car = cars[0];
      if (!car) return null;
      const root = car.mesh.userData.body || car.mesh;
      root.updateMatrixWorld(true);
      const inv = root.matrixWorld.clone().invert();
      const body = root.getObjectByName("body");
      const pos = body.geometry.attributes.position;
      const local = new THREE.Vector3();
      const shield = [];
      const ring = [];
      for (let i = 0; i < pos.count; i++) {
        local.fromBufferAttribute(pos, i).applyMatrix4(body.matrixWorld).applyMatrix4(inv);
        const p = { x: local.x, y: local.y, z: local.z };
        if (p.x > 0.88 && p.y > 0.48 && p.y < 0.66 && p.z > -1.74 && p.z < -1.46) shield.push([+p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4)]);
        else if (p.x > 0.90 && p.y > 0.44 && p.y < 0.72 && p.z > -1.82 && p.z < -1.38) ring.push([+p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4)]);
      }
      const xs = shield.map((p) => p[0]);
      const rxs = ring.map((p) => p[0]);
      return {
        shieldN: shield.length,
        ringN: ring.length,
        shieldX: xs.length ? [Math.min(...xs), Math.max(...xs)] : null,
        ringX: rxs.length ? [Math.min(...rxs), Math.max(...rxs)] : null,
        shieldSample: shield.slice(0, 12),
        ringSample: ring.slice(0, 12),
      };
    },
    dumpBodyRelief() {
      const car = cars[0];
      if (!car) return null;
      const root = car.mesh.userData.body || car.mesh;
      root.updateMatrixWorld(true);
      const inv = root.matrixWorld.clone().invert();
      const body = root.getObjectByName("body");
      if (!body) return { error: "no body" };
      const pos = body.geometry.attributes.position;
      const local = new THREE.Vector3();
      const rear = [];
      const fender = [];
      const nose = [];
      for (let i = 0; i < pos.count; i++) {
        local.fromBufferAttribute(pos, i).applyMatrix4(body.matrixWorld).applyMatrix4(inv);
        if (local.z > 1.72 && local.y > 0.86 && Math.abs(local.x) < 0.22) rear.push([+local.x.toFixed(3), +local.y.toFixed(3), +local.z.toFixed(3)]);
        if (Math.abs(local.x) > 0.82 && local.z < -0.62 && local.z > -0.98 && local.y > 0.66 && local.y < 0.86) fender.push([+local.x.toFixed(3), +local.y.toFixed(3), +local.z.toFixed(3)]);
        if (local.z < -2.02 && Math.abs(local.x) < 0.12 && local.y > 0.48 && local.y < 0.72) nose.push([+local.x.toFixed(3), +local.y.toFixed(3), +local.z.toFixed(3)]);
      }
      const stats = (arr) => {
        if (!arr.length) return { n: 0 };
        const ys = arr.map((p) => p[1]);
        const zs = arr.map((p) => p[2]);
        const xs = arr.map((p) => p[0]);
        return { n: arr.length, xmin: Math.min(...xs), xmax: Math.max(...xs), ymin: Math.min(...ys), ymax: Math.max(...ys), zmin: Math.min(...zs), zmax: Math.max(...zs) };
      };
      const bins = {};
      for (let i = 0; i < pos.count; i++) {
        local.fromBufferAttribute(pos, i).applyMatrix4(body.matrixWorld).applyMatrix4(inv);
        if (local.z < 1.78 || local.z > 2.18 || Math.abs(local.x) > 0.28 || local.y < 0.88) continue;
        const key = `${(Math.round(local.x * 40) / 40).toFixed(2)},${(Math.round(local.z * 40) / 40).toFixed(2)}`;
        bins[key] = Math.max(bins[key] || 0, local.y);
      }
      const peaks = Object.entries(bins).map(([k, y]) => ({ k, y: +y.toFixed(3) })).sort((a, b) => b.y - a.y).slice(0, 25);
      return { rear: stats(rear), fender: stats(fender), nose: stats(nose), peaks, rearSample: rear.slice(0, 12), fenderSample: fender.slice(0, 8) };
    },
    dumpRearPatch() {
      const car = cars[0];
      if (!car) return null;
      const root = car.mesh.userData.body || car.mesh;
      root.updateMatrixWorld(true);
      const inv = root.matrixWorld.clone().invert();
      const body = root.getObjectByName("body");
      const pos = body.geometry.attributes.position;
      const local = new THREE.Vector3();
      const pts = [];
      for (let i = 0; i < pos.count; i++) {
        local.fromBufferAttribute(pos, i).applyMatrix4(body.matrixWorld).applyMatrix4(inv);
        if (local.z > 1.95 && local.y > 0.48 && local.y < 0.92 && Math.abs(local.x) < 0.78) {
          pts.push([+local.x.toFixed(3), +local.y.toFixed(3), +local.z.toFixed(3)]);
        }
      }
      const zs = pts.map((p) => p[2]);
      const quarter = [];
      for (let i = 0; i < pos.count; i++) {
        local.fromBufferAttribute(pos, i).applyMatrix4(body.matrixWorld).applyMatrix4(inv);
        if (local.x < -0.52 && local.x > -1.05 && local.z > 1.55 && local.z < 2.35 && local.y > 0.62 && local.y < 1.08) {
          quarter.push([+local.x.toFixed(3), +local.y.toFixed(3), +local.z.toFixed(3)]);
        }
      }
      return {
        n: pts.length,
        zmin: zs.length ? Math.min(...zs) : null,
        zmax: zs.length ? Math.max(...zs) : null,
        pts,
        quarterN: quarter.length,
        quarter,
        high: pts.slice().sort((a, b) => b[2] - a[2]).slice(0, 24),
      };
    },
    dumpReliefBand(kind) {
      const car = cars[0];
      if (!car) return null;
      const root = car.mesh.userData.body || car.mesh;
      root.updateMatrixWorld(true);
      const inv = root.matrixWorld.clone().invert();
      const body = root.getObjectByName("body");
      const pos = body.geometry.attributes.position;
      const local = new THREE.Vector3();
      const bins = {};
      for (let i = 0; i < pos.count; i++) {
        local.fromBufferAttribute(pos, i).applyMatrix4(body.matrixWorld).applyMatrix4(inv);
        let key = null;
        let val = 0;
        if (kind === "horse" && Math.abs(local.x) < 0.16 && local.z > 1.88 && local.z < 2.18 && local.y > 0.88) {
          key = `${local.x.toFixed(2)},${local.z.toFixed(2)}`;
          val = local.y;
        } else if (kind === "nose" && Math.abs(local.x) < 0.14 && local.z < -2.00 && local.z > -2.28 && local.y > 0.46 && local.y < 0.70) {
          key = `${local.x.toFixed(2)},${local.y.toFixed(2)}`;
          val = -local.z;
        } else if (kind === "rearEmblem" && Math.abs(local.x) < 0.12 && local.z > 2.12 && local.y > 0.62 && local.y < 0.82) {
          key = `${local.x.toFixed(2)},${local.y.toFixed(2)}`;
          val = local.z;
        } else if (kind === "fender" && local.x > 0.78 && local.z < -0.55 && local.z > -1.15 && local.y > 0.62 && local.y < 0.86) {
          key = `${local.z.toFixed(2)},${local.y.toFixed(2)}`;
          val = local.x;
        }
        if (!key) continue;
        bins[key] = Math.max(bins[key] || -9, val);
      }
      const peaks = Object.entries(bins).map(([k, v]) => ({ k, v: +v.toFixed(3) })).sort((a, b) => b.v - a.v).slice(0, 20);
      const lows = Object.entries(bins).map(([k, v]) => ({ k, v: +v.toFixed(3) })).sort((a, b) => a.v - b.v).slice(0, 8);
      return { kind, n: Object.keys(bins).length, peaks, lows };
    },
    dumpMeshIslands(meshName, index = 0) {
      const car = cars[index];
      if (!car) return [];
      const root = car.mesh.userData.body || car.mesh;
      root.updateMatrixWorld(true);
      const inv = root.matrixWorld.clone().invert();
      const obj = root.getObjectByName(meshName);
      if (!obj || !obj.geometry) return [];
      const geo = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry;
      const pos = geo.attributes.position;
      const parent = new Int32Array(pos.count);
      for (let i = 0; i < pos.count; i++) parent[i] = i;
      const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
      const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
      const welded = new Map();
      const keyOf = (i) => `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
      for (let i = 0; i < pos.count; i++) {
        const key = keyOf(i);
        if (welded.has(key)) union(i, welded.get(key));
        else welded.set(key, i);
      }
      for (let i = 0; i < pos.count; i += 3) { union(i, i + 1); union(i + 1, i + 2); }
      const groups = new Map();
      const local = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        const id = find(i);
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(i);
      }
      const islands = [];
      for (const ids of groups.values()) {
        const min = new THREE.Vector3(9, 9, 9);
        const max = new THREE.Vector3(-9, -9, -9);
        for (const i of ids) {
          local.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld).applyMatrix4(inv);
          min.min(local); max.max(local);
        }
        const size = max.clone().sub(min);
        const center = min.clone().add(max).multiplyScalar(0.5);
        islands.push({ n: ids.length, c: center.toArray().map((v) => +v.toFixed(3)), s: size.toArray().map((v) => +v.toFixed(3)) });
      }
      islands.sort((a, b) => b.n - a.n);
      return islands;
    },
    dumpBodyIslands(index = 0) {
      const car = cars[index];
      if (!car) return [];
      const root = car.mesh.userData.body || car.mesh;
      root.updateMatrixWorld(true);
      const inv = root.matrixWorld.clone().invert();
      const local = new THREE.Vector3();
      const out = [];
      root.traverse((obj) => {
        if (!obj.isMesh || !/^(body|chrome|metal|trim|plastic_gray|carbon_fibre_trim)$/i.test(obj.name || "")) return;
        const geo = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry;
        const pos = geo.attributes.position;
        const parent = new Int32Array(pos.count);
        for (let i = 0; i < pos.count; i++) parent[i] = i;
        const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
        const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
        const welded = new Map();
        const keyOf = (i) => `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
        for (let i = 0; i < pos.count; i++) {
          const key = keyOf(i);
          if (welded.has(key)) union(i, welded.get(key));
          else welded.set(key, i);
        }
        for (let i = 0; i < pos.count; i += 3) { union(i, i + 1); union(i + 1, i + 2); }
        const groups = new Map();
        for (let i = 0; i < pos.count; i++) {
          const id = find(i);
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id).push(i);
        }
        const islands = [];
        for (const ids of groups.values()) {
          const min = new THREE.Vector3(9, 9, 9);
          const max = new THREE.Vector3(-9, -9, -9);
          for (const i of ids) {
            local.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld).applyMatrix4(inv);
            min.min(local); max.max(local);
          }
          const size = max.clone().sub(min);
          const center = min.clone().add(max).multiplyScalar(0.5);
          islands.push({
            n: ids.length,
            c: center.toArray().map((v) => +v.toFixed(3)),
            s: size.toArray().map((v) => +v.toFixed(3)),
          });
        }
        islands.sort((a, b) => b.n - a.n);
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        out.push({
          mesh: obj.name,
          visible: obj.visible,
          groups: obj.geometry.groups,
          mats: mats.map((m) => ({ name: m && m.name, color: m && m.color && m.color.getHex(), vertexColors: m && m.vertexColors })),
          islandCount: islands.length,
          largest: islands[0],
          small: islands.filter((isle) => isle.n < 4000).slice(0, 40),
          all: islands,
        });
      });
      return out;
    },
    dumpMeshes(index = 0) {
      const car = cars[index];
      if (!car) return [];
      const root = car.mesh.userData.body || car.mesh;
      const out = [];
      root.traverse((obj) => {
        if (!obj.isMesh) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        out.push({
          name: obj.name,
          visible: obj.visible,
          verts: obj.geometry && obj.geometry.attributes.position ? obj.geometry.attributes.position.count : 0,
          mats: mats.map((m) => m && m.name),
          maps: mats.map((m) => !!(m && m.map)),
        });
      });
      return out;
    },
    hideNamed(names) {
      const car = cars[0];
      if (!car) return [];
      const root = car.mesh.userData.body || car.mesh;
      const hit = [];
      root.traverse((obj) => {
        if (obj.isMesh && names.includes(obj.name)) {
          obj.visible = false;
          hit.push(obj.name);
        }
      });
      return hit;
    },
    setMeshVisible(names, visible) {
      const car = cars[0];
      if (!car) return [];
      const root = car.mesh.userData.body || car.mesh;
      const hit = [];
      root.traverse((obj) => {
        if (obj.isMesh && names.includes(obj.name)) {
          obj.visible = visible;
          hit.push(obj.name);
        }
      });
      return hit;
    },
    dumpMatColors(index = 0) {
      const car = cars[index];
      if (!car) return [];
      const root = car.mesh.userData.body || car.mesh;
      const out = [];
      root.traverse((obj) => {
        if (!obj.isMesh) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        out.push({
          name: obj.name,
          visible: obj.visible,
          mats: mats.map((m) => ({
            name: m && m.name,
            color: m && m.color && m.color.getHex(),
            map: !!(m && m.map),
            normalMap: !!(m && m.normalMap),
            roughnessMap: !!(m && m.roughnessMap),
            vertexColors: !!(m && m.vertexColors),
            hasColorAttr: !!(obj.geometry && obj.geometry.attributes.color),
          })),
        });
      });
      return out;
    },
    dumpBadges() {
      const car = cars[0];
      if (!car) return [];
      const root = car.mesh.userData.body || car.mesh;
      root.updateMatrixWorld(true);
      const inv = root.matrixWorld.clone().invert();
      const local = new THREE.Vector3();
      const out = [];
      root.traverse((obj) => {
        if (!obj.isMesh) return;
        const geo = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry;
        const pos = geo.attributes.position;
        if (!pos) return;
        const parent = new Int32Array(pos.count);
        for (let i = 0; i < pos.count; i++) parent[i] = i;
        const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
        const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
        const welded = new Map();
        const keyOf = (i) => `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
        for (let i = 0; i < pos.count; i++) {
          const key = keyOf(i);
          if (welded.has(key)) union(i, welded.get(key));
          else welded.set(key, i);
        }
        for (let i = 0; i < pos.count; i += 3) { union(i, i + 1); union(i + 1, i + 2); }
        const groups = new Map();
        for (let i = 0; i < pos.count; i++) {
          const id = find(i);
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id).push(i);
        }
        for (const ids of groups.values()) {
          const min = new THREE.Vector3(9, 9, 9);
          const max = new THREE.Vector3(-9, -9, -9);
          for (const i of ids) {
            local.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld).applyMatrix4(inv);
            min.min(local); max.max(local);
          }
          const size = max.clone().sub(min);
          const longest = Math.max(size.x, size.y, size.z);
          const center = min.clone().add(max).multiplyScalar(0.5);
          const rear = center.z > 1.7 && Math.abs(center.x) < 0.45 && center.y > 0.45;
          const fender = Math.abs(center.x) > 0.72 && center.z < -0.45 && center.z > -1.15 && center.y > 0.5;
          const nose = Math.abs(center.z) > 1.9 && Math.abs(center.x) < 0.25;
          if (!(rear || fender || nose) && longest > 0.22) continue;
          if (!(rear || fender || nose) && !/chrome|metal|trim|body|yellow|blue|badge|logo/i.test(obj.name || "")) continue;
          out.push({
            mesh: obj.name,
            mat: Array.isArray(obj.material) ? obj.material.map((m) => m && m.name) : obj.material && obj.material.name,
            visible: obj.visible,
            n: ids.length,
            c: center.toArray().map((v) => +v.toFixed(3)),
            s: size.toArray().map((v) => +v.toFixed(3)),
            tag: rear ? "rear" : fender ? "fender" : nose ? "nose" : "small",
          });
        }
      });
      out.sort((a, b) => a.mesh.localeCompare(b.mesh) || a.c[2] - b.c[2]);
      return out;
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
      let peakInfo = null;
      scene.traverse((obj) => {
        if (!obj.userData || !obj.userData.peakMat) return;
        obj.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(obj);
        let verts = 0;
        obj.traverse((child) => {
          if (child.geometry && child.geometry.attributes.position) verts += child.geometry.attributes.position.count;
        });
        peakInfo = { pos: obj.position.toArray(), yMin: box.min.y, yMax: box.max.y, verts, visible: obj.visible, worldMin: box.min.toArray(), worldMax: box.max.toArray() };
      });
      return {
        sunDir: sunDir.toArray(), skyYaw, palms: palms.slice(0, 12), peakInfo,
        cam: camera.position.toArray(),
        crowd: crowd.length,
        crowd0: crowd[0] ? { p: crowd[0].root.position.toArray(), scale: crowd[0].root.scale.x, visible: crowd[0].root.visible } : null,
      };
    },
    orient() {
      return cars.map((car) => {
        car.mesh.updateMatrixWorld(true);
        const front = markerPoint(car.mesh, ["wheel_fl", "wheel_fr", "WheelFrontL", "WheelFrontR", "lights", "BodyHeadlights"]);
        const rear = markerPoint(car.mesh, ["wheel_rl", "wheel_rr", "WheelRearL", "WheelRearR", "lights_red", "BodyTaillights"]);
        const fx = Math.sin(car.heading);
        const fz = Math.cos(car.heading);
        const nose = front && rear ? { x: front.x - rear.x, z: front.z - rear.z } : null;
        const along = nose ? nose.x * fx + nose.z * fz : 0;
        const camBehind = cars[0] ? ((camera.position.x - cars[0].x) * Math.sin(cars[0].heading) + (camera.position.z - cars[0].z) * Math.cos(cars[0].heading)) : 0;
        return {
          name: car.name,
          heading: car.heading,
          speed: car.speed,
          noseAlongVelocity: along,
          facingForward: along > 0.4,
          cameraAlong: car.player ? camBehind : undefined,
        };
      });
    },
    rayHits(samplesPx) {
      const raycaster = new THREE.Raycaster();
      const ndc = new THREE.Vector2();
      const root = cars[0] && (cars[0].mesh.userData.body || cars[0].mesh);
      const inv = root ? root.matrixWorld.clone().invert() : null;
      const local = new THREE.Vector3();
      return (samplesPx || []).map(([x, y]) => {
        ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        const hits = raycaster.intersectObjects(scene.children, true).filter((hit) => hit.object && hit.object.visible);
        const hit = hits[0];
        if (!hit) return { x, y, mesh: null };
        if (root && inv) local.copy(hit.point).applyMatrix4(inv);
        return {
          x, y,
          mesh: hit.object.name || hit.object.type,
          mat: hit.object.material && hit.object.material.name,
          local: root ? [+local.x.toFixed(3), +local.y.toFixed(3), +local.z.toFixed(3)] : null,
        };
      });
    },
    rearClose() {
      if (!cars.length) spawnCars();
      $("title").hidden = true;
      $("hud").hidden = true;
      $("results").hidden = true;
      placeCar(cars[0], 0.08, 0);
      cars.forEach((car, i) => {
        if (!car.player) placeCar(car, 0.08 - 0.08 * i, car.lane + 6);
      });
      const car = cars[0];
      const fx = Math.sin(car.heading);
      const fz = Math.cos(car.heading);
      const side = new THREE.Vector3(fz, 0, -fx);
      const x = car.x - fx * 3.6 - side.x * 2.2;
      const z = car.z - fz * 3.6 - side.z * 2.2;
      mode = "peek";
      window.__peek = { x, y: 1.08, z, lx: car.x - fx * 1.7, ly: 0.62, lz: car.z - fz * 1.7 };
      camera.position.set(x, 1.08, z);
      camera.lookAt(window.__peek.lx, window.__peek.ly, window.__peek.lz);
    },
    noseClose() {
      if (!cars.length) spawnCars();
      $("title").hidden = true;
      $("hud").hidden = true;
      $("results").hidden = true;
      placeCar(cars[0], 0.08, 0);
      cars.forEach((car, i) => {
        if (!car.player) placeCar(car, 0.08 - 0.08 * i, car.lane + 6);
      });
      const car = cars[0];
      const fx = Math.sin(car.heading);
      const fz = Math.cos(car.heading);
      const side = new THREE.Vector3(fz, 0, -fx);
      const x = car.x + fx * 3.8 - side.x * 1.6;
      const z = car.z + fz * 3.8 - side.z * 1.6;
      mode = "peek";
      window.__peek = { x, y: 0.92, z, lx: car.x + fx * 1.9, ly: 0.52, lz: car.z + fz * 1.9 };
      camera.position.set(x, 0.92, z);
      camera.lookAt(window.__peek.lx, window.__peek.ly, window.__peek.lz);
    },
    closeup() {
      if (!cars.length) spawnCars();
      mode = "closeup";
      $("title").hidden = true;
      $("hud").hidden = true;
      $("results").hidden = true;
      placeCar(cars[0], 0.24, 0);
      cars.forEach((car, i) => {
        if (!car.player) placeCar(car, 0.24 - 0.045 * i, car.lane + 8);
      });
      const car = cars[0];
      const fx = Math.sin(car.heading);
      const fz = Math.cos(car.heading);
      const side = new THREE.Vector3(fz, 0, -fx);
      mode = "peek";
      window.__peek = {
        x: car.x + fx * 2.2 - side.x * 4.4,
        y: 1.05,
        z: car.z + fz * 2.2 - side.z * 4.4,
        lx: car.x - fx * 0.1,
        ly: 0.18,
        lz: car.z - fz * 0.1,
      };
      camera.position.set(window.__peek.x, window.__peek.y, window.__peek.z);
      camera.lookAt(window.__peek.lx, window.__peek.ly, window.__peek.lz);
    },
    beach() {
      $("title").hidden = true;
      $("hud").hidden = true;
      $("results").hidden = true;
      mode = "peek";
      const step = quality === "high" ? 16 : 36;
      const s = samples[Math.min(samples.length - 1, step)] || samples[0];
      const umbrella = s.p.clone().addScaledVector(s.side, -(ROAD_HALF + 8.4));
      const person = crowd.find((item) => {
        const hit = nearestSample(item.root.position.x, item.root.position.z);
        const lat = (item.root.position.x - hit.sample.p.x) * hit.sample.side.x
          + (item.root.position.z - hit.sample.p.z) * hit.sample.side.z;
        return lat < -(ROAD_HALF + 5) && item.root.position.distanceTo(umbrella) < 36;
      });
      const target = person ? person.root.position.clone().lerp(umbrella, 0.5) : umbrella;
      const eye = target.clone().addScaledVector(s.side, -8.2).addScaledVector(s.tan, -11.5);
      window.__peek = {
        x: eye.x, y: 2.35, z: eye.z,
        lx: target.x + s.tan.x * 3.2 + s.side.x * 0.6, ly: 1.05, lz: target.z + s.tan.z * 3.2 + s.side.z * 0.6,
      };
      camera.position.set(eye.x, 2.35, eye.z);
      camera.lookAt(window.__peek.lx, window.__peek.ly, window.__peek.lz);
    },
    finish() {
      if (!cars.length) spawnCars();
      placeCar(cars[0], 0.2, 0);
      cars.forEach((car, i) => {
        if (!car.player) placeCar(car, 0.2 - 0.028 * i, car.lane);
      });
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
      updateCamera(1);
    },
  };
}

boot();
