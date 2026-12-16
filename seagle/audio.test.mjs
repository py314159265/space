import { OfflineAudioContext } from "node-web-audio-api";
import { createOutput, scheduleSound, SOUND_NAMES } from "./sfx.mjs";

const JUMP = 0.1;
const PEAK = 0.9;

function measure(buffer) {
  const data = buffer.getChannelData(0);
  let peak = 0;
  let maxJump = 0;
  for (let i = 1; i < data.length; i++) {
    const amp = Math.abs(data[i]);
    if (amp > peak) peak = amp;
    const jump = Math.abs(data[i] - data[i - 1]);
    if (jump > maxJump) maxJump = jump;
  }
  return { peak, maxJump };
}

let failed = 0;
for (const name of SOUND_NAMES) {
  const rate = 44100;
  const off = new OfflineAudioContext(1, rate * 2, rate);
  const dest = createOutput(off, off.destination);
  scheduleSound(name, off, dest, 0.05);
  const stats = measure(await off.startRendering());
  const ok = stats.maxJump <= JUMP && stats.peak <= PEAK;
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name} peak=${stats.peak.toFixed(4)} jump=${stats.maxJump.toFixed(4)}`);
}
if (failed) {
  throw new Error(`${failed} sound${failed === 1 ? "" : "s"} exceeded jump ${JUMP} or peak ${PEAK}`);
}
console.log("ok seagle audio", SOUND_NAMES.length, "sounds");
