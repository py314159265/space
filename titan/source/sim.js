// Per-frame motion. Writes into buffers allocated at startup. No heap traffic.

import { gliderAt } from "./world.js";

const pose = { x: 0, y: 0, z: 0, yaw: 0, bank: 0 };

export function stepFish(time, src, count, schools, dst) {
  for (let i = 0; i < count; i++) {
    const s = i * 8;
    const school = schools[src[s + 6] | 0] || schools[0];
    const ang = time * school.speed;
    const cx = school.cx + Math.sin(ang) * school.ax;
    const cz = school.cz + Math.cos(ang * 0.85) * school.az;
    const cy = school.cy + Math.sin(time * 0.23 + src[s + 3]) * school.yAmp;
    const a = src[s] + time * src[s + 7];
    const rad = src[s + 1];
    const x = cx + Math.cos(a) * rad;
    const z = cz + Math.sin(a) * rad;
    const y = cy + src[s + 2] + Math.sin(time * 1.6 + src[s + 3]) * 0.22;
    const a2 = a + 0.08;
    const heading = Math.atan2(Math.cos(a2) * rad - Math.cos(a) * rad, Math.sin(a2) * rad - Math.sin(a) * rad);
    const o = i * 8;
    dst[o] = x;
    dst[o + 1] = y;
    dst[o + 2] = z;
    dst[o + 3] = heading;
    dst[o + 4] = src[s + 3];
    dst[o + 5] = src[s + 4];
    dst[o + 6] = src[s + 5];
    dst[o + 7] = 0;
  }
}

function wrap(v, box) {
  const h = box * 0.5;
  let m = (v + h) % box;
  if (m < 0) m += box;
  return m - h;
}

export function stepBillboards(time, world, camX, camY, camZ, dst) {
  const bubbles = world.bubbles;
  const nB = world.bubblesN;
  for (let i = 0; i < nB; i++) {
    const s = i * 8;
    const phase = bubbles[s + 3];
    const dur = bubbles[s + 4];
    const u = ((time / dur) + phase) % 1;
    const travel = bubbles[s + 5];
    const wob = Math.sin(time * 1.7 + bubbles[s + 7]) * (0.12 + u * 0.28);
    const x = bubbles[s] + wob;
    const y = bubbles[s + 1] + u * travel;
    const z = bubbles[s + 2] + Math.cos(time * 1.35 + phase * 20) * (0.1 + u * 0.22);
    const fade = Math.sin(u * Math.PI);
    const size = bubbles[s + 6] * (0.7 + u * 0.85) * fade;
    const o = i * 8;
    dst[o] = x;
    dst[o + 1] = y;
    dst[o + 2] = z;
    dst[o + 3] = size;
    const spark = 0.55 + 0.45 * fade;
    dst[o + 4] = 0.75 * spark;
    dst[o + 5] = 0.62 * spark;
    dst[o + 6] = 0.38 * spark;
    dst[o + 7] = Math.min(0.999, fade);
  }

  const motes = world.motes;
  const nM = world.motesN;
  const base = nB;
  for (let i = 0; i < nM; i++) {
    const s = i * 8;
    const phase = motes[s + 3];
    let x = motes[s] + Math.sin(time * 0.22 + phase) * 3.2 + time * 0.45;
    let y = motes[s + 1] + Math.sin(time * 0.13 + phase * 1.7) * 1.4;
    let z = motes[s + 2] + time * 0.62;
    x = camX + wrap(x - camX, 42);
    z = camZ + wrap(z - camZ, 42);
    if (y > -1.4) y = -1.4;
    if (y < -28) y = -28;
    const edge = Math.max(Math.abs(x - camX) / 21, Math.abs(z - camZ) / 21);
    let fade = 1;
    if (edge > 0.78) fade = Math.max(0, 1 - (edge - 0.78) / 0.22);
    const o = (base + i) * 8;
    dst[o] = x;
    dst[o + 1] = y;
    dst[o + 2] = z;
    dst[o + 3] = motes[s + 4] * fade;
    dst[o + 4] = motes[s + 5];
    dst[o + 5] = motes[s + 6];
    dst[o + 6] = motes[s + 7];
    dst[o + 7] = 1 + Math.min(0.999, fade);
  }

  gliderAt(time, pose);
  const pulses = world.pulses;
  const nP = world.pulseN;
  const pbase = nB + nM;
  for (let i = 0; i < nP; i++) {
    const s = i * 8;
    const phase = pulses[s];
    const rad = pulses[s + 1];
    const speed = pulses[s + 2];
    const escort = pulses[s + 7] > 0.5;
    let x;
    let y;
    let z;
    if (escort) {
      const a = time * 0.35 + phase;
      x = pose.x + Math.cos(a) * rad;
      y = pose.y - 0.35 + Math.sin(time * 0.8 + phase) * 0.45;
      z = pose.z + Math.sin(a) * rad;
    } else {
      const a = time * speed + phase;
      x = 2 + Math.sin(a) * rad;
      y = -11.5 + Math.sin(a * 0.7 + phase) * 3.2;
      z = 16 + Math.cos(a * 0.85) * rad * 0.75;
    }
    const beat = 0.72 + 0.28 * Math.sin(time * 0.95 + phase * 2);
    const o = (pbase + i) * 8;
    dst[o] = x;
    dst[o + 1] = y;
    dst[o + 2] = z;
    dst[o + 3] = pulses[s + 3] * (0.82 + 0.28 * beat);
    dst[o + 4] = pulses[s + 4];
    dst[o + 5] = pulses[s + 5];
    dst[o + 6] = pulses[s + 6];
    dst[o + 7] = 2 + Math.min(0.999, 0.55 + 0.4 * beat);
    if (i === 0) {
      pose.px = x;
      pose.py = y;
      pose.pz = z;
      pose.pr = pulses[s + 4];
      pose.pg = pulses[s + 5];
      pose.pb = pulses[s + 6];
    }
  }
  return pose;
}

export function stepGlider(time, src, dst) {
  gliderAt(time, pose);
  const cy = Math.cos(pose.yaw);
  const sy = Math.sin(pose.yaw);
  const cb = Math.cos(pose.bank);
  const sb = Math.sin(pose.bank);
  const flap = Math.sin(time * 0.62);
  const n = src.length / 13;
  for (let i = 0; i < n; i++) {
    const o = i * 13;
    const lx = src[o];
    let ly = src[o + 1];
    const lz = src[o + 2];
    const flex = Math.min(1, Math.abs(lx) / 4.6);
    ly += flap * flex * 0.85;
    const x1 = lx * cb - ly * sb;
    const y1 = lx * sb + ly * cb;
    const z1 = lz;
    dst[o] = x1 * cy + z1 * sy + pose.x;
    dst[o + 1] = y1 + pose.y;
    dst[o + 2] = -x1 * sy + z1 * cy + pose.z;
    const nx = src[o + 3];
    const ny = src[o + 4];
    const nz = src[o + 5];
    const nx1 = nx * cb - ny * sb;
    const ny1 = nx * sb + ny * cb;
    const nz1 = nz;
    dst[o + 3] = nx1 * cy + nz1 * sy;
    dst[o + 4] = ny1;
    dst[o + 5] = -nx1 * sy + nz1 * cy;
    dst[o + 6] = src[o + 6];
    dst[o + 7] = src[o + 7];
    dst[o + 8] = src[o + 8];
    dst[o + 9] = src[o + 9];
    dst[o + 10] = src[o + 10];
    dst[o + 11] = 0;
    dst[o + 12] = src[o + 12];
  }
  return pose;
}

export function writeLights(frame, offL, offC, time, world, poseNow) {
  const b = world.anchors.beacon;
  const blink = 0.35 + 0.65 * Math.max(0, Math.sin(time * 2.3));
  setLight(frame, offL, offC, 0, b.x, b.y, b.z, 5.5, 1, 0.82, 0.5, 1.6 * blink);
  const a = world.anchors.arch;
  setLight(frame, offL, offC, 1, a.x, a.y, a.z, 10, 0.7, 0.78, 0.72, 1.5);
  const f = world.anchors.forest;
  setLight(frame, offL, offC, 2, f.x, f.y, f.z, 8, 0.55, 0.75, 0.5, 1.3);
  const px = poseNow.px || poseNow.x;
  const py = poseNow.py || poseNow.y;
  const pz = poseNow.pz || poseNow.z;
  setLight(frame, offL, offC, 3, px, py, pz, 6.5, 0.9, 0.7, 0.45, 1.4);
}

function setLight(frame, offL, offC, i, x, y, z, radius, r, g, b, intensity) {
  const o = offL + i * 4;
  frame[o] = x;
  frame[o + 1] = y;
  frame[o + 2] = z;
  frame[o + 3] = radius;
  const c = offC + i * 4;
  frame[c] = r;
  frame[c + 1] = g;
  frame[c + 2] = b;
  frame[c + 3] = intensity;
}
