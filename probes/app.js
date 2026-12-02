/* 3D atlas at space.example.com/probes/.
 * Tracks are /data/probes.json, one directory above this page.
 */
import * as THREE from "./vendor/three.module.js";
import { CRAFT, ELEMENTS, GROUPS, PLANETS } from "./catalog.js";

const DEG = Math.PI / 180;
const DAY = 86400000;
const AU_DAY = 149597870.7 / 86400;
const T0 = Date.UTC(1977, 0, 1);
const SCALE = [
  { au: 0.08, t: 0 },
  { au: 5, t: 0.22 },
  { au: 40, t: 0.50 },
  { au: 200, t: 1 },
];
const R0 = 2.2;
const R1 = 108;
const byId = Object.fromEntries(CRAFT.map((c) => [c.id, c]));

const $ = (id) => document.getElementById(id);
const stage = $("stage");
const canvas = $("c3");
const labelsEl = $("labels");
const dockScroll = $("dock-scroll");
const slider = $("time");
const phoneQuery = window.matchMedia("(max-width: 720px)");

let tracks = {};
let T1 = Date.now();
let when = T1;
let renderer;
let camera;
let scene;
let solar;
let localGroup;
let trailGroup;
let pathGroup;
let planetGroups = {};
let craftGroups = {};
let labelEls = [];
let selected = null;
let hot = null;
let mode = "solar";
let transitioning = false;
const HOME_AZ = 38 * DEG;
const HOME_EL = 30 * DEG;
let az = HOME_AZ;
let el = HOME_EL;
let radius = 248;
let target = new THREE.Vector3();
let earthAz = 0.2;
let earthEl = 0.34;
let earthRadius = 26;
let earthTarget = new THREE.Vector3();
let glide = null;
let resetPending = false;
let rotating = false;
let spinX = 0;
let spinY = 0;
let pivotId = "Sun";
let pivotBlend = null;
let sunSticky = true;
let farSticky = true;
const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();

function scaleT(au) {
  const a = Math.max(au, SCALE[0].au);
  for (let i = 1; i < SCALE.length; i++) {
    if (a <= SCALE[i].au || i === SCALE.length - 1) {
      const a0 = SCALE[i - 1].au;
      const a1 = SCALE[i].au;
      const u = Math.log(Math.min(a, a1 * 1.08) / a0) / Math.log(a1 / a0);
      return SCALE[i - 1].t + (SCALE[i].t - SCALE[i - 1].t) * u;
    }
  }
  return 1;
}
function toR(au) { return R0 + (R1 - R0) * scaleT(au); }
function project(x, y, z) {
  const dist = Math.hypot(x, y, z) || 1e-8;
  const s = toR(dist) / dist;
  return new THREE.Vector3(x * s, z * s, y * s);
}
function centuries(ms) {
  return (ms / DAY + 2440587.5 - 2451545) / 36525;
}
function kepler(M, e) {
  let E = M;
  for (let i = 0; i < 8; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  return E;
}
function planetXYZ(name, ms) {
  const eln = ELEMENTS[name];
  const T = centuries(ms);
  const a = eln.a[0] + eln.a[1] * T;
  const e = Math.min(0.95, Math.max(0, eln.e[0] + eln.e[1] * T));
  const I = (eln.I[0] + eln.I[1] * T) * DEG;
  const L = (eln.L[0] + eln.L[1] * T) * DEG;
  const wbar = (eln.w[0] + eln.w[1] * T) * DEG;
  const Om = (eln.O[0] + eln.O[1] * T) * DEG;
  const M = Math.atan2(Math.sin(L - wbar), Math.cos(L - wbar));
  const E = kepler(M, e);
  const nu = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  const r = a * (1 - e * Math.cos(E));
  const w = wbar - Om;
  const c = Math.cos(nu + w);
  const s = Math.sin(nu + w);
  return {
    x: r * (Math.cos(Om) * c - Math.sin(Om) * s * Math.cos(I)),
    y: r * (Math.sin(Om) * c + Math.cos(Om) * s * Math.cos(I)),
    z: r * s * Math.sin(I),
    dist: r,
  };
}
function orbitLoop(name, n) {
  const eln = ELEMENTS[name];
  const a = eln.a[0];
  const e = Math.min(0.9, Math.max(0, eln.e[0]));
  const I = eln.I[0] * DEG;
  const arg = (eln.w[0] - eln.O[0]) * DEG;
  const Om = eln.O[0] * DEG;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const nu = (i / n) * Math.PI * 2;
    const r = (a * (1 - e * e)) / (1 + e * Math.cos(nu));
    const c = Math.cos(nu + arg);
    const s = Math.sin(nu + arg);
    pts.push(project(
      r * (Math.cos(Om) * c - Math.sin(Om) * s * Math.cos(I)),
      r * (Math.sin(Om) * c + Math.cos(Om) * s * Math.cos(I)),
      r * s * Math.sin(I),
    ));
  }
  return pts;
}

function prepTracks(data) {
  tracks = data && data.probes ? data.probes : {};
  let latest = 0;
  for (const tr of Object.values(tracks)) {
    tr.ms = tr.t.map((d) => Date.parse(d + "T00:00:00Z"));
    if (tr.ms.length) latest = Math.max(latest, tr.ms[tr.ms.length - 1]);
  }
  if (latest > Date.UTC(2020, 0, 1)) T1 = Math.max(T1, latest);
  when = Math.min(when, T1);
}
function sample(id, ms) {
  const tr = tracks[id];
  if (!tr || !tr.ms || !tr.ms.length || ms < tr.ms[0]) return null;
  const times = tr.ms;
  let hi = 1;
  while (hi < times.length && times[hi] < ms) hi++;
  if (hi >= times.length) hi = times.length - 1;
  const lo = Math.max(0, hi - 1);
  const span = times[hi] - times[lo] || 1;
  const u = Math.min(1, Math.max(0, (ms - times[lo]) / span));
  const mix = (k) => tr[k][lo] + (tr[k][hi] - tr[k][lo]) * u;
  const x = mix("x");
  const y = mix("y");
  const z = mix("z");
  const vx = mix("vx");
  const vy = mix("vy");
  const vz = mix("vz");
  return { x, y, z, dist: Math.hypot(x, y, z), speed: Math.hypot(vx, vy, vz) * AU_DAY };
}
function msOf(iso) { return iso ? Date.parse(iso + "T00:00:00Z") : NaN; }

function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,250,240,1)");
  grd.addColorStop(0.22, "rgba(236,228,212,0.7)");
  grd.addColorStop(0.55, "rgba(0,0,0,0.08)");
  grd.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function lineOf(points, color, opacity) {
  if (!points || points.length < 2) return null;
  const geo = new THREE.BufferGeometry().setFromPoints(points);
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  const line = new THREE.Line(geo, mat);
  line.frustumCulled = false;
  return line;
}
function smoothTrail(pts) {
  if (pts.length < 4) return pts;
  const curve = new THREE.CatmullRomCurve3(pts, false, "centripetal", 0.4);
  return curve.getPoints(Math.min(160, pts.length * 3));
}
function trailVectors(meta, ms) {
  const tr = tracks[meta.id];
  if (!tr || meta.trail === "none") return [];
  const launch = msOf(meta.launched);
  const raw = [];
  for (let i = 0; i < tr.ms.length; i++) {
    if (tr.ms[i] < launch || tr.ms[i] > ms) continue;
    const d = Math.hypot(tr.x[i], tr.y[i], tr.z[i]);
    raw.push({ ms: tr.ms[i], x: tr.x[i], y: tr.y[i], z: tr.z[i], d });
  }
  if (raw.length < 2) return [];
  let slice = raw;
  if (meta.trail === "recent") {
    const win = (meta.recentDays || 80) * DAY;
    slice = raw.filter((p) => ms - p.ms <= win);
  } else if (meta.trail === "outbound") {
    let start = 0;
    let prev = raw[0].d;
    raw.forEach((p, i) => {
      if (p.d + 0.8 < prev) start = i;
      prev = p.d;
    });
    slice = raw.slice(start).filter((p) => p.d > 5);
  }
  if (slice.length > 64) {
    const step = Math.ceil(slice.length / 56);
    slice = slice.filter((_, i) => i % step === 0 || i === slice.length - 1);
  }
  return smoothTrail(slice.map((p) => project(p.x, p.y, p.z)));
}

/* The selected craft's path. Flown samples are a solid line; samples after
 * the clock are dashed. Horizons tracks stop at the latest fetch, so there
 * is no coast past the last sample: a straight-line push would ignore the
 * Sun. Craft without a track borrow the host planet's heliocentric arc
 * (Earth for the L2 telescopes, within about 0.01 AU of the real halo;
 * the planet itself for a lander or orbiter whose cruise is not in the
 * bundle). A single fixed point, such as a comet nucleus, has no arc. */
function decimate(points, max) {
  if (points.length <= max) return points;
  const step = Math.ceil((points.length - 1) / (max - 1));
  const out = [];
  for (let i = 0; i < points.length; i += step) out.push(points[i]);
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}
function planetArc(name, fromMs, toMs) {
  const span = Math.max(toMs - fromMs, DAY);
  const steps = Math.min(140, Math.max(24, Math.round(span / (14 * DAY))));
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const st = planetXYZ(name, fromMs + (span * i) / steps);
    pts.push(project(st.x, st.y, st.z));
  }
  return pts;
}
function accentOf(meta) {
  if (meta.color) return meta.color;
  if (meta.group === "ended") return 0xc4a48a;
  if (meta.inactive) return 0xb3ab9c;
  if (meta.planned) return 0xe7d3a4;
  return 0xf6f1e6;
}
function splitClock(points, times, ms) {
  const flown = [];
  const ahead = [];
  for (let i = 0; i < points.length; i++) {
    if (times[i] <= ms) flown.push(points[i]);
    else ahead.push(points[i]);
  }
  if (ahead.length && flown.length) ahead.unshift(flown[flown.length - 1]);
  return { flown: decimate(flown, 180), ahead: decimate(ahead, 80) };
}
function selectionPath(meta, ms) {
  const tr = tracks[meta.id];
  if (tr && tr.ms && tr.ms.length >= 2) {
    const launch = msOf(meta.launched);
    const pts = [];
    const times = [];
    for (let i = 0; i < tr.ms.length; i++) {
      if (launch && tr.ms[i] < launch - 2 * DAY) continue;
      pts.push(project(tr.x[i], tr.y[i], tr.z[i]));
      times.push(tr.ms[i]);
    }
    if (pts.length >= 2) return splitClock(pts, times, ms);
  }
  let host = null;
  if (meta.earth) host = "Earth";
  else if (meta.body) host = meta.body;
  else if (meta.cluster === "mars") host = "Mars";
  if (!host || !ELEMENTS[host]) return { flown: [], ahead: [] };
  const from = msOf(meta.arrived) || msOf(meta.launched) || T0;
  const end = msOf(meta.ended) || T1;
  const flownEnd = Math.min(ms, end);
  const flown = from < flownEnd ? planetArc(host, from, flownEnd) : [];
  const ahead = ms < end ? planetArc(host, ms, Math.min(end, T1)) : [];
  if (ahead.length && flown.length) ahead.unshift(flown[flown.length - 1]);
  return { flown, ahead };
}
function pathLine(points, color, dashed) {
  if (!points || points.length < 2) return null;
  const geo = new THREE.BufferGeometry().setFromPoints(points);
  const mat = dashed
    ? new THREE.LineDashedMaterial({
      color, transparent: true, opacity: 0.8, dashSize: 1.1, gapSize: 0.55, depthWrite: false,
    })
    : new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.92, depthWrite: false });
  const line = new THREE.Line(geo, mat);
  if (dashed) line.computeLineDistances();
  line.frustumCulled = false;
  line.renderOrder = 3;
  return line;
}
function clearGroup(group) {
  for (const child of [...group.children]) {
    child.geometry?.dispose();
    if (child.material) child.material.dispose();
    group.remove(child);
  }
}
function refreshPath() {
  if (!pathGroup) return;
  clearGroup(pathGroup);
  if (!selected || mode !== "solar") return;
  const meta = byId[selected];
  if (!meta || phaseOf(meta, when) === "hidden" || phaseOf(meta, when) === "planned") return;
  const { flown, ahead } = selectionPath(meta, when);
  const color = accentOf(meta);
  const solid = pathLine(flown, color, false);
  const dashed = pathLine(ahead, color, true);
  if (solid) pathGroup.add(solid);
  if (dashed) pathGroup.add(dashed);
}

const silhouetteTextures = {};
function craftKind(meta) {
  if (["jwst", "gaia", "euclid", "roman"].includes(meta.id)) {
    return meta.planned || meta.group === "planned" ? "telescope-hollow" : "telescope";
  }
  if (["perseverance", "curiosity", "spirit", "opportunity"].includes(meta.id)) return "rover";
  if (["viking", "huygens", "venera", "messenger", "near", "rosetta", "apollo"].includes(meta.id)) return "lander";
  return "probe";
}
function traceCraft(g, kind) {
  g.beginPath();
  if (kind === "probe") {
    g.ellipse(-48, 2, 24, 52, 0, 0, Math.PI * 2);
    g.rect(-26, -3, 34, 7);
    g.roundRect(8, -22, 50, 48, 8);
    g.rect(26, -50, 8, 30);
  } else if (kind === "rover") {
    g.roundRect(-46, -18, 92, 28, 6);
    g.rect(-4, -48, 8, 32);
    g.roundRect(-20, -56, 40, 12, 3);
    for (const x of [-30, 0, 30]) {
      g.moveTo(x + 12, 24);
      g.arc(x, 24, 12, 0, Math.PI * 2);
    }
  } else if (kind === "lander") {
    g.ellipse(0, -46, 22, 9, 0, 0, Math.PI * 2);
    g.rect(-2, -38, 4, 12);
    g.roundRect(-22, -28, 44, 24, 4);
    g.moveTo(-20, -6); g.lineTo(-50, 42); g.lineTo(-30, 42); g.lineTo(-8, -2);
    g.moveTo(20, -6); g.lineTo(50, 42); g.lineTo(30, 42); g.lineTo(8, -2);
    g.moveTo(-6, -4); g.lineTo(0, 40); g.lineTo(6, -4);
  } else {
    g.moveTo(-78, 18);
    g.lineTo(-48, 36);
    g.lineTo(48, 36);
    g.lineTo(78, 18);
    g.lineTo(48, 4);
    g.lineTo(-48, 4);
    g.closePath();
    g.moveTo(0, -62);
    g.lineTo(30, -44);
    g.lineTo(30, -14);
    g.lineTo(0, 2);
    g.lineTo(-30, -14);
    g.lineTo(-30, -44);
    g.closePath();
  }
}
function silhouetteTexture(kind) {
  const key = kind.replace("-hollow", "");
  const hollow = kind.endsWith("hollow");
  const cacheKey = hollow ? key + "-hollow" : key;
  if (silhouetteTextures[cacheKey]) return silhouetteTextures[cacheKey];
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  g.translate(128, 128);
  g.scale(1.42, 1.42);
  g.lineJoin = "round";
  g.lineCap = "round";
  g.fillStyle = "#ffffff";
  g.strokeStyle = "#ffffff";
  g.lineWidth = hollow ? 12 : 8;
  traceCraft(g, key);
  if (hollow) g.stroke();
  else g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  silhouetteTextures[cacheKey] = tex;
  return tex;
}
function craftTint(meta, ended, hot) {
  if (hot) return 0xffe6b0;
  if (meta.color && !ended && !meta.inactive) return meta.color;
  if (ended) return 0xc4a48a;
  if (meta.inactive) return 0xb3ab9c;
  if (meta.planned) return 0xe7d3a4;
  return 0xf6f1e6;
}
function makeCraftSprite(meta) {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: silhouetteTexture(craftKind(meta)),
    color: craftTint(meta, meta.group === "ended", false),
    transparent: true,
    depthWrite: false,
    opacity: meta.inactive || meta.group === "ended" ? 0.9 : 1,
  }));
  sprite.center.set(0.5, 0.5);
  sprite.renderOrder = 2;
  sprite.userData.marker = true;
  sprite.userData.craftId = meta.id;
  const hit = new THREE.Sprite(new THREE.SpriteMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
    depthTest: false,
  }));
  hit.center.set(0.5, 0.5);
  hit.userData.hit = true;
  hit.userData.craftId = meta.id;
  return { sprite, hit };
}
function attachCraftMarker(group, meta) {
  const { sprite, hit } = makeCraftSprite(meta);
  group.add(sprite, hit);
  return sprite;
}
function fitCraftSprites() {
  if (!camera) return;
  const height = Math.max(stage.clientHeight, 1);
  const iconPx = phoneQuery.matches ? 14 : 13;
  const hitPx = phoneQuery.matches ? 40 : 22;
  const visit = (obj) => {
    if (!obj.isSprite || (!obj.userData.marker && !obj.userData.hit)) return;
    const dist = Math.max(camera.position.distanceTo(obj.getWorldPosition(tmp2)), 0.5);
    const worldPerPx = 2 * dist * Math.tan((camera.fov * DEG) / 2) / height;
    const parent = obj.parent && obj.parent.scale ? obj.parent.scale.x : 1;
    const px = obj.userData.hit ? hitPx : iconPx;
    obj.scale.setScalar((px * worldPerPx) / (parent || 1));
  };
  if (solar) solar.traverse(visit);
  if (localGroup) localGroup.traverse(visit);
}
function paintPlanet(kind) {
  const c = document.createElement("canvas");
  c.width = 512; c.height = 256;
  const g = c.getContext("2d");
  if (kind === "earth") {
    g.fillStyle = "#2c5a86";
    g.fillRect(0, 0, 512, 256);
    g.fillStyle = "#3f6e4e";
    [[70, 70, 90, 55], [150, 50, 70, 40], [200, 90, 110, 60], [340, 40, 120, 70], [90, 180, 60, 25]].forEach(([x, y, w, h]) => {
      g.beginPath(); g.ellipse(x, y, w, h, 0.2, 0, Math.PI * 2); g.fill();
    });
    g.fillStyle = "#d5d0c4";
    g.fillRect(0, 0, 512, 18);
    g.fillRect(0, 238, 512, 18);
  } else {
    g.fillStyle = "#b7ab97";
    g.fillRect(0, 0, 512, 256);
    g.fillStyle = "#8e8474";
    [[140, 90, 70, 40], [280, 130, 55, 30], [80, 160, 40, 25], [360, 70, 50, 28]].forEach(([x, y, w, h]) => {
      g.beginPath(); g.ellipse(x, y, w, h, 0, 0, Math.PI * 2); g.fill();
    });
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function addLabel(text, cls, minor, getPos, space = "solar", extra = {}) {
  const el = document.createElement("div");
  el.className = "label" + (cls ? " " + cls : "");
  el.textContent = text;
  el.dataset.minor = minor ? "1" : "0";
  if (extra.id) {
    el.classList.add("craft-hit");
    el.dataset.id = extra.id;
  }
  labelsEl.appendChild(el);
  labelEls.push({
    el, getPos, minor, text, space,
    id: extra.id || null,
    anchor: extra.anchor || null,
    leader: Boolean(extra.leader),
  });
}

function buildScene() {
  const phone = phoneQuery.matches;
  renderer = new THREE.WebGLRenderer({ canvas, antialias: !phone, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, phone ? 1.25 : 1.6));
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(38, 1, 0.05, 2000);
  solar = new THREE.Group();
  localGroup = new THREE.Group();
  localGroup.visible = false;
  trailGroup = new THREE.Group();
  pathGroup = new THREE.Group();
  solar.add(trailGroup);
  solar.add(pathGroup);
  scene.add(solar, localGroup);

  const starN = phone ? 500 : 900;
  const starPos = new Float32Array(starN * 3);
  const rnd = (() => { let s = 314159; return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; })();
  for (let i = 0; i < starN; i++) {
    const r = 420 + rnd() * 700;
    const lo = rnd() * Math.PI * 2;
    const la = Math.asin(rnd() * 2 - 1);
    starPos[i * 3] = r * Math.cos(la) * Math.cos(lo);
    starPos[i * 3 + 1] = r * Math.sin(la);
    starPos[i * 3 + 2] = r * Math.cos(la) * Math.sin(lo);
  }
  const stars = new THREE.Points(
    new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(starPos, 3)),
    new THREE.PointsMaterial({ color: 0xe7e0d2, size: 1.2, sizeAttenuation: false, transparent: true, opacity: 0.75, depthWrite: false }),
  );
  stars.frustumCulled = false;
  scene.add(stars);

  solar.add(new THREE.AmbientLight(0x8890a8, 0.6));
  const sunLight = new THREE.PointLight(0xffe6b0, 2.4, 400, 0.7);
  solar.add(sunLight);
  const sun = new THREE.Group();
  sun.add(new THREE.Mesh(new THREE.SphereGeometry(1.7, 24, 18), new THREE.MeshBasicMaterial({ color: 0xffe9b0 })));
  const sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture(), color: 0xffe0a8, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  sunGlow.scale.set(16, 16, 1);
  sun.add(sunGlow);
  solar.add(sun);
  addLabel("Sun", "gold", false, () => tmp2.set(0, -2.4, 0));

  const segs = phone ? 96 : 160;
  for (const planet of PLANETS) {
    const loop = orbitLoop(planet.name, segs);
    const ring = lineOf(loop, planet.name === "Pluto" ? 0xc9b89a : 0xece4d4, planet.name === "Earth" ? 0.38 : 0.2);
    if (ring) solar.add(ring);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(planet.r, 20, 16),
      new THREE.MeshPhongMaterial({ color: planet.color, emissive: planet.color, emissiveIntensity: 0.16, shininess: 14 }),
    );
    g.add(mesh);
    if (planet.ring) {
      const sat = new THREE.Mesh(
        new THREE.RingGeometry(planet.r * 1.4, planet.r * 2.2, 48),
        new THREE.MeshBasicMaterial({ color: 0xd4c39a, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }),
      );
      sat.rotation.x = Math.PI / 2.2;
      g.add(sat);
    }
    solar.add(g);
    planetGroups[planet.name] = g;
    const major = ["Earth", "Jupiter", "Saturn", "Uranus", "Neptune", "Pluto"].includes(planet.name);
    addLabel(planet.name, "planet", !major, () => (mode === "solar" ? g.getWorldPosition(tmp2) : null));
  }
  for (const au of [1, 10, 100]) {
    const p = project(au, 0, 0);
    p.applyAxisAngle(new THREE.Vector3(0, 1, 0), 200 * DEG);
    addLabel(au === 1 ? "1 AU" : `${au} AU`, "ring", false, () => p);
  }
  const helioR = toR(120);
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(helioR, phone ? 32 : 48, phone ? 24 : 32),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
      vertexShader: `
        varying vec3 vN; varying vec3 vV;
        void main() {
          vN = normalize(normalMatrix * normal);
          vec4 p = modelViewMatrix * vec4(position, 1.0);
          vV = normalize(-p.xyz);
          gl_Position = projectionMatrix * p;
        }`,
      uniforms: { uFade: { value: 1 } },
      fragmentShader: `
        varying vec3 vN; varying vec3 vV;
        uniform float uFade;
        void main() {
          float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.4);
          gl_FragColor = vec4(0.62, 0.76, 0.88, rim * 0.07 * uFade);
        }`,
    }),
  );
  shell.userData.fade = shell.material.uniforms.uFade;
  solar.add(shell);
  const eq = [];
  for (let i = 0; i <= 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    eq.push(new THREE.Vector3(Math.cos(a) * helioR, 0, Math.sin(a) * helioR));
  }
  const eqLine = lineOf(eq, 0x9cc0e0, 0.28);
  if (eqLine) solar.add(eqLine);
  const hp = new THREE.Vector3(-helioR * 0.15, helioR * 0.72, -helioR * 0.55);
  addLabel("heliopause ~120 AU", "ring", false, () => hp);

  const kuiperN = phone ? 700 : 1800;
  const kPos = new Float32Array(kuiperN * 3);
  const kr = (() => { let s = 271828; return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; })();
  for (let i = 0; i < kuiperN; i++) {
    const au = 30 + Math.pow(kr(), 0.8) * 22;
    const lon = kr() * Math.PI * 2;
    const lat = (kr() - 0.5) * 12 * DEG;
    const R = toR(au);
    kPos[i * 3] = R * Math.cos(lat) * Math.cos(lon);
    kPos[i * 3 + 1] = R * Math.sin(lat);
    kPos[i * 3 + 2] = R * Math.cos(lat) * Math.sin(lon);
  }
  const kuiper = new THREE.Points(
    new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(kPos, 3)),
    new THREE.PointsMaterial({ color: 0x9cc0e0, size: 1.15, sizeAttenuation: false, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  kuiper.frustumCulled = false;
  solar.add(kuiper);

  for (const meta of CRAFT) {
    const g = new THREE.Group();
    g.userData.craftId = meta.id;
    attachCraftMarker(g, meta);
    g.traverse((obj) => { obj.userData.craftId = meta.id; });
    solar.add(g);
    craftGroups[meta.id] = g;
    if (!meta.earth || meta.group !== "planned") {
      addLabel(meta.label || meta.name, meta.group === "ended" ? "ended" : "", !meta.major, () => {
        if (!g.visible) return null;
        return g.getWorldPosition(tmp2);
      }, "solar", { id: meta.id });
    }
  }
  buildEarthScene(phone);
}

function buildEarthScene() {
  localGroup.add(new THREE.AmbientLight(0x6a7388, 0.45));
  const sun = new THREE.DirectionalLight(0xffe6b8, 2.2);
  sun.position.set(-30, 8, 6);
  localGroup.add(sun);
  const sunG = new THREE.Group();
  sunG.position.set(-11, 1.2, 0);
  sunG.add(new THREE.Mesh(new THREE.SphereGeometry(0.9, 24, 18), new THREE.MeshBasicMaterial({ color: 0xffe9b0 })));
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  glow.scale.set(7, 7, 1);
  sunG.add(glow);
  localGroup.add(sunG);
  addLabel("Sun", "gold", false, () => sunG.getWorldPosition(tmp2), "earth");
  const arrow = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.05, 3.2, 8),
    new THREE.MeshBasicMaterial({ color: 0xc9a86a }),
  );
  arrow.rotation.z = Math.PI / 2;
  arrow.position.set(-6.2, 1.8, 0);
  localGroup.add(arrow);
  addLabel("to the Sun", "gold", false, () => tmp2.set(-6.2, 2.7, 0), "earth");

  const earth = new THREE.Mesh(
    new THREE.SphereGeometry(1.7, 40, 28),
    new THREE.MeshPhongMaterial({ map: paintPlanet("earth"), emissive: 0x102036, emissiveIntensity: 0.25, shininess: 24 }),
  );
  localGroup.add(earth);
  addLabel("Earth", "planet", false, () => tmp2.set(-2.4, -0.4, 0.6), "earth");

  const moonR = 4.7;
  const moonPts = [];
  for (let i = 0; i <= 80; i++) {
    const a = (i / 80) * Math.PI * 2;
    moonPts.push(new THREE.Vector3(Math.cos(a) * moonR, Math.sin(a) * 0.35, Math.sin(a) * moonR));
  }
  const moonLine = lineOf(moonPts, 0xece4d4, 0.4);
  if (moonLine) localGroup.add(moonLine);
  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(0.72, 24, 18),
    new THREE.MeshPhongMaterial({ map: paintPlanet("moon"), shininess: 4 }),
  );
  moon.position.set(Math.cos(0.8) * moonR, 0.3, Math.sin(0.8) * moonR);
  localGroup.add(moon);
  addLabel("Moon", "planet", false, () => moon.getWorldPosition(tmp2), "earth");
  const sites = [[-0.15, 0.2, 0.66], [-0.3, -0.1, 0.6], [-0.05, 0.4, 0.58], [-0.22, -0.28, 0.6]];
  sites.forEach((v, i) => {
    const holder = new THREE.Group();
    holder.userData.craftId = "apollo";
    attachCraftMarker(holder, byId.apollo);
    holder.position.copy(new THREE.Vector3(...v).normalize().multiplyScalar(0.78)).add(moon.position);
    localGroup.add(holder);
    if (i === 0) addLabel("Apollo 11", "minor", true, () => holder.getWorldPosition(tmp2), "earth");
  });
  addLabel("Apollo landing sites", "minor", true, () => moon.getWorldPosition(tmp2).add(new THREE.Vector3(0, -1.3, 0)), "earth");

  const l2 = new THREE.Vector3(6.2, 0.15, 0);
  const halo = [];
  for (let i = 0; i <= 90; i++) {
    const a = (i / 90) * Math.PI * 2;
    halo.push(new THREE.Vector3(l2.x + Math.sin(a) * 0.55, Math.sin(a) * 1.15, Math.cos(a) * 1.45));
  }
  const haloLine = lineOf(halo, 0x9cc0e0, 0.7);
  if (haloLine) localGroup.add(haloLine);
  const l2Mark = new THREE.Mesh(
    new THREE.SphereGeometry(0.12, 12, 10),
    new THREE.MeshBasicMaterial({ color: 0x9cc0e0 }),
  );
  l2Mark.position.copy(l2);
  localGroup.add(l2Mark);
  addLabel("Earth L2", "gold", false, () => l2.clone().add(new THREE.Vector3(-1.7, -0.15, 0)), "earth", {
    leader: true,
    anchor: () => l2.clone(),
  });
  const placeL2 = (id, spot, labelAt, hollow) => {
    const meta = byId[id];
    const p = l2.clone().add(new THREE.Vector3(...spot));
    const g = new THREE.Group();
    g.userData.craftId = id;
    g.position.copy(p);
    attachCraftMarker(g, meta);
    g.traverse((obj) => { obj.userData.craftId = id; });
    localGroup.add(g);
    const textAt = l2.clone().add(new THREE.Vector3(...labelAt));
    addLabel(hollow ? "Roman" : (meta.label || meta.name), hollow ? "gold" : "", false, () => {
      if (!meta.planned && phaseOf(meta, when) === "hidden") return null;
      return textAt;
    }, "earth", { id, leader: true, anchor: () => g.getWorldPosition(new THREE.Vector3()) });
    g.userData.localFor = id;
  };
  placeL2("jwst", [0.15, 1.55, 0.15], [-2.4, 2.15, 0.2], false);
  placeL2("gaia", [0.15, 0.15, 1.7], [0.2, 0.35, 3.15], false);
  placeL2("euclid", [0.2, -0.15, -1.65], [0.35, -0.2, -3.2], false);
  placeL2("roman", [0.1, -1.55, -0.1], [0.15, -2.55, -0.15], true);
  if (craftGroups.apollo) craftGroups.apollo.visible = false;
}

function marsSpread() {
  const mars = planetGroups.Mars;
  if (!mars || mode !== "solar") return 0.35;
  const d = camera.position.distanceTo(mars.position);
  const t = THREE.MathUtils.clamp(1 - (d - 6) / 36, 0, 1);
  return 0.35 + t * 3.1;
}
function phaseOf(meta, ms) {
  const launch = msOf(meta.launched);
  if (meta.planned) return ms >= launch ? "flight" : "planned";
  if (!launch || ms < launch) return "hidden";
  const end = msOf(meta.ended);
  if (end && ms >= end) return "ended";
  const arrived = msOf(meta.arrived);
  if (arrived && ms < arrived && !tracks[meta.id]) return "hidden";
  return "flight";
}
function placeCraft(meta) {
  const g = craftGroups[meta.id];
  if (!g) return;
  if (meta.id === "apollo") { g.visible = false; return; }
  const phase = phaseOf(meta, when);
  g.visible = phase !== "hidden" && phase !== "planned";
  if (!g.visible) return;
  const ended = phase === "ended";
  const sprite = g.children.find((child) => child.userData.marker);
  let pos = null;
  if (!ended && tracks[meta.id] && phase === "flight") {
    const st = sample(meta.id, Math.min(when, tracks[meta.id].ms[tracks[meta.id].ms.length - 1]));
    if (st) pos = project(st.x, st.y, st.z);
  }
  if (!pos && meta.body && planetGroups[meta.body]) {
    pos = planetGroups[meta.body].position.clone();
    const off = meta.offset || [0.6, 0.3, 0.4];
    const spread = meta.cluster === "mars" ? marsSpread() : 1;
    pos.add(new THREE.Vector3(off[0], off[1], off[2]).multiplyScalar(spread));
  } else if (!pos && meta.fixedAu) {
    const lat = meta.fixedLat * DEG;
    const lon = meta.fixedLon * DEG;
    const R = toR(meta.fixedAu);
    pos = new THREE.Vector3(R * Math.cos(lat) * Math.cos(lon), R * Math.sin(lat), R * Math.cos(lat) * Math.sin(lon));
  } else if (!pos && meta.cluster === "mars" && planetGroups.Mars) {
    const off = meta.offset || [0.8, 0.4, 0.5];
    pos = planetGroups.Mars.position.clone().add(new THREE.Vector3(...off).multiplyScalar(marsSpread()));
  } else if (pos && meta.cluster === "mars" && planetGroups.Mars) {
    const off = meta.offset || [0.8, 0.2, 0.4];
    pos.add(new THREE.Vector3(...off).multiplyScalar(marsSpread() * 0.85));
  }
  if (pos) g.position.copy(pos);
  const hotOne = hot === meta.id || selected === meta.id;
  g.scale.setScalar(1);
  if (sprite) {
    const rest = hotOne ? 1 : ended || meta.inactive ? 0.84 : 1;
    sprite.userData.restOpacity = rest;
    sprite.material.transparent = true;
    sprite.material.opacity = selected && selected !== meta.id ? rest * 0.3 : rest;
    sprite.material.color.setHex(craftTint(meta, ended, hotOne));
  }
}

function applyFocus() {
  const on = Boolean(selected);
  document.body.classList.toggle("focus-craft", on);
  const keep = new Set();
  if (selected && craftGroups[selected]) craftGroups[selected].traverse((obj) => keep.add(obj));
  if (pathGroup) pathGroup.traverse((obj) => keep.add(obj));
  const fadeNode = (obj) => {
    if (obj.userData && obj.userData.fade) {
      obj.userData.fade.value = on ? 0.3 : 1;
      return;
    }
    if (obj.userData && obj.userData.marker) return;
    if (!obj.material || keep.has(obj)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (mat.userData.baseOpacity == null) {
        mat.userData.baseOpacity = mat.opacity == null ? 1 : mat.opacity;
        mat.userData.baseTransparent = Boolean(mat.transparent);
      }
      const faded = on;
      mat.opacity = faded ? mat.userData.baseOpacity * 0.3 : mat.userData.baseOpacity;
      mat.transparent = faded ? true : mat.userData.baseTransparent;
      mat.needsUpdate = true;
    }
  };
  solar.traverse(fadeNode);
  localGroup.traverse(fadeNode);
  for (const item of labelEls) item.el.classList.toggle("is-focus", Boolean(item.id && item.id === selected));
}

function updateWorld() {
  for (const planet of PLANETS) {
    const st = planetXYZ(planet.name, when);
    planetGroups[planet.name].position.copy(project(st.x, st.y, st.z));
  }
  trailGroup.clear();
  if (mode === "solar") {
    for (const meta of CRAFT) {
      if (meta.trail === "none" || meta.trail == null) continue;
      if (phaseOf(meta, when) !== "flight") continue;
      const pts = trailVectors(meta, when);
      const line = lineOf(pts, meta.color || (meta.inactive ? 0xb3ab9c : 0xece4d4), meta.inactive ? 0.28 : 0.5);
      if (line) trailGroup.add(line);
    }
  }
  for (const meta of CRAFT) placeCraft(meta);
  refreshPath();
  applyFocus();
  localGroup.traverse((obj) => {
    if (!obj.userData.localFor) return;
    const meta = byId[obj.userData.localFor];
    obj.visible = Boolean(meta.planned) || phaseOf(meta, when) !== "hidden";
  });
}

function statusOf(meta, st) {
  if (meta.planned) return { label: "Planned", tone: "planned" };
  if (meta.ended && when >= msOf(meta.ended)) return { label: "Mission ended", tone: "ended" };
  if (meta.inactive) return { label: "Inactive", tone: "quiet" };
  if (meta.id === "voyager1" || meta.id === "voyager2") {
    return st && st.dist > 120
      ? { label: "Interstellar space", tone: "" }
      : { label: "Outer solar system", tone: "quiet" };
  }
  if (meta.earth) return { label: "Sun–Earth L2", tone: "" };
  if (meta.cluster === "mars") return { label: "At Mars", tone: "" };
  if (meta.id === "juno") return { label: "Orbiting Jupiter", tone: "" };
  if (meta.id === "parker" || meta.id === "solarOrbiter") return { label: "Solar orbit", tone: "" };
  return { label: "In flight", tone: "" };
}
function fmtAU(au) {
  if (au == null || Number.isNaN(au)) return "—";
  if (au < 0.01) return `${Math.round(au * 149597870.7).toLocaleString("en-US")} km`;
  if (au < 10) return `${au.toFixed(2)} AU`;
  return `${au.toFixed(1)} AU`;
}
function syncChip() {
  const chip = $("focus-chip");
  const show = Boolean(selected) && $("card").hidden;
  chip.hidden = !show;
  if (show) $("focus-info").textContent = `${byId[selected].name} · Info`;
}
function hideCard() {
  document.body.classList.remove("card-open");
  $("card").hidden = true;
  syncChip();
}
function clearSelection() {
  selected = null;
  hot = null;
  hideCard();
  dockScroll.querySelectorAll(".row").forEach((row) => {
    row.classList.remove("is-active");
    row.setAttribute("aria-pressed", "false");
  });
  for (const meta of CRAFT) placeCraft(meta);
  refreshPath();
  applyFocus();
}
function openCard(id) {
  const meta = byId[id];
  if (!meta) return;
  selected = id;
  hot = id;
  if (meta.earth && mode !== "earth") enterEarth(true);
  if (!meta.earth && mode === "earth") leaveEarth(true);
  document.body.classList.add("card-open");
  $("card").hidden = false;
  const st = tracks[id] ? sample(id, Math.min(when, tracks[id].ms.at(-1))) : null;
  const earth = planetXYZ("Earth", when);
  let sunDist = "—";
  let earthDist = "—";
  let speed = "—";
  if (st && phaseOf(meta, when) === "flight") {
    sunDist = `${fmtAU(st.dist)} from the Sun`;
    earthDist = fmtAU(Math.hypot(st.x - earth.x, st.y - earth.y, st.z - earth.z));
    speed = `${st.speed.toFixed(1)} km/s`;
  } else if (meta.planned) {
    sunDist = "Not yet launched";
    earthDist = "Not yet launched";
  } else if (meta.body) {
    const body = planetXYZ(meta.body, when);
    sunDist = `${fmtAU(body.dist)} (${meta.body})`;
    earthDist = fmtAU(Math.hypot(body.x - earth.x, body.y - earth.y, body.z - earth.z));
  } else if (meta.fixedAu) {
    sunDist = `about ${fmtAU(meta.fixedAu)}`;
  }
  const badge = statusOf(meta, st);
  const badgeEl = $("card-badge");
  badgeEl.textContent = badge.label;
  badgeEl.className = "badge" + (badge.tone ? " " + badge.tone : "");
  $("card-name").textContent = meta.name;
  $("card-sub").textContent = meta.sub;
  const rows = [
    ["Launched", meta.planned ? "About 2027" : meta.launched],
    ["Agency", meta.agency],
    ["Rocket", meta.rocket],
  ];
  if (meta.ended) rows.push(["Ended", meta.ended], ["Fate", meta.fate]);
  rows.push(["From the Sun", sunDist], ["From Earth", earthDist], ["Speed", speed], ["Status", badge.label]);
  const facts = $("card-facts");
  facts.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    facts.append(dt, dd);
  }
  $("card-fact").textContent = meta.fact;
  dockScroll.querySelectorAll(".row").forEach((row) => {
    row.classList.toggle("is-active", row.dataset.id === id);
    row.setAttribute("aria-pressed", row.dataset.id === id ? "true" : "false");
  });
  const row = dockScroll.querySelector(`.row[data-id="${id}"]`);
  if (row && dockScroll.clientHeight) {
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < dockScroll.scrollTop) dockScroll.scrollTop = Math.max(0, top - 4);
    else if (bottom > dockScroll.scrollTop + dockScroll.clientHeight) {
      dockScroll.scrollTop = bottom - dockScroll.clientHeight + 4;
    }
  }
  $("dock").scrollTop = 0;
  for (const item of CRAFT) placeCraft(item);
  refreshPath();
  applyFocus();
  syncChip();
}

function dockIcon(group) {
  if (group === "planned") return `<svg class="row-icon" viewBox="0 0 16 12" aria-hidden="true"><ellipse cx="4" cy="6" rx="1.8" ry="3.2" fill="none" stroke="#c9a86a" stroke-width="1.1"/><rect x="7" y="4.2" width="6" height="3.6" rx="0.6" fill="none" stroke="#c9a86a" stroke-width="1.1"/></svg>`;
  const fill = group === "ended" ? "#c4a48a" : group === "inactive" ? "#8f8a80" : "#ece4d4";
  return `<svg class="row-icon" viewBox="0 0 16 12" aria-hidden="true"><ellipse cx="4" cy="6" rx="1.8" ry="3.2" fill="${fill}"/><rect x="7" y="4.2" width="6" height="3.6" rx="0.6" fill="${fill}"/></svg>`;
}
function buildDock() {
  for (const group of GROUPS) {
    const h = document.createElement("h3");
    h.className = "dock-heading";
    h.textContent = group.title;
    h.id = "group-" + group.id;
    dockScroll.appendChild(h);
    for (const meta of CRAFT.filter((c) => c.group === group.id)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row";
      btn.dataset.id = meta.id;
      btn.setAttribute("aria-pressed", "false");
      btn.innerHTML = `${dockIcon(group.id)}<span class="row-text"><span class="row-name">${meta.name}</span><span class="row-agency">${meta.agency}</span></span>`;
      btn.addEventListener("mouseenter", () => { hot = meta.id; placeCraft(meta); });
      btn.addEventListener("mouseleave", () => { if (hot === meta.id) hot = null; placeCraft(meta); });
      btn.addEventListener("focus", () => { hot = meta.id; placeCraft(meta); });
      btn.addEventListener("click", () => openCard(meta.id));
      dockScroll.appendChild(btn);
    }
  }
}

function formatWhen(ms) {
  return new Date(ms).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
function setWhenFromSlider() {
  when = T0 + (Number(slider.value) / 1000) * (T1 - T0);
  const atEnd = Number(slider.value) >= 999;
  $("slider-date").textContent = formatWhen(when);
  $("slider-tag").textContent = atEnd ? "Today" : "";
  slider.setAttribute("aria-valuetext", formatWhen(when));
  updateWorld();
  if (selected && !$("card").hidden) openCard(selected);
}
function buildTicks() {
  const box = $("slider-years");
  box.replaceChildren();
  const endYear = new Date(T1).getUTCFullYear();
  const step = phoneQuery.matches ? 10 : 5;
  const years = [];
  for (let y = 1977; y <= endYear; y += step) years.push(y);
  if (endYear - years[years.length - 1] >= 3) years.push(endYear);
  years.forEach((y, i) => {
    const span = document.createElement("span");
    span.style.left = `${((Date.UTC(y, 0, 1) - T0) / (T1 - T0)) * 100}%`;
    if (i === 0) span.style.transform = "none";
    span.textContent = String(y);
    box.appendChild(span);
  });
}

function resize() {
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const dock = phoneQuery.matches ? 0 : ($("dock").getBoundingClientRect().width || 0);
  camera.setViewOffset(w, h, mode === "solar" ? -dock * 0.42 : -dock * 0.15, 0, w, h);
  camera.updateProjectionMatrix();
  const svg = $("hover-lines");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
}
function applyCamera() {
  if (mode === "earth") {
    camera.position.set(
      earthTarget.x + earthRadius * Math.cos(earthEl) * Math.sin(earthAz),
      earthTarget.y + earthRadius * Math.sin(earthEl),
      earthTarget.z + earthRadius * Math.cos(earthEl) * Math.cos(earthAz),
    );
    camera.lookAt(earthTarget);
  } else {
    camera.position.set(
      target.x + radius * Math.cos(el) * Math.cos(az),
      target.y + radius * Math.sin(el),
      target.z + radius * Math.cos(el) * Math.sin(az),
    );
    camera.lookAt(target);
  }
  resize();
}
function enterEarth(instant) {
  if (mode === "earth" || transitioning) return;
  transitioning = true;
  const veil = $("veil");
  const run = () => {
    solar.visible = false;
    localGroup.visible = true;
    mode = "earth";
    pivotBlend = null;
    pivotId = "Earth";
    earthTarget.set(0, 0, 0);
    document.body.classList.add("earth");
    trailGroup.visible = false;
    applyCamera();
    for (const meta of CRAFT) if (meta.earth) placeCraft(meta);
    transitioning = false;
  };
  if (instant) { run(); return; }
  veil.style.opacity = "0.45";
  setTimeout(() => { run(); veil.style.opacity = "0"; }, 220);
}
function leaveEarth(instant) {
  if (mode !== "earth" || transitioning) return;
  transitioning = true;
  const run = () => {
    localGroup.visible = false;
    solar.visible = true;
    mode = "solar";
    pivotBlend = null;
    pivotId = "Sun";
    document.body.classList.remove("earth");
    trailGroup.visible = true;
    radius = Math.max(radius, 55);
    applyCamera();
    updateWorld();
    transitioning = false;
  };
  if (instant) { run(); return; }
  $("veil").style.opacity = "0.45";
  setTimeout(() => { run(); $("veil").style.opacity = "0"; }, 220);
}
function maybeEarth() {
  if (transitioning || !planetGroups.Earth || mode !== "solar") return;
  const earth = planetGroups.Earth.position;
  if (radius < 34 && (target.distanceTo(earth) < 24 || camera.position.distanceTo(earth) < 30)) enterEarth(false);
}

function projectToScreen(vec) {
  tmp.copy(vec).project(camera);
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  return { x: (tmp.x * 0.5 + 0.5) * w, y: (-tmp.y * 0.5 + 0.5) * h, z: tmp.z };
}
function labelCandidates(scr) {
  const sun = projectToScreen(new THREE.Vector3(0, 0, 0));
  let ox = scr.x - sun.x;
  let oy = scr.y - sun.y;
  const len = Math.hypot(ox, oy) || 1;
  ox /= len;
  oy /= len;
  const px = -oy;
  const py = ox;
  const out = [];
  for (const dist of [16, 30, 46, 68]) {
    for (const side of [0, 0.85, -0.85, 1.4, -1.4]) {
      out.push([ox * dist + px * side * 16, oy * dist + py * side * 16]);
    }
  }
  return out;
}

function sceneName(id) {
  const meta = byId[id];
  return meta ? (meta.label || meta.name) : "";
}

function layoutLabels() {
  const zoomed = mode === "earth" || radius < 110;
  const boxes = [];
  const dockLeft = phoneQuery.matches ? stage.clientWidth : $("dock").getBoundingClientRect().left;
  const edge = Math.min(dockLeft, stage.clientWidth) - 8;
  const tryPlace = (item, scr, dx, dy, force) => {
    const w = Math.max(42, item.el.offsetWidth || item.text.length * 6.4);
    const rect = { x: scr.x + dx, y: scr.y + dy - 12, w: w + 8, h: 20 };
    const inside = rect.x > 6 && rect.y > 48 && rect.y + rect.h < stage.clientHeight - 62 && rect.x + rect.w < edge;
    const hit = boxes.some((b) => rect.x < b.x + b.w && rect.x + rect.w > b.x && rect.y < b.y + b.h && rect.y + rect.h > b.y);
    if ((!inside || hit) && !force) return false;
    item.el.hidden = false;
    item.el.style.left = `${scr.x}px`;
    item.el.style.top = `${scr.y}px`;
    item.el.style.transform = `translate(${dx}px, ${dy}px)`;
    item.screen = { x: rect.x, y: scr.y + dy };
    boxes.push(rect);
    return true;
  };
  const queue = [];
  for (const item of labelEls) {
    if (item.space === "solar" && mode !== "solar") { item.el.hidden = true; continue; }
    if (item.space === "earth" && mode !== "earth") { item.el.hidden = true; continue; }
    const named = selected && item.text === sceneName(selected);
    const hovered = hot && item.text === sceneName(hot);
    if (item.minor && !(zoomed || named || hovered)) { item.el.hidden = true; continue; }
    const pos = item.getPos();
    if (!pos) { item.el.hidden = true; continue; }
    const scr = projectToScreen(pos);
    if (scr.z < -1 || scr.z > 1) { item.el.hidden = true; continue; }
    queue.push({ item, scr });
  }
  const rank = (item) => {
    if (selected && item.id === selected) return 0;
    if (hot && item.id === hot) return 1;
    if (!item.id) return 2;
    return item.minor ? 4 : 3;
  };
  queue.sort((a, b) => rank(a.item) - rank(b.item));
  for (const { item, scr } of queue) {
    const focused = (selected && item.id === selected) || (hot && item.id === hot);
    const prefs = item.leader
      ? [[16, -14], [-18, -12], [16, 10]]
      : (item.id ? labelCandidates(scr) : [[12, -14], [14, 12], [-10, -16], [16, 4]]);
    let placed = false;
    for (const [dx, dy] of prefs) {
      if (tryPlace(item, scr, dx, dy, false)) { placed = true; break; }
    }
    if (!placed && (!item.id || focused)) {
      let best = prefs[0];
      let bestOverflow = Infinity;
      const w = Math.max(42, item.el.offsetWidth || item.text.length * 6.4);
      for (const [dx, dy] of prefs) {
        const rect = { x: scr.x + dx, y: scr.y + dy - 12, w: w + 8, h: 20 };
        const overflow =
          Math.max(0, 8 - rect.x) +
          Math.max(0, rect.x + rect.w - edge) +
          Math.max(0, 50 - rect.y) +
          Math.max(0, rect.y + rect.h - (stage.clientHeight - 64));
        if (overflow < bestOverflow) { bestOverflow = overflow; best = [dx, dy]; }
      }
      tryPlace(item, scr, best[0], best[1], true);
    } else if (!placed) item.el.hidden = true;
  }
}

function frameSolar() {
  let maxR = toR(128);
  for (const g of Object.values(craftGroups)) {
    if (!g.visible || g.parent !== solar) continue;
    maxR = Math.max(maxR, g.position.length());
  }
  resize();
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  const dock = phoneQuery.matches ? 0 : 260;
  const vHalf = (camera.fov * Math.PI) / 360;
  const usableAspect = Math.max(0.4, (w - dock) / Math.max(h, 1));
  const hHalf = Math.atan(Math.tan(vHalf) * usableAspect);
  const dist = Math.max(maxR / Math.tan(vHalf), maxR / Math.tan(hHalf));
  radius = dist * (phoneQuery.matches ? 1.38 : 1.26);
}
function cardAnchor() {
  const card = $("card");
  if (!card || card.hidden) return null;
  const box = card.getBoundingClientRect();
  const stageBox = stage.getBoundingClientRect();
  if (box.width < 8 || box.height < 8) return null;
  const phone = phoneQuery.matches;
  return {
    x: (phone ? box.left + box.width / 2 : box.left) - stageBox.left,
    y: box.top - stageBox.top,
    phone,
  };
}
function drawConnector() {
  const svg = $("hover-lines");
  svg.replaceChildren();
  drawLeaders(svg);
  if (!selected || !craftGroups[selected] || !craftGroups[selected].visible) return;
  const scr = projectToScreen(craftGroups[selected].getWorldPosition(tmp2));
  stage.style.setProperty("--spot-x", `${scr.x}px`);
  stage.style.setProperty("--spot-y", `${scr.y}px`);
  const anchor = cardAnchor();
  if (!anchor || scr.z < -1 || scr.z > 1) return;
  if (anchor.phone && scr.y > anchor.y - 8) return;
  const ns = "http://www.w3.org/2000/svg";
  const path = document.createElementNS(ns, "path");
  const y2 = anchor.y + (anchor.phone ? 0 : 28);
  const x1 = scr.x + (anchor.phone ? 0 : 10);
  const d = anchor.phone
    ? `M ${x1} ${scr.y} C ${x1} ${(scr.y + y2) / 2}, ${anchor.x} ${(scr.y + y2) / 2}, ${anchor.x} ${y2}`
    : `M ${x1} ${scr.y} C ${(x1 + anchor.x) / 2} ${scr.y}, ${anchor.x - 30} ${y2}, ${anchor.x} ${y2}`;
  path.setAttribute("d", d);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "rgba(201,168,106,0.75)");
  path.setAttribute("stroke-width", "1");
  path.dataset.connector = "card";
  svg.appendChild(path);
}

function drawLeaders(svg) {
  if (mode !== "earth") return;
  const ns = "http://www.w3.org/2000/svg";
  for (const item of labelEls) {
    if (!item.leader || item.el.hidden || !item.anchor || !item.screen) continue;
    const a = projectToScreen(item.anchor());
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", a.x.toFixed(1));
    line.setAttribute("y1", a.y.toFixed(1));
    line.setAttribute("x2", item.screen.x.toFixed(1));
    line.setAttribute("y2", item.screen.y.toFixed(1));
    line.setAttribute("stroke", "rgba(201,168,106,0.65)");
    line.setAttribute("stroke-width", "1");
    svg.appendChild(line);
  }
}

function frame(now) {
  if (resetPending && !transitioning) {
    if (mode === "earth") leaveEarth(false);
    else startHomeGlide();
  }
  stepGlide(now);
  applySpin();
  if (!rotating && !glide && !transitioning) aimPivot(false);
  stepPivot(now);
  applyCamera();
  fitCraftSprites();
  renderer.render(scene, camera);
  layoutLabels();
  drawConnector();
  requestAnimationFrame(frame);
}

function bind() {
  $("zoom-in").addEventListener("click", () => zoomBy(0.82));
  $("zoom-out").addEventListener("click", () => zoomBy(1.22));
  $("reset-view").addEventListener("click", resetView);
  $("today").addEventListener("click", () => { slider.value = "1000"; setWhenFromSlider(); });
  $("card-close").addEventListener("click", hideCard);
  $("focus-info").addEventListener("click", () => { if (selected) openCard(selected); });
  $("focus-clear").addEventListener("click", clearSelection);
  slider.addEventListener("input", setWhenFromSlider);
  const setList = (open) => {
    document.body.classList.toggle("list-open", open);
    $("list-toggle").setAttribute("aria-expanded", open ? "true" : "false");
    if (!open) $("dock").scrollTop = 0;
  };
  const stopSheet = (event) => event.stopPropagation();
  $("list-toggle").addEventListener("click", () => {
    setList(!document.body.classList.contains("list-open"));
  });
  $("dock-close").addEventListener("pointerdown", stopSheet);
  $("dock-close").addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    setList(false);
  });
  $("card-close").addEventListener("pointerdown", stopSheet);
  window.addEventListener("resize", resize);
  window.addEventListener("keydown", (event) => {
    const typing = event.target && (event.target.closest("input, textarea, select") && event.target.type !== "range");
    if (event.key === "Escape") {
      if (!$("card").hidden) hideCard();
      else if (selected) clearSelection();
      else setList(false);
    } else if (!typing && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "r" || event.key === "R")) {
      event.preventDefault();
      resetView();
    } else if (event.key === "+" || event.key === "=") zoomBy(0.85);
    else if (event.key === "-" || event.key === "_") zoomBy(1.18);
  });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    zoomBy(event.deltaY > 0 ? 1.08 : 0.92);
  }, { passive: false });

  const pointers = new Map();
  let drag = null;
  const beginDrag = (event, labelId) => {
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    drag = {
      x: event.clientX, y: event.clientY, lx: event.clientX, ly: event.clientY,
      moved: false, button: event.button, az, el, radius, target: target.clone(),
      earthAz, earthEl, earthTarget: earthTarget.clone(), labelId,
    };
    cancelViewMotion();
    rotating = event.button === 0 && !event.shiftKey;
  };
  canvas.addEventListener("pointerdown", (event) => beginDrag(event, null));
  labelsEl.addEventListener("pointerdown", (event) => {
    const label = event.target.closest(".craft-hit");
    if (!label || label.hidden || !label.dataset.id) return;
    event.stopPropagation();
    beginDrag(event, label.dataset.id);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (drag.pinch) zoomBy(drag.pinch / dist);
      drag.pinch = dist;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      if (drag.mid) pan(mx - drag.mid.x, my - drag.mid.y);
      drag.mid = { x: mx, y: my };
      drag.moved = true;
      return;
    }
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (dx * dx + dy * dy > 16) drag.moved = true;
    const panMode = drag.button === 2 || event.shiftKey;
    if (panMode) {
      rotating = false;
      pivotBlend = null;
      pan(event.clientX - drag.lx, event.clientY - drag.ly);
      drag.lx = event.clientX;
      drag.ly = event.clientY;
    } else {
      spinX += event.clientX - drag.lx;
      spinY += event.clientY - drag.ly;
      drag.lx = event.clientX;
      drag.ly = event.clientY;
      if (drag.moved && !drag.aimed) {
        drag.aimed = true;
        aimPivot(true);
      }
    }
  });
  const endPointer = (event) => {
    pointers.delete(event.pointerId);
    if (pointers.size === 0 && drag && !drag.moved) {
      if (drag.labelId) openCard(drag.labelId);
      else {
        const picked = pickCraft(event);
        if (picked) openCard(picked);
        else clearSelection();
      }
    }
    if (pointers.size === 0) {
      drag = null;
      rotating = false;
    }
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("dblclick", (event) => {
    if (mode !== "solar" || pickCraft(event)) return;
    recenterSun();
  });
  stage.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".card, .dock, .controls, .toolbar, .focus-chip")) return;
    if (event.target === canvas) return;
    clearSelection();
  });
}
function zoomBy(factor) {
  cancelViewMotion();
  if (mode === "earth") {
    earthRadius = THREE.MathUtils.clamp(earthRadius * factor, 8, 70);
    if (earthRadius > 58) leaveEarth(false);
  } else {
    radius = THREE.MathUtils.clamp(radius * factor, 12, 520);
    maybeEarth();
  }
}
function pan(dx, dy) {
  const dist = mode === "earth" ? earthRadius : radius;
  const height = Math.max(stage.clientHeight, 1);
  const worldHeight = 2 * dist * Math.tan((camera.fov * Math.PI) / 360);
  const scale = (worldHeight / height) * 0.32;
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  camera.updateMatrixWorld();
  right.setFromMatrixColumn(camera.matrixWorld, 0);
  up.setFromMatrixColumn(camera.matrixWorld, 1);
  const shift = right.multiplyScalar(-dx * scale).add(up.multiplyScalar(dy * scale));
  if (mode === "earth") {
    earthTarget.add(shift);
    softenLength(earthTarget, 14);
  } else {
    target.add(shift);
    softenLength(target, toR(120));
  }
}
function softenLength(vec, limit) {
  const d = vec.length();
  const knee = limit * 0.82;
  if (d <= knee || d < 1e-8) return;
  const span = limit - knee;
  const extra = span * (1 - Math.exp(-(d - knee) / span));
  vec.multiplyScalar((knee + extra) / d);
}
function cancelViewMotion() {
  glide = null;
  resetPending = false;
}
function applySpin() {
  if (!spinX && !spinY) return;
  const dx = spinX;
  const dy = spinY;
  spinX = 0;
  spinY = 0;
  if (mode === "earth") {
    // Earth azimuth is swapped relative to the solar one, so minus still follows the hand.
    earthAz -= dx * 0.005;
    earthEl = THREE.MathUtils.clamp(earthEl + dy * 0.004, -0.6, 1.1);
  } else {
    // Drag right increases azimuth: the scene moves with the cursor.
    az += dx * 0.005;
    el = THREE.MathUtils.clamp(el + dy * 0.004, -0.2, 1.25);
  }
}
function orbitPosition() {
  if (mode === "earth") {
    return new THREE.Vector3(
      earthTarget.x + earthRadius * Math.cos(earthEl) * Math.sin(earthAz),
      earthTarget.y + earthRadius * Math.sin(earthEl),
      earthTarget.z + earthRadius * Math.cos(earthEl) * Math.cos(earthAz),
    );
  }
  return new THREE.Vector3(
    target.x + radius * Math.cos(el) * Math.cos(az),
    target.y + radius * Math.sin(el),
    target.z + radius * Math.cos(el) * Math.sin(az),
  );
}
function rebaseOrbit(camPos) {
  if (mode === "earth") {
    const off = camPos.clone().sub(earthTarget);
    earthRadius = Math.max(off.length(), 0.01);
    earthEl = Math.asin(THREE.MathUtils.clamp(off.y / earthRadius, -1, 1));
    earthAz = Math.atan2(off.x, off.z);
  } else {
    const off = camPos.clone().sub(target);
    radius = Math.max(off.length(), 0.01);
    el = Math.asin(THREE.MathUtils.clamp(off.y / radius, -1, 1));
    az = Math.atan2(off.z, off.x);
  }
}
function sunInView() {
  const s = projectToScreen(new THREE.Vector3());
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  const inside = s.z >= -1 && s.z <= 1 && s.x >= 28 && s.x <= w - 28 && s.y >= 28 && s.y <= h - 28;
  const outside = s.z < -1 || s.z > 1 || s.x < -20 || s.x > w + 20 || s.y < -20 || s.y > h + 20;
  if (inside) sunSticky = true;
  else if (outside) sunSticky = false;
  return sunSticky;
}
function focusedPlanetName() {
  const id = selected || hot;
  if (!id || !byId[id]) return null;
  const meta = byId[id];
  if (meta.earth) return "Earth";
  if (meta.cluster === "mars" || meta.body === "Mars") return "Mars";
  if (meta.body && planetGroups[meta.body]) return meta.body;
  if (meta.id === "juno") return "Jupiter";
  return null;
}
function nearestPlanet() {
  let best = null;
  let bestD = Infinity;
  for (const planet of PLANETS) {
    const pos = planetGroups[planet.name] && planetGroups[planet.name].position;
    if (!pos) continue;
    const d = camera.position.distanceTo(pos);
    if (d < bestD) {
      bestD = d;
      best = { id: planet.name, pos: pos.clone(), dist: d };
    }
  }
  return best;
}
function pivotPoint(id) {
  if (mode === "earth") return new THREE.Vector3();
  if (!id || id === "Sun" || !planetGroups[id]) return new THREE.Vector3();
  return planetGroups[id].position.clone();
}
function pivotBody() {
  if (mode === "earth") return { id: "Earth", pos: new THREE.Vector3() };
  const sunDist = camera.position.length();
  if (sunDist > 54) farSticky = true;
  else if (sunDist < 36) farSticky = false;
  const focus = focusedPlanetName();
  const focusClose = focus && planetGroups[focus] && camera.position.distanceTo(planetGroups[focus].position) < 34;
  if (sunInView() && farSticky && !focusClose) return { id: "Sun", pos: new THREE.Vector3() };
  if (focus && planetGroups[focus]) return { id: focus, pos: planetGroups[focus].position.clone() };
  const near = nearestPlanet();
  if (near && (near.dist < 70 || target.distanceTo(near.pos) < 28)) return near;
  const current = pivotPoint(pivotId);
  return { id: pivotId === "Earth" ? "Sun" : pivotId, pos: current };
}
function aimPivot(force) {
  if (!camera || transitioning || glide) return;
  const want = pivotBody();
  const look = mode === "earth" ? earthTarget : target;
  const drifted = look.distanceTo(want.pos) > (mode === "earth" ? 0.35 : 2);
  if (want.id === pivotId && !(force && drifted)) return;
  pivotId = want.id;
  pivotBlend = { t0: performance.now(), from: look.clone(), id: want.id, earthMode: mode === "earth" };
}
function stepPivot(now) {
  if (!pivotBlend || glide || transitioning) return;
  if (pivotBlend.earthMode !== (mode === "earth")) {
    pivotBlend = null;
    return;
  }
  const held = orbitPosition();
  const u = Math.min(1, Math.max(0, (now - pivotBlend.t0) / 300));
  const e = u * u * (3 - 2 * u);
  const next = pivotBlend.from.clone().lerp(pivotPoint(pivotBlend.id), e);
  if (mode === "earth") earthTarget.copy(next);
  else target.copy(next);
  rebaseOrbit(held);
  if (u >= 1) pivotBlend = null;
}
function glideTo(next) {
  const fromAz = az;
  let dAz = (next.az ?? az) - fromAz;
  while (dAz > Math.PI) dAz -= Math.PI * 2;
  while (dAz < -Math.PI) dAz += Math.PI * 2;
  glide = {
    t0: performance.now(),
    dur: next.dur ?? 720,
    fromAz,
    dAz,
    fromEl: el,
    toEl: next.el ?? el,
    fromRadius: radius,
    toRadius: next.radius ?? radius,
    fromTarget: target.clone(),
    toTarget: next.target ? next.target.clone() : target.clone(),
  };
}
function stepGlide(now) {
  if (!glide || mode !== "solar" || transitioning) return;
  const u = Math.min(1, Math.max(0, (now - glide.t0) / glide.dur));
  const e = u < 0.5 ? 4 * u * u * u : 1 - ((-2 * u + 2) ** 3) / 2;
  az = glide.fromAz + glide.dAz * e;
  el = glide.fromEl + (glide.toEl - glide.fromEl) * e;
  radius = glide.fromRadius + (glide.toRadius - glide.fromRadius) * e;
  target.lerpVectors(glide.fromTarget, glide.toTarget, e);
  if (u >= 1) glide = null;
}
function startHomeGlide() {
  resetPending = false;
  const keep = { az, el, radius, target: target.clone() };
  frameSolar();
  const homeRadius = radius;
  az = keep.az;
  el = keep.el;
  radius = keep.radius;
  target.copy(keep.target);
  pivotBlend = null;
  pivotId = "Sun";
  farSticky = true;
  sunSticky = true;
  glideTo({ az: HOME_AZ, el: HOME_EL, radius: homeRadius, target: new THREE.Vector3(), dur: 740 });
}
function resetView() {
  glide = null;
  if (mode === "earth" || transitioning) {
    resetPending = true;
    if (mode === "earth" && !transitioning) leaveEarth(false);
    return;
  }
  startHomeGlide();
}
function recenterSun() {
  if (mode !== "solar" || transitioning) return;
  resetPending = false;
  pivotBlend = null;
  pivotId = "Sun";
  glideTo({ target: new THREE.Vector3(), dur: 520 });
}
function pickCraft(event) {
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, camera);
  ray.params.Sprite = { threshold: phoneQuery.matches ? 3.2 : 2.1 };
  const root = mode === "earth" ? localGroup : solar;
  const hits = ray.intersectObjects(root.children, true);
  for (const hit of hits) {
    let obj = hit.object;
    while (obj) {
      if (obj.userData && obj.userData.craftId) return obj.userData.craftId;
      obj = obj.parent;
    }
  }
  return null;
}

async function init() {
  const params = new URLSearchParams(location.search);
  try {
    const res = await fetch(`../data/probes.json?t=${Date.now()}`, { cache: "no-store" });
    if (res.ok) prepTracks(await res.json());
  } catch (err) {
    console.warn("No probe ephemeris yet.", err);
  }
  try {
    buildScene();
  } catch (err) {
    console.error(err);
    $("webgl-fail").hidden = false;
    return;
  }
  buildDock();
  buildTicks();
  bind();
  if (params.get("date")) {
    const t = Date.parse(params.get("date") + "T00:00:00Z");
    if (!Number.isNaN(t)) slider.value = String(Math.round(((t - T0) / (T1 - T0)) * 1000));
  } else slider.value = "1000";
  setWhenFromSlider();
  frameSolar();
  if (params.get("view") === "earth") enterEarth(true);
  const open = params.get("open");
  if (open && byId[open]) openCard(open);
  resize();
  document.body.dataset.ready = "1";
  requestAnimationFrame(frame);
}
init();
