// Column-major 4x4 helpers. out must not alias inputs of multiply.

export function perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy * 0.5);
  const nf = 1 / (near - far);
  out[0] = f / aspect;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  out[4] = 0;
  out[5] = f;
  out[6] = 0;
  out[7] = 0;
  out[8] = 0;
  out[9] = 0;
  out[10] = far * nf;
  out[11] = -1;
  out[12] = 0;
  out[13] = 0;
  out[14] = near * far * nf;
  out[15] = 0;
}

// basis, when passed, receives right xyz, up xyz, back xyz (9 floats).
export function lookAt(out, basis, eyex, eyey, eyez, tx, ty, tz) {
  let zx = eyex - tx;
  let zy = eyey - ty;
  let zz = eyez - tz;
  let len = Math.hypot(zx, zy, zz);
  if (len < 1e-8) {
    zx = 0;
    zy = 0;
    zz = 1;
  } else {
    zx /= len;
    zy /= len;
    zz /= len;
  }

  // right = normalize(worldUp × back), worldUp = (0, 1, 0)
  let xx = zz;
  let xy = 0;
  let xz = -zx;
  len = Math.hypot(xx, xy, xz);
  if (len < 1e-6) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    xx /= len;
    xy /= len;
    xz /= len;
  }

  let yx = zy * xz - zz * xy;
  let yy = zz * xx - zx * xz;
  let yz = zx * xy - zy * xx;
  len = Math.hypot(yx, yy, yz) || 1;
  yx /= len;
  yy /= len;
  yz /= len;

  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eyex + xy * eyey + xz * eyez);
  out[13] = -(yx * eyex + yy * eyey + yz * eyez);
  out[14] = -(zx * eyex + zy * eyey + zz * eyez);
  out[15] = 1;

  if (basis) {
    basis[0] = xx;
    basis[1] = xy;
    basis[2] = xz;
    basis[3] = yx;
    basis[4] = yy;
    basis[5] = yz;
    basis[6] = zx;
    basis[7] = zy;
    basis[8] = zz;
  }
}

export function multiply(out, a, b) {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
}

export function copyMat(dst, dstOff, src) {
  for (let i = 0; i < 16; i++) dst[dstOff + i] = src[i];
}

// Horizontal swim basis. yaw 0 looks down +Z. Right is the visual right.
export function viewVectors(yaw, pitch, out) {
  const cp = Math.cos(pitch);
  out[0] = cp * Math.sin(yaw);
  out[1] = Math.sin(pitch);
  out[2] = cp * Math.cos(yaw);
  out[3] = -Math.cos(yaw);
  out[4] = 0;
  out[5] = Math.sin(yaw);
}

export function normalize3(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

export function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function makeRng(seed) {
  let s = seed >>> 0;
  return function rng() {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
