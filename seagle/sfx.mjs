export const SOUND_NAMES = ["lane", "crab", "chip", "squawk", "crab-call", "chip-call", "mine-call", "gold", "crash", "whoosh"];

export function createOutput(ctx, destination) {
  const master = ctx.createGain();
  master.gain.value = 0.35;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -24;
  comp.knee.value = 20;
  comp.ratio.value = 2.5;
  comp.attack.value = 0.02;
  comp.release.value = 0.25;
  master.connect(comp);
  comp.connect(destination);
  return master;
}

function releaseNodes(source, ...nodes) {
  source.onended = () => {
    try {
      source.disconnect();
      for (const node of nodes) node.disconnect();
    } catch (err) { /* already disconnected */ }
  };
}

function shapedGain(ctx, dest, t0, peak, dur) {
  const g = ctx.createGain();
  const attack = 0.02;
  const release = 0.045;
  const tEnd = t0 + Math.max(dur, attack + release);
  g.gain.value = 0.0001;
  g.gain.cancelScheduledValues(t0);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
  g.gain.setTargetAtTime(0.0001, t0 + Math.max(attack + 0.01, dur - release), release / 3);
  g.connect(dest);
  return { g, tEnd };
}

function tone(ctx, dest, t0, freq, dur, peak) {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(2800, t0);
  filter.Q.setValueAtTime(0.5, t0);
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, t0);
  const { g, tEnd } = shapedGain(ctx, dest, t0, peak, dur);
  osc.connect(filter);
  filter.connect(g);
  osc.start(t0);
  osc.stop(tEnd + 0.05);
  releaseNodes(osc, filter, g);
}

function noise(ctx, dest, t0, dur, peak) {
  const n = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const data = buf.getChannelData(0);
  const atk = Math.floor(ctx.sampleRate * 0.02);
  const rel = Math.floor(ctx.sampleRate * 0.04);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    let edge = 1;
    if (i < atk) edge = i / atk;
    else if (i > n - rel) edge = Math.max(0, (n - 1 - i) / rel);
    const sample = (Math.random() * 2 - 1) * edge;
    data[i] = sample;
    sum += sample;
  }
  const mean = sum / n;
  for (let i = 0; i < n; i++) {
    let edge = 1;
    if (i < atk) edge = i / atk;
    else if (i > n - rel) edge = Math.max(0, (n - 1 - i) / rel);
    data[i] = (data[i] - mean) * edge;
  }
  data[0] = 0;
  data[n - 1] = 0;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(2500, t0);
  filter.Q.setValueAtTime(0.5, t0);
  const { g, tEnd } = shapedGain(ctx, dest, t0, peak, dur);
  src.connect(filter);
  filter.connect(g);
  src.start(t0);
  src.stop(tEnd + 0.05);
  releaseNodes(src, filter, g);
}

function syllables(ctx, dest, t0, freqs, peak) {
  freqs.forEach((freq, i) => tone(ctx, dest, t0 + i * 0.14, freq, 0.18, peak));
}

export function scheduleSound(name, ctx, dest, t0) {
  if (name === "lane") tone(ctx, dest, t0, 520, 0.08, 0.01);
  else if (name === "crab") {
    tone(ctx, dest, t0, 440, 0.1, 0.008);
    tone(ctx, dest, t0, 660, 0.12, 0.006);
  } else if (name === "chip") {
    tone(ctx, dest, t0, 620, 0.09, 0.008);
    tone(ctx, dest, t0, 880, 0.13, 0.006);
  } else if (name === "squawk") syllables(ctx, dest, t0, [640, 820, 700], 0.005);
  else if (name === "crab-call") syllables(ctx, dest, t0, [500, 720, 560], 0.005);
  else if (name === "chip-call") syllables(ctx, dest, t0, [760, 1040, 820], 0.005);
  else if (name === "mine-call") syllables(ctx, dest, t0, [600, 780, 660], 0.005);
  else if (name === "gold") [523, 659, 784, 1046].forEach((freq, i) => tone(ctx, dest, t0 + i * 0.09, freq, 0.16, 0.006));
  else if (name === "crash") {
    tone(ctx, dest, t0, 180, 0.28, 0.01);
    noise(ctx, dest, t0, 0.16, 0.012);
  } else if (name === "whoosh") noise(ctx, dest, t0, 0.14, 0.01);
}
