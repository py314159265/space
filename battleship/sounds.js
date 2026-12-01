/* Short synthesized cues. Nothing is loaded from the network.
   Each play builds new source nodes. A failure in one cue does not stick. */
(function (root) {
  const KEY = "battleship-sound";
  let on = true;
  try { on = localStorage.getItem(KEY) !== "0"; } catch (err) { /* keep sound on */ }
  let ctx = null;
  const played = [];

  function context() {
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    if (!ctx || ctx.state === "closed") ctx = new AC();
    if (ctx.state === "suspended" || ctx.state === "interrupted") {
      const pending = ctx.resume();
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    }
    return ctx;
  }

  function unlock() { context(); }

  function remember(name) {
    played.push(name);
    if (played.length > 48) played.shift();
  }

  function at(ac, time) {
    const now = ac.currentTime || 0;
    const asked = typeof time === "number" ? time : now;
    return Math.max(asked, now + 0.005);
  }

  function noise(ac, seconds) {
    const length = Math.max(1, Math.floor(ac.sampleRate * seconds));
    const buffer = ac.createBuffer(1, length, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  function finish(node, when) {
    try { node.stop(when); } catch (err) { /* already stopped */ }
    const drop = () => { try { node.disconnect(); } catch (err) { /* already gone */ } };
    if (typeof node.addEventListener === "function") node.addEventListener("ended", drop);
    else node.onended = drop;
  }

  function envelope(ac, start, attack, dur, peak) {
    const gain = ac.createGain();
    const end = start + Math.max(dur, attack + 0.03);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(Math.max(0.0001, peak), start + attack);
    gain.gain.linearRampToValueAtTime(0.0001, end);
    return { gain, end };
  }

  function burst(ac, time, seconds, peak, freq, q, type) {
    const start = at(ac, time);
    const src = ac.createBufferSource();
    src.buffer = noise(ac, seconds);
    const filter = ac.createBiquadFilter();
    filter.type = type || "lowpass";
    filter.frequency.setValueAtTime(Math.max(40, freq), start);
    filter.Q.value = q;
    const shaped = envelope(ac, start, 0.012, seconds, peak);
    src.connect(filter);
    filter.connect(shaped.gain);
    shaped.gain.connect(ac.destination);
    src.start(start);
    finish(src, shaped.end + 0.02);
  }

  function thud(ac, time, from, to, seconds, peak) {
    const start = at(ac, time);
    const osc = ac.createOscillator();
    osc.type = "sine";
    const end = start + seconds;
    osc.frequency.setValueAtTime(Math.max(30, from), start);
    osc.frequency.linearRampToValueAtTime(Math.max(30, to), end);
    const shaped = envelope(ac, start, 0.01, seconds, peak);
    osc.connect(shaped.gain);
    shaped.gain.connect(ac.destination);
    osc.start(start);
    finish(osc, shaped.end + 0.02);
  }

  function note(ac, time, freq, seconds, peak) {
    const start = at(ac, time);
    const osc = ac.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(Math.max(30, freq), start);
    const shaped = envelope(ac, start, 0.02, seconds, peak);
    osc.connect(shaped.gain);
    shaped.gain.connect(ac.destination);
    osc.start(start);
    finish(osc, shaped.end + 0.02);
  }

  function play(name, build) {
    if (!on) return false;
    const ac = context();
    if (!ac) return false;
    try {
      build(ac);
      remember(name);
      return true;
    } catch (err) {
      remember(name + ":error");
      return false;
    }
  }

  function playMiss() {
    return play("miss", (ac) => {
      const t = ac.currentTime;
      burst(ac, t, 0.22, 0.28, 1200, 0.6, "bandpass");
      thud(ac, t, 240, 90, 0.12, 0.08);
    });
  }

  function playHit() {
    return play("hit", (ac) => {
      const t = ac.currentTime;
      burst(ac, t, 0.28, 0.45, 380, 0.8, "lowpass");
      thud(ac, t, 140, 45, 0.26, 0.28);
    });
  }

  function playSunk() {
    return play("sunk", (ac) => {
      const t = ac.currentTime;
      try { burst(ac, t, 0.5, 0.55, 280, 0.7, "lowpass"); } catch (err) { /* the thuds still go */ }
      try { thud(ac, t, 180, 40, 0.45, 0.34); } catch (err) { /* the next voice still goes */ }
      try { thud(ac, t + 0.12, 110, 36, 0.4, 0.22); } catch (err) { /* this cue is done either way */ }
    });
  }

  function playWin() {
    return play("win", (ac) => {
      const t = ac.currentTime;
      [523, 659, 784, 1046].forEach((freq, i) => note(ac, t + i * 0.14, freq, 0.28, 0.08));
    });
  }

  function playLose() {
    return play("lose", (ac) => {
      const t = ac.currentTime;
      [392, 349, 294].forEach((freq, i) => note(ac, t + i * 0.18, freq, 0.36, 0.07));
    });
  }

  function buzz(ms) {
    try { if (root.navigator && root.navigator.vibrate) root.navigator.vibrate(ms); } catch (err) { /* some browsers refuse */ }
  }

  root.addEventListener("pointerdown", unlock, { passive: true });
  root.addEventListener("visibilitychange", () => {
    if (!root.document || root.document.visibilityState === "visible") unlock();
  });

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
    played() { return played.slice(); },
    resetPlayed() { played.length = 0; },
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
