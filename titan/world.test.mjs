import { lookAt, perspective, multiply, viewVectors } from "./source/math.js";
import { buildWorld, seabedY, shotPose, LANDER_X, LANDER_Z, archPlacement } from "./source/world.js";

let failed = 0;
function check(name, cond) {
  console.log((cond ? "ok" : "FAIL") + " " + name);
  if (!cond) failed += 1;
}

function maxIndex(idx) {
  let m = 0;
  for (let i = 0; i < idx.length; i++) if (idx[i] > m) m = idx[i];
  return m;
}

const proj = new Float32Array(16);
const view = new Float32Array(16);
const vp = new Float32Array(16);
const basis = new Float32Array(9);
const vecs = new Float32Array(6);
perspective(proj, 60 * Math.PI / 180, 16 / 9, 0.1, 100);
viewVectors(0, 0, vecs);
lookAt(view, basis, 0, 0, 0, vecs[0], vecs[1], vecs[2]);
multiply(vp, proj, view);

function ndc(x, y, z) {
  const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
  const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
  const cz = vp[2] * x + vp[6] * y + vp[10] * z + vp[14];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  return [cx / cw, cy / cw, cz / cw, cw];
}

const ahead = ndc(0, 0, 5);
const right = ndc(basis[0] + 0, basis[1], basis[2] + 5);
const up = ndc(0, 1, 5);
check("point ahead is in front", ahead[3] > 0 && ahead[2] > 0 && ahead[2] < 1);
check("center is near the middle", Math.abs(ahead[0]) < 0.05 && Math.abs(ahead[1]) < 0.05);
check("visual right is +x in clip space", right[0] > 0.05);
check("up is +y in clip space", up[1] > 0.05);
check("strafe right matches the view", Math.abs(basis[0] + 1) < 0.02 && Math.abs(basis[1]) < 0.02);

const yaw = 0.7;
const pitch = -0.4;
viewVectors(yaw, pitch, vecs);
lookAt(view, basis, 2, -6, 3, 2 + vecs[0], -6 + vecs[1], 3 + vecs[2]);
const fwd = [-basis[6], -basis[7], -basis[8]];
check("forward matches yaw and pitch", Math.abs(fwd[0] - vecs[0]) < 1e-4 && Math.abs(fwd[1] - vecs[1]) < 1e-4 && Math.abs(fwd[2] - vecs[2]) < 1e-4);
check("right stays horizontal", Math.abs(basis[1]) < 1e-4);

const y0 = seabedY(0, 0);
const yL = seabedY(LANDER_X, LANDER_Z);
check("seabed is finite and underwater", Number.isFinite(y0) && y0 < -4 && y0 > -42);
check("lander pad is finite", Number.isFinite(yL) && yL < -4);
const arch = archPlacement();
check("arch stands in the water", arch.cy + arch.R < -2 && arch.cy > -40);
console.log("lander", LANDER_X.toFixed(2), LANDER_Z, "bed", yL.toFixed(2));
console.log("arch", arch.x.toFixed(2), arch.cy.toFixed(2), arch.z, "R", arch.R);

for (const id of [1, 2, 3, 4, 5, 6]) {
  const p = shotPose(id);
  const floor = seabedY(p.x, p.z);
  const ok = p.y > floor + 0.4 && p.y < -1 && Number.isFinite(p.yaw) && Math.abs(p.pitch) < 1.5;
  check("shot " + id + " is in the water", ok);
  console.log("shot", id, "eye", p.x.toFixed(1), p.y.toFixed(1), p.z.toFixed(1), "pitch", p.pitch.toFixed(2), "floor", floor.toFixed(1));
}

const world = buildWorld("low");
function meshOk(name, mesh, strideFloats) {
  const verts = mesh.vertices.length / strideFloats;
  const max = maxIndex(mesh.indices);
  check(name + " indices", mesh.indexCount > 0 && max < verts && verts < 65536);
}
meshOk("terrain", world.terrain, 6);
meshOk("surface", world.surface, 3);
meshOk("lit", world.lit, 13);
meshOk("glider", world.glider, 13);
meshOk("fish", world.fishMesh, 10);
meshOk("ribbon", world.ribbon, 2);
check("filaments placed", world.filamentCount > 20);
check("life placed", world.fishCount > 10 && world.bubblesN > 20 && world.pulseN > 2);

if (failed) {
  console.error(failed + " failed");
  process.exit(1);
}
console.log("all checks passed");
