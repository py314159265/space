// WGSL for the methane sea. Frame layout is shared with render.js (76 floats).
// Methane index 1.28: the bright window overhead is wider than it would be in water.

const FRAME = /* wgsl */ `
struct Frame {
  viewProj: mat4x4f,
  camPos: vec3f,
  time: f32,
  camRight: vec3f,
  exposure: f32,
  camUp: vec3f,
  farFog: f32,
  camFwd: vec3f,
  godStrength: f32,
  sunDir: vec3f,
  fovY: f32,
  lights: array<vec4f, 4>,
  lightColor: array<vec4f, 4>,
  sunUv: vec2f,
  resolution: vec2f,
  camDepth: f32,
  waveAmp: f32,
  pad0: f32,
  aspect: f32,
}
@group(0) @binding(0) var<uniform> frame: Frame;
`;

const NOISE = /* wgsl */ `
@group(0) @binding(1) var noiseTex: texture_2d<f32>;
@group(0) @binding(2) var noiseSamp: sampler;
`;

const LIB = /* wgsl */ `
fn safeN(n: vec3f) -> vec3f {
  let l = length(n);
  if (l < 1e-5) { return vec3f(0.0, 1.0, 0.0); }
  return n / l;
}

fn hash13(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  q = q + dot(q, q.yzx + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}

fn fogApply(rgb: vec3f, world: vec3f) -> vec3f {
  let dist = distance(world, frame.camPos);
  let depth = max(-world.y, 0.0);
  let camD = max(-frame.camPos.y, 0.0);
  let dens = 1.0 + frame.farFog * 1.6;
  let ext = exp(-dist * vec3f(0.02, 0.032, 0.055) * dens);
  let fogAmt = 1.0 - exp(-dist * (0.03 + frame.farFog * 0.09));
  let honey = vec3f(0.46, 0.17, 0.04);
  let rust = vec3f(0.14, 0.045, 0.014);
  var fogCol = mix(honey, rust, smoothstep(8.0, 36.0, dist));
  fogCol = mix(fogCol, vec3f(0.045, 0.016, 0.006), smoothstep(50.0, 120.0, dist));
  let lift = exp(-camD * 0.03) * exp(-max(depth - 2.0, 0.0) * 0.018);
  fogCol = fogCol * lift;
  return rgb * ext + fogCol * fogAmt;
}

fn caustic(xz: vec2f) -> f32 {
  let t = frame.time * frame.waveAmp;
  let a = textureSample(noiseTex, noiseSamp, xz * 0.075 + vec2f(t * 0.012, t * 0.004)).b;
  let b = textureSample(noiseTex, noiseSamp, xz * 0.11 + vec2f(-t * 0.009, t * 0.011)).b;
  return pow(clamp(1.0 - abs(a - b) * 1.7, 0.0, 1.0), 6.0);
}

fn sunTerm(n: vec3f, world: vec3f) -> vec3f {
  let depth = max(-world.y, 0.0);
  let nd = clamp(dot(n, frame.sunDir) * 0.55 + 0.45, 0.0, 1.0);
  let sunCol = vec3f(0.62, 0.3, 0.07) * exp(-depth * 0.05) * exp(-frame.camDepth * 0.018);
  let amb = vec3f(0.11, 0.048, 0.016) * exp(-depth * 0.028);
  var col = amb + sunCol * nd;
  for (var i: i32 = 0; i < 4; i = i + 1) {
    let lp = frame.lights[i].xyz;
    let L = lp - world;
    let dist = length(L);
    let rad = max(frame.lights[i].w, 0.4);
    let lc = frame.lightColor[i];
    let att = lc.w / (1.0 + (dist * dist) / (rad * rad));
    var ndL = 0.45;
    if (dist > 0.08) {
      ndL = clamp(dot(n, L / dist) * 0.5 + 0.5, 0.0, 1.0);
      ndL = ndL * ndL;
    }
    col = col + lc.rgb * ndL * att;
  }
  return col;
}
`;

const FS = /* wgsl */ `
struct FsIn {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
}

@vertex fn vsFull(@builtin(vertex_index) vi: u32) -> FsIn {
  var pos = vec2f(-1.0, -1.0);
  if (vi == 1u) { pos = vec2f(3.0, -1.0); }
  else if (vi == 2u) { pos = vec2f(-1.0, 3.0); }
  var o: FsIn;
  o.clip = vec4f(pos, 0.0, 1.0);
  o.uv = vec2f(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  return o;
}
`;

export const backgroundShader = FRAME + FS + /* wgsl */ `
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let ndc = vec2f(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let tanH = tan(frame.fovY * 0.5);
  let rd = normalize(frame.camFwd + frame.camRight * ndc.x * frame.aspect * tanH + frame.camUp * ndc.y * tanH);
  var reach = 100.0;
  if (rd.y > 0.02) {
    let t = (-0.4 - frame.camPos.y) / rd.y;
    if (t > 0.0) { reach = min(reach, t); }
  }
  let farP = frame.camPos + rd * reach;
  let dist = reach;
  let camD = max(-frame.camPos.y, 0.0);
  let fogAmt = 1.0 - exp(-dist * (0.03 + frame.farFog * 0.09));
  let honey = vec3f(0.42, 0.16, 0.04);
  let rust = vec3f(0.16, 0.055, 0.016);
  let abyss = vec3f(0.03, 0.01, 0.004);
  let down = clamp(-rd.y, 0.0, 1.0);
  var fogCol = mix(honey, rust, clamp(down * 1.4 + smoothstep(12.0, 50.0, dist) * 0.35, 0.0, 1.0));
  fogCol = mix(fogCol, abyss, smoothstep(0.35, 0.9, down) * smoothstep(24.0, 80.0, dist));
  let up = clamp(rd.y, 0.0, 1.0);
  fogCol = fogCol * (1.0 + 0.25 * up) * exp(-camD * 0.015);
  return vec4f(fogCol * fogAmt, 1.0);
}
`;

export const terrainShader = FRAME + NOISE + LIB + /* wgsl */ `
struct Vin {
  @location(0) pos: vec3f,
  @location(1) nrm: vec3f,
}
struct Vout {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) nrm: vec3f,
}

@vertex fn vs(v: Vin) -> Vout {
  var o: Vout;
  o.world = v.pos;
  o.nrm = v.nrm;
  o.clip = frame.viewProj * vec4f(v.pos, 1.0);
  return o;
}

@fragment fn fs(in: Vout) -> @location(0) vec4f {
  let n = safeN(in.nrm);
  let nse = textureSample(noiseTex, noiseSamp, in.world.xz * 0.04).rg;
  let ice = smoothstep(0.16, 0.52, 1.0 - n.y);
  let sediment = vec3f(0.26, 0.1, 0.035);
  let dune = vec3f(0.38, 0.16, 0.05);
  let iceCol = vec3f(0.6, 0.66, 0.69);
  var albedo = mix(sediment, dune, smoothstep(0.42, 0.72, nse.x));
  albedo = mix(albedo, iceCol, ice);
  let tholin = smoothstep(0.55, 0.85, nse.y) * ice;
  albedo = mix(albedo, vec3f(0.42, 0.16, 0.05), tholin * 0.55);
  let dirt = smoothstep(0.55, 0.95, n.y);
  albedo = mix(albedo, vec3f(0.22, 0.09, 0.03), dirt * (0.35 + 0.4 * (1.0 - ice)));
  albedo = albedo * (0.78 + 0.22 * nse.x);
  albedo = albedo * mix(1.0, 0.62, smoothstep(-22.0, -34.0, in.world.y));
  var col = albedo * sunTerm(n, in.world);
  let cau = caustic(in.world.xz) * exp(-max(-in.world.y - 3.0, 0.0) * 0.1);
  col = col + albedo * vec3f(0.55, 0.3, 0.08) * cau * 0.38;
  let V = normalize(frame.camPos - in.world);
  let fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0);
  col = col + vec3f(0.42, 0.5, 0.54) * fres * ice * 0.4 * exp(-max(-in.world.y, 0.0) * 0.02);
  return vec4f(fogApply(col, in.world), 1.0);
}
`;

export const litShader = FRAME + NOISE + LIB + /* wgsl */ `
struct Vin {
  @location(0) pos: vec3f,
  @location(1) nrm: vec3f,
  @location(2) albedo: vec3f,
  @location(3) em: f32,
  @location(4) kind: f32,
  @location(5) flex: f32,
  @location(6) phase: f32,
}
struct Vout {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) nrm: vec3f,
  @location(2) albedo: vec3f,
  @location(3) em: f32,
  @location(4) kind: f32,
  @location(5) phase: f32,
}

@vertex fn vs(v: Vin) -> Vout {
  var p = v.pos;
  let s = sin(frame.time * frame.waveAmp * 0.55 + v.phase);
  p.x = p.x + s * v.flex;
  p.z = p.z + cos(frame.time * 0.42 * frame.waveAmp + v.phase) * v.flex * 0.65;
  var o: Vout;
  o.world = p;
  o.nrm = v.nrm;
  o.albedo = v.albedo;
  o.em = v.em;
  o.kind = v.kind;
  o.phase = v.phase;
  o.clip = frame.viewProj * vec4f(p, 1.0);
  return o;
}

@fragment fn fs(in: Vout) -> @location(0) vec4f {
  let n = safeN(in.nrm);
  let kind = in.kind;
  let em = in.em;
  var albedo = in.albedo;
  let nse = textureSample(noiseTex, noiseSamp, in.world.xz * 0.08).r;
  if (kind < 0.5) {
    albedo = mix(albedo, vec3f(0.24, 0.1, 0.035), smoothstep(0.4, 0.9, n.y) * 0.7);
    albedo = albedo * (0.8 + 0.2 * nse);
  } else if (kind < 1.5) {
    let dirt = smoothstep(0.5, 0.92, n.y);
    albedo = mix(albedo, vec3f(0.3, 0.13, 0.045), dirt * 0.72);
    albedo = albedo * (0.9 + 0.1 * nse);
  } else if (kind < 2.5) {
    albedo = albedo * (0.82 + 0.18 * nse);
  }
  var col = albedo * sunTerm(n, in.world);
  let V = normalize(frame.camPos - in.world);
  let H = safeN(frame.sunDir + V);
  var power = 10.0;
  var specGain = 0.03;
  var specCol = vec3f(1.0, 0.85, 0.6);
  if (kind > 0.5 && kind < 1.5) {
    power = 34.0; specGain = 0.22; specCol = vec3f(0.78, 0.86, 0.92);
  } else if (kind > 1.5 && kind < 2.5) {
    power = 52.0; specGain = 0.45; specCol = vec3f(1.0, 0.74, 0.38);
  } else if (kind > 2.5 && kind < 3.5) {
    power = 64.0; specGain = 0.28; specCol = vec3f(0.8, 0.86, 1.0);
  }
  let spec = pow(clamp(dot(n, H), 0.0, 1.0), power);
  let depth = max(-in.world.y, 0.0);
  col = col + specCol * spec * specGain * exp(-depth * 0.035);
  if (kind > 0.5 && kind < 1.5) {
    let fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0);
    col = col + vec3f(0.5, 0.58, 0.62) * fres * 0.42 * exp(-depth * 0.02);
  }
  let cau = caustic(in.world.xz) * exp(-max(depth - 3.0, 0.0) * 0.09);
  if (kind < 2.5) {
    col = col + albedo * vec3f(0.5, 0.28, 0.08) * cau * 0.55;
  }
  if (kind > 2.5 && kind < 3.5) {
    let pulse = 0.72 + 0.28 * sin(frame.time * 1.25 + in.phase);
    col = col + albedo * em * pulse;
    let fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 2.2);
    col = col + vec3f(0.65, 0.75, 0.8) * fres * 0.25;
  } else if (kind > 4.5 && kind < 5.5) {
    let blink = smoothstep(0.2, 0.85, 0.5 + 0.5 * sin(frame.time * 2.4));
    col = col + vec3f(1.0, 0.86, 0.55) * em * blink;
  } else if (kind > 6.5 && kind < 7.5) {
    col = col + albedo * em;
    let fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 2.5);
    col = col + vec3f(0.5, 0.85, 0.48) * fres * 0.65;
  } else {
    col = col + albedo * em;
  }
  return vec4f(fogApply(col, in.world), 1.0);
}
`;

export const fishShader = FRAME + NOISE + LIB + /* wgsl */ `
struct Vout {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) nrm: vec3f,
  @location(2) albedo: vec3f,
  @location(3) em: f32,
  @location(4) hue: f32,
}

@vertex fn vs(
  @location(0) pos: vec3f,
  @location(1) nrm: vec3f,
  @location(2) col: vec3f,
  @location(3) em: f32,
  @location(4) posHead: vec4f,
  @location(5) misc: vec4f,
) -> Vout {
  let sc = misc.z;
  var lp = pos * sc;
  let wag = sin(frame.time * 4.6 + misc.x) * max(-pos.z, 0.0) * sc * 0.85;
  lp.x = lp.x + wag;
  let yaw = posHead.w;
  let c = cos(yaw);
  let s = sin(yaw);
  let x = lp.x * c + lp.z * s;
  let z = -lp.x * s + lp.z * c;
  let world = vec3f(x, lp.y, z) + posHead.xyz;
  let nx = nrm.x * c + nrm.z * s;
  let nz = -nrm.x * s + nrm.z * c;
  var o: Vout;
  o.world = world;
  o.nrm = vec3f(nx, nrm.y, nz);
  o.albedo = col;
  o.em = em;
  o.hue = misc.y;
  o.clip = frame.viewProj * vec4f(world, 1.0);
  return o;
}

@fragment fn fs(in: Vout) -> @location(0) vec4f {
  let n = safeN(in.nrm);
  let hue = in.hue;
  var glow = mix(vec3f(0.45, 0.9, 0.5), vec3f(1.0, 0.75, 0.32), hue);
  glow = mix(glow, vec3f(0.65, 0.4, 1.0), smoothstep(0.8, 1.0, hue));
  let lit = glow * sunTerm(n, in.world) * 0.25;
  let pulse = 0.75 + 0.25 * sin(frame.time * 2.0 + in.hue * 6.0);
  var col = lit + glow * in.em * pulse;
  col = col + glow * caustic(in.world.xz) * 0.08;
  return vec4f(fogApply(col, in.world), 1.0);
}
`;

export const filamentShader = FRAME + /* wgsl */ `
struct Vout {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) side: f32,
  @location(2) along: f32,
  @location(3) hue: f32,
  @location(4) phase: f32,
}

@vertex fn vs(
  @location(0) st: vec2f,
  @location(1) posH: vec4f,
  @location(2) ph: vec4f,
) -> Vout {
  let t = st.y;
  let side = st.x;
  let env = t * t;
  let sway = sin(frame.time * 0.34 * frame.waveAmp + ph.x + t * 2.3) * env * 1.25
    + sin(frame.time * 0.16 + ph.x * 1.8) * env * 0.5;
  let yaw = ph.w;
  let dirx = cos(yaw);
  let dirz = sin(yaw);
  let width = ph.z * (1.0 - t * 0.84);
  var p = posH.xyz;
  p.x = p.x + dirx * sway + (-dirz) * side * width;
  p.y = p.y + posH.w * t;
  p.z = p.z + dirz * sway + dirx * side * width;
  var o: Vout;
  o.world = p;
  o.side = side;
  o.along = t;
  o.hue = ph.y;
  o.phase = ph.x;
  o.clip = frame.viewProj * vec4f(p, 1.0);
  return o;
}

@fragment fn fs(in: Vout) -> @location(0) vec4f {
  let t = in.along;
  var tip = mix(vec3f(0.32, 0.9, 0.58), vec3f(0.98, 0.78, 0.32), smoothstep(0.0, 0.65, in.hue));
  tip = mix(tip, vec3f(0.62, 0.38, 0.98), smoothstep(0.82, 1.0, in.hue));
  let pulse = 0.7 + 0.3 * sin(frame.time * 0.75 + in.phase + t * 2.0);
  let edge = smoothstep(1.0, 0.15, abs(in.side));
  let core = smoothstep(0.22, 0.0, abs(in.side));
  let along = pow(t, 0.8);
  var glow = tip * (0.12 + 2.6 * along * along) * pulse * edge;
  glow = glow + tip * core * along * 1.15;
  let dist = distance(in.world, frame.camPos);
  let ext = exp(-dist * (0.05 + frame.farFog * 0.08) - frame.camDepth * 0.012);
  glow = glow * ext;
  return vec4f(glow, 0.0);
}
`;

export const billboardShader = FRAME + /* wgsl */ `
struct Vout {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec3f,
  @location(2) pack: f32,
  @location(3) world: vec3f,
}

@vertex fn vs(
  @location(0) corner: vec2f,
  @location(1) posSize: vec4f,
  @location(2) colorPack: vec4f,
) -> Vout {
  let world = posSize.xyz + frame.camRight * corner.x * posSize.w + frame.camUp * corner.y * posSize.w;
  var o: Vout;
  o.clip = frame.viewProj * vec4f(world, 1.0);
  o.uv = corner + vec2f(0.5, 0.5);
  o.color = colorPack.rgb;
  o.pack = colorPack.a;
  o.world = world;
  if (posSize.w < 0.004) {
    o.clip = vec4f(2.0, 2.0, 2.0, 1.0);
  }
  return o;
}

@fragment fn fs(in: Vout) -> @location(0) vec4f {
  let p = in.uv * 2.0 - 1.0;
  let r = length(p);
  if (r > 1.0) { discard; }
  let kind = floor(in.pack);
  let fade = fract(in.pack);
  let dist = distance(in.world, frame.camPos);
  let nearF = smoothstep(0.35, 1.4, dist);
  let ext = exp(-dist * (0.045 + frame.farFog * 0.08));
  var glow = vec3f(0.0);
  if (kind < 0.5) {
    let rim = smoothstep(0.98, 0.72, r) * smoothstep(0.42, 0.68, r);
    let spec = smoothstep(0.28, 0.0, length(p - vec2f(-0.28, 0.32)));
    glow = vec3f(0.85, 0.7, 0.42) * (rim * 0.7 + spec * 1.15) * fade;
  } else if (kind < 1.5) {
    let a = smoothstep(1.0, 0.0, r);
    glow = in.color * a * a * fade * 1.3;
  } else {
    let core = pow(clamp(1.0 - r, 0.0, 1.0), 1.45);
    glow = in.color * pow(core, 2.4) * fade * 0.85;
  }
  glow = glow * ext * nearF;
  return vec4f(glow, 0.0);
}
`;

export const surfaceShader = FRAME + /* wgsl */ `
const N_METHANE: f32 = 1.28;
const COS_CRIT: f32 = 0.6242;
const SATURN: vec3f = vec3f(0.2, 0.74, 0.5);

struct Vin {
  @location(0) pos: vec3f,
}
struct Vout {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) nrm: vec3f,
}

fn accum(x0: f32, z0: f32, t: f32, dir: vec2f, len: f32, amp: f32, steep: f32, y: ptr<function, f32>, x: ptr<function, f32>, z: ptr<function, f32>, dx: ptr<function, f32>, dz: ptr<function, f32>) {
  let k = 6.2831853 / len;
  let w = sqrt(1.37 * k);
  let d = normalize(dir);
  let phase = k * (d.x * x0 + d.y * z0) - w * t;
  let s = sin(phase);
  let c = cos(phase);
  *y = *y + amp * s;
  *x = *x + d.x * steep * amp * c;
  *z = *z + d.y * steep * amp * c;
  *dx = *dx + d.x * k * amp * c;
  *dz = *dz + d.y * k * amp * c;
}

@vertex fn vs(v: Vin) -> Vout {
  let amp = frame.waveAmp;
  let t = frame.time;
  var y = 0.0;
  var x = v.pos.x;
  var z = v.pos.z;
  var dx = 0.0;
  var dz = 0.0;
  accum(v.pos.x, v.pos.z, t, vec2f(1.0, 0.16), 76.0, 1.45 * amp, 0.15, &y, &x, &z, &dx, &dz);
  accum(v.pos.x, v.pos.z, t, vec2f(0.18, 1.0), 48.0, 0.7 * amp, 0.14, &y, &x, &z, &dx, &dz);
  accum(v.pos.x, v.pos.z, t, vec2f(-0.65, 0.55), 29.0, 0.28 * amp, 0.1, &y, &x, &z, &dx, &dz);
  var o: Vout;
  o.world = vec3f(x, y, z);
  o.nrm = normalize(vec3f(-dx, 1.0, -dz));
  o.clip = frame.viewProj * vec4f(o.world, 1.0);
  return o;
}

fn hash13s(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  q = q + dot(q, q.yzx + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}

fn stars(rd: vec3f) -> vec3f {
  if (rd.y < 0.08) { return vec3f(0.0); }
  let p = rd * vec3f(26.0, 16.0, 26.0);
  let id = floor(p);
  let f = fract(p) - 0.5;
  let h = hash13s(id);
  let tw = 0.55 + 0.45 * sin(frame.time * (0.7 + h.y * 2.2) + h.z * 6.283);
  let spark = step(0.993, h.x) * tw;
  let d = length(f.xy - (h.yz - 0.5) * 0.55);
  return vec3f(0.92, 0.94, 1.0) * spark * smoothstep(0.07, 0.0, d) * smoothstep(0.08, 0.35, rd.y);
}

fn saturn(rd: vec3f) -> vec3f {
  let axis = normalize(SATURN);
  let pole = vec3f(0.15, 0.2, 0.9);
  let tangent = normalize(cross(axis, pole));
  let bit = cross(tangent, axis);
  let rel = rd - axis * dot(rd, axis);
  let px = dot(rel, tangent);
  let py = dot(rel, bit);
  let r = length(vec2f(px, py));
  let body = smoothstep(0.07, 0.05, r);
  let limb = clamp(1.0 - r / 0.062, 0.0, 1.0);
  var col = vec3f(0.86, 0.74, 0.5) * body * (0.4 + 0.6 * sqrt(limb));
  col = col * (0.88 + 0.12 * sin(py * 110.0));
  let ey = py / 0.2;
  let er = length(vec2f(px, ey));
  let ring = smoothstep(0.012, 0.0, abs(er - 0.098)) * (1.0 - smoothstep(0.045, 0.02, r) * step(0.0, py));
  col = col + vec3f(0.95, 0.86, 0.65) * ring * 0.8;
  return col * smoothstep(0.05, 0.28, rd.y) * 0.55;
}

fn skyOf(rdIn: vec3f) -> vec3f {
  let rd = normalize(rdIn);
  let up = clamp(rd.y, 0.0, 1.0);
  let horiz = pow(1.0 - up, 1.7);
  var col = mix(vec3f(0.98, 0.5, 0.16), vec3f(0.5, 0.18, 0.045), horiz);
  let sd = max(dot(rd, frame.sunDir), 0.0);
  col = col + vec3f(1.0, 0.82, 0.5) * pow(sd, 56.0) * 1.35;
  col = col + vec3f(1.0, 0.55, 0.22) * pow(sd, 7.0) * 0.5;
  col = col + saturn(rd);
  col = col + stars(rd);
  let wob = sin(rd.x * 7.0 + rd.z * 5.0) * sin(rd.y * 4.0);
  col = col * (0.94 + 0.06 * wob);
  return col;
}

fn deepReflect(rd: vec3f) -> vec3f {
  let down = clamp(-rd.y, 0.0, 1.0);
  var col = mix(vec3f(0.05, 0.02, 0.008), vec3f(0.012, 0.004, 0.002), down);
  let sh = sin(rd.x * 28.0 + frame.time * 0.6) * sin(rd.z * 24.0 - frame.time * 0.4);
  col = col + vec3f(0.09, 0.04, 0.015) * pow(max(sh, 0.0), 2.0) * 0.35;
  return col;
}

@fragment fn fs(in: Vout) -> @location(0) vec4f {
  let I = normalize(in.world - frame.camPos);
  let N = normalize(in.nrm);
  let Nd = -N;
  let skyRay = refract(I, Nd, N_METHANE);
  let tir = dot(skyRay, skyRay) < 1e-4;
  let refl = reflect(I, Nd);
  let facing = clamp(dot(I, -Nd), 0.0, 1.0);
  let path = distance(frame.camPos, in.world);
  let trans = exp(-path * vec3f(0.018, 0.034, 0.062));
  var col: vec3f;
  if (tir) {
    col = deepReflect(refl);
  } else {
    col = skyOf(skyRay) * trans;
    let fres = pow(1.0 - facing, 2.0);
    col = mix(col, deepReflect(refl), fres * 0.45);
  }
  let rim = exp(-abs(facing - COS_CRIT) * 26.0);
  col = col + vec3f(1.05, 0.72, 0.38) * rim * 0.75 * trans.r;
  col = col + vec3f(0.28, 0.11, 0.03) * pow(facing, 2.0) * 0.32;
  let dist = distance(frame.camPos, in.world);
  let fogAmt = 1.0 - exp(-dist * (0.026 + frame.farFog * 0.08));
  let honey = vec3f(0.34, 0.13, 0.035);
  let rust = vec3f(0.11, 0.038, 0.012);
  var fogCol = mix(honey, rust, smoothstep(12.0, 48.0, dist));
  fogCol = fogCol * exp(-frame.camDepth * 0.02);
  col = mix(col, fogCol, fogAmt);
  return vec4f(max(col, vec3f(0.0)), 1.0);
}
`;

const POST = /* wgsl */ `
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(3) var postSamp: sampler;
`;

const POST_BOTH = /* wgsl */ `
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var rayTex: texture_2d<f32>;
@group(0) @binding(3) var postSamp: sampler;
`;

export const godrayShader = FRAME + POST + FS + /* wgsl */ `
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  if (frame.godStrength < 0.001 || frame.sunUv.x < -0.5) {
    return vec4f(0.0);
  }
  let taps = 10.0;
  var uv = in.uv;
  let delta = (frame.sunUv - uv) / taps;
  var acc = vec3f(0.0);
  var fall = 1.0;
  for (var i: i32 = 0; i < 10; i = i + 1) {
    uv = uv + delta;
    let s = textureSample(sceneTex, postSamp, clamp(uv, vec2f(0.001), vec2f(0.999))).rgb;
    let nearSun = smoothstep(0.42, 0.08, distance(uv, frame.sunUv));
    let m = smoothstep(0.55, 1.25, s.r) * smoothstep(0.05, 0.28, s.r - s.g) * nearSun;
    acc = acc + s * m * fall;
    fall = fall * 0.9;
  }
  return vec4f(acc * 0.16, 1.0);
}
`;

export const compositeShader = FRAME + POST_BOTH + FS + /* wgsl */ `
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var col = textureSample(sceneTex, postSamp, in.uv).rgb;
  let rays = textureSample(rayTex, postSamp, in.uv).rgb;
  col = col + rays * frame.godStrength;
  var e = col * frame.exposure;
  let vig = 1.0 - smoothstep(0.4, 1.15, length(in.uv - 0.5)) * 0.36;
  e = e * vig;
  let l = max(dot(e, vec3f(0.2126, 0.7152, 0.0722)), 1e-4);
  col = e * ((l / (1.0 + l)) / l);
  col = pow(max(col, vec3f(0.0)), vec3f(0.4545));
  let n = fract(sin(dot(in.clip.xy + vec2f(frame.time * 13.0, frame.time * 7.0), vec2f(12.9898, 78.233))) * 43758.5453);
  col = col + (n - 0.5) * (1.0 / 220.0);
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;
