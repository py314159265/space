import * as THREE from "three";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { Sky } from "three/addons/objects/Sky.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const BEST_KEY = "coastline-best-lap";
const LAPS = 3;
const ROAD_HALF = 8.4;
const CAR_COLORS = [0xc4452d, 0xe7e1d6, 0x1d4f78, 0xd7a441, 0x2f6b4f, 0x6d3d78, 0x2a2e36];

const canvas = document.getElementById("view");
const $ = (id) => document.getElementById(id);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xe2b089, 0.00048);
const camera = new THREE.PerspectiveCamera(60, 1, 0.2, 12000);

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
    new THREE.TextureLoader().load(url, (tex) => {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.anisotropy = quality === "high" ? 8 : 2;
      resolve(tex);
    }, undefined, reject);
  });
}

function pbr(diff, nor, rough, ao, tileMeters) {
  const maps = [diff, nor, rough, ao].map((tex) => {
    const copy = tex.clone();
    copy.wrapS = copy.wrapT = THREE.RepeatWrapping;
    copy.repeat.set(1 / tileMeters, 1 / tileMeters);
    copy.needsUpdate = true;
    return copy;
  });
  return new THREE.MeshStandardMaterial({
    map: maps[0], normalMap: maps[1], roughnessMap: maps[2], aoMap: maps[3],
    roughness: 1, metalness: 0.02, envMapIntensity: 0.12,
  });
}

function makeCurve() {
  // Coastal straight runs north, sea to the west, city and peaks inland.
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

function ribbon(halfInner, halfOuter, y, material) {
  const pos = [];
  const uv = [];
  const idx = [];
  const n = samples.length;
  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const a = s.p.clone().addScaledVector(s.side, halfInner);
    const b = s.p.clone().addScaledVector(s.side, halfOuter);
    pos.push(a.x, y, a.z, b.x, y, b.z);
    const v = (i / n) * trackLength;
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

function makeCar(color) {
  const root = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({
    color, metalness: 0.62, roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.12,
  });
  const dark = new THREE.MeshStandardMaterial({ color: 0x121416, roughness: 0.55, metalness: 0.2 });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x1b2830, metalness: 0.2, roughness: 0.05, transparent: true, opacity: 0.72,
  });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.34, 4.05), paint);
  body.position.y = 0.42;
  body.castShadow = true;
  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.16, 1.35), paint);
  hood.position.set(0, 0.5, 1.35);
  hood.rotation.x = -0.16;
  hood.castShadow = true;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.38, 1.35), glass);
  cabin.position.set(0, 0.78, -0.15);
  cabin.rotation.x = 0.06;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.16, 0.9), paint);
  deck.position.set(0, 0.56, -1.45);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.05, 0.28), paint);
  wing.position.set(0, 0.86, -1.92);
  const plateL = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.22, 0.28), paint);
  plateL.position.set(-0.78, 0.76, -1.92);
  const plateR = plateL.clone();
  plateR.position.x = 0.78;
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(1.96, 0.1, 3.5), dark);
  skirt.position.y = 0.26;
  const lamp = (x, z, c) => {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.1, 0.07),
      new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 2.1 }),
    );
    mesh.position.set(x, 0.44, z);
    return mesh;
  };
  root.add(
    body, hood, cabin, deck, wing, plateL, plateR, skirt,
    lamp(-0.58, 2.28, 0xfff4d2), lamp(0.58, 2.28, 0xfff4d2),
    lamp(-0.6, -2.05, 0xff2a22), lamp(0.6, -2.05, 0xff2a22),
  );
  const wheels = [];
  const tire = new THREE.CylinderGeometry(0.33, 0.33, 0.26, 16);
  const rim = new THREE.CylinderGeometry(0.18, 0.18, 0.28, 12);
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.78 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xc5c1b8, roughness: 0.28, metalness: 0.8 });
  for (const [x, z] of [[-0.9, 1.32], [0.9, 1.32], [-0.9, -1.32], [0.9, -1.32]]) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.33, z);
    const wheel = new THREE.Mesh(tire, tireMat);
    wheel.rotation.z = Math.PI / 2;
    wheel.castShadow = true;
    const hub = new THREE.Mesh(rim, rimMat);
    hub.rotation.z = Math.PI / 2;
    pivot.add(wheel, hub);
    root.add(pivot);
    wheels.push({ pivot, wheel, front: z > 0 });
  }
  root.userData.wheels = wheels;
  return root;
}

function addSky() {
  const sky = new Sky();
  sky.scale.setScalar(8000);
  scene.add(sky);
  const uniforms = sky.material.uniforms;
  uniforms.turbidity.value = 6.5;
  uniforms.rayleigh.value = 2.4;
  uniforms.mieCoefficient.value = 0.006;
  uniforms.mieDirectionalG.value = 0.82;
  const elevation = 5.5;
  const azimuth = 268;
  const phi = THREE.MathUtils.degToRad(90 - elevation);
  const theta = THREE.MathUtils.degToRad(azimuth);
  sunDir.setFromSphericalCoords(1, phi, theta);
  uniforms.sunPosition.value.copy(sunDir);
}

function makePeaks(rock) {
  const geo = new THREE.PlaneGeometry(780, 620, quality === "high" ? 78 : 42, quality === "high" ? 62 : 34);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const peaks = [
    [-160, -40, 168, 120],
    [-20, 40, 236, 150],
    [130, -20, 198, 130],
    [40, 150, 150, 100],
    [-90, 120, 142, 90],
  ];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    let h = 0;
    for (const [px, pz, ph, pr] of peaks) {
      const d = Math.hypot(x - px, z - pz) / pr;
      h = Math.max(h, ph * Math.exp(-d * d * 1.35));
    }
    const ridge = Math.sin(x * 0.035) * Math.cos(z * 0.028) * 10 + Math.sin(x * 0.09 + z * 0.05) * 4;
    pos.setY(i, Math.max(0, h + ridge * Math.min(1, h / 40)));
  }
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, rock);
  mesh.position.set(150, -6, 690);
  mesh.receiveShadow = true;
  mesh.castShadow = quality === "high";
  return mesh;
}

function instanceBoxes(spots, material, cast) {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, spots.length);
  const dummy = new THREE.Object3D();
  spots.forEach((spot, i) => {
    dummy.position.copy(spot.p);
    dummy.rotation.set(0, spot.yaw || 0, 0);
    dummy.scale.set(spot.sx, spot.sy, spot.sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

async function buildWorld() {
  const [
    asphaltDiff, asphaltNor, asphaltRough, asphaltAo,
    sandDiff, sandNor, sandRough, sandAo,
    concreteDiff, concreteNor, concreteRough, concreteAo,
    rockDiff, rockNor, rockRough, rockAo,
  ] = await Promise.all([
    loadTexture("assets/tex/asphalt_diff.jpg", true),
    loadTexture("assets/tex/asphalt_nor.jpg", false),
    loadTexture("assets/tex/asphalt_rough.jpg", false),
    loadTexture("assets/tex/asphalt_ao.jpg", false),
    loadTexture("assets/tex/sand_diff.jpg", true),
    loadTexture("assets/tex/sand_nor.jpg", false),
    loadTexture("assets/tex/sand_rough.jpg", false),
    loadTexture("assets/tex/sand_ao.jpg", false),
    loadTexture("assets/tex/concrete_diff.jpg", true),
    loadTexture("assets/tex/concrete_nor.jpg", false),
    loadTexture("assets/tex/concrete_rough.jpg", false),
    loadTexture("assets/tex/concrete_ao.jpg", false),
    loadTexture("assets/tex/rock_diff.jpg", true),
    loadTexture("assets/tex/rock_nor.jpg", false),
    loadTexture("assets/tex/rock_rough.jpg", false),
    loadTexture("assets/tex/rock_ao.jpg", false),
  ]);

  const hdr = await new RGBELoader().loadAsync("assets/hdr/venice_sunset_1k.hdr");
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(hdr).texture;
  pmrem.dispose();
  addSky();

  curve = makeCurve();
  trackLength = curve.getLength();
  samples = sampleTrack(quality === "high" ? 520 : 320);

  const asphalt = pbr(asphaltDiff, asphaltNor, asphaltRough, asphaltAo, 7.5);
  asphalt.color = new THREE.Color(0x8d8984);
  scene.add(ribbon(-ROAD_HALF, ROAD_HALF, 0.03, asphalt));

  const walk = pbr(concreteDiff, concreteNor, concreteRough, concreteAo, 2.4);
  scene.add(ribbon(ROAD_HALF, ROAD_HALF + 2.6, 0.09, walk));
  scene.add(ribbon(-(ROAD_HALF + 2.4), -ROAD_HALF, 0.09, walk));

  const sand = pbr(sandDiff, sandNor, sandRough, sandAo, 6);
  scene.add(ribbon(-(ROAD_HALF + 42), -(ROAD_HALF + 2.4), -0.08, sand));

  const curbMat = new THREE.MeshStandardMaterial({ color: 0xd5cfc4, roughness: 0.72 });
  scene.add(ribbon(ROAD_HALF - 0.28, ROAD_HALF + 0.08, 0.12, curbMat));
  scene.add(ribbon(-(ROAD_HALF + 0.08), -(ROAD_HALF - 0.28), 0.12, curbMat));

  const dashMat = new THREE.MeshStandardMaterial({ color: 0xf4f0e6, roughness: 0.55 });
  const dashes = [];
  const dashStep = 8;
  for (let d = 0; d < trackLength; d += dashStep) {
    const s = samples[Math.floor((d / trackLength) * samples.length) % samples.length];
    dashes.push({
      p: new THREE.Vector3(s.p.x, 0.055, s.p.z),
      yaw: Math.atan2(s.tan.x, s.tan.z),
      sx: 0.16, sy: 0.02, sz: 3.2,
    });
  }
  scene.add(instanceBoxes(dashes, dashMat, false));

  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(1600, 2200),
    new THREE.MeshStandardMaterial({
      color: 0x1a6780, roughness: 0.14, metalness: 0.42, envMapIntensity: 1.15,
    }),
  );
  sea.rotation.x = -Math.PI / 2;
  sea.position.set(-860, -0.42, 180);
  scene.add(sea);

  const inland = new THREE.Mesh(
    new THREE.PlaneGeometry(900, 1600),
    new THREE.MeshStandardMaterial({ color: 0x8d8478, roughness: 0.95 }),
  );
  inland.rotation.x = -Math.PI / 2;
  inland.position.set(520, -0.2, 200);
  inland.receiveShadow = true;
  scene.add(inland);

  const rock = pbr(rockDiff, rockNor, rockRough, rockAo, 28);
  rock.envMapIntensity = 0.18;
  scene.add(makePeaks(rock));

  const palmStride = quality === "high" ? 7 : 12;
  const palmSpots = [];
  const lampSpots = [];
  const citySpots = [];
  for (let i = 0; i < samples.length; i += palmStride) {
    const s = samples[i];
    const beach = s.p.clone().addScaledVector(s.side, -(ROAD_HALF + 6.2));
    palmSpots.push({ p: beach, yaw: i * 0.9, scale: 0.92 + (i % 4) * 0.06 });
    if (quality === "high" && i % (palmStride * 2) === 0) {
      palmSpots.push({
        p: s.p.clone().addScaledVector(s.side, -(ROAD_HALF + 12)),
        yaw: i * 1.3,
        scale: 0.8 + (i % 3) * 0.05,
      });
    }
  }
  for (let i = 0; i < samples.length; i += quality === "high" ? 10 : 16) {
    const s = samples[i];
    lampSpots.push({ sample: s, p: s.p.clone().addScaledVector(s.side, ROAD_HALF + 1.7) });
  }
  for (let i = 0; i < samples.length; i += quality === "high" ? 14 : 22) {
    const s = samples[i];
    const h = 16 + (i % 6) * 6;
    const w = 9 + (i % 3) * 2.5;
    const p = s.p.clone().addScaledVector(s.side, ROAD_HALF + 12 + w * 0.5);
    citySpots.push({ p: new THREE.Vector3(p.x, h / 2, p.z), yaw: Math.atan2(s.tan.x, s.tan.z), sx: w, sy: h, sz: w * 0.85 });
  }

  const trunkGeo = new THREE.CylinderGeometry(0.14, 0.26, 6.4, 7);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6a4630, roughness: 0.92 });
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, palmSpots.length);
  const frondGeo = new THREE.PlaneGeometry(1.15, 3.7);
  frondGeo.translate(0, 1.75, 0);
  const frondMat = new THREE.MeshStandardMaterial({
    map: makeFrondTexture(), color: 0xffffff, roughness: 0.74, side: THREE.DoubleSide, alphaTest: 0.35,
  });
  const fronds = new THREE.InstancedMesh(frondGeo, frondMat, palmSpots.length * 8);
  const dummy = new THREE.Object3D();
  palmSpots.forEach((spot, i) => {
    dummy.position.set(spot.p.x, 3.2 * spot.scale, spot.p.z);
    dummy.rotation.set(0.04, spot.yaw, 0.03);
    dummy.scale.setScalar(spot.scale);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    for (let f = 0; f < 8; f++) {
      dummy.position.set(spot.p.x, 6.05 * spot.scale, spot.p.z);
      dummy.rotation.set(0, spot.yaw + (f / 8) * Math.PI * 2, 0);
      dummy.rotateX(1.25);
      dummy.scale.setScalar(spot.scale);
      dummy.updateMatrix();
      fronds.setMatrixAt(i * 8 + f, dummy.matrix);
    }
  });
  trunks.castShadow = true;
  fronds.castShadow = quality === "high";
  scene.add(trunks, fronds);

  const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 5.4, 6);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x2a2826, roughness: 0.45, metalness: 0.45 });
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampSpots.length);
  const bulbGeo = new THREE.SphereGeometry(0.15, 8, 8);
  const bulbMat = new THREE.MeshStandardMaterial({ color: 0xffe0b0, emissive: 0xffc27a, emissiveIntensity: 2.4 });
  const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, lampSpots.length);
  lampSpots.forEach((spot, i) => {
    dummy.position.set(spot.p.x, 2.7, spot.p.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    dummy.position.y = 5.35;
    dummy.updateMatrix();
    bulbs.setMatrixAt(i, dummy.matrix);
  });
  poles.castShadow = quality === "high";
  scene.add(poles, bulbs);

  const windowTex = makeWindows();
  const cityMat = new THREE.MeshStandardMaterial({
    color: 0x9a8d80, roughness: 0.7, metalness: 0.06,
    map: windowTex, emissive: 0xffc58a, emissiveMap: windowTex, emissiveIntensity: 0.42,
  });
  scene.add(instanceBoxes(citySpots, cityMat, true));

  const barrierMat = new THREE.MeshStandardMaterial({ color: 0xc8c2b8, roughness: 0.42, metalness: 0.35 });
  const barriers = [];
  const span = trackLength / samples.length + 0.15;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    for (const side of [-1, 1]) {
      const p = s.p.clone().addScaledVector(s.side, side * (ROAD_HALF + 0.42));
      barriers.push({
        p: new THREE.Vector3(p.x, 0.42, p.z),
        yaw: Math.atan2(s.tan.x, s.tan.z),
        sx: 0.22, sy: 0.72, sz: span,
      });
    }
  }
  scene.add(instanceBoxes(barriers, barrierMat, quality === "high"));

  sun = new THREE.DirectionalLight(0xffc8a0, 1.35);
  sun.castShadow = true;
  const shadow = quality === "high" ? 2048 : 1024;
  sun.shadow.mapSize.set(shadow, shadow);
  sun.shadow.camera.near = 8;
  sun.shadow.camera.far = 260;
  sun.shadow.camera.left = -80;
  sun.shadow.camera.right = 80;
  sun.shadow.camera.top = 80;
  sun.shadow.camera.bottom = -80;
  sun.shadow.bias = -0.0004;
  scene.add(sun);
  scene.add(sun.target);
  scene.add(new THREE.HemisphereLight(0xffd7b4, 0x3c4a52, 0.34));

  if (quality === "high") {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.1, 0.45, 0.92);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
  }
}

function makeFrondTexture() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 256;
  const g = c.getContext("2d");
  g.clearRect(0, 0, 64, 256);
  g.fillStyle = "#2f7a3e";
  g.beginPath();
  g.moveTo(32, 248);
  g.quadraticCurveTo(60, 150, 36, 10);
  g.quadraticCurveTo(8, 150, 32, 248);
  g.fill();
  g.strokeStyle = "rgba(214, 230, 170, 0.85)";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(32, 236);
  g.quadraticCurveTo(34, 120, 35, 18);
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeWindows() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 128;
  const g = c.getContext("2d");
  g.fillStyle = "#6f665e";
  g.fillRect(0, 0, 64, 128);
  for (let y = 6; y < 124; y += 10) {
    for (let x = 6; x < 60; x += 10) {
      g.fillStyle = (x * 3 + y) % 30 < 10 ? "#f0c48a" : "#243038";
      g.fillRect(x, y, 5, 6);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 4);
  return tex;
}

function spawnCars() {
  for (const car of cars) scene.remove(car.mesh);
  cars.length = 0;
  for (let i = 0; i < 7; i++) {
    const mesh = makeCar(CAR_COLORS[i]);
    scene.add(mesh);
    const lane = (i % 2 === 0 ? -1 : 1) * 2.5;
    const back = 6 + Math.floor(i / 2) * 7.2;
    cars.push({
      mesh, player: i === 0, name: i === 0 ? "You" : `Rival ${i}`,
      x: 0, z: 0, heading: 0, speed: 0, slip: 0, steer: 0,
      nitro: 0.45, lap: 0, progress: 0, lastT: 0, armed: false,
      finished: false, finishTime: 0, lane, back, skill: 0.86 + (i % 5) * 0.025, rubber: 1,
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
  for (const w of car.mesh.userData.wheels) {
    w.wheel.rotation.x += (car.speed * dt) / 0.33;
    if (w.front) w.pivot.rotation.y = car.steer * 0.45;
  }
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
  sun.position.set(x + sunDir.x * 140, Math.max(28, sunDir.y * 140), z + sunDir.z * 140);
}

function updateCamera(dt) {
  const car = cars[0];
  if (!car) return;
  if (mode === "title") {
    const t = performance.now() * 0.00004;
    camera.position.set(-16 + Math.sin(t) * 3, 6.6, -20 + Math.cos(t) * 2);
    camera.lookAt(6, 2.4, 42);
    followSun(0, 20);
    return;
  }
  const fx = Math.sin(car.heading);
  const fz = Math.cos(car.heading);
  const side = new THREE.Vector3(fz, 0, -fx);
  if (mode === "countdown") {
    camera.position.set(car.x - fx * 20 - side.x * 2.2, 5.1, car.z - fz * 20 - side.z * 2.2);
    camera.lookAt(car.x + fx * 26 - side.x * 3, 1.6, car.z + fz * 26 - side.z * 3);
    followSun(car.x, car.z);
    return;
  }
  const want = new THREE.Vector3(car.x - fx * 10.5 - side.x * 1.6, 3.8, car.z - fz * 10.5 - side.z * 1.6);
  camera.position.lerp(want, 1 - Math.pow(0.001, dt));
  camera.lookAt(car.x + fx * 14 - side.x * 4, 1.5, car.z + fz * 14 - side.z * 4);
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
  const ratio = Math.min(window.devicePixelRatio || 1, quality === "high" ? 1.25 : 1);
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
  fpsFrames += 1;
  fpsClock += wall;
  if (fpsClock >= 0.5) {
    fps = fpsFrames / fpsClock;
    fpsFrames = 0;
    fpsClock = 0;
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
  } else if (mode === "countdown" || mode === "results") {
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
    finish() {
      if (!cars.length) spawnCars();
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
