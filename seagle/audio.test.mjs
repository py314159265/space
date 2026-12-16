import fs from "node:fs";
import { OfflineAudioContext } from "node-web-audio-api";
import { createOutput, scheduleSound, SOUND_NAMES } from "./sfx.mjs";

const JUMP = 0.1;
const PEAK_MAX = 0.9;
const PEAK_MIN = 0.1;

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

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let failed = 0;
const random = Math.random;
for (const name of SOUND_NAMES) {
  Math.random = mulberry32(0x5e1e);
  const rate = 44100;
  const off = new OfflineAudioContext(1, rate * 2, rate);
  const dest = createOutput(off, off.destination);
  scheduleSound(name, off, dest, 0.05);
  const stats = measure(await off.startRendering());
  const ok = stats.maxJump <= JUMP && stats.peak <= PEAK_MAX && stats.peak >= PEAK_MIN;
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name} peak=${stats.peak.toFixed(4)} jump=${stats.maxJump.toFixed(4)}`);
}
Math.random = random;

const expectedClips = [
  "voice-chip.m4a", "voice-chip.mp3", "voice-chip.ogg",
  "voice-crab.m4a", "voice-crab.mp3", "voice-crab.ogg",
  "voice-mine.m4a", "voice-mine.mp3", "voice-mine.ogg",
];
const clips = fs.readdirSync(new URL("./assets/", import.meta.url))
  .filter((name) => /^voice-.*\.(ogg|mp3|m4a)$/.test(name))
  .sort();
if (clips.join() !== expectedClips.join()) {
  throw new Error(`voice clips are ${clips.join(", ")}`);
}
const decodeCtx = new OfflineAudioContext(1, 44100, 44100);
for (const name of clips) {
  const raw = fs.readFileSync(new URL(`./assets/${name}`, import.meta.url));
  const copy = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const audio = await decodeCtx.decodeAudioData(copy);
  const data = audio.getChannelData(0);
  let peak = 0;
  let maxJump = 0;
  for (let i = 1; i < data.length; i++) {
    const amp = Math.abs(data[i]);
    if (amp > peak) peak = amp;
    const jump = Math.abs(data[i] - data[i - 1]);
    if (jump > maxJump) maxJump = jump;
  }
  const edge = Math.max(Math.abs(data[0]), Math.abs(data[data.length - 1]));
  const ok = maxJump <= JUMP && peak <= PEAK_MAX && peak >= PEAK_MIN && edge <= 0.001;
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name} peak=${peak.toFixed(4)} jump=${maxJump.toFixed(4)} edge=${edge.toFixed(5)}`);
}

if (failed) {
  throw new Error(`${failed} sound${failed === 1 ? "" : "s"} outside jump ${JUMP}, peak ${PEAK_MIN}..${PEAK_MAX}, or a silent edge`);
}
console.log("ok seagle audio", SOUND_NAMES.length, "sounds", clips.length, "clips");
