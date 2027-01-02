import { CLEARANCE, makeCurve, planScenery, sampleTrack, sceneryFootprints, footprintGap } from "./layout.mjs";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function check(quality, count) {
  const curve = makeCurve();
  const samples = sampleTrack(curve, count);
  const scenery = planScenery(samples, quality);
  const footprints = sceneryFootprints(scenery);
  assert(scenery.buildings.length > 20, `${quality}: expected a skyline, got ${scenery.buildings.length} buildings`);
  assert(footprints.length > 40, `${quality}: expected props along the loop`);
  let worst = Infinity;
  let worstItem = null;
  for (const footprint of footprints) {
    const gap = footprintGap(footprint, samples);
    if (gap < worst) {
      worst = gap;
      worstItem = footprint;
    }
    assert(
      gap >= CLEARANCE,
      `${quality}: ${footprint.kind} at ${footprint.x.toFixed(2)},${footprint.z.toFixed(2)} is ${gap.toFixed(2)}m from the centerline, inside the ${CLEARANCE.toFixed(2)}m clearance`,
    );
  }
  return { quality, buildings: scenery.buildings.length, footprints: footprints.length, worst: +worst.toFixed(2), worstItem };
}

const high = check("high", 560);
const low = check("low", 320);
console.log(JSON.stringify({ clearance: CLEARANCE, high, low }, null, 2));
