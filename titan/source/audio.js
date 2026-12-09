// A low methane drone and a few soft events. Nothing is sampled from a file.

export function createAudio() {
  let ctx = null;
  let master = null;
  let muted = false;
  let filter = null;

  function start() {
    if (ctx) {
      ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, ctx.currentTime);
    master.gain.exponentialRampToValueAtTime(0.8, ctx.currentTime + 1.6);
    master.connect(ctx.destination);

    const a = ctx.createOscillator();
    const b = ctx.createOscillator();
    const c = ctx.createOscillator();
    a.frequency.value = 36;
    b.frequency.value = 36.4;
    c.frequency.value = 72.2;
    a.type = "sine";
    b.type = "sine";
    c.type = "sine";
    const ga = ctx.createGain();
    const gb = ctx.createGain();
    const gc = ctx.createGain();
    ga.gain.value = 0.05;
    gb.gain.value = 0.03;
    gc.gain.value = 0.012;
    a.connect(ga); b.connect(gb); c.connect(gc);
    ga.connect(master); gb.connect(master); gc.connect(master);
    a.start(); b.start(); c.start();

    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let y = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      y = y * 0.96 + white * 0.04;
      data[i] = y * 3.2;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    noise.loop = true;
    filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 180;
    filter.Q.value = 0.6;
    const gn = ctx.createGain();
    gn.gain.value = 0.55;
    noise.connect(filter);
    filter.connect(gn);
    gn.connect(master);
    noise.start();

    const ring = ctx.createOscillator();
    ring.frequency.value = 188;
    ring.type = "sine";
    const gr = ctx.createGain();
    gr.gain.value = 0.004;
    ring.connect(gr);
    gr.connect(master);
    ring.start();
  }

  function setMuted(m) {
    muted = m;
    if (!master || !ctx) return;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(m ? 0.0001 : 0.8, ctx.currentTime, 0.08);
  }

  function blip(depthY) {
    if (!ctx || muted) return;
    const t = ctx.currentTime;
    const depth = Math.max(0, -depthY);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    const f0 = Math.max(180, 640 - depth * 10);
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(90, t + 0.16);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.045, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    osc.connect(g);
    g.connect(master);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  function moan() {
    if (!ctx || muted) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(128, t);
    osc.frequency.exponentialRampToValueAtTime(78, t + 2.4);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.018, t + 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
    osc.connect(g);
    g.connect(master);
    osc.start(t);
    osc.stop(t + 2.7);
  }

  function living(time) {
    if (!filter || !ctx || muted) return;
    filter.frequency.value = 140 + Math.sin(time * 0.15) * 70;
  }

  return {
    start,
    setMuted,
    blip,
    moan,
    living,
    get muted() { return muted; },
  };
}
