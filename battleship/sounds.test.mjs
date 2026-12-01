import fs from "node:fs";
import vm from "node:vm";

const sounds = fs.readFileSync(new URL("./sounds.js", import.meta.url), "utf8");
const cues = fs.readFileSync(new URL("./cues.js", import.meta.url), "utf8");

function mockAudio() {
  const events = [];
  let oscillators = 0;
  function AudioParam() {}
  AudioParam.prototype.setValueAtTime = function (value, time) {
    events.push(["set", value, time]);
  };
  AudioParam.prototype.linearRampToValueAtTime = function (value, time) {
    events.push(["lin", value, time]);
  };
  AudioParam.prototype.exponentialRampToValueAtTime = function () {
    throw new Error("exponential ramps are not used");
  };
  function node(kind) {
    const created = {
      kind,
      connect() { return created; },
      start(time) {
        if (created.started) throw new Error("started twice");
        created.started = true;
        events.push(["start", kind, time]);
      },
      stop(time) { events.push(["stop", kind, time]); },
      disconnect() { events.push(["drop", kind]); },
      addEventListener(type, fn) { if (type === "ended") created.onended = fn; },
      frequency: new AudioParam(),
      gain: new AudioParam(),
      Q: { value: 0 },
    };
    return created;
  }
  const ac = {
    state: "suspended",
    currentTime: 5,
    sampleRate: 8000,
    resumeCalls: 0,
    resume() { this.resumeCalls += 1; this.state = "running"; return Promise.resolve(); },
    createBuffer() { return { getChannelData: () => new Float32Array(16) }; },
    createBufferSource() { return node("buffer"); },
    createOscillator() {
      oscillators += 1;
      if (oscillators === 2) throw new Error("second voice failed");
      return node("osc");
    },
    createGain() { return node("gain"); },
    createBiquadFilter() { return node("filter"); },
    destination: {},
  };
  return { ac, events };
}

const audio = mockAudio();
const sandbox = {
  console,
  localStorage: { getItem: () => null, setItem() {} },
  AudioContext: function AudioContext() { return audio.ac; },
  addEventListener() {},
  document: { visibilityState: "visible" },
  navigator: {},
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(sounds, sandbox);
vm.runInContext(cues, sandbox);

const sound = sandbox.BattleSound;
if (!sound.playSunk()) throw new Error("first sunk should still schedule");
audio.ac.state = "suspended";
if (!sound.playSunk()) throw new Error("second sunk did not schedule");
if (!sound.playHit()) throw new Error("hit after sunk did not schedule");
if (!sound.playMiss()) throw new Error("miss after sunk did not schedule");
const names = sound.played();
const expected = ["sunk", "sunk", "hit", "miss"];
if (names.join(",") !== expected.join(",")) throw new Error("played " + names.join(","));
const starts = audio.events.filter((item) => item[0] === "start").length;
if (starts < 8) throw new Error("expected a fresh source per voice, saw " + starts);
if (audio.ac.resumeCalls < 1) throw new Error("context was not resumed");
if (audio.events.some((item) => item[0] === "exp")) throw new Error("an exponential ramp was scheduled");

const cursor = { primed: false, seen: 0 };
const history = [{ n: 1, result: "miss" }, { n: 2, result: "hit" }];
if (sandbox.BattleCues.pending(cursor, history).length !== 0) throw new Error("history should stay quiet");
if (cursor.seen !== 2) throw new Error("cursor did not catch up");
const sunk = { n: 3, result: "sunk" };
const again = sandbox.BattleCues.pending(cursor, history.concat([sunk]));
if (again.length !== 1 || again[0].result !== "sunk") throw new Error("sunk was not queued");
sandbox.BattleCues.markPlayed(cursor, sunk);
const windowed = [];
for (let n = 4; n <= 20; n++) windowed.push({ n, result: n % 2 ? "hit" : "miss" });
const tail = windowed.slice(-14);
const next = sandbox.BattleCues.pending(cursor, tail);
if (next.length !== 14 || next[0].n !== 7 || next[13].n !== 20) {
  throw new Error("sliding log dropped shots: " + next.map((item) => item.n).join(","));
}
for (const entry of next) sandbox.BattleCues.markPlayed(cursor, entry);
if (sandbox.BattleCues.pending(cursor, tail).length !== 0) throw new Error("played shots came back");

console.log("sounds ok", starts, "sources");
