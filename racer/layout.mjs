import * as THREE from "./vendor/three.module.js";

export const ROAD_HALF = 8.4;
export const CURB = 0.55;
export const SIDEWALK = 4.4;
export const BUFFER = 1.6;
export const CLEARANCE = ROAD_HALF + CURB + SIDEWALK + BUFFER;

export const TRACK_POINTS = [
  [0, 0], [0, 110], [1, 220], [4, 320],
  [28, 378], [92, 414], [168, 408],
  [214, 356], [222, 268], [196, 176],
  [148, 92], [78, 24], [22, -8],
];

export function hash(n) {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
}

export function makeCurve() {
  const pts = TRACK_POINTS.map(([x, z]) => new THREE.Vector3(x, 0, z));
  return new THREE.CatmullRomCurve3(pts, true, "catmullrom", 0.12);
}

export function sampleTrack(curve, count) {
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

export function boxCorners(x, z, yaw, sx, sz) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const hx = sx / 2;
  const hz = sz / 2;
  return [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([lx, lz]) => ({
    x: x + lx * c + lz * s,
    z: z - lx * s + lz * c,
  }));
}

function distPointSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz || 1;
  let t = ((px - ax) * dx + (pz - az) * dz) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

function distPointObb(px, pz, box) {
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const dx = px - box.x;
  const dz = pz - box.z;
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  const qx = Math.max(Math.abs(lx) - box.sx / 2, 0);
  const qz = Math.max(Math.abs(lz) - box.sz / 2, 0);
  if (qx === 0 && qz === 0) return 0;
  return Math.hypot(qx, qz);
}

function segments(samples) {
  const out = [];
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i].p;
    const b = samples[(i + 1) % samples.length].p;
    out.push([a.x, a.z, b.x, b.z]);
  }
  return out;
}

export function footprintGap(footprint, samples, segs = segments(samples)) {
  if (footprint.radius != null) {
    let best = Infinity;
    for (const [ax, az, bx, bz] of segs) {
      best = Math.min(best, distPointSegment(footprint.x, footprint.z, ax, az, bx, bz) - footprint.radius);
    }
    return best;
  }
  let best = Infinity;
  const corners = boxCorners(footprint.x, footprint.z, footprint.yaw, footprint.sx, footprint.sz);
  for (const [ax, az, bx, bz] of segs) {
    best = Math.min(best, distPointObb(ax, az, footprint), distPointObb(bx, bz, footprint));
    for (const corner of corners) {
      best = Math.min(best, distPointSegment(corner.x, corner.z, ax, az, bx, bz));
    }
    const mx = (ax + bx) / 2;
    const mz = (az + bz) / 2;
    best = Math.min(best, distPointObb(mx, mz, footprint));
  }
  return best;
}

export function footprintClear(footprint, samples, clearance = CLEARANCE, segs) {
  return footprintGap(footprint, samples, segs) >= clearance;
}

function nearestPoint(samples, x, z) {
  let best = samples[0];
  let bestD = Infinity;
  for (const sample of samples) {
    const d = (sample.p.x - x) ** 2 + (sample.p.z - z) ** 2;
    if (d < bestD) {
      bestD = d;
      best = sample;
    }
  }
  return best;
}

function separate(footprint, samples, segs, clearance) {
  let current = { ...footprint };
  for (let step = 0; step < 28; step++) {
    if (footprintClear(current, samples, clearance, segs)) return current;
    const near = nearestPoint(samples, current.x, current.z);
    let dx = current.x - near.p.x;
    let dz = current.z - near.p.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-3) {
      dx = near.side.x;
      dz = near.side.z;
    } else {
      dx /= len;
      dz /= len;
    }
    current = { ...current, x: current.x + dx * 4, z: current.z + dz * 4 };
  }
  return footprintClear(current, samples, clearance, segs) ? current : null;
}

function buildingSpot(sample, lateral, yaw, sx, sy, sz, extra) {
  const p = sample.p.clone().addScaledVector(sample.side, lateral);
  return { x: p.x, z: p.z, yaw, sx, sy, sz, ...extra };
}

export function planBuildings(samples, quality) {
  const colors = [0xf7f3ec, 0xefe4d4, 0xe4eef2, 0xf3ead8, 0xe7eee6, 0xf8f4ee, 0xe8ddd2, 0xd9e2de, 0xf1e6d6, 0xece3d8];
  const segs = segments(samples);
  const spots = [];
  const stride = quality === "high" ? 5 : 12;
  const push = (spot) => {
    const cleared = separate(spot, samples, segs, CLEARANCE);
    if (cleared) spots.push(cleared);
  };
  for (let i = 0; i < samples.length; i += stride) {
    if (i < 16) continue;
    if (hash(i * 1.13) < 0.12) continue;
    const s = samples[i];
    const floors = 8 + Math.floor(hash(i * 3.1) * 32);
    const h = 3.15 * floors;
    const w = 8 + hash(i * 1.7) * 16;
    const d = 8 + hash(i * 2.3) * 12;
    const facade = Math.floor(hash(i * 5.5) * 4) % 4;
    push(buildingSpot(s, ROAD_HALF + 108 + d * 0.5 + hash(i * 2.2) * 22, Math.atan2(s.tan.x, s.tan.z), w, h, d, {
      facade,
      balconies: facade !== 2,
      color: colors[Math.floor(hash(i * 2.8) * colors.length) % colors.length],
      floors,
    }));
    if (quality === "high") {
      const floors2 = 5 + Math.floor(hash(i * 4.4) * 10);
      const facade2 = Math.floor(hash(i * 6.1) * 4) % 4;
      push(buildingSpot(
        s,
        ROAD_HALF + 102 + d + hash(i * 3.8) * 18,
        Math.atan2(s.tan.x, s.tan.z) + (hash(i) - 0.5) * 0.16,
        w * 0.82,
        3.15 * floors2,
        d * 0.76,
        {
          facade: facade2,
          balconies: facade2 !== 2,
          color: colors[Math.floor(hash(i * 3.3) * colors.length) % colors.length],
          floors: floors2,
        },
      ));
    }
    if (quality === "high" && i % (stride * 2) === 0) {
      push(buildingSpot(s, ROAD_HALF + 136 + d, Math.atan2(s.tan.x, s.tan.z) - 0.05, w * 0.68, 3.15 * (10 + Math.floor(hash(i * 7.2) * 6)), d * 0.64, {
        facade: 2,
        balconies: false,
        color: colors[(i + 3) % colors.length],
        floors: 10 + Math.floor(hash(i * 7.2) * 6),
      }));
    }
    if (quality === "high" && i % stride === 0) {
      const floors4 = 12 + Math.floor(hash(i * 8.6) * 22);
      const facade4 = Math.floor(hash(i * 9.4) * 4) % 4;
      push(buildingSpot(
        s,
        ROAD_HALF + 152 + d * 0.4 + hash(i * 4.1) * 20,
        Math.atan2(s.tan.x, s.tan.z) + (hash(i * 1.4) - 0.5) * 0.2,
        10 + hash(i * 2.1) * 8,
        3.2 * floors4,
        9 + hash(i * 3.6) * 6,
        {
          facade: facade4,
          balconies: facade4 !== 2,
          color: colors[Math.floor(hash(i * 4.8) * colors.length) % colors.length],
          floors: floors4,
        },
      ));
    }
  }
  return spots;
}

function keepCircle(samples, segs, x, z, radius, extra) {
  const cleared = separate({ x, z, radius }, samples, segs, CLEARANCE);
  return cleared ? { ...extra, x: cleared.x, z: cleared.z, radius } : null;
}

export function planPalms(samples, quality) {
  const segs = segments(samples);
  const palmStride = quality === "high" ? 4 : 9;
  const spots = [];
  const add = (sample, lateral, yaw, scale, kind) => {
    const p = sample.p.clone().addScaledVector(sample.side, lateral);
    const kept = keepCircle(samples, segs, p.x, p.z, 1.35, { yaw, scale, kind });
    if (kept) spots.push(kept);
  };
  for (let i = 0; i < samples.length; i += palmStride) {
    const s = samples[i];
    const royalHere = quality === "high" && i % (palmStride * 3) === 0;
    add(s, -(ROAD_HALF + 8.4), i * 0.73, royalHere ? 0.86 + hash(i) * 0.62 : 0.92 + hash(i) * 0.78, royalHere ? "royal" : "coconut");
    if (quality === "high" && i % (palmStride * 2) === 0) {
      add(s, -(ROAD_HALF + 11.6), i * 1.17, 0.9 + hash(i + 9) * 0.2, "coconut");
    }
    if (quality === "high" && i % (palmStride * 4) === 0) {
      add(s, ROAD_HALF + 8.2, i * 0.51, 0.8 + hash(i + 3) * 0.12, "royal");
    }
  }
  return spots;
}

export function planLamps(samples, quality) {
  const segs = segments(samples);
  const spots = [];
  for (let i = 0; i < samples.length; i += quality === "high" ? 9 : 15) {
    const s = samples[i];
    const p = s.p.clone().addScaledVector(s.side, CLEARANCE + 0.7);
    const kept = keepCircle(samples, segs, p.x, p.z, 0.45, { sampleIndex: i });
    if (kept) spots.push(kept);
  }
  return spots;
}

export function planBushes(samples, quality) {
  const segs = segments(samples);
  const spots = [];
  for (let i = 0; i < samples.length; i += quality === "high" ? 5 : 9) {
    const s = samples[i];
    const p = s.p.clone().addScaledVector(s.side, CLEARANCE + 1.3);
    const kept = keepCircle(samples, segs, p.x, p.z, 1.1, { yaw: i * 0.4, scale: 0.8 + hash(i * 2.2) * 0.5 });
    if (kept) spots.push(kept);
  }
  return spots;
}

export function planProps(samples, quality) {
  const segs = segments(samples);
  const spots = [];
  const add = (url, x, z, yaw, scale, radius) => {
    const kept = keepCircle(samples, segs, x, z, radius, { url, yaw, scale });
    if (kept) spots.push(kept);
  };
  const step = quality === "high" ? 8 : 16;
  for (let i = 0; i < samples.length; i += step) {
    const s = samples[i];
    const inland = s.p.clone().addScaledVector(s.side, CLEARANCE + 1.1);
    const beach = s.p.clone().addScaledVector(s.side, -(CLEARANCE + 2.4));
    add("assets/models/ph/painted_wooden_bench.glb", inland.x, inland.z, Math.atan2(s.tan.x, s.tan.z), 0.9, 1.1);
    if (i % (step * 2) === 0) add("assets/models/ph/street_lamp_01.glb", inland.x + s.side.x * 0.4, inland.z + s.side.z * 0.4, 0, 1, 0.5);
    if (i % (step * 3) === 0) add("assets/models/ph/fire_hydrant.glb", inland.x - s.tan.x * 2, inland.z - s.tan.z * 2, 0, 1, 0.45);
    if (i % (step * 3) === 1) add("assets/models/ph/metal_trash_can.glb", inland.x + s.tan.x * 2.2, inland.z + s.tan.z * 2.2, 0.4, 1, 0.45);
    if (i % (step * 4) === 0) add("assets/models/ph/planter_box_01.glb", inland.x + s.side.x * 1.1, inland.z + s.side.z * 1.1, 0.2, 1, 0.8);
    if (quality === "high" || i % (step * 2) === 0) {
      add("assets/models/ph/shrub_02.glb", inland.x + s.side.x * 2.2, inland.z + s.side.z * 2.2, i * 0.3, 1.05, 1.0);
      add("assets/models/ph/fern_02.glb", inland.x + s.side.x * 2.8, inland.z + s.side.z * 2.8, i * 0.5, 1, 0.9);
    }
    if (i % (step * 2) === 0) {
      add("assets/models/cc0/parasol.glb", beach.x, beach.z, i * 0.2, 1.35, 1.6);
      add("assets/models/cc0/beach_bench.glb", beach.x - 1.6, beach.z, 1.2, 1, 1.0);
      add("assets/models/ph/outdoor_table_chair_set_01.glb", beach.x + 2.1, beach.z - 0.4, 0.7, 1, 1.3);
    }
    if (quality === "high" && i % (step * 3) === 1) {
      add("assets/models/cc0/parasol.glb", beach.x + s.tan.x * 3.2, beach.z + s.tan.z * 3.2, i * 0.4, 1.2, 1.5);
      add("assets/models/cc0/beach_bench.glb", beach.x + s.tan.x * 4.4 - 1.2, beach.z + s.tan.z * 4.4, 0.8, 1, 1.0);
    }
    if (i % (step * 5) === 0) {
      add("assets/models/cc0/kiosk.glb", inland.x + s.side.x * 3.4, inland.z + s.side.z * 3.4, Math.atan2(s.tan.x, s.tan.z), 1, 2.2);
      add("assets/models/ph/outdoor_table_chair_set_01.glb", inland.x + s.side.x * 4.6, inland.z + s.side.z * 4.6, 0.5, 1, 1.3);
      add("assets/models/cc0/bike_rack.glb", inland.x - s.side.x * 0.2, inland.z - s.side.z * 0.2, Math.atan2(s.tan.x, s.tan.z), 1, 0.9);
    }
  }
  const beachAnchor = samples[Math.min(samples.length - 1, 16)] || samples[0];
  for (let i = 0; i < (quality === "high" ? 7 : 3); i++) {
    const along = (i - 3) * 3.4;
    const beach = beachAnchor.p.clone()
      .addScaledVector(beachAnchor.side, -(CLEARANCE + 2.2 + (i % 2) * 1.4))
      .addScaledVector(beachAnchor.tan, along);
    add("assets/models/cc0/parasol.glb", beach.x, beach.z, i * 0.5, 1.28 + (i % 3) * 0.08, 1.6);
    add("assets/models/cc0/beach_bench.glb", beach.x + beachAnchor.tan.x * 1.5, beach.z + beachAnchor.tan.z * 1.5, 1.1, 1, 1.0);
    add("assets/models/ph/outdoor_table_chair_set_01.glb", beach.x - beachAnchor.side.x * 1.8, beach.z - beachAnchor.side.z * 1.8, 0.4, 1, 1.3);
  }
  const kiosk = beachAnchor.p.clone().addScaledVector(beachAnchor.side, -(CLEARANCE + 1.4)).addScaledVector(beachAnchor.tan, 8);
  add("assets/models/cc0/kiosk.glb", kiosk.x, kiosk.z, Math.atan2(beachAnchor.tan.x, beachAnchor.tan.z), 1.05, 2.2);
  return spots;
}

export function planScenery(samples, quality) {
  return {
    buildings: planBuildings(samples, quality),
    palms: planPalms(samples, quality),
    lamps: planLamps(samples, quality),
    bushes: planBushes(samples, quality),
    props: planProps(samples, quality),
  };
}

export function sceneryFootprints(scenery) {
  const footprints = [];
  for (const building of scenery.buildings) {
    footprints.push({ kind: "building", x: building.x, z: building.z, yaw: building.yaw, sx: building.sx, sz: building.sz });
  }
  for (const palm of scenery.palms) footprints.push({ kind: "palm", x: palm.x, z: palm.z, radius: palm.radius });
  for (const lamp of scenery.lamps) footprints.push({ kind: "lamp", x: lamp.x, z: lamp.z, radius: lamp.radius });
  for (const bush of scenery.bushes) footprints.push({ kind: "bush", x: bush.x, z: bush.z, radius: bush.radius });
  for (const prop of scenery.props) footprints.push({ kind: "prop", x: prop.x, z: prop.z, radius: prop.radius, url: prop.url });
  return footprints;
}
