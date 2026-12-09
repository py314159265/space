// Kraken Mare, laid out once. y = 0 is the methane surface. Down is negative.
// Simplified Titan: g = 1.37 m/s^2, methane index 1.28, ice sinks, so the bed is ice.

import { makeRng, smoothstep, normalize3 } from "./math.js";
import {
  createMesh, packLit, buildTerrain, buildSurface, buildRibbon, buildQuad,
  buildFishMesh, buildGlider, addRock, addSpike, addLander, addChute, addArch,
} from "./geom.js";

export const SUN_DIR = normalize3(0.42, 0.76, 0.32);
export const SATURN_DIR = normalize3(0.2, 0.74, 0.5);

export const PRESETS = {
    low: {
    name: "Low", terrain: 70, surface: 80, filaments: 64, hanging: 10, fronds: 28,
    rocks: 16, fish: 28, bubbles: 100, motes: 70, pulses: 5, godTaps: 0,
    scale: 0.58, maxScale: 0.72, maxEdge: 1100, noise: 128,
  },
    medium: {
    name: "Medium", terrain: 100, surface: 120, filaments: 130, hanging: 16, fronds: 64,
    rocks: 34, fish: 56, bubbles: 210, motes: 150, pulses: 8, godTaps: 8,
    scale: 0.74, maxScale: 0.9, maxEdge: 1440, noise: 256,
  },
    high: {
    name: "High", terrain: 128, surface: 180, filaments: 210, hanging: 22, fronds: 110,
    rocks: 52, fish: 90, bubbles: 320, motes: 230, pulses: 11, godTaps: 12,
    scale: 1, maxScale: 1, maxEdge: 1680, noise: 256,
  },
};

export function canyonX(z) {
  return Math.sin(z * 0.021) * 14;
}

export const LANDER_Z = 13;
export const LANDER_X = canyonX(LANDER_Z) + 11;

function hash2(ix, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm(x, z) {
  let f = 0;
  let a = 0.5;
  let s = 0;
  let px = x;
  let pz = z;
  for (let i = 0; i < 5; i++) {
    f += a * vnoise(px, pz);
    s += a;
    const nx = px * 2.02 + 1.7;
    const nz = pz * 2.02 + 9.2;
    px = nx + pz * 0.18;
    pz = nz;
    a *= 0.5;
  }
  return f / s;
}

function rawHeight(x, z) {
  const n = fbm(x * 0.017, z * 0.017);
  const n2 = fbm(x * 0.046 + 4.2, z * 0.046);
  let h = -23.2 + (n - 0.35) * 7.5 + (n2 - 0.4) * 2.2;
  h += Math.sin(x * 0.045 + n * 2) * Math.cos(z * 0.038 + n2) * 1.05;
  const ridge = 1 - Math.abs(fbm(x * 0.03 + 8, z * 0.03) * 2 - 1);
  h += ridge * ridge * 2.6;
  const mask = smoothstep(8, 26, z) * (1 - smoothstep(72, 96, z));
  const dx = (x - canyonX(z)) / 13;
  h -= Math.exp(-dx * dx) * 8.2 * mask;
  h += Math.exp(-((Math.abs(dx) - 1.15) ** 2) * 6) * 3.4 * mask;
  const bowl = smoothstep(0.82, 1.25, Math.hypot(x, z) / 120);
  h += bowl * 6;
  if (h < -40) h = -40;
  if (h > -6) h = -6;
  return h;
}

function applyPad(x, z, h, px, pz, radius, flat) {
  const d = Math.hypot(x - px, z - pz);
  if (d >= radius) return h;
  const k = smoothstep(0, 1, d / radius);
  return flat * (1 - k) + h * k;
}

const LANDER_FLAT = rawHeight(LANDER_X, LANDER_Z);

export function seabedY(x, z) {
  return applyPad(x, z, rawHeight(x, z), LANDER_X, LANDER_Z, 8, LANDER_FLAT);
}

export function archPlacement() {
  const z = 32;
  const x = canyonX(z);
  const R = 10.2;
  const tube = 1.45;
  const yL = seabedY(x - R * 0.92, z);
  const yR = seabedY(x + R * 0.92, z);
  const cy = (yL + yR) * 0.5 + tube * 0.15;
  return { x, z, R, tube, cy, yL, yR };
}

function forestDensity(x, z) {
  const patches = [
    [LANDER_X - 6, 18, 15, 1],
    [-14, 28, 13, 0.9],
    [canyonX(36) + 12, 40, 12, 0.75],
    [canyonX(48) - 8, 50, 16, 0.65],
    [2, 8, 20, 0.4],
  ];
  let d = 0.07;
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    const dx = (x - p[0]) / p[2];
    const dz = (z - p[1]) / p[2];
    d += Math.exp(-(dx * dx + dz * dz)) * p[3];
  }
  return d > 1 ? 1 : d;
}

function distToArch(x, y, z, arch) {
  const dx = x - arch.x;
  const dy = y - arch.cy;
  const ang = Math.atan2(dy, dx);
  if (ang < -0.2 || ang > Math.PI + 0.2) return 99;
  const px = arch.x + Math.cos(ang) * arch.R;
  const py = arch.cy + Math.sin(ang) * arch.R;
  return Math.hypot(x - px, y - py, z - arch.z);
}

export function gliderAt(t, out) {
  const ang = t * 0.085 - 0.78;
  out.x = 8 + Math.cos(ang) * 5;
  out.z = 14 + Math.sin(ang) * 16;
  out.y = -3.5 + Math.sin(t * 0.17) * 0.15;
  const dx = -Math.sin(ang) * 5 * 0.085;
  const dz = Math.cos(ang) * 16 * 0.085;
  out.yaw = Math.atan2(dx, dz);
  out.bank = 0.22;
  return out;
}

function aim(ex, ey, ez, tx, ty, tz, time) {
  let y = ey;
  const floor = seabedY(ex, ez) + 1.3;
  if (y < floor) y = floor;
  if (y > -1.2) y = -1.2;
  const dx = tx - ex;
  const dy = ty - y;
  const dz = tz - ez;
  const horiz = Math.hypot(dx, dz) || 1;
  return { x: ex, y, z: ez, yaw: Math.atan2(dx, dz), pitch: Math.atan2(dy, horiz), time };
}

export function shotPose(id) {
  const arch = archPlacement();
  if (id === 1) return aim(1.2, -5.6, -2.2, 7, -7.2, 22, 9);
  if (id === 2) {
    let dx = SUN_DIR[0] + SATURN_DIR[0];
    let dy = SUN_DIR[1] + SATURN_DIR[1];
    let dz = SUN_DIR[2] + SATURN_DIR[2];
    dy *= 0.78;
    const l = Math.hypot(dx, dy, dz);
    dx /= l; dy /= l; dz /= l;
    return aim(0.5, -4.3, 3, 0.5 + dx * 40, -4.3 + dy * 40, 3 + dz * 40, 6.2);
  }
  if (id === 3) {
    const y = seabedY(LANDER_X, LANDER_Z);
    return aim(LANDER_X - 4.6, y + 2.05, LANDER_Z - 3.9, LANDER_X + 0.15, y + 1.2, LANDER_Z + 0.2, 8.4);
  }
  if (id === 4) {
    return aim(arch.x - 13.5, arch.cy + arch.R * 0.62, arch.z - 3.5, arch.x + 0.5, arch.cy + arch.R * 0.78, arch.z + 0.4, 11);
  }
  if (id === 5) {
    const floor = seabedY(arch.x, arch.z - 8);
    return aim(arch.x + 0.8, floor + 4.2, arch.z - 13, arch.x - 0.4, arch.cy + arch.R * 0.28, arch.z + 10, 14.5);
  }
  if (id === 6) {
    const g = { x: 0, y: 0, z: 0, yaw: 0, bank: 0 };
    gliderAt(52, g);
    const fx = Math.sin(g.yaw);
    const fz = Math.cos(g.yaw);
    return aim(g.x - fx * 9, g.y - 3.2, g.z - fz * 9, g.x, g.y + 0.15, g.z + fz * 2, 52);
  }
  return aim(0, -3.2, 18, 0, -22, 22, 8);
}

function pushFilament(dst, o, x, y, z, height, phase, hue, width, yaw) {
  dst[o] = x;
  dst[o + 1] = y;
  dst[o + 2] = z;
  dst[o + 3] = height;
  dst[o + 4] = phase;
  dst[o + 5] = hue;
  dst[o + 6] = width;
  dst[o + 7] = yaw;
}

export function buildWorld(presetName) {
  const preset = PRESETS[presetName] || PRESETS.medium;
  const rng = makeRng(1337);
  const arch = archPlacement();
  const mesh = createMesh();
  const colliders = [];

  const rockN = preset.rocks;
  const heroes = [
    { x: -3.2, z: 1.4, r: 2.15, ice: true },
    { x: LANDER_X + 3.4, z: LANDER_Z + 1.2, r: 1.35, ice: true },
    { x: LANDER_X - 2.2, z: LANDER_Z + 4.6, r: 0.9, ice: false },
    { x: arch.x - arch.R - 1.2, z: arch.z + 1.5, r: 2.4, ice: true },
    { x: arch.x + arch.R + 0.4, z: arch.z - 2, r: 1.7, ice: true },
  ];
  for (let i = 0; i < heroes.length && i < rockN; i++) {
    const h = heroes[i];
    const y = seabedY(h.x, h.z) + h.r * 0.32;
    addRock(mesh, h.x, y, h.z, h.r, rng, h.ice ? 1 : 0);
    colliders.push({ x: h.x, y: y + h.r * 0.2, z: h.z, r: h.r * 0.85 });
  }
  let placed = heroes.length;
  let guard = 0;
  while (placed < rockN && guard < rockN * 40) {
    guard++;
    const x = (rng() * 2 - 1) * 78;
    const z = (rng() * 2 - 1) * 78;
    if (Math.hypot(x - LANDER_X, z - LANDER_Z) < 7) continue;
    const yb = seabedY(x, z);
    if (yb > -8) continue;
    const radius = 0.45 + rng() * rng() * 2.4;
    if (distToArch(x, yb + radius, z, arch) < arch.tube + radius) continue;
    const ice = rng() > 0.45 || yb < -30;
    addRock(mesh, x, yb + radius * 0.38, z, radius, rng, ice ? 1 : 0);
    if (radius > 1.6) colliders.push({ x, y: yb + radius * 0.45, z, r: radius * 0.8 });
    placed++;
  }

  const landerY = seabedY(LANDER_X, LANDER_Z);
  const lander = addLander(mesh, [LANDER_X, landerY - 0.42, LANDER_Z]);
  colliders.push({ x: LANDER_X, y: landerY + 1.05, z: LANDER_Z, r: 1.85 });
  addChute(mesh, LANDER_X + 3.1, landerY + 0.02, LANDER_Z - 2.3);

  addArch(mesh, arch);
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    const theta = Math.PI * (0.08 + 0.84 * (i / steps));
    const cx = arch.x + Math.cos(theta) * arch.R;
    const cy = arch.cy + Math.sin(theta) * arch.R;
    colliders.push({ x: cx, y: cy, z: arch.z, r: arch.tube * 1.05 });
  }

  const frondN = preset.fronds;
  const frondCols = [
    [0.62, 0.5, 0.78],
    [0.78, 0.66, 0.38],
    [0.5, 0.72, 0.58],
  ];
  let fronds = 0;
  guard = 0;
  while (fronds < frondN && guard < frondN * 30) {
    guard++;
    let x;
    let z;
    const roll = rng();
    if (roll < 0.28) {
      const theta = 0.25 + rng() * 2.6;
      x = arch.x + Math.cos(theta) * (arch.R + (rng() - 0.5) * 1.4);
      z = arch.z + (rng() - 0.5) * 2.2;
    } else if (roll < 0.45) {
      const a = rng() * Math.PI * 2;
      const rad = 6.2 + rng() * 2.5;
      x = LANDER_X + Math.cos(a) * rad;
      z = LANDER_Z + Math.sin(a) * rad;
    } else {
      x = (rng() * 2 - 1) * 70;
      z = (rng() * 2 - 1) * 70;
      if (rng() > forestDensity(x, z) + 0.15) continue;
    }
    if (Math.hypot(x - LANDER_X, z - LANDER_Z) < 3.2) continue;
    const y = seabedY(x, z);
    if (y > -6 || y < -38) continue;
    const h = 0.45 + rng() * 1.9;
    const col = frondCols[(rng() * 3) | 0];
    addSpike(mesh, x, y, z, h, rng() * 6.28, 0.08 + rng() * 0.1, col, 0.55 + rng() * 0.9, rng() * 6.28);
    fronds++;
  }

  const lit = packLit(mesh);

  const filN = preset.filaments;
  const filaments = new Float32Array((filN + preset.hanging) * 2 * 8);
  let fi = 0;
  guard = 0;
  while (fi / 2 < filN && guard < filN * 50) {
    guard++;
    const x = (rng() * 2 - 1) * 76;
    const z = -8 + rng() * 90;
    const dens = forestDensity(x, z);
    if (rng() > dens) continue;
    if (Math.hypot(x - LANDER_X, z - LANDER_Z) < 6.5) continue;
    const y = seabedY(x, z);
    if (y > -7 || y < -37) continue;
    if (distToArch(x, y + 2, z, arch) < arch.tube + 0.4) continue;
    let height = 5 + rng() * 10;
    if (y + height > -1.6) height = -1.6 - y;
    if (height < 2.4) continue;
    const hue = rng() > 0.92 ? 0.88 : rng() * 0.55;
    const phase = rng() * 6.283;
    const yaw = rng() * 6.283;
    const width = 0.16 + rng() * 0.26;
    if (fi + 2 > filaments.length / 8) break;
    pushFilament(filaments, fi * 8, x, y, z, height, phase, hue, width, yaw);
    pushFilament(filaments, (fi + 1) * 8, x, y, z, height * 0.96, phase + 1.7, hue, width * 0.8, yaw + 1.5708);
    fi += 2;
  }
  const hangTarget = fi + preset.hanging * 2;
  for (let i = 0; fi < hangTarget && i < preset.hanging * 3; i++) {
    const theta = 0.35 + (i / (preset.hanging * 3)) * 2.45;
    const x = arch.x + Math.cos(theta) * arch.R;
    const y = arch.cy + Math.sin(theta) * arch.R - arch.tube * 0.85;
    const z = arch.z + (rng() - 0.5) * arch.tube * 0.8;
    let height = -(2.2 + rng() * 4.5);
    const floor = seabedY(x, z) + 0.8;
    if (y + height < floor) height = floor - y;
    if (height > -1.2) continue;
    const phase = rng() * 6.283;
    const yaw = rng() * 6.283;
    const hue = 0.2 + rng() * 0.35;
    const width = 0.08 + rng() * 0.1;
    if (fi + 2 > filaments.length / 8) break;
    pushFilament(filaments, fi * 8, x, y, z, height, phase, hue, width, yaw);
    pushFilament(filaments, (fi + 1) * 8, x, y, z, height, phase + 0.8, hue, width * 0.75, yaw + 1.5708);
    fi += 2;
  }
  const filamentCount = fi;

  const schools = [
    { cx: LANDER_X - 2, cy: landerY + 5.5, cz: LANDER_Z + 2, ax: 6.5, az: 8, speed: 0.22, yAmp: 0.7 },
    { cx: arch.x, cy: arch.cy + arch.R * 0.42, cz: arch.z, ax: 5.5, az: 7.5, speed: 0.16, yAmp: 0.55 },
  ];
  const fishCount = preset.fish;
  const fishSrc = new Float32Array(fishCount * 8);
  for (let i = 0; i < fishCount; i++) {
    const school = schools.length === 1 ? 0 : (i < fishCount * 0.55 ? 0 : 1);
    const o = i * 8;
    fishSrc[o] = rng() * Math.PI * 2;
    fishSrc[o + 1] = 0.4 + rng() * (school === 0 ? 4.2 : 3.4);
    fishSrc[o + 2] = (rng() - 0.5) * 1.6;
    fishSrc[o + 3] = rng() * 6.283;
    fishSrc[o + 4] = rng() > 0.82 ? 0.85 + rng() * 0.15 : rng() * 0.7;
    fishSrc[o + 5] = 0.16 + rng() * 0.22;
    fishSrc[o + 6] = school;
    fishSrc[o + 7] = 0.35 + rng() * 0.55;
  }

  const bubblesN = preset.bubbles;
  const bubbles = new Float32Array(bubblesN * 8);
  const vents = [
    [2.2, 5.5],
    [LANDER_X + 2.4, LANDER_Z + 1.6],
    [arch.x, arch.z - 2],
    [-6, 22],
  ];
  for (let i = 0; i < bubblesN; i++) {
    const vent = vents[i % vents.length];
    const spread = i % 5 === 0 ? 14 : 1.6;
    const x = vent[0] + (rng() - 0.5) * spread;
    const z = vent[1] + (rng() - 0.5) * spread;
    const y = seabedY(x, z) + 0.25;
    const travel = Math.max(2, -1.15 - y);
    const o = i * 8;
    bubbles[o] = x;
    bubbles[o + 1] = y;
    bubbles[o + 2] = z;
    bubbles[o + 3] = rng();
    bubbles[o + 4] = 5.5 + rng() * 4.5;
    bubbles[o + 5] = travel;
    bubbles[o + 6] = 0.045 + rng() * 0.16;
    bubbles[o + 7] = rng() * 20;
  }

  const motesN = preset.motes;
  const motes = new Float32Array(motesN * 8);
  for (let i = 0; i < motesN; i++) {
    const bright = rng() > 0.72;
    const o = i * 8;
    motes[o] = (rng() * 2 - 1) * 40;
    motes[o + 1] = -3 - rng() * 18;
    motes[o + 2] = (rng() * 2 - 1) * 40;
    motes[o + 3] = rng() * 6.283;
    motes[o + 4] = bright ? 0.035 + rng() * 0.05 : 0.02 + rng() * 0.07;
    if (bright) {
      motes[o + 5] = 0.55 + rng() * 0.4;
      motes[o + 6] = 0.75 + rng() * 0.2;
      motes[o + 7] = 0.35 + rng() * 0.3;
    } else {
      motes[o + 5] = 0.35 + rng() * 0.2;
      motes[o + 6] = 0.14 + rng() * 0.08;
      motes[o + 7] = 0.04;
    }
  }

  const pulseN = preset.pulses;
  const pulses = new Float32Array(pulseN * 8);
  const pulseCols = [
    [0.95, 0.62, 0.22],
    [0.55, 0.85, 0.55],
    [0.72, 0.48, 0.95],
    [0.9, 0.78, 0.4],
  ];
  for (let i = 0; i < pulseN; i++) {
    const col = pulseCols[i % pulseCols.length];
    const o = i * 8;
    pulses[o] = rng() * 6.283;
    pulses[o + 1] = i < 2 ? 2.2 + rng() * 1.4 : 6 + rng() * 10;
    pulses[o + 2] = 0.04 + rng() * 0.05;
    pulses[o + 3] = i < 2 ? 0.45 + rng() * 0.25 : 0.55 + rng() * 0.7;
    pulses[o + 4] = col[0];
    pulses[o + 5] = col[1];
    pulses[o + 6] = col[2];
    pulses[o + 7] = i < 2 ? 1 : 0;
  }

  return {
    preset,
    arch,
    terrain: buildTerrain(preset.terrain, 210, seabedY),
    surface: buildSurface(preset.surface, 420),
    lit,
    glider: buildGlider(),
    ribbon: buildRibbon(9),
    fishMesh: buildFishMesh(),
    quad: buildQuad(),
    filaments,
    filamentCount,
    fishSrc,
    fishCount,
    schools,
    bubbles,
    bubblesN,
    motes,
    motesN,
    pulses,
    pulseN,
    colliders,
    anchors: {
      beacon: lander.beacon,
      arch: { x: arch.x, y: arch.cy + arch.R - arch.tube, z: arch.z },
      forest: { x: LANDER_X - 4, y: landerY + 7, z: LANDER_Z + 6 },
    },
  };
}

export function constrainCamera(s, colliders) {
  const r = Math.hypot(s.x, s.z);
  if (r > 62) {
    const push = (r - 62) * 0.12;
    s.vx -= (s.x / r) * push;
    s.vz -= (s.z / r) * push;
  }
  if (r > 86) {
    s.x *= 86 / r;
    s.z *= 86 / r;
  }
  s.edge = r > 58 ? Math.min(1, (r - 58) / 18) : 0;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    const dx = s.x - c.x;
    const dy = s.y - c.y;
    const dz = s.z - c.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < c.r * c.r && d2 > 1e-8) {
      const d = Math.sqrt(d2);
      const k = (c.r - d) / d;
      s.x += dx * k;
      s.y += dy * k;
      s.z += dz * k;
    }
  }
  const floor = seabedY(s.x, s.z) + 0.85;
  if (s.y < floor) {
    s.y = floor;
    if (s.vy < 0) s.vy = 0;
  }
  if (s.y > -1.12) {
    s.y = -1.12;
    if (s.vy > 0) s.vy = 0;
  }
}

export function makeNoise(size) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const f = fbm(u * 7.5, v * 7.5);
      const rid = 1 - Math.abs(fbm(u * 14 + 3.3, v * 14) * 2 - 1);
      let cau = 0;
      let a = 0.6;
      let px = u * 5;
      let py = v * 5;
      for (let o = 0; o < 4; o++) {
        cau += a * Math.abs(Math.sin(px * 1.7 + py * 0.6) + Math.sin(py * 1.9 - px * 0.45));
        px = px * 1.85 + 1.2;
        py = py * 1.85 + 0.7;
        a *= 0.55;
      }
      const i = (y * size + x) * 4;
      data[i] = Math.max(0, Math.min(255, f * 255));
      data[i + 1] = Math.max(0, Math.min(255, rid * 255));
      data[i + 2] = Math.max(0, Math.min(255, cau * 90));
      data[i + 3] = hash2(x, y) * 255;
    }
  }
  return data;
}
