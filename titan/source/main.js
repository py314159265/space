// Kraken Mare. Swim the input, then hand a camera to the renderer.

import { startScene } from "./render.js";
import { createAudio } from "./audio.js";
import { PRESETS, buildWorld, shotPose, constrainCamera } from "./world.js";
import { viewVectors } from "./math.js";

const params = new URLSearchParams(location.search);
const shotId = Number(params.get("shot") || 0);
const shotMode = shotId > 0;
const forcedFallback = params.get("fallback") === "1";
const qualityFromUrl = params.get("q");
const exposureOverride = Number(params.get("exp"));

const canvas = document.getElementById("c");
const gate = document.getElementById("gate");
const fallback = document.getElementById("fallback");
const fallbackDetail = document.getElementById("fallback-detail");
const hud = document.getElementById("hud");
const about = document.getElementById("about");
const depthEl = document.getElementById("depth");
const soundEl = document.getElementById("sound");
const diveBtn = document.getElementById("dive");
const hint = document.getElementById("hint");
const debugEl = document.getElementById("debug");
const adapterEl = document.getElementById("adapter-line");

const audio = createAudio();
const held = {
  KeyW: 0, KeyA: 0, KeyS: 0, KeyD: 0, KeyQ: 0, KeyE: 0,
  ShiftLeft: 0, ShiftRight: 0, touchUp: 0, touchDown: 0, touchFast: 0,
};
const vecs = new Float32Array(6);
const state = {
  x: 2.4, y: -6.4, z: -1.5, yaw: 0.15, pitch: -0.12,
  vx: 0, vy: 0, vz: 0, time: 0, waveAmp: 1, edge: 0, exposure: 1.55,
  only: params.get("only") || "",
};
if (Number.isFinite(exposureOverride) && exposureOverride > 0.2 && exposureOverride < 4) {
  state.exposure = exposureOverride;
}

let qualityName = PRESETS[qualityFromUrl] ? qualityFromUrl : "medium";
let diving = false;
let aboutOpen = false;
let lookDx = 0;
let lookDy = 0;
let stickX = 0;
let stickY = 0;
let scene = null;
let world = null;
let shot = null;
let prev = 0;
let frames = 0;
let lastDepth = -1;
let depthAcc = 0;
let nextBubble = 2.2;
let nextMoan = 8;
let debugAcc = 0;
const touches = new Map();
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (reduced) state.waveAmp = 0.28;

function fail(msg) {
  console.error(msg);
  window.__TITAN_ERROR = msg;
  window.__SHOT_READY = true;
  document.body.classList.remove("shot");
  document.body.classList.remove("diving");
  if (gate) gate.hidden = true;
  if (hud) hud.hidden = true;
  fallback.hidden = false;
  fallbackDetail.textContent = msg || "";
  diving = false;
}

function selectQuality(name) {
  if (!PRESETS[name]) return;
  qualityName = name;
  document.querySelectorAll("[data-q]").forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-q") === name ? "true" : "false");
  });
}

function toggleAbout(force) {
  aboutOpen = typeof force === "boolean" ? force : !aboutOpen;
  about.hidden = !aboutOpen;
  if (aboutOpen && document.pointerLockElement) document.exitPointerLock();
}

function setMuted(m) {
  audio.setMuted(m);
  soundEl.hidden = !m;
}

document.querySelectorAll("[data-q]").forEach((btn) => {
  btn.addEventListener("click", () => selectQuality(btn.getAttribute("data-q")));
});
selectQuality(qualityName);

document.getElementById("about-open").addEventListener("click", () => toggleAbout(true));
document.getElementById("about-hud").addEventListener("click", () => toggleAbout(true));
document.getElementById("about-close").addEventListener("click", () => toggleAbout(false));

function bindHold(id, key) {
  const el = document.getElementById(id);
  const down = (e) => {
    e.preventDefault();
    e.stopPropagation();
    held[key] = 1;
    el.setPointerCapture(e.pointerId);
  };
  const up = () => { held[key] = 0; };
  el.addEventListener("pointerdown", down);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}
bindHold("btn-up", "touchUp");
bindHold("btn-down", "touchDown");
bindHold("btn-fast", "touchFast");

window.addEventListener("keydown", (e) => {
  if (e.code === "KeyH") {
    if (diving) toggleAbout();
    return;
  }
  if (e.code === "KeyM" && diving) {
    setMuted(!audio.muted);
    return;
  }
  if (e.code === "Escape" && aboutOpen) {
    toggleAbout(false);
    return;
  }
  if (e.code in held) {
    held[e.code] = 1;
    e.preventDefault();
  }
});
window.addEventListener("keyup", (e) => {
  if (e.code in held) held[e.code] = 0;
});

canvas.addEventListener("pointerdown", (e) => {
  if (!diving || aboutOpen) return;
  if (e.pointerType === "touch") {
    document.body.classList.add("has-touch");
    touches.set(e.pointerId, {
      x: e.clientX, y: e.clientY, ox: e.clientX, oy: e.clientY,
      look: e.clientX > window.innerWidth * 0.46,
    });
    return;
  }
  if (document.pointerLockElement !== canvas) canvas.requestPointerLock();
});
canvas.addEventListener("pointermove", (e) => {
  if (!diving || aboutOpen) return;
  if (e.pointerType === "touch") {
    const t = touches.get(e.pointerId);
    if (!t) return;
    if (t.look) {
      lookDx += (e.clientX - t.x) * 1.15;
      lookDy += (e.clientY - t.y) * 1.15;
      t.x = e.clientX;
      t.y = e.clientY;
    } else {
      let sx = (e.clientX - t.ox) / 78;
      let sy = (e.clientY - t.oy) / 78;
      const m = Math.hypot(sx, sy);
      if (m > 1) { sx /= m; sy /= m; }
      stickX = sx;
      stickY = -sy;
    }
    return;
  }
  if (document.pointerLockElement === canvas || e.buttons) {
    lookDx += e.movementX;
    lookDy += e.movementY;
  }
});
function endTouch(e) {
  const t = touches.get(e.pointerId);
  if (t && !t.look) { stickX = 0; stickY = 0; }
  touches.delete(e.pointerId);
}
canvas.addEventListener("pointerup", endTouch);
canvas.addEventListener("pointercancel", endTouch);
window.addEventListener("touchstart", () => document.body.classList.add("has-touch"), { once: true, passive: true });

function integrate(dt) {
  viewVectors(state.yaw, state.pitch, vecs);
  const fx = Math.sin(state.yaw);
  const fz = Math.cos(state.yaw);
  const rx = -Math.cos(state.yaw);
  const rz = Math.sin(state.yaw);
  let wishF = (held.KeyW ? 1 : 0) - (held.KeyS ? 1 : 0) + stickY;
  let wishR = (held.KeyD ? 1 : 0) - (held.KeyA ? 1 : 0) + stickX;
  let wishY = (held.KeyE ? 1 : 0) - (held.KeyQ ? 1 : 0) + held.touchUp - held.touchDown;
  let mx = fx * wishF + rx * wishR;
  let mz = fz * wishF + rz * wishR;
  let my = wishY;
  const ml = Math.hypot(mx, my, mz);
  if (ml > 1) { mx /= ml; my /= ml; mz /= ml; }
  const sprint = held.ShiftLeft || held.ShiftRight || held.touchFast;
  const speed = sprint ? 7.4 : 3.2;
  const rate = ml > 0.05 ? 2.15 : 0.65;
  const k = 1 - Math.exp(-rate * dt);
  state.vx += (mx * speed - state.vx) * k;
  state.vy += (my * speed - state.vy) * k;
  state.vz += (mz * speed - state.vz) * k;
  state.x += state.vx * dt;
  state.y += state.vy * dt;
  state.z += state.vz * dt;
  const scale = reduced ? 0.35 : 1;
  state.time += dt * scale;
}

function applyLook() {
  if (aboutOpen) { lookDx = 0; lookDy = 0; return; }
  state.yaw -= lookDx * 0.00215;
  state.pitch -= lookDy * 0.00215;
  lookDx = 0;
  lookDy = 0;
  if (state.pitch > 1.35) state.pitch = 1.35;
  if (state.pitch < -1.35) state.pitch = -1.35;
}

async function loop(now) {
  if (!diving) return;
  if (document.hidden) {
    prev = 0;
    requestAnimationFrame(loop);
    return;
  }
  let dt = prev ? (now - prev) / 1000 : 0.016;
  prev = now;
  if (dt > 0.05) dt = 0.05;
  try {
    if (shot) {
      state.x = shot.x;
      state.y = shot.y;
      state.z = shot.z;
      state.yaw = shot.yaw;
      state.pitch = shot.pitch;
      state.time = shot.time;
      state.vx = 0;
      state.vy = 0;
      state.vz = 0;
    } else {
      applyLook();
      integrate(dt);
      audio.living(state.time);
      if (state.time > nextBubble) {
        audio.blip(state.y);
        nextBubble = state.time + 2.3 + ((state.time * 17.3) % 1) * 3.4;
      }
      if (state.time > nextMoan) {
        audio.moan();
        nextMoan = state.time + 10 + ((state.time * 4.1) % 1) * 7;
      }
    }
    if (world) constrainCamera(state, world.colliders);
    await scene.render(state, dt, !!shot);
    frames += 1;
    if (shot && frames >= 1) window.__SHOT_READY = true;
    depthAcc += dt;
    if (depthAcc > 0.25) {
      depthAcc = 0;
      const shown = Math.max(0, Math.round(-state.y));
      if (shown !== lastDepth) {
        depthEl.textContent = shown + " m down";
        lastDepth = shown;
      }
    }
    if (debugEl && !shot) {
      debugAcc += dt;
      if (debugAcc > 0.5) {
        debugAcc = 0;
        const s = scene.stats;
        debugEl.textContent = Math.round(s.fps) + " fps · scale " + s.scale.toFixed(2) + " · " + s.w + "×" + s.h;
      }
    }
  } catch (err) {
    fail(err && err.message ? err.message : String(err));
    return;
  }
  requestAnimationFrame(loop);
}

async function begin() {
  if (diving) return;
  diveBtn.disabled = true;
  diveBtn.textContent = "Descending…";
  try {
    world = buildWorld(qualityName);
    scene = await startScene(canvas, world, { readback: shotMode });
    window.__TITAN_STATS = scene.stats;
    if (adapterEl) adapterEl.textContent = "Running on " + scene.adapterName + ".";
    if (shotMode) {
      shot = shotPose(shotId);
      state.waveAmp = 1;
    } else {
      const home = shotPose(1);
      state.x = home.x;
      state.y = home.y;
      state.z = home.z;
      state.yaw = home.yaw;
      state.pitch = home.pitch;
    }
    diving = true;
    document.body.classList.add("diving");
    gate.hidden = true;
    if (!shot) hud.hidden = false;
    if (hint) hint.hidden = !!shot;
    requestAnimationFrame(loop);
  } catch (err) {
    fail(err && err.message ? err.message : String(err));
  }
}

diveBtn.addEventListener("click", () => {
  try { audio.start(); } catch (err) { console.error(err); }
  if (!shotMode) {
    canvas.requestPointerLock();
  }
  begin();
});

async function sniff() {
  if (!navigator.gpu) {
    fail("This browser doesn't have WebGPU. Open the dive in Chrome or Edge on Windows or macOS.");
    return;
  }
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" })
      || await navigator.gpu.requestAdapter();
    if (!adapter) return;
    const info = adapter.info || {};
    const blob = ((info.vendor || "") + " " + (info.architecture || "") + " " + (info.device || "") + " " + (info.description || "")).toLowerCase();
    const weak = info.isFallbackAdapter || /swift|llvmpipe|soft|basic render/.test(blob);
    const strong = /apple|nvidia|geforce|rtx|radeon rx|radeon pro/.test(blob);
    if (!qualityFromUrl) {
      if (weak) selectQuality("low");
      else if (strong) selectQuality("high");
      else selectQuality("medium");
    }
  } catch (err) {
    console.error(err);
  }
}

if (params.get("debug") === "1") document.body.classList.add("debug");
if (shotMode) {
  document.body.classList.add("shot");
  gate.hidden = true;
  if (qualityFromUrl && PRESETS[qualityFromUrl]) selectQuality(qualityFromUrl);
  else selectQuality("high");
}

if (forcedFallback) {
  fail("");
} else if (shotMode) {
  begin();
} else if (!navigator.gpu) {
  fail("This browser doesn't have WebGPU. Open the dive in Chrome or Edge on Windows or macOS.");
} else {
  sniff();
}
