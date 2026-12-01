/* Short synthesized cues. Nothing is loaded from the network. */
(function (root) {
  const KEY = "battleship-sound";
  let on = true;
  try { on = localStorage.getItem(KEY) !== "0"; } catch (err) { /* keep sound on */ }
  let ctx = null;

  function context() {
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) ctx = new AC();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  function unlock() { context(); }

  function noise(ac, seconds) {
    const length = Math.max(1, Math.floor(ac.sampleRate * seconds));
    const buffer = ac.createBuffer(1, length, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  function burst(ac, t, seconds, peak, freq, q, type) {
    const src = ac.createBufferSource();
    src.buffer = noise(ac, seconds);
    const filter = ac.createBiquadFilter();
    filter.type = type || "lowpass";
    filter.frequency.setValueAtTime(freq, t);
    filter.Q.value = q;
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ac.destination);
    src.start(t);
    src.stop(t + seconds + 0.02);
  }

  function thud(ac, t, from, to, seconds, peak) {
    const osc = ac.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + seconds);
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(t);
    osc.stop(t + seconds + 0.02);
  }

  function note(ac, t, freq, seconds, peak) {
    const osc = ac.createOscillator();
    osc.type = "sine";
    osc.frequency.value = freq;
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(t);
    osc.stop(t + seconds + 0.02);
  }

  function playMiss() {
    if (!on) return;
    const ac = context();
    if (!ac) return;
    const t = ac.currentTime;
    burst(ac, t, 0.22, 0.28, 1200, 0.6, "bandpass");
    thud(ac, t, 240, 90, 0.12, 0.08);
  }

  function playHit() {
    if (!on) return;
    const ac = context();
    if (!ac) return;
    const t = ac.currentTime;
    burst(ac, t, 0.28, 0.45, 380, 0.8, "lowpass");
    thud(ac, t, 140, 45, 0.26, 0.28);
  }

  function playSunk() {
    if (!on) return;
    const ac = context();
    if (!ac) return;
    const t = ac.currentTime;
    burst(ac, t, 0.5, 0.55, 280, 0.7, "lowpass");
    thud(ac, t, 180, 40, 0.45, 0.34);
    thud(ac, t + 0.12, 110, 36, 0.4, 0.22);
  }

  function playWin() {
    if (!on) return;
    const ac = context();
    if (!ac) return;
    const t = ac.currentTime;
    [523, 659, 784, 1046].forEach((freq, i) => note(ac, t + i * 0.14, freq, 0.28, 0.08));
  }

  function playLose() {
    if (!on) return;
    const ac = context();
    if (!ac) return;
    const t = ac.currentTime;
    [392, 349, 294].forEach((freq, i) => note(ac, t + i * 0.18, freq, 0.36, 0.07));
  }

  function buzz(ms) {
    try { if (root.navigator && root.navigator.vibrate) root.navigator.vibrate(ms); } catch (err) { /* some browsers refuse */ }
  }

  root.addEventListener("pointerdown", unlock, { passive: true });

  root.BattleSound = {
    unlock,
    playMiss,
    playHit,
    playSunk,
    playWin,
    playLose,
    buzz,
    isOn() { return on; },
    setOn(value) {
      on = !!value;
      try { localStorage.setItem(KEY, on ? "1" : "0"); } catch (err) { /* the choice lasts for this visit */ }
      if (on) unlock();
    },
  };
})(window);
