// Mesh builders. Allocation here is startup-only.

const PHI = (1 + Math.sqrt(5)) / 2;
const ICO_V = [
  [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
  [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
  [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
].map((v) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
});
const ICO_F = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
  [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
  [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

export function createMesh() {
  return { p: [], n: [], c: [], m: [], f: [], i: [] };
}

function pushV(mesh, p, n, col, em, kind, flex, phase) {
  mesh.p.push(p[0], p[1], p[2]);
  const nl = Math.hypot(n[0], n[1], n[2]) || 1;
  mesh.n.push(n[0] / nl, n[1] / nl, n[2] / nl);
  mesh.c.push(col[0], col[1], col[2]);
  mesh.m.push(em, kind);
  mesh.f.push(flex, phase);
}

export function addTri(mesh, a, b, c, na, nb, nc, col, kind, em, fa, fb, fc, phase) {
  let e1x = b[0] - a[0];
  let e1y = b[1] - a[1];
  let e1z = b[2] - a[2];
  let e2x = c[0] - a[0];
  let e2y = c[1] - a[1];
  let e2z = c[2] - a[2];
  let fnx = e1y * e2z - e1z * e2y;
  let fny = e1z * e2x - e1x * e2z;
  let fnz = e1x * e2y - e1y * e2x;
  if (fnx * fnx + fny * fny + fnz * fnz < 1e-12) return;
  const hx = na[0] + nb[0] + nc[0];
  const hy = na[1] + nb[1] + nc[1];
  const hz = na[2] + nb[2] + nc[2];
  let A = a, B = b, C = c, NA = na, NB = nb, NC = nc, FA = fa, FB = fb, FC = fc;
  if (hx * hx + hy * hy + hz * hz > 1e-8 && fnx * hx + fny * hy + fnz * hz < 0) {
    B = c; C = b; NB = nc; NC = nb; FB = fc; FC = fb;
  }
  const base = mesh.p.length / 3;
  pushV(mesh, A, NA, col, em, kind, FA, phase);
  pushV(mesh, B, NB, col, em, kind, FB, phase);
  pushV(mesh, C, NC, col, em, kind, FC, phase);
  mesh.i.push(base, base + 1, base + 2);
}

function faceN(a, b, c) {
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  return [
    e1y * e2z - e1z * e2y,
    e1z * e2x - e1x * e2z,
    e1x * e2y - e1y * e2x,
  ];
}

function addFlat(mesh, a, b, c, col, kind, em, fa, fb, fc, phase) {
  const n = faceN(a, b, c);
  addTri(mesh, a, b, c, n, n, n, col, kind, em, fa ?? 0, fb ?? 0, fc ?? 0, phase || 0);
}

export function packLit(mesh) {
  const n = mesh.p.length / 3;
  if (n > 65535) throw new Error("lit mesh exceeds uint16 (" + n + ")");
  const f = new Float32Array(n * 13);
  for (let i = 0; i < n; i++) {
    const o = i * 13;
    f[o] = mesh.p[i * 3];
    f[o + 1] = mesh.p[i * 3 + 1];
    f[o + 2] = mesh.p[i * 3 + 2];
    f[o + 3] = mesh.n[i * 3];
    f[o + 4] = mesh.n[i * 3 + 1];
    f[o + 5] = mesh.n[i * 3 + 2];
    f[o + 6] = mesh.c[i * 3];
    f[o + 7] = mesh.c[i * 3 + 1];
    f[o + 8] = mesh.c[i * 3 + 2];
    f[o + 9] = mesh.m[i * 2];
    f[o + 10] = mesh.m[i * 2 + 1];
    f[o + 11] = mesh.f[i * 2];
    f[o + 12] = mesh.f[i * 2 + 1];
  }
  return { vertices: f, indices: new Uint16Array(mesh.i), indexCount: mesh.i.length, vertexCount: n };
}

export function buildTerrain(res, span, heightAt) {
  const n = res + 1;
  const vCount = n * n;
  if (vCount > 65535) throw new Error("terrain too dense");
  const pos = new Float32Array(vCount * 6);
  const step = span / res;
  const origin = -span * 0.5;
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const wx = origin + x * step;
      const wz = origin + z * step;
      const y = heightAt(wx, wz);
      const hL = heightAt(wx - step, wz);
      const hR = heightAt(wx + step, wz);
      const hD = heightAt(wx, wz - step);
      const hU = heightAt(wx, wz + step);
      const dhx = hR - hL;
      const dhz = hU - hD;
      let nx = -dhx;
      let ny = 2 * step;
      let nz = -dhz;
      const nl = Math.hypot(nx, ny, nz) || 1;
      const o = (z * n + x) * 6;
      pos[o] = wx;
      pos[o + 1] = y;
      pos[o + 2] = wz;
      pos[o + 3] = nx / nl;
      pos[o + 4] = ny / nl;
      pos[o + 5] = nz / nl;
    }
  }
  const idx = new Uint16Array(res * res * 6);
  let k = 0;
  for (let z = 0; z < res; z++) {
    for (let x = 0; x < res; x++) {
      const row = z * n + x;
      const above = row + n;
      idx[k++] = row;
      idx[k++] = above;
      idx[k++] = row + 1;
      idx[k++] = row + 1;
      idx[k++] = above;
      idx[k++] = above + 1;
    }
  }
  return { vertices: pos, indices: idx, indexCount: idx.length, vertexCount: vCount };
}

function warpAxis(i, n, span) {
  const t = (i / n) * 2 - 1;
  const s = Math.sign(t) * Math.pow(Math.abs(t), 1.72);
  return s * span * 0.5;
}

export function buildSurface(res, span) {
  const n = res + 1;
  const vCount = n * n;
  if (vCount > 65535) throw new Error("surface too dense");
  const pos = new Float32Array(vCount * 3);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const o = (z * n + x) * 3;
      pos[o] = warpAxis(x, res, span);
      pos[o + 1] = 0;
      pos[o + 2] = warpAxis(z, res, span);
    }
  }
  const idx = new Uint16Array(res * res * 6);
  let k = 0;
  for (let z = 0; z < res; z++) {
    for (let x = 0; x < res; x++) {
      const row = z * n + x;
      const above = row + n;
      idx[k++] = row;
      idx[k++] = above;
      idx[k++] = row + 1;
      idx[k++] = row + 1;
      idx[k++] = above;
      idx[k++] = above + 1;
    }
  }
  return { vertices: pos, indices: idx, indexCount: idx.length, vertexCount: vCount };
}

export function buildRibbon(segments) {
  const rows = segments + 1;
  const v = new Float32Array(rows * 2 * 2);
  const idx = [];
  for (let i = 0; i < rows; i++) {
    const t = i / segments;
    v[i * 4] = -1;
    v[i * 4 + 1] = t;
    v[i * 4 + 2] = 1;
    v[i * 4 + 3] = t;
    if (i < segments) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  return { vertices: v, indices: new Uint16Array(idx), indexCount: idx.length, vertexCount: rows * 2 };
}

export function buildQuad() {
  return {
    vertices: new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    indexCount: 6,
    vertexCount: 4,
  };
}

export function buildFishMesh() {
  const mesh = createMesh();
  const dark = [0.02, 0.03, 0.02];
  const glow = [0.55, 0.9, 0.62];
  const P = {
    nose: [0, 0, 0.62],
    l: [-0.16, 0, 0.12],
    r: [0.16, 0, 0.12],
    top: [0, 0.09, 0.05],
    bot: [0, -0.07, 0.02],
    tail: [0, 0, -0.42],
    tl: [-0.14, 0.02, -0.78],
    tr: [0.14, -0.02, -0.78],
  };
  const g = glow;
  addFlat(mesh, P.nose, P.top, P.l, g, 7, 2.2, 0, 0, 0, 0);
  addFlat(mesh, P.nose, P.r, P.top, g, 7, 2.2, 0, 0, 0, 0);
  addFlat(mesh, P.nose, P.l, P.bot, g, 7, 2.6, 0, 0, 0, 0);
  addFlat(mesh, P.nose, P.bot, P.r, g, 7, 2.6, 0, 0, 0, 0);
  addFlat(mesh, P.top, P.tail, P.l, dark, 7, 0.4, 0, 0.2, 0, 0);
  addFlat(mesh, P.top, P.r, P.tail, dark, 7, 0.4, 0, 0, 0.2, 0);
  addFlat(mesh, P.bot, P.l, P.tail, g, 7, 1.4, 0, 0, 0.3, 0);
  addFlat(mesh, P.bot, P.tail, P.r, g, 7, 1.4, 0, 0.3, 0, 0);
  addFlat(mesh, P.tail, P.tl, P.tr, g, 7, 1.6, 1, 1, 1, 0);
  addFlat(mesh, P.top, P.l, P.r, dark, 7, 0.3, 0, 0, 0, 0);
  const packed = packFish(mesh);
  return packed;
}

function packFish(mesh) {
  const n = mesh.p.length / 3;
  const f = new Float32Array(n * 10);
  for (let i = 0; i < n; i++) {
    const o = i * 10;
    f[o] = mesh.p[i * 3];
    f[o + 1] = mesh.p[i * 3 + 1];
    f[o + 2] = mesh.p[i * 3 + 2];
    f[o + 3] = mesh.n[i * 3];
    f[o + 4] = mesh.n[i * 3 + 1];
    f[o + 5] = mesh.n[i * 3 + 2];
    f[o + 6] = mesh.c[i * 3];
    f[o + 7] = mesh.c[i * 3 + 1];
    f[o + 8] = mesh.c[i * 3 + 2];
    f[o + 9] = mesh.m[i * 2];
  }
  return { vertices: f, indices: new Uint16Array(mesh.i), indexCount: mesh.i.length, vertexCount: n };
}

function rotY(p, yaw, origin) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const x = p[0] * c + p[2] * s;
  const z = -p[0] * s + p[2] * c;
  return [x + (origin ? origin[0] : 0), p[1] + (origin ? origin[1] : 0), z + (origin ? origin[2] : 0)];
}

export function addRock(mesh, x, y, z, radius, rng, kind) {
  const yaw = rng();
  const squash = 0.62 + rng() * 0.35;
  const deformed = ICO_V.map((v) => {
    const j = 0.72 + rng() * 0.55;
    return [v[0] * j, v[1] * j * squash, v[2] * j];
  });
  const ice = kind > 0.5;
  const col = ice
    ? [0.58 + rng() * 0.12, 0.64 + rng() * 0.08, 0.68]
    : [0.34 + rng() * 0.1, 0.16 + rng() * 0.06, 0.07];
  for (let f = 0; f < ICO_F.length; f++) {
    const id = ICO_F[f];
    const pts = id.map((vi) => {
      const v = deformed[vi];
      return rotY([v[0] * radius, v[1] * radius, v[2] * radius], yaw * Math.PI * 2, [x, y, z]);
    });
    addFlat(mesh, pts[0], pts[1], pts[2], col, ice ? 1 : 0, 0, 0, 0, 0, 0);
  }
}

export function addSpike(mesh, x, y, z, height, yaw, radius, col, em, phase) {
  const sides = 5;
  const tip = rotY([0, height, 0], yaw, [x, y, z]);
  const bot = rotY([0, 0, 0], yaw, [x, y, z]);
  const ring = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    ring.push(rotY([Math.cos(a) * radius, height * 0.42, Math.sin(a) * radius * 0.62], yaw, [x, y, z]));
  }
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    addFlat(mesh, tip, ring[i], ring[j], col, 3, em, 1, 0.25, 0.25, phase);
    addFlat(mesh, bot, ring[j], ring[i], col, 3, em * 0.35, 0, 0.25, 0.25, phase);
  }
}

function transform(p, yaw, tilt, origin) {
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const x1 = p[0] * ct - p[1] * st;
  const y1 = p[0] * st + p[1] * ct;
  const z1 = p[2];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return [x1 * cy + z1 * sy + origin[0], y1 + origin[1], -x1 * sy + z1 * cy + origin[2]];
}

export function addLander(mesh, origin) {
  const yaw = 0.85;
  const tilt = 0.07;
  const profile = [
    { y: 0.04, r: 0.1, kind: 4, col: [0.1, 0.055, 0.04], em: 0, cr: 0 },
    { y: 0.2, r: 0.78, kind: 4, col: [0.09, 0.05, 0.038], em: 0, cr: 0.012 },
    { y: 0.42, r: 1.28, kind: 4, col: [0.14, 0.07, 0.04], em: 0, cr: 0.016 },
    { y: 0.64, r: 1.46, kind: 4, col: [0.32, 0.16, 0.07], em: 0, cr: 0.01 },
    { y: 0.8, r: 1.18, kind: 2, col: [0.62, 0.4, 0.14], em: 0, cr: 0.028 },
    { y: 1.02, r: 0.84, kind: 2, col: [0.74, 0.5, 0.17], em: 0, cr: 0.03 },
    { y: 1.22, r: 0.52, kind: 2, col: [0.66, 0.43, 0.14], em: 0, cr: 0.02 },
    { y: 1.36, r: 0.4, kind: 2, col: [0.52, 0.34, 0.12], em: 0, cr: 0 },
    { y: 1.5, r: 0.36, kind: 2, col: [0.48, 0.32, 0.11], em: 0, cr: 0 },
    { y: 1.5, r: 0.05, kind: 2, col: [0.4, 0.28, 0.1], em: 0, cr: 0 },
    { y: 2.02, r: 0.045, kind: 2, col: [0.5, 0.34, 0.12], em: 0, cr: 0 },
    { y: 2.1, r: 0.2, kind: 2, col: [0.78, 0.56, 0.2], em: 0.04, cr: 0 },
    { y: 2.2, r: 0.26, kind: 2, col: [0.84, 0.62, 0.24], em: 0.06, cr: 0 },
  ];
  const seg = 22;
  const rings = [];
  const norms = [];
  for (let i = 0; i < profile.length; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(profile.length - 1, i + 1);
    const dy = profile[i1].y - profile[i0].y;
    const dr = profile[i1].r - profile[i0].r;
    let nx = dy;
    let ny = -dr;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl;
    ny /= nl;
    const ring = [];
    const nr = [];
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const cr = 1 + profile[i].cr * Math.sin(j * 3.1 + i * 1.7);
      const r = profile[i].r * cr;
      const local = [Math.cos(a) * r, profile[i].y, Math.sin(a) * r];
      const ln = [Math.cos(a) * nx, ny, Math.sin(a) * nx];
      ring.push(transform(local, yaw, tilt, origin));
      nr.push(transform(ln, yaw, tilt, [0, 0, 0]));
    }
    rings.push(ring);
    norms.push(nr);
  }
  for (let i = 0; i < profile.length - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const j2 = (j + 1) % seg;
      const col = profile[i].col;
      const kind = profile[i].kind;
      const em = profile[i].em;
      addTri(
        mesh,
        rings[i][j], rings[i + 1][j], rings[i][j2],
        norms[i][j], norms[i + 1][j], norms[i][j2],
        col, kind, em, 0, 0, 0, 0,
      );
      addTri(
        mesh,
        rings[i][j2], rings[i + 1][j], rings[i + 1][j2],
        norms[i][j2], norms[i + 1][j], norms[i + 1][j2],
        col, kind, em, 0, 0, 0, 0,
      );
    }
  }
  for (let k = 0; k < 3; k++) {
    const a = k * 2.094 + 0.5;
    const c = transform([Math.cos(a) * 1.05, 0.96, Math.sin(a) * 1.05], yaw, tilt, origin);
    addBox(mesh, c, 0.22, 0.1, 0.16, [0.25, 0.18, 0.1], 2, 0, yaw + a);
  }
  const beaconAt = transform([0, 2.32, 0], yaw, tilt, origin);
  addBeacon(mesh, beaconAt);
  return { beacon: { x: beaconAt[0], y: beaconAt[1], z: beaconAt[2] } };
}

function addBeacon(mesh, at) {
  const col = [1, 0.9, 0.62];
  const r = 0.11;
  const top = [at[0], at[1] + r, at[2]];
  const bot = [at[0], at[1] - r * 0.2, at[2]];
  for (let i = 0; i < 6; i++) {
    const a0 = (i / 6) * Math.PI * 2;
    const a1 = ((i + 1) / 6) * Math.PI * 2;
    const p0 = [at[0] + Math.cos(a0) * r, at[1], at[2] + Math.sin(a0) * r];
    const p1 = [at[0] + Math.cos(a1) * r, at[1], at[2] + Math.sin(a1) * r];
    addFlat(mesh, top, p0, p1, col, 5, 7, 0, 0, 0, 0);
    addFlat(mesh, bot, p1, p0, col, 5, 7, 0, 0, 0, 0);
  }
}

function addBox(mesh, center, sx, sy, sz, col, kind, em, yaw) {
  const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
  const corners = [
    [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
    [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
  ].map((p) => rotY(p, yaw || 0, center));
  const faces = [
    [0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0],
  ];
  for (const f of faces) {
    addFlat(mesh, corners[f[0]], corners[f[1]], corners[f[2]], col, kind, em, 0, 0, 0, 0);
    addFlat(mesh, corners[f[0]], corners[f[2]], corners[f[3]], col, kind, em, 0, 0, 0, 0);
  }
}

export function addChute(mesh, ox, oy, oz) {
  const seg = 16;
  const hub = [ox, oy + 0.12, oz];
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2;
    const a1 = ((i + 1) / seg) * Math.PI * 2;
    const wob = (k) => 0.18 * Math.sin(k * 2.2) + 0.1 * Math.sin(k * 5.1);
    const r0 = 1.25 + 0.22 * Math.sin(i * 1.7);
    const r1 = 1.25 + 0.22 * Math.sin((i + 1) * 1.7);
    const p0 = [ox + Math.cos(a0) * r0, oy + 0.05 + wob(i), oz + Math.sin(a0) * r0];
    const p1 = [ox + Math.cos(a1) * r1, oy + 0.05 + wob(i + 1), oz + Math.sin(a1) * r1];
    const orange = i % 3 === 0;
    const col = orange ? [0.75, 0.34, 0.08] : [0.8, 0.76, 0.68];
    addFlat(mesh, hub, p0, p1, col, 6, 0, 0, 0, 0, 0);
  }
}

export function addArch(mesh, arch) {
  const seg = 34;
  const sides = 12;
  const grid = [];
  const ngrid = [];
  for (let i = 0; i <= seg; i++) {
    const theta = Math.PI * (i / seg);
    const ring = [];
    const nr = [];
    for (let j = 0; j < sides; j++) {
      const phi = (j / sides) * Math.PI * 2;
      const nx = Math.cos(phi) * Math.cos(theta);
      const ny = Math.cos(phi) * Math.sin(theta);
      const nz = Math.sin(phi);
      const x = arch.x + Math.cos(theta) * arch.R + nx * arch.tube;
      const y = arch.cy + Math.sin(theta) * arch.R + ny * arch.tube;
      const z = arch.z + nz * arch.tube;
      ring.push([x, y, z]);
      nr.push([nx, ny, nz]);
    }
    grid.push(ring);
    ngrid.push(nr);
  }
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < sides; j++) {
      const j2 = (j + 1) % sides;
      const ny = ngrid[i][j][1];
      const lichen = ny < -0.62;
      const col = lichen ? [0.5, 0.72, 0.66] : [0.74, 0.78, 0.8];
      const kind = lichen ? 3 : 1;
      const em = lichen ? 0.35 : 0.02;
      addTri(
        mesh,
        grid[i][j], grid[i + 1][j], grid[i][j2],
        ngrid[i][j], ngrid[i + 1][j], ngrid[i][j2],
        col, kind, em, 0, 0, 0, 0,
      );
      addTri(
        mesh,
        grid[i][j2], grid[i + 1][j], grid[i + 1][j2],
        ngrid[i][j2], ngrid[i + 1][j], ngrid[i + 1][j2],
        col, kind, em, 0, 0, 0, 0,
      );
    }
  }
}

export function buildGlider() {
  const mesh = createMesh();
  const hide = [0.045, 0.05, 0.032];
  const wing = [0.11, 0.18, 0.09];
  const belly = [0.5, 0.9, 0.48];
  addBox(mesh, [0, 0.02, 0.15], 0.95, 0.62, 3.4, hide, 7, 0.08, 0);
  addBox(mesh, [-2.7, 0.1, 0.05], 4.4, 0.14, 1.65, wing, 7, 0.4, 0);
  addBox(mesh, [2.7, 0.1, 0.05], 4.4, 0.14, 1.65, wing, 7, 0.4, 0);
  addBox(mesh, [0, -0.28, 0.05], 0.55, 0.08, 2.1, belly, 7, 2.6, 0);
  addBox(mesh, [0, 0.32, -1.85], 0.12, 0.72, 0.42, wing, 7, 0.55, 0);
  addBox(mesh, [0, 0.1, 1.9], 0.28, 0.24, 0.5, hide, 7, 0.25, 0);
  return packLit(mesh);
}
