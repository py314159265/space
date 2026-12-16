import { createOutput, playClip, scheduleSound, SOUND_NAMES } from "./sfx.mjs?v=20261215e";
/* Seagle: a three-lane shoreline run. Static page, no runtime CDN. */
(() => {
  const BEST_KEY = "seagle-best";
  const SOUND_KEY = "seagle-sound";
  const FOCAL = 2.35;
  const CRUISE = 1.55;
  const PLAYER_Z = 0.92;
  const DIVE_DUR = 0.74;
  const CLIMB_DUR = 0.7;
  const GROUND_H = new Set(["castle", "towel", "chair", "umbrella", "tent"]);
  const AIR_H = new Set(["kite", "ball", "flag", "drone", "gull"]);
  const TOWER_TOP = 1.68;
  const TOWER_W = 0.86;
  const PERSON_H = 1.45 * 1.7;
  const CHIP_SPRITES = ["person-chips-1", "person-chips-2", "person-chips-3", "person-chips-4"];
  const SNACK = new Set(["crab", "fries", "golden"]);

  const canvas = document.getElementById("c");
  const ctx = canvas.getContext("2d");
  const $ = (id) => document.getElementById(id);

  let w = 1;
  let h = 1;
  let dpr = 1;
  let time = 0;
  let mode = "menu";
  let hold = false;
  let distance = 0;
  let nextSpawn = 16;
  let pickupScore = 0;
  let combo = 0;
  let comboLeft = 0;
  let crabs = 0;
  let chips = 0;
  let reason = "";
  let shake = 0;
  let soundOn = false;
  let actx = null;
  let master = null;
  let lastPickupAt = 0;
  const ents = [];
  const bits = [];
  const pops = [];
  const deco = Array.from({ length: 10 }, () => ({ kind: "deco", x: 0, z: 0, zAbs: 0, hue: 0 }));
  const player = {
    lane: 0, x: 0, y: CRUISE, vy: 0, diveT: 0, climbT: 0, flap: 0, inv: 0, magnet: 0,
    loot: null, lootT: 0, crashT: 0,
  };
  const art = {};
  let wingClock = 0;
  let shoreEdge = null;
  let sandEdge = null;
  let oceanTint = null;
  let shallowRamp = null;
  let wetGloss = null;
  let horizonSea = "rgb(168, 174, 172)";
  let horizonSand = "rgb(214, 198, 176)";
  let edgesReady = false;
  const ART_NAMES = ["backdrop", "gull-glide", "gull-up", "gull-down", "gull-bank-left", "gull-bank-right", "gull-dive", "tex-sand", "tex-wetsand", "tex-ocean", "crab", "person-fries", "person-chips-1", "person-chips-2", "person-chips-3", "person-chips-4", "lifeguard-tower", "kite", "beach-ball", "flag", "gull-other", "beach-chair", "beach-towel", "sun-umbrella", "beach-tent", "sand-castle"];
  let lastCallAt = 0;
  let audioUnlocked = false;
  const voiceBufs = {};
  const VOICE_LINES = {
    crab: ["voice-crab-1", "voice-crab-2", "voice-crab-3"],
    chip: ["voice-chip-1", "voice-chip-2", "voice-chip-3"],
    mine: ["voice-mine-1", "voice-mine-2", "voice-mine-3"],
  };

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function readBest() {
    try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch (err) { return 0; }
  }
  function writeBest(n) {
    try { localStorage.setItem(BEST_KEY, String(n)); } catch (err) { /* private mode */ }
  }
  function total() {
    return Math.floor(distance) * 2 + pickupScore;
  }
  function pace() {
    return 8 + Math.min(10, distance / 48);
  }

  function ac() {
    if (!actx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      actx = new Ctx();
      master = createOutput(actx, actx.destination);
    }
    return actx;
  }
  function unlockAudio() {
    const a = ac();
    if (!a || audioUnlocked || a.state !== "suspended") return;
    audioUnlocked = true;
    a.resume().catch(() => { audioUnlocked = false; });
  }
  function play(name) {
    if (!soundOn) return;
    try {
      const a = ac();
      if (!a || !master) return;
      scheduleSound(name, a, master, a.currentTime + 0.02);
    } catch (err) { /* audio is optional */ }
  }
  function pickupOk() {
    const now = performance.now();
    if (now - lastPickupAt < 60) return false;
    lastPickupAt = now;
    return true;
  }
  const sfx = {
    flap() { play("whoosh"); },
    lane() { play("lane"); },
    crab() { if (pickupOk()) play("crab"); },
    chip() { if (pickupOk()) play("chip"); },
    squawk() { play("squawk"); },
    callout(kind) {
      if (!soundOn) return;
      const now = performance.now();
      if (now - lastCallAt < 1500) return;
      if (Math.random() < 0.4) return;
      lastCallAt = now;
      const pool = kind === "crab" ? VOICE_LINES.crab : kind === "fries" ? VOICE_LINES.chip : VOICE_LINES.mine;
      const name = pool[(Math.random() * pool.length) | 0];
      const buf = voiceBufs[name];
      if (!buf) {
        play(kind === "crab" ? "crab-call" : kind === "fries" ? "chip-call" : "mine-call");
        return;
      }
      try {
        const a = ac();
        if (!a || !master) return;
        playClip(a, master, buf, a.currentTime + 0.02, 0.94 + Math.random() * 0.1);
      } catch (err) { /* voice is optional */ }
    },
    gold() { if (pickupOk()) play("gold"); },
    crash() { play("crash"); },
  };

  function setSound(on) {
    soundOn = on;
    $("mute").setAttribute("aria-pressed", on ? "false" : "true");
    $("mute").textContent = on ? "Sound on" : "Sound off";
    try { localStorage.setItem(SOUND_KEY, on ? "1" : "0"); } catch (err) { /* ignore */ }
    if (on) unlockAudio();
  }

  function proj(x, y, z) {
    const s = FOCAL / (FOCAL + Math.max(0.12, z));
    const spread = Math.min(w * 0.48, h * 0.52);
    const horizon = h * 0.33;
    const drop = h * 0.86;
    return {
      sx: w / 2 + x * s * spread,
      sy: horizon + drop * s - y * s * h * 0.34,
      s,
    };
  }
  function unit(s) {
    return s * Math.min(w, 900) * 0.21;
  }

  function resetRun() {
    distance = 0;
    nextSpawn = 15;
    pickupScore = 0;
    combo = 0;
    comboLeft = 0;
    crabs = 0;
    chips = 0;
    reason = "";
    shake = 0;
    ents.length = 0;
    bits.length = 0;
    pops.length = 0;
    player.lane = 0;
    player.x = 0;
    player.y = CRUISE;
    player.vy = 0;
    player.diveT = 0;
    player.climbT = 0;
    player.inv = 0;
    player.magnet = 0;
    player.loot = null;
    player.lootT = 0;
    player.crashT = 0;
    hold = false;
  }

  function show(id) {
    for (const name of ["start", "over", "paused", "hud"]) $(name).hidden = name !== id;
    if (id === "hud") $("hud").hidden = false;
  }

  function paintHud() {
    $("hud-score").textContent = String(total());
    $("hud-sub").textContent = `${Math.floor(distance * 2)} m`;
    const comboEl = $("hud-combo");
    if (combo > 1 && comboLeft > 0 && mode === "play") {
      comboEl.hidden = false;
      comboEl.textContent = `Chain x${combo}`;
    } else comboEl.hidden = true;
  }

  function paintBestLine(node, score) {
    const best = readBest();
    if (score != null && score >= best && score > 0) node.textContent = `Best ${score}`;
    else node.textContent = best ? `Best ${best}` : "No best yet";
  }

  function openMenu() {
    mode = "menu";
    hold = false;
    show("start");
    paintBestLine($("best-start"));
  }

  function artSettled() {
    return ART_NAMES.every((name) => art[name] !== undefined);
  }
  function paintPlay() {
    const btn = $("play");
    if (!btn) return;
    const go = artSettled();
    btn.disabled = !go;
    btn.textContent = go ? "Fly" : "Loading";
  }
  function begin() {
    if (!artSettled()) return;
    unlockAudio();
    resetRun();
    mode = "play";
    show("hud");
    paintHud();
  }

  function finish(why) {
    if (mode !== "play") return;
    mode = "over";
    reason = why;
    shake = 0.28;
    player.crashT = 0.05;
    player.loot = null;
    for (let i = 0; i < 12; i++) {
      bits.push({
        x: player.x + (Math.random() - 0.5) * 0.4,
        y: Math.max(0.2, player.y),
        z: 1,
        vx: (Math.random() - 0.5) * 3,
        vy: 0.6 + Math.random() * 1.4,
        life: 0.8 + Math.random() * 0.4,
        color: i % 2 ? "#f7f4ee" : "#9aa7b2",
        feather: true,
        spin: Math.random() * 6,
      });
    }
    const score = total();
    const best = readBest();
    const fresh = score > best;
    if (fresh) writeBest(score);
    show("over");
    $("over-title").textContent = fresh ? "New best" : "Down";
    $("over-reason").textContent = why;
    $("over-score").textContent = String(score);
    $("over-detail").textContent = `${Math.floor(distance * 2)} m · ${crabs} crabs · ${chips} chips`;
    $("over-best").textContent = fresh ? "Saved as your best." : `Best ${Math.max(best, score)}`;
    sfx.crash();
  }

  function chipSprite() {
    const live = CHIP_SPRITES.filter((name) => ready(name));
    if (live.length) return live[(Math.random() * live.length) | 0];
    if (CHIP_SPRITES.some((name) => art[name] === undefined)) return null;
    return "person-fries";
  }
  function ent(zAbs, x, kind) {
    const item = { zAbs, x, kind, z: zAbs - distance, resolved: false, hue: (Math.abs(Math.sin(zAbs * 12.9898)) * 6) | 0 };
    if (kind === "fries") item.sprite = chipSprite();
    return item;
  }
  function groundKinds() {
    const kinds = ["castle", "umbrella", "chair", "towel"];
    if (ready("beach-tent")) kinds.push("tent");
    return kinds;
  }
  function freeLane(used) {
    const options = [-1, 0, 1].filter((lane) => !used.has(lane));
    return options[(Math.random() * options.length) | 0];
  }
  function pick(list) {
    return list[(Math.random() * list.length) | 0];
  }
  function spawnRow(zAbs) {
    const used = new Set();
    const take = (kind) => {
      const lane = freeLane(used);
      if (lane == null) return;
      used.add(lane);
      ents.push(ent(zAbs, lane, kind));
    };
    if (zAbs < 42) {
      take((Math.floor(zAbs / 8) % 2) ? "crab" : "fries");
      return;
    }
    const roll = Math.random();
    if (roll < 0.08) { take("golden"); return; }
    if (roll < 0.34) {
      const busy = ents.some((e) => e.kind === "tower" && e.zAbs > distance - 4);
      let kind = pick(busy ? ["kite", "ball", "flag", "drone", "gull"] : ["kite", "ball", "tower", "flag", "drone", "gull"]);
      take(kind);
      if (kind === "tower") nextSpawn += 8;
      if (Math.random() < (kind === "tower" ? 0.45 : 0.7)) take(Math.random() < 0.5 ? "crab" : "fries");
      return;
    }
    if (roll < 0.62) {
      take(pick(groundKinds()));
      if (Math.random() < 0.55) take(pick(["kite", "ball", "flag", "drone"]));
      if (Math.random() < 0.7) take(Math.random() < 0.5 ? "crab" : "fries");
      return;
    }
    if (roll < 0.8) {
      take(pick(groundKinds()));
      if (Math.random() < 0.75) take(Math.random() < 0.5 ? "crab" : "fries");
      return;
    }
    const snacks = 1 + ((Math.random() * 2) | 0);
    for (let i = 0; i < snacks; i++) take(Math.random() < 0.45 ? "crab" : "fries");
  }

  function burst(x, y, z, color, n) {
    for (let i = 0; i < n; i++) {
      if (bits.length > 70) bits.shift();
      bits.push({
        x, y, z,
        vx: (Math.random() - 0.5) * 2.2,
        vy: 0.4 + Math.random() * 1.6,
        life: 0.35 + Math.random() * 0.35,
        color,
      });
    }
  }

  function award(kind) {
    if (comboLeft > 0) combo += 1;
    else combo = 1;
    comboLeft = 1.65;
    const base = kind === "golden" ? 50 : kind === "fries" ? 25 : 10;
    const gain = base * combo;
    pickupScore += gain;
    if (kind === "crab") crabs += 1;
    else chips += 1;
    const shout = kind === "crab" ? "SKRAW!" : "MINE!";
    pops.push({ text: combo > 1 ? `${shout} x${combo}` : shout, life: 0.9, x: player.x, y: player.y + 0.85, z: 1.05 });
    if (kind === "crab" || kind === "fries" || kind === "golden") {
      player.loot = kind === "crab" ? "crab" : "fries";
      player.lootT = 1.35;
    }
    if (kind === "golden") {
      player.magnet = 5.2;
      player.inv = 2.5;
      sfx.gold();
      sfx.callout(kind);
      burst(player.x, player.y + 0.8, 1.2, "#f0b429", 10);
    } else if (kind === "fries") {
      sfx.chip();
      sfx.callout(kind);
      burst(player.x, 0.9, 1.1, "#f6d34d", 6);
    } else {
      sfx.crab();
      sfx.callout(kind);
      burst(player.x, 0.2, 1.1, "#e24b3a", 5);
    }
  }

  function diving() {
    return player.y < 0.62;
  }
  function hazardHits(kind) {
    if (player.inv > 0) return false;
    if (GROUND_H.has(kind)) return player.y < 0.78;
    if (AIR_H.has(kind)) return player.y < 2.05;
    return false;
  }
  function canGrab(kind) {
    if (kind === "golden" || player.magnet > 0) return true;
    return diving();
  }
  function update(dt) {
    time += dt;
    wingClock += dt;
    if (shake > 0) shake = Math.max(0, shake - dt);
    if (mode === "over") player.crashT += dt;
    if (player.lootT > 0) {
      player.lootT -= dt;
      if (player.lootT <= 0) player.loot = null;
    }
    if (mode !== "play" || hold) {
      player.flap += dt * (diving() ? 15 : 8);
      if (mode === "menu") player.y = CRUISE + Math.sin(time * 2.2) * 0.08;
      return;
    }
    distance += pace() * dt;
    player.x += (player.lane - player.x) * Math.min(1, dt * 11);
    const bob = Math.sin(time * 2.6) * 0.05;
    let base = CRUISE + bob;
    if (player.diveT > 0) {
      player.diveT -= dt;
      const u = 1 - Math.max(0, player.diveT) / DIVE_DUR;
      base = CRUISE + (0.16 - CRUISE) * Math.sin(Math.min(1, u) * Math.PI);
    } else if (player.climbT > 0) {
      player.climbT -= dt;
      const u = 1 - Math.max(0, player.climbT) / CLIMB_DUR;
      base = CRUISE + (2.35 - CRUISE) * Math.sin(Math.min(1, u) * Math.PI);
    }
    player.vy = (base - player.y) / Math.max(dt, 0.001);
    player.y = base;
    player.flap += dt * (player.diveT > 0 || player.climbT > 0 ? 15 : 8);
    if (player.inv > 0) player.inv -= dt;
    if (player.magnet > 0) player.magnet -= dt;
    if (comboLeft > 0) comboLeft -= dt;

    const ahead = distance + 26;
    while (nextSpawn < ahead) {
      spawnRow(nextSpawn);
      nextSpawn += Math.max(7.1, 12.2 - distance / 70);
    }

    for (let i = ents.length - 1; i >= 0; i--) {
      const e = ents[i];
      e.z = e.zAbs - distance;
      if (player.magnet > 0 && SNACK.has(e.kind) && e.z < 12 && e.z > 0.5) {
        e.x += (player.x - e.x) * Math.min(1, dt * 3.4);
        e.zAbs -= dt * 5;
      }
      if (e.z < -1.2) {
        ents.splice(i, 1);
        continue;
      }
      if (e.resolved) continue;
      const tower = e.kind === "tower";
      if (tower ? (e.z > 1.55 || e.z < 0.5) : (e.z > 1.45 || e.z < 0.62)) continue;
      const ex = e.x + (e.kind === "crab" ? Math.sin(time * 7 + e.zAbs) * 0.12 : 0);
      const reach = tower ? TOWER_W * 0.5 : 0.46;
      if (Math.abs(ex - player.x) > reach) continue;
      const struck = tower ? player.inv <= 0 && player.y < TOWER_TOP : (!SNACK.has(e.kind) && hazardHits(e.kind));
      if (struck) {
        e.resolved = true;
        const names = {
          castle: "A sandcastle caught the dive.",
          towel: "A towel snagged the dive.",
          chair: "A deck chair caught the dive.",
          umbrella: "An umbrella was waiting on the sand.",
          tent: "A beach tent was on the sand.",
          kite: "A kite string crossed the glide.",
          ball: "A beach ball was in the air.",
          tower: "Smacked into the lifeguard tower.",
          flag: "A flagpole stood in the lane.",
          drone: "A drone hovered in the lane.",
          gull: "Another gull had that air.",
        };
        finish(names[e.kind] || "The beach won.");
        return;
      }
    }
    for (let i = ents.length - 1; i >= 0; i--) {
      const e = ents[i];
      if (e.resolved || !SNACK.has(e.kind) || e.z > 1.45 || e.z < 0.62) continue;
      const ex = e.x + (e.kind === "crab" ? Math.sin(time * 7 + e.zAbs) * 0.12 : 0);
      if (Math.abs(ex - player.x) > 0.46) continue;
      if (!canGrab(e.kind)) continue;
      e.resolved = true;
      award(e.kind);
    }

    for (let i = bits.length - 1; i >= 0; i--) {
      const b = bits[i];
      b.life -= dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.vy -= dt * 2;
      if (b.life <= 0) bits.splice(i, 1);
    }
    for (let i = pops.length - 1; i >= 0; i--) {
      pops[i].life -= dt;
      pops[i].y += dt * 0.6;
      if (pops[i].life <= 0) pops.splice(i, 1);
    }
    paintHud();
  }

  function quad(x0, z0, x1, z1, color) {
    const a = proj(x0, 0, z0);
    const b = proj(x1, 0, z0);
    const c = proj(x1, 0, z1);
    const d = proj(x0, 0, z1);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.lineTo(c.sx, c.sy);
    ctx.lineTo(d.sx, d.sy);
    ctx.fill();
  }

  function ready(name) {
    const img = art[name];
    return img && img.complete && img.naturalWidth > 0;
  }
  function drawBackdrop() {
    if (!ready("backdrop")) return false;
    const img = art.backdrop;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const scale = Math.max(w / iw, h / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    const photoHorizon = 0.386;
    let dy = h * 0.33 - photoHorizon * dh;
    if (dy > 0) {
      const cover = h / (ih * (1 - photoHorizon));
      const scale2 = Math.max(scale, cover);
      const dw2 = iw * scale2;
      const dh2 = ih * scale2;
      dy = h * 0.33 - photoHorizon * dh2;
      ctx.drawImage(img, (w - dw2) / 2, dy, dw2, dh2);
      return true;
    }
    ctx.drawImage(img, (w - dw) / 2, dy, dw, dh);
    return true;
  }
  function smooth01(t) {
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return t * t * (3 - 2 * t);
  }
  function buildShoreEdges() {
    if (edgesReady || !ready("tex-ocean") || !ready("tex-wetsand") || !ready("backdrop")) return;
    edgesReady = true;
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const g = probe.getContext("2d", { willReadFrequently: true });
    const photo = art.backdrop;
    const hy = Math.round(photo.naturalHeight * 0.386);
    g.drawImage(photo, Math.round(photo.naturalWidth * 0.14), hy + 6, 10, 10, 0, 0, 1, 1);
    let px = g.getImageData(0, 0, 1, 1).data;
    horizonSea = `rgb(${px[0]},${px[1]},${px[2]})`;
    g.drawImage(photo, Math.round(photo.naturalWidth * 0.7), hy + 36, 10, 10, 0, 0, 1, 1);
    px = g.getImageData(0, 0, 1, 1).data;
    horizonSand = `rgb(${px[0]},${px[1]},${px[2]})`;

    const src = document.createElement("canvas");
    src.width = 256;
    src.height = 96;
    const sg = src.getContext("2d");
    sg.drawImage(art["tex-ocean"], 0, 0, 256, 96);
    sg.globalCompositeOperation = "destination-in";
    const mask = sg.createLinearGradient(0, 0, 256, 0);
    mask.addColorStop(0, "rgba(0,0,0,1)");
    mask.addColorStop(0.2, "rgba(0,0,0,0.72)");
    mask.addColorStop(0.55, "rgba(0,0,0,0.22)");
    mask.addColorStop(1, "rgba(0,0,0,0)");
    sg.fillStyle = mask;
    sg.fillRect(0, 0, 256, 96);
    shoreEdge = document.createElement("canvas");
    shoreEdge.width = 256;
    shoreEdge.height = 96;
    const bg = shoreEdge.getContext("2d");
    bg.filter = "blur(22px)";
    bg.drawImage(src, 0, 0);

    const wetSrc = document.createElement("canvas");
    wetSrc.width = 256;
    wetSrc.height = 96;
    const wg0 = wetSrc.getContext("2d");
    wg0.drawImage(art["tex-wetsand"], 0, 0, 256, 96);
    wg0.globalCompositeOperation = "destination-in";
    const wetMask = wg0.createLinearGradient(0, 0, 256, 0);
    wetMask.addColorStop(0, "rgba(0,0,0,0.85)");
    wetMask.addColorStop(0.35, "rgba(0,0,0,0.45)");
    wetMask.addColorStop(0.7, "rgba(0,0,0,0.12)");
    wetMask.addColorStop(1, "rgba(0,0,0,0)");
    wg0.fillStyle = wetMask;
    wg0.fillRect(0, 0, 256, 96);
    sandEdge = document.createElement("canvas");
    sandEdge.width = 256;
    sandEdge.height = 96;
    const sg2 = sandEdge.getContext("2d");
    sg2.filter = "blur(18px)";
    sg2.drawImage(wetSrc, 0, 0);

    oceanTint = document.createElement("canvas");
    oceanTint.width = 512;
    oceanTint.height = 512;
    const oc = oceanTint.getContext("2d");
    oc.drawImage(art["tex-ocean"], 0, 0);
    oc.globalCompositeOperation = "multiply";
    oc.fillStyle = "rgb(126, 168, 154)";
    oc.fillRect(0, 0, 512, 512);
    oc.globalCompositeOperation = "source-over";
    oc.globalAlpha = 0.28;
    oc.fillStyle = "rgb(28, 96, 94)";
    oc.fillRect(0, 0, 512, 512);
    const shoreLight = oc.createLinearGradient(0, 0, 0, 512);
    shoreLight.addColorStop(0, "rgba(186, 214, 196, 0.2)");
    shoreLight.addColorStop(0.55, "rgba(186, 214, 196, 0.06)");
    shoreLight.addColorStop(1, "rgba(186, 214, 196, 0)");
    oc.fillStyle = shoreLight;
    oc.fillRect(0, 0, 512, 512);
    oc.globalAlpha = 1;

    shallowRamp = document.createElement("canvas");
    shallowRamp.width = 128;
    shallowRamp.height = 4;
    const rc = shallowRamp.getContext("2d");
    const ramp = rc.createLinearGradient(0, 0, 128, 0);
    ramp.addColorStop(0, "rgba(24, 78, 78, 0.42)");
    ramp.addColorStop(0.45, "rgba(46, 118, 114, 0.18)");
    ramp.addColorStop(0.78, "rgba(150, 196, 184, 0.28)");
    ramp.addColorStop(1, "rgba(198, 224, 214, 0.4)");
    rc.fillStyle = ramp;
    rc.fillRect(0, 0, 128, 4);

    wetGloss = document.createElement("canvas");
    wetGloss.width = 16;
    wetGloss.height = 64;
    const wg = wetGloss.getContext("2d");
    const gloss = wg.createLinearGradient(0, 0, 16, 0);
    gloss.addColorStop(0, "rgba(255,255,255,0.38)");
    gloss.addColorStop(0.35, "rgba(236, 228, 210, 0.2)");
    gloss.addColorStop(1, "rgba(255,255,255,0)");
    wg.fillStyle = gloss;
    wg.fillRect(0, 0, 16, 64);
  }
  function washAmount(phase) {
    const u = ((time / 4.2) + phase) % 1;
    return Math.sin(u * Math.PI);
  }
  function shoreAt(z) {
    const zAbs = distance + z;
    const n = Math.sin(zAbs * 0.68) * 0.32 + Math.sin(zAbs * 1.9 + 1.3) * 0.14 + Math.sin(zAbs * 4.6) * 0.055;
    const swash = washAmount(0.05) * (0.28 + 0.16 * Math.sin(zAbs * 0.85));
    return -1.2 + n + swash;
  }
  function dryAt(z) {
    const zAbs = distance + z;
    return shoreAt(z) + 1.05 + Math.sin(zAbs * 0.92 + 2.1) * 0.26 + Math.sin(zAbs * 2.6) * 0.09;
  }
  function fillShoreFade(x0, x1, y, hh, alpha, color) {
    if (!(x1 > x0 + 1) || alpha < 0.01) return;
    const fade = Math.min(46, Math.max(14, (x1 - x0) * 0.24));
    const body = x1 - fade;
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha;
    if (body > x0) ctx.fillRect(x0, y, body - x0, hh);
    for (let i = 0; i < 5; i++) {
      const t = (i + 0.5) / 5;
      ctx.globalAlpha = alpha * (1 - t) * (1 - t);
      ctx.fillRect(body + fade * i / 5, y, fade / 5 + 1, hh);
    }
  }
  function drawPhotoGround() {
    if (!ready("tex-sand") || !ready("tex-wetsand") || !ready("tex-ocean")) return false;
    buildShoreEdges();
    const sand = art["tex-sand"];
    const ocean = art["tex-ocean"];
    const horizonY = h * 0.33;
    const drop = h * 0.86;
    const step = 2;
    const spread = Math.min(w * 0.48, h * 0.52);
    for (let y = Math.ceil(horizonY); y < h; y += step) {
      const u = (y + step * 0.5 - horizonY) / drop;
      if (u < 0.04) continue;
      const z = FOCAL * (1 / u - 1);
      const s = FOCAL / (FOCAL + z);
      const mid = w / 2;
      const edge = shoreAt(z);
      const dry = dryAt(z);
      const xSand0 = mid + (edge - 1.6) * s * spread;
      const xOff = mid + (edge - 1.15) * s * spread;
      const xFeather1 = mid + (edge + 1.25) * s * spread;
      const xWet0 = mid + (edge + 0.05) * s * spread;
      const xWet1 = mid + (dry + 1.15) * s * spread;
      const xRight = mid + 7.2 * s * spread;
      const far = z > 2.2 ? Math.min(1, (z - 2.2) / 8) : 0;
      const src = ((distance * 42 + z * 42 + time * far * 48) % 512 + 512) % 512;
      const srcY = Math.min(508, src | 0);
      if (y < horizonY) continue;
      const seaFade = smooth01((y - horizonY - 5) / (h * 0.38));
      const sandFade = smooth01((y - horizonY - 5) / (h * 0.34));
      const seaImg = oceanTint || ocean;
      if (xRight > xSand0 && sandFade > 0.02) {
        ctx.globalAlpha = sandFade;
        ctx.drawImage(sand, 0, srcY, 512, 4, Math.max(0, xSand0), y, xRight - Math.max(0, xSand0), step);
        ctx.globalAlpha = sandFade * (1 - sandFade);
        ctx.fillStyle = horizonSand;
        ctx.fillRect(Math.max(0, xSand0), y, xRight - Math.max(0, xSand0), step);
      }
      if (xOff > 1 && seaFade > 0.015) {
        const fade = Math.min(42, Math.max(12, xOff * 0.2));
        const body = Math.max(0, xOff - fade);
        ctx.globalAlpha = seaFade;
        if (body > 1) ctx.drawImage(seaImg, 0, srcY, 512 * body / xOff, 4, 0, y, body, step);
        for (let i = 0; i < 5; i++) {
          const t0 = i / 5;
          ctx.globalAlpha = seaFade * (1 - t0) * (1 - t0);
          ctx.drawImage(
            seaImg,
            512 * (body + fade * t0) / xOff,
            srcY,
            512 * fade / xOff / 5,
            4,
            body + fade * t0,
            y,
            fade / 5 + 1,
            step
          );
        }
        fillShoreFade(0, xOff, y, step, seaFade * (1 - seaFade) * 0.95, horizonSea);
        const gap = 0.62;
        const scroll = (distance * 0.28) % gap;
        for (let k = 0; k < 4; k++) {
          const cx = edge - 0.35 - ((k * gap + gap - scroll) % (gap * 4));
          const x0 = mid + (cx - 0.07) * s * spread;
          const x1 = mid + (cx + 0.07) * s * spread;
          if (x1 < 2 || x0 > xOff) continue;
          ctx.globalAlpha = seaFade * 0.2;
          ctx.fillStyle = "rgb(198, 222, 210)";
          ctx.fillRect(Math.max(0, x0), y, Math.min(xOff, x1) - Math.max(0, x0), step);
        }
        if (shallowRamp && xOff > 4) {
          ctx.globalAlpha = seaFade * 0.85;
          ctx.drawImage(shallowRamp, 0, 0, 128, 4, 0, y, xOff, step);
        }
        const swell = smooth01((z - 0.85) / 3.1);
        if (swell > 0.03) {
          const contrast = seaFade * swell * (0.22 + 0.78 * Math.min(1, (y - horizonY) / (h * 0.22)));
          const flap = Math.sin(time * 1.5 + z * 0.33);
          const crest = 0.5 + 0.5 * Math.sin(z * 0.48 - time * (0.42 + far * 0.85) + flap);
          let alpha = 0;
          let tint = "rgb(198, 228, 214)";
          if (crest > 0.64) alpha = (crest - 0.64) * 2.1 * contrast;
          else if (crest < 0.32) {
            alpha = (0.32 - crest) * 1.7 * contrast * 0.85;
            tint = "rgb(12, 62, 68)";
          }
          if (alpha > 0.02) fillShoreFade(0, xOff, y, step, alpha, tint);
        }
      }
      if (shoreEdge && xFeather1 > xSand0) {
        ctx.globalAlpha = Math.min(1, seaFade + 0.15);
        const edgeY = Math.min(80, (srcY * 0.15) | 0);
        ctx.drawImage(shoreEdge, 0, edgeY, 256, 8, Math.max(0, xSand0), y, xFeather1 - Math.max(0, xSand0), step);
      }
      if (sandEdge && xWet1 > xWet0 && sandFade > 0.02) {
        ctx.globalAlpha = sandFade * 0.8;
        const edgeY = Math.min(80, (srcY * 0.15) | 0);
        ctx.drawImage(sandEdge, 0, edgeY, 256, 8, xWet0, y, xWet1 - xWet0, step);
      }
    }
    ctx.globalAlpha = 1;
    drawFarOcean(horizonY);
    ctx.fillStyle = "rgba(206, 228, 220, 0.2)";
    ctx.beginPath();
    let sheet = false;
    for (let i = 0; i < 36; i++) {
      const z = 0.28 + i * 0.42;
      const p = proj(shoreAt(z), 0, z);
      if (p.sy < horizonY + 4) continue;
      if (!sheet) { ctx.moveTo(p.sx, p.sy); sheet = true; }
      else ctx.lineTo(p.sx, p.sy);
    }
    for (let i = 35; i >= 0; i--) {
      const z = 0.28 + i * 0.42;
      const p = proj(shoreAt(z) + 0.34, 0, z);
      if (p.sy < horizonY + 4) continue;
      ctx.lineTo(p.sx, p.sy);
    }
    if (sheet) ctx.fill();
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (let i = 0; i < 16; i++) {
      const z0 = 0.7 + i * 0.72;
      const gate = Math.sin(z0 * 8.6 + 0.4) * 0.5 + 0.5;
      if (gate < 0.42) continue;
      const z1 = z0 + 0.14 + gate * 0.16;
      const drift = Math.sin(time * 1.2 + z0 * 2.6) * 0.025;
      const p0 = proj(shoreAt(z0) + drift, 0, z0);
      const p1 = proj(shoreAt(z1) + drift * 0.4, 0, z1);
      if (p0.sy < horizonY + 10 || p1.sy < horizonY + 10) continue;
      const towardCam = Math.min(1, Math.max(0, (z0 - 0.6) / 3.4));
      const fromHorizon = Math.min(1, (Math.min(p0.sy, p1.sy) - horizonY) / 36);
      const alpha = 0.028 * gate * (0.2 + 0.8 * towardCam) * fromHorizon;
      if (alpha < 0.01) continue;
      const s0 = FOCAL / (FOCAL + z0);
      const wide = (7 + s0 * 18) * (0.6 + gate * 0.45);
      ctx.beginPath();
      ctx.moveTo(p0.sx, p0.sy);
      ctx.lineTo(p1.sx, p1.sy);
      ctx.strokeStyle = `rgba(236, 246, 242, ${alpha * 0.45})`;
      ctx.lineWidth = wide * 2.1;
      ctx.stroke();
      ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
      ctx.lineWidth = wide * 0.55;
      ctx.stroke();
    }
    ctx.restore();
    return true;
  }
  function drawFarOcean(horizonY) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let band = 0; band < 4; band++) {
      const travel = (time * (0.28 + band * 0.035) + band * 0.23) % 1;
      const off = 2.2 * (1 - travel);
      for (let i = 0; i < 16; i++) {
        const z0 = 1.6 + i * 0.95;
        const z1 = z0 + 0.95;
        const flap0 = Math.sin(time * 1.6 + z0 * 0.75 + band * 2.1) * 0.08;
        const flap1 = Math.sin(time * 1.6 + z1 * 0.75 + band * 2.1) * 0.08;
        const p0 = proj(shoreAt(z0) - off + flap0, 0, z0);
        const p1 = proj(shoreAt(z1) - off + flap1, 0, z1);
        if (p0.sy < horizonY + 4 || p1.sy < horizonY + 4) continue;
        if (p0.sx > w + 8 || p1.sx < -8) continue;
        const depth = Math.min(1, (Math.min(p0.sy, p1.sy) - horizonY) / (h * 0.14));
        const offshore = Math.min(1, Math.max(0, (z0 - 2.6) / 3.2));
        const alpha = (0.14 + 0.42 * travel) * depth * offshore;
        if (alpha < 0.03) continue;
        ctx.beginPath();
        ctx.moveTo(p0.sx, p0.sy);
        ctx.lineTo(p1.sx, p1.sy);
        ctx.strokeStyle = `rgba(226, 240, 232, ${alpha})`;
        ctx.lineWidth = (1.1 + travel * 3.6) * (0.28 + depth);
        ctx.stroke();
      }
    }
    for (let i = 0; i < 16; i++) {
      const seed = i * 1.618;
      const travel = (time * (0.18 + (i % 5) * 0.035) + seed) % 1;
      const z = 14.2 - travel * 10.2;
      const off = 0.4 + ((i * 37) % 100) / 100 * 2.15;
      const p = proj(shoreAt(z) - off, 0, z);
      if (p.sy < horizonY + 6 || p.sx < -6 || p.sx > w) continue;
      const depth = Math.min(1, (p.sy - horizonY) / (h * 0.18));
      const tw = Math.max(0, Math.sin(time * (2.1 + (i % 3) * 0.4) + seed * 8));
      const alpha = tw * tw * (0.2 + 0.8 * depth) * 0.85;
      if (alpha < 0.04) continue;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = i % 3 === 0 ? "rgb(255, 250, 232)" : "rgb(220, 238, 230)";
      ctx.beginPath();
      const rx = (1.4 + depth * 7) * (0.4 + tw);
      ctx.ellipse(p.sx, p.sy, rx, Math.max(0.35, rx * 0.26), -0.45, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  function drawGround() {
    const photo = drawBackdrop();
    if (photo && drawPhotoGround()) return;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "#6eb4dc");
    g.addColorStop(0.28, "#f3d7a4");
    g.addColorStop(0.42, "#9fd0ea");
    g.addColorStop(1, "#f6e2b8");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    const sun = proj(2.6, 3.4, 16);
    const sg = ctx.createRadialGradient(sun.sx, sun.sy, 4, sun.sx, sun.sy, 70);
    sg.addColorStop(0, "rgba(255, 248, 220, 0.95)");
    sg.addColorStop(1, "rgba(255, 220, 150, 0)");
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(sun.sx, sun.sy, 70, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(255,255,255,0.72)";
    for (let i = 0; i < 4; i++) {
      const cx = ((i * 280 + time * 18) % (w + 220)) - 80;
      const cy = h * (0.08 + i * 0.045);
      ctx.beginPath();
      ctx.ellipse(cx, cy, 54, 16, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 30, cy + 4, 36, 14, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    const strip = 1.2;
    const shift = distance % strip;
    for (let i = 26; i >= 0; i--) {
      let z0 = i * strip - shift;
      const z1 = z0 + strip;
      if (z1 < 0.2) continue;
      z0 = Math.max(0.18, z0);
      if (z1 <= z0 + 0.04) continue;
      const band = Math.floor((distance + z0) / strip);
      const wet = band % 2 === 0;
      quad(-7, z0, -1.55, z1, wet ? "#18779a" : "#146887");
      quad(-1.55, z0, -0.5, z1, wet ? "#d3ae74" : "#e0bc84");
      quad(-0.5, z0, 0.5, z1, wet ? "#efd3a0" : "#f6e0b4");
      quad(0.5, z0, 1.55, z1, wet ? "#f3d7a6" : "#f8e6c0");
      quad(1.55, z0, 7, z1, wet ? "#e7c98a" : "#f0d59a");
      const foam = Math.sin(time * 2.1 + z0 * 1.4) * 0.06;
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = Math.max(1, proj(0, 0, z0).s * 6);
      ctx.beginPath();
      const p0 = proj(-1.62 + foam, 0, z0);
      const p1 = proj(-1.48 - foam, 0, (z0 + z1) / 2);
      const p2 = proj(-1.6 + foam, 0, z1);
      ctx.moveTo(p0.sx, p0.sy);
      ctx.lineTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
      ctx.stroke();
      if (band % 2 === 0) {
        ctx.strokeStyle = "rgba(160, 110, 50, 0.28)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        const l0 = proj(-0.5, 0, z0);
        const l1 = proj(-0.5, 0, z1);
        const r0 = proj(0.5, 0, z0);
        const r1 = proj(0.5, 0, z1);
        ctx.moveTo(l0.sx, l0.sy);
        ctx.lineTo(l1.sx, l1.sy);
        ctx.moveTo(r0.sx, r0.sy);
        ctx.lineTo(r1.sx, r1.sy);
        ctx.stroke();
      }
    }
  }

  function rounded(x, y, rw, rh, r) {
    const rad = Math.min(r, rw / 2, rh / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + rw, y, x + rw, y + rh, rad);
    ctx.arcTo(x + rw, y + rh, x, y + rh, rad);
    ctx.arcTo(x, y + rh, x, y, rad);
    ctx.arcTo(x, y, x + rw, y, rad);
    ctx.closePath();
  }

  function drawShadow(x, z, scale) {
    const p = proj(x, 0, z);
    ctx.fillStyle = "rgba(80, 50, 20, 0.18)";
    ctx.beginPath();
    ctx.ellipse(p.sx, p.sy, 18 * scale, 6 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawGullShadow(sx, sy, sc, roll, flap) {
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(roll * 0.65);
    ctx.fillStyle = "rgba(36, 26, 16, 0.3)";
    const droop = flap * sc * 0.16;
    ctx.beginPath();
    ctx.ellipse(-sc * 0.62, droop, sc * 0.55, sc * 0.16, -0.35, 0, Math.PI * 2);
    ctx.ellipse(sc * 0.62, droop, sc * 0.55, sc * 0.16, 0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, sc * 0.04, sc * 0.32, sc * 0.22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(sc * 0.04, -sc * 0.24, sc * 0.14, sc * 0.12, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(sc * 0.02, -sc * 0.34);
    ctx.lineTo(sc * 0.1, -sc * 0.5);
    ctx.lineTo(-sc * 0.06, -sc * 0.34);
    ctx.fill();
    ctx.restore();
  }

  function gullEye(cx, cy, r, wide, dead) {
    ctx.fillStyle = "#fffef8";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#243044";
    ctx.lineWidth = Math.max(1.4, r * 0.14);
    ctx.stroke();
    if (dead) {
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.45, cy - r * 0.45);
      ctx.lineTo(cx + r * 0.45, cy + r * 0.45);
      ctx.moveTo(cx + r * 0.45, cy - r * 0.45);
      ctx.lineTo(cx - r * 0.45, cy + r * 0.45);
      ctx.stroke();
      return;
    }
    const jx = Math.sin(time * 10.5 + cx) * r * 0.32;
    const jy = Math.cos(time * 8.2) * r * 0.26;
    ctx.fillStyle = "#1b1b1b";
    ctx.beginPath();
    ctx.arc(cx + jx, cy + jy, r * (wide ? 0.38 : 0.46), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(cx + jx - r * 0.16, cy + jy - r * 0.16, r * 0.16, 0, Math.PI * 2);
    ctx.fill();
  }

  function gullBeak(sc, open) {
    ctx.fillStyle = "#f2b434";
    ctx.beginPath();
    ctx.moveTo(0, -sc * (open ? 1.15 : 0.98));
    ctx.quadraticCurveTo(sc * 0.34, -sc * 0.62, sc * 0.1, -sc * 0.28);
    ctx.lineTo(-sc * 0.1, -sc * 0.28);
    ctx.quadraticCurveTo(-sc * 0.34, -sc * 0.62, 0, -sc * (open ? 1.15 : 0.98));
    ctx.fill();
    ctx.strokeStyle = "#d08920";
    ctx.lineWidth = Math.max(1, sc * 0.035);
    ctx.beginPath();
    ctx.moveTo(-sc * 0.16, -sc * 0.55);
    ctx.quadraticCurveTo(0, -sc * 0.48, sc * 0.16, -sc * 0.55);
    ctx.stroke();
    ctx.fillStyle = "#e23b32";
    ctx.beginPath();
    ctx.arc(sc * 0.02, -sc * 0.7, sc * 0.075, 0, Math.PI * 2);
    ctx.fill();
  }

  function gullSnack(sc) {
    if (!player.loot || player.lootT <= 0 || mode === "over") return;
    if (player.loot === "crab") {
      ctx.fillStyle = "#e24b3a";
      ctx.beginPath();
      ctx.ellipse(sc * 0.02, -sc * 1.15, sc * 0.16, sc * 0.1, 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#b4332c";
      ctx.lineWidth = Math.max(1.2, sc * 0.04);
      ctx.beginPath();
      ctx.moveTo(-sc * 0.08, -sc * 0.95);
      ctx.lineTo(-sc * 0.16, -sc * 0.78);
      ctx.moveTo(sc * 0.1, -sc * 0.95);
      ctx.lineTo(sc * 0.2, -sc * 0.8);
      ctx.stroke();
      return;
    }
    ctx.fillStyle = "#f6d34d";
    for (let i = 0; i < 3; i++) {
      ctx.fillRect(sc * (-0.08 + i * 0.07), -sc * 1.22, sc * 0.045, sc * 0.28);
    }
  }

  function gullSprite() {
    if (!ready("gull-glide")) return null;
    const glide = art["gull-glide"];
    if (mode === "over") return art["gull-down"] || glide;
    const divingNow = (player.diveT > 0 && player.y < CRUISE - 0.28) || (hold && player.y < 0.75);
    if (divingNow && ready("gull-dive")) return art["gull-dive"];
    const bank = player.lane - player.x;
    if (bank > 0.16 && ready("gull-bank-right")) return art["gull-bank-right"];
    if (bank < -0.16 && ready("gull-bank-left")) return art["gull-bank-left"];
    const coast = !(player.diveT > 0 || player.climbT > 0);
    const seq = [0, 0, 0, 1, 0, 0, 2];
    const tick = Math.floor(wingClock * (coast ? 8 : 10)) % seq.length;
    const frame = seq[tick];
    if (frame === 1 && ready("gull-up")) return art["gull-up"];
    if (frame === 2 && ready("gull-down")) return art["gull-down"];
    return glide;
  }
  function drawPhotoBird(x, y, z) {
    const img = gullSprite();
    if (!img) return false;
    const sand = proj(x, 0, z);
    const bodyP = proj(x, y, z);
    const divingSprite = img === art["gull-dive"];
    const closeness = divingSprite ? Math.max(0, Math.min(1, (CRUISE - y) / (CRUISE - 0.16))) : 0;
    const climb = !divingSprite && y > CRUISE ? Math.max(0, Math.min(1, (y - CRUISE) / (2.35 - CRUISE))) : 0;
    const span = gullSpan();
    const up = art["gull-up"];
    let dw;
    let dh;
    if (divingSprite && up && up.naturalWidth) {
      const upHeight = span * (up.naturalHeight / up.naturalWidth);
      dh = upHeight * (1 - closeness * 0.28);
      dw = dh * (img.naturalWidth / img.naturalHeight);
    } else {
      dw = span * (1 + climb * 0.1);
      dh = dw * (img.naturalHeight / img.naturalWidth);
    }
    const lift = Math.min(1.2, 1.05 / (0.55 + y * 0.38));
    const roll = divingSprite ? 0 : (player.lane - player.x) * 0.35;
    ctx.save();
    ctx.translate(sand.sx, sand.sy);
    ctx.rotate(roll);
    ctx.fillStyle = "rgba(40, 28, 16, 0.34)";
    ctx.beginPath();
    ctx.ellipse(0, 0, dw * 0.34 * lift, Math.min(dh, dw * 0.28) * 0.22 * lift, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    const placeX = bodyP.sx + (sand.sx - bodyP.sx) * closeness;
    const placeY = bodyP.sy + (sand.sy - bodyP.sy) * closeness * 0.82;
    ctx.save();
    ctx.translate(placeX, placeY);
    if (mode === "over") ctx.rotate(player.crashT * 4);
    let top = -dh * 0.48;
    if (divingSprite) {
      const overflow = placeY + top + dh - (h - 8);
      if (overflow > 0) top -= overflow;
    }
    ctx.drawImage(img, -dw / 2, top, dw, dh);
    ctx.restore();
    return true;
  }
  function drawBird(x, y, z) {
    if (drawPhotoBird(x, y, z)) return;
    const sand = proj(x, 0, z);
    const bodyP = proj(x, y, z);
    const sc = unit(bodyP.s) * 1.22;
    const flap = Math.sin(player.flap);
    const roll = (player.lane - player.x) * 0.95;
    const crashed = mode === "over";
    const plunging = !crashed && player.y < 0.7 && (mode === "play" || hold);
    const smug = !crashed && player.loot && player.lootT > 0;
    const lift = Math.min(1.35, 1.15 / (0.5 + y * 0.32));
    drawGullShadow(sand.sx, sand.sy, sc * lift, roll, flap);
    ctx.save();
    ctx.translate(bodyP.sx, bodyP.sy);
    const pitch = crashed ? 0 : plunging ? 2.15 : Math.max(-0.28, Math.min(0.22, -player.vy * 0.045));
    ctx.rotate(roll + pitch + (crashed ? player.crashT * 6.5 : 0));
    const stretch = crashed ? 1 : 1 + Math.max(-0.12, flap) * (plunging ? 0.04 : 0.14);
    ctx.scale(plunging ? 0.86 : 1 / stretch, plunging ? 1.18 : stretch);
    const wing = (side) => {
      const tuck = plunging ? 0.42 : 1;
      const tipX = side * sc * (0.55 + 0.75 * tuck);
      const tipY = sc * (plunging ? 0.22 : flap * 0.95);
      ctx.fillStyle = "#b7c3cd";
      ctx.beginPath();
      ctx.moveTo(side * sc * 0.2, sc * 0.02);
      ctx.quadraticCurveTo(side * sc * 0.85 * tuck, tipY - sc * 0.42, tipX, tipY);
      ctx.quadraticCurveTo(side * sc * 0.7 * tuck, tipY + sc * 0.38, side * sc * 0.18, sc * 0.2);
      ctx.fill();
      ctx.fillStyle = "#1c2430";
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(tipX - side * sc * 0.22, tipY + sc * 0.16);
      ctx.lineTo(tipX - side * sc * 0.05, tipY + sc * 0.28);
      ctx.fill();
    };
    wing(-1);
    wing(1);
    ctx.fillStyle = player.inv > 0 && Math.sin(time * 24) > 0 ? "#ffe08a" : "#f7f4ee";
    ctx.beginPath();
    ctx.moveTo(0, sc * 0.12);
    ctx.quadraticCurveTo(-sc * 0.22, sc * 0.42, -sc * 0.08, sc * 0.5);
    ctx.quadraticCurveTo(0, sc * 0.36, sc * 0.08, sc * 0.5);
    ctx.quadraticCurveTo(sc * 0.22, sc * 0.42, 0, sc * 0.12);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, sc * 0.02, sc * (plunging ? 0.34 : 0.4), sc * (plunging ? 0.46 : 0.38), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e7edf2";
    ctx.beginPath();
    ctx.ellipse(0, sc * 0.1, sc * 0.22, sc * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.translate(sc * 0.05, -sc * 0.34);
    ctx.rotate(-0.28 + Math.sin(time * 1.8) * 0.07);
    ctx.fillStyle = "#f7f4ee";
    ctx.beginPath();
    ctx.arc(0, 0, sc * 0.24, 0, Math.PI * 2);
    ctx.fill();
    const wide = plunging || (mode === "menu" && Math.sin(time * 1.4) > 0.9);
    gullEye(-sc * 0.1, -sc * 0.02, sc * (wide ? 0.11 : 0.09), wide, crashed);
    gullEye(sc * 0.1, -sc * 0.04, sc * (wide ? 0.1 : 0.08), wide, crashed);
    if (smug && !plunging) {
      ctx.strokeStyle = "#243044";
      ctx.lineWidth = Math.max(1.4, sc * 0.035);
      ctx.beginPath();
      ctx.arc(0, sc * 0.08, sc * 0.08, 0.2, Math.PI - 0.2);
      ctx.stroke();
    }
    gullBeak(sc, wide && !crashed);
    gullSnack(sc);
    ctx.restore();
    if (!plunging) {
      const swing = flap * sc * 0.12;
      ctx.strokeStyle = "#f08a24";
      ctx.lineWidth = Math.max(2, sc * 0.055);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-sc * 0.12, sc * 0.28);
      ctx.quadraticCurveTo(-sc * 0.2, sc * 0.48, -sc * 0.1, sc * 0.62 + swing);
      ctx.moveTo(sc * 0.1, sc * 0.28);
      ctx.quadraticCurveTo(sc * 0.22, sc * 0.5, sc * 0.14, sc * 0.64 - swing);
      ctx.stroke();
      ctx.fillStyle = "#f08a24";
      ctx.beginPath();
      ctx.ellipse(-sc * 0.1, sc * 0.66 + swing, sc * 0.1, sc * 0.045, 0.4, 0, Math.PI * 2);
      ctx.ellipse(sc * 0.14, sc * 0.68 - swing, sc * 0.1, sc * 0.045, -0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  const shirts = ["#e25b3a", "#0f8f8c", "#f0b429", "#3d6fbf", "#d45d8c", "#ef7d3a"];
  function drawPerson(e) {
    const base = proj(e.x, 0, e.z);
    const sc = unit(base.s);
    const gold = e.kind === "golden";
    ctx.save();
    ctx.translate(base.sx, base.sy);
    ctx.fillStyle = "rgba(80, 50, 20, 0.18)";
    ctx.beginPath();
    ctx.ellipse(0, 0, sc * 0.5, sc * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = shirts[e.hue % shirts.length];
    rounded(-sc * 0.26, -sc * 0.92, sc * 0.52, sc * 0.58, sc * 0.12);
    ctx.fill();
    ctx.fillStyle = "#f3d2b5";
    ctx.beginPath();
    ctx.arc(0, -sc * 1.1, sc * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#243044";
    ctx.fillRect(-sc * 0.09, -sc * 1.14, sc * 0.045, sc * 0.045);
    ctx.fillRect(sc * 0.03, -sc * 1.14, sc * 0.045, sc * 0.045);
    if (e.kind === "head") {
      ctx.restore();
      return;
    }
    if (e.kind === "squirt") {
      ctx.strokeStyle = "rgba(70, 170, 220, 0.9)";
      ctx.lineWidth = Math.max(3, sc * 0.14);
      ctx.beginPath();
      ctx.moveTo(sc * 0.16, -sc * 0.7);
      ctx.quadraticCurveTo(0, -sc * 1.25, 0, -sc * 1.6);
      ctx.stroke();
      ctx.restore();
      return;
    }
    ctx.strokeStyle = "#f3d2b5";
    ctx.lineWidth = Math.max(2, sc * 0.07);
    ctx.beginPath();
    ctx.moveTo(sc * 0.16, -sc * 0.72);
    ctx.lineTo(sc * 0.4, -sc * 1.02);
    ctx.stroke();
    ctx.fillStyle = gold ? "#f0b429" : "#e23d3d";
    ctx.beginPath();
    ctx.moveTo(sc * 0.4, -sc * 1.46);
    ctx.lineTo(sc * 0.22, -sc * 1.02);
    ctx.lineTo(sc * 0.58, -sc * 1.02);
    ctx.fill();
    ctx.fillStyle = gold ? "#fff6c8" : "#f6d34d";
    for (let i = 0; i < 4; i++) {
      ctx.fillRect(sc * (0.26 + i * 0.08), -sc * 1.78, sc * 0.055, sc * 0.36);
    }
    ctx.restore();
  }

  function drawCrab(e) {
    const bob = Math.sin(time * 7 + e.zAbs) * 0.12;
    const x = e.x + bob;
    const p = proj(x, 0.12, e.z);
    const sc = unit(p.s);
    drawShadow(x, e.z, sc * 0.04);
    ctx.strokeStyle = "#b4332c";
    ctx.lineWidth = Math.max(1.5, sc * 0.06);
    ctx.beginPath();
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        ctx.moveTo(p.sx + side * sc * 0.08, p.sy);
        ctx.lineTo(p.sx + side * sc * (0.28 + i * 0.06), p.sy + sc * (0.08 + (i % 2) * 0.08));
      }
    }
    ctx.stroke();
    ctx.fillStyle = "#e24b3a";
    ctx.beginPath();
    ctx.ellipse(p.sx, p.sy, sc * 0.42, sc * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffb4a2";
    ctx.beginPath();
    ctx.arc(p.sx - sc * 0.34, p.sy - sc * 0.08, sc * 0.1, 0, Math.PI * 2);
    ctx.arc(p.sx + sc * 0.34, p.sy - sc * 0.08, sc * 0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#241c18";
    ctx.fillRect(p.sx - sc * 0.1, p.sy - sc * 0.18, sc * 0.05, sc * 0.05);
    ctx.fillRect(p.sx + sc * 0.05, p.sy - sc * 0.18, sc * 0.05, sc * 0.05);
  }

  function drawCastle(e) {
    const base = proj(e.x, 0, e.z);
    const top = proj(e.x, 0.42, e.z);
    const sc = unit(base.s);
    drawShadow(e.x, e.z, sc * 0.05);
    ctx.fillStyle = "#e7c27a";
    ctx.beginPath();
    ctx.moveTo(base.sx - sc * 0.52, base.sy);
    ctx.quadraticCurveTo(base.sx - sc * 0.58, top.sy + sc * 0.08, base.sx - sc * 0.2, top.sy);
    ctx.lineTo(base.sx - sc * 0.2, top.sy - sc * 0.16);
    ctx.lineTo(base.sx - sc * 0.06, top.sy - sc * 0.04);
    ctx.lineTo(base.sx - sc * 0.06, top.sy - sc * 0.24);
    ctx.lineTo(base.sx + sc * 0.08, top.sy - sc * 0.04);
    ctx.lineTo(base.sx + sc * 0.08, top.sy - sc * 0.16);
    ctx.lineTo(base.sx + sc * 0.22, top.sy);
    ctx.quadraticCurveTo(base.sx + sc * 0.58, top.sy + sc * 0.08, base.sx + sc * 0.52, base.sy);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#c9a15c";
    ctx.beginPath();
    ctx.ellipse(base.sx, base.sy, sc * 0.1, sc * 0.16, 0, Math.PI, 0, true);
    ctx.fill();
    ctx.strokeStyle = "#8d6a45";
    ctx.lineWidth = Math.max(1, sc * 0.03);
    ctx.beginPath();
    ctx.moveTo(base.sx, top.sy - sc * 0.24);
    ctx.lineTo(base.sx, top.sy - sc * 0.46);
    ctx.stroke();
    ctx.fillStyle = "#d4534a";
    ctx.beginPath();
    ctx.moveTo(base.sx, top.sy - sc * 0.46);
    ctx.lineTo(base.sx + sc * 0.16, top.sy - sc * 0.38);
    ctx.lineTo(base.sx, top.sy - sc * 0.3);
    ctx.fill();
  }

  function drawUmbrella(e) {
    const foot = proj(e.x, 0, e.z);
    const cap = proj(e.x, 1.35, e.z);
    const sc = unit(cap.s);
    ctx.strokeStyle = "#8d6a45";
    ctx.lineWidth = Math.max(2, sc * 0.07);
    ctx.beginPath();
    ctx.moveTo(foot.sx, foot.sy);
    ctx.lineTo(cap.sx, cap.sy);
    ctx.stroke();
    const stripes = ["#e25b3a", "#fff8ec", "#0f6f8c"];
    ctx.fillStyle = stripes[e.hue % 3];
    ctx.beginPath();
    ctx.ellipse(cap.sx, cap.sy, sc * 0.7, sc * 0.26, 0, Math.PI, 0, true);
    ctx.fill();
    ctx.fillStyle = stripes[(e.hue + 1) % 3];
    ctx.beginPath();
    ctx.ellipse(cap.sx, cap.sy + sc * 0.02, sc * 0.42, sc * 0.15, 0, Math.PI, 0, true);
    ctx.fill();
  }

  function drawFrisbee(e) {
    const p = proj(e.x, 1.2, e.z);
    const sc = unit(p.s);
    ctx.fillStyle = "#f7f4ee";
    ctx.beginPath();
    ctx.ellipse(p.sx, p.sy, sc * 0.42, sc * 0.14, time + e.zAbs, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#e25b3a";
    ctx.lineWidth = Math.max(1.5, sc * 0.05);
    ctx.stroke();
  }

  function drawKite(e) {
    const bob = Math.sin(time * 1.3 + e.zAbs) * 0.1;
    const p = proj(e.x, 1.55 + bob, e.z);
    const sc = unit(p.s);
    ctx.fillStyle = e.hue % 2 ? "#f0b429" : "#d45d8c";
    ctx.beginPath();
    ctx.moveTo(p.sx, p.sy - sc * 0.34);
    ctx.lineTo(p.sx + sc * 0.26, p.sy);
    ctx.lineTo(p.sx, p.sy + sc * 0.34);
    ctx.lineTo(p.sx - sc * 0.26, p.sy);
    ctx.fill();
    ctx.strokeStyle = e.hue % 2 ? "#d45d8c" : "#3d6fbf";
    ctx.lineWidth = Math.max(1.5, sc * 0.045);
    ctx.beginPath();
    ctx.moveTo(p.sx, p.sy + sc * 0.34);
    for (let i = 1; i <= 4; i++) {
      ctx.lineTo(p.sx + Math.sin(time * 3 + i + e.zAbs) * sc * 0.1, p.sy + sc * (0.34 + i * 0.14));
    }
    ctx.stroke();
  }

  function drawGolden(e) {
    const p = proj(e.x, 1.55 + Math.sin(time * 4 + e.zAbs) * 0.08, e.z);
    const sc = unit(p.s);
    ctx.fillStyle = "rgba(240, 180, 41, 0.28)";
    ctx.beginPath();
    ctx.arc(p.sx, p.sy - sc * 0.2, sc * 0.55, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f0b429";
    ctx.beginPath();
    ctx.moveTo(p.sx, p.sy - sc * 0.36);
    ctx.lineTo(p.sx - sc * 0.16, p.sy + sc * 0.06);
    ctx.lineTo(p.sx + sc * 0.16, p.sy + sc * 0.06);
    ctx.fill();
    ctx.fillStyle = "#fff6c8";
    for (let i = 0; i < 3; i++) ctx.fillRect(p.sx + (i - 1) * sc * 0.09, p.sy - sc * 0.62, sc * 0.05, sc * 0.3);
  }
  function drawBall(e) {
    const p = proj(e.x, 1.6, e.z);
    const sc = unit(p.s);
    ctx.fillStyle = "#fff8ec";
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, sc * 0.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = e.hue % 2 ? "#e25b3a" : "#0f6f8c";
    ctx.lineWidth = Math.max(1.5, sc * 0.05);
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, sc * 0.28, 0.4, Math.PI - 0.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, sc * 0.28, Math.PI + 0.3, Math.PI * 2 - 0.3);
    ctx.stroke();
  }
  function gullSpan() {
    return Math.min(w * 0.74, h * 0.42) * 0.78;
  }
  function flightScale(z) {
    const here = FOCAL / (FOCAL + Math.max(0.12, z));
    const play = FOCAL / (FOCAL + PLAYER_Z);
    return here / play;
  }
  function laneShadow(x, z) {
    const foot = proj(x, 0, z);
    const rx = Math.max(6, gullSpan() * 0.34 * flightScale(z));
    ctx.fillStyle = "rgba(40, 28, 16, 0.3)";
    ctx.beginPath();
    ctx.ellipse(foot.sx, foot.sy, rx, Math.max(2.5, rx * 0.28), 0, 0, Math.PI * 2);
    ctx.fill();
    return foot;
  }
  function drawAirPhoto(e, name, rel, bobY, spin, bobX) {
    if (!ready(name)) return false;
    const img = art[name];
    const flight = proj(e.x + (bobX || 0), CRUISE + (bobY || 0), e.z);
    const dw = gullSpan() * flightScale(e.z) * rel;
    const dh = dw * (img.naturalHeight / img.naturalWidth);
    laneShadow(e.x, e.z);
    ctx.save();
    ctx.translate(flight.sx, flight.sy);
    if (spin) ctx.rotate(spin);
    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
    return true;
  }
  const FLAP_FRAMES = ["gull-glide", "gull-glide", "gull-glide", "gull-up", "gull-glide", "gull-glide", "gull-down"];
  const gullTint = {};
  function darkerGull(name) {
    if (gullTint[name]) return gullTint[name];
    const src = art[name];
    if (!src || !src.naturalWidth) return null;
    const c = document.createElement("canvas");
    c.width = src.naturalWidth;
    c.height = src.naturalHeight;
    const g = c.getContext("2d");
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = "source-atop";
    g.fillStyle = "rgba(28, 40, 54, 0.4)";
    g.fillRect(0, 0, c.width, c.height);
    gullTint[name] = c;
    return c;
  }
  function drawFlapGull(e) {
    const phase = (Math.abs(Math.sin(e.zAbs * 2.7)) * FLAP_FRAMES.length) | 0;
    const tick = (Math.floor(wingClock * 8) + phase) % FLAP_FRAMES.length;
    const name = ready(FLAP_FRAMES[tick]) ? FLAP_FRAMES[tick] : "gull-glide";
    if (!ready(name)) return false;
    const img = darkerGull(name) || art[name];
    const flight = proj(e.x, CRUISE + Math.sin(time * 1.5 + e.zAbs) * 0.05, e.z);
    const dw = gullSpan() * flightScale(e.z);
    const dh = dw * (img.height / img.width);
    laneShadow(e.x, e.z);
    ctx.drawImage(img, flight.sx - dw / 2, flight.sy - dh / 2, dw, dh);
    return true;
  }
  function drawRootedAir(e, name) {
    if (!ready(name)) return false;
    const img = art[name];
    const box = spriteMetrics(img);
    const foot = proj(e.x, 0, e.z);
    const flight = proj(e.x, CRUISE, e.z);
    const contentH = Math.max(1, box.bottom - box.top + 1);
    const dhVis = Math.max(18, foot.sy - flight.sy);
    const scale = dhVis / contentH;
    const baseW = Math.max(6, (box.baseRight - box.baseLeft + 1) * scale);
    groundShadow(foot.sx, foot.sy, baseW, 0.3);
    ctx.drawImage(img, foot.sx - box.cx * scale, foot.sy - box.bottom * scale, box.w * scale, box.h * scale);
    return true;
  }
  function drawFlag(e) {
    const foot = proj(e.x, 0, e.z);
    const top = proj(e.x, CRUISE, e.z);
    const sc = unit(top.s);
    ctx.strokeStyle = "#8d6a45";
    ctx.lineWidth = Math.max(2, sc * 0.08);
    ctx.beginPath();
    ctx.moveTo(foot.sx, foot.sy);
    ctx.lineTo(top.sx, top.sy);
    ctx.stroke();
    ctx.fillStyle = "#e25b3a";
    ctx.beginPath();
    ctx.moveTo(top.sx, top.sy);
    ctx.lineTo(top.sx + sc * 0.5, top.sy + sc * 0.14);
    ctx.lineTo(top.sx, top.sy + sc * 0.3);
    ctx.fill();
  }
  function drawDrone(e) {
    const p = proj(e.x, CRUISE + Math.sin(time * 2 + e.zAbs) * 0.05, e.z);
    const sc = gullSpan() * flightScale(e.z) * 0.62;
    laneShadow(e.x, e.z);
    ctx.strokeStyle = "#4a5560";
    ctx.lineWidth = Math.max(1.5, sc * 0.04);
    ctx.beginPath();
    ctx.moveTo(p.sx - sc * 0.38, p.sy);
    ctx.lineTo(p.sx + sc * 0.38, p.sy);
    ctx.moveTo(p.sx, p.sy - sc * 0.22);
    ctx.lineTo(p.sx, p.sy + sc * 0.22);
    ctx.stroke();
    ctx.fillStyle = "#8b97a3";
    for (const [dx, dy] of [[-0.38, 0], [0.38, 0], [0, -0.22], [0, 0.22]]) {
      ctx.beginPath();
      ctx.ellipse(p.sx + dx * sc, p.sy + dy * sc, sc * 0.14, sc * 0.05, time * 10, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#243044";
    ctx.beginPath();
    ctx.ellipse(p.sx, p.sy, sc * 0.09, sc * 0.06, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  function drawOtherGull(e) {
    if (ready("gull-glide")) {
      const p = proj(e.x, 1.5, e.z);
      const img = art["gull-glide"];
      const dw = unit(p.s) * 2.4;
      const dh = dw * img.naturalHeight / img.naturalWidth;
      ctx.drawImage(img, p.sx - dw / 2, p.sy - dh / 2, dw, dh);
      return;
    }
    const p = proj(e.x, 1.5, e.z);
    const sc = unit(p.s) * 0.72;
    const flap = Math.sin(time * 9 + e.zAbs);
    ctx.fillStyle = "#f4f1ea";
    const wing = (side) => {
      ctx.beginPath();
      ctx.moveTo(p.sx, p.sy);
      ctx.quadraticCurveTo(p.sx + side * sc * 0.55, p.sy - sc * (0.15 + flap * 0.45), p.sx + side * sc * 1.05, p.sy + sc * 0.05);
      ctx.quadraticCurveTo(p.sx + side * sc * 0.45, p.sy + sc * 0.18, p.sx, p.sy + sc * 0.06);
      ctx.fill();
    };
    wing(-1);
    wing(1);
    ctx.beginPath();
    ctx.ellipse(p.sx, p.sy, sc * 0.16, sc * 0.22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f0b429";
    ctx.beginPath();
    ctx.moveTo(p.sx, p.sy - sc * 0.28);
    ctx.lineTo(p.sx - sc * 0.06, p.sy - sc * 0.12);
    ctx.lineTo(p.sx + sc * 0.06, p.sy - sc * 0.12);
    ctx.fill();
  }
  const spriteBox = new WeakMap();
  function spriteMetrics(img) {
    const cached = spriteBox.get(img);
    if (cached) return cached;
    const w0 = img.naturalWidth;
    const h0 = img.naturalHeight;
    const c = document.createElement("canvas");
    c.width = w0;
    c.height = h0;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const data = g.getImageData(0, 0, w0, h0).data;
    let top = h0;
    let bottom = -1;
    let left = w0;
    let right = -1;
    for (let y = 0; y < h0; y++) {
      for (let x = 0; x < w0; x++) {
        if (data[(y * w0 + x) * 4 + 3] > 48) {
          if (y < top) top = y;
          if (y > bottom) bottom = y;
          if (x < left) left = x;
          if (x > right) right = x;
        }
      }
    }
    if (bottom < 0) {
      top = 0;
      bottom = h0 - 1;
      left = 0;
      right = w0 - 1;
    }
    const spanFrom = (y0) => {
      let baseLeft = w0;
      let baseRight = -1;
      for (let y = y0; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          if (data[(y * w0 + x) * 4 + 3] > 48) {
            if (x < baseLeft) baseLeft = x;
            if (x > baseRight) baseRight = x;
          }
        }
      }
      return [baseLeft, baseRight];
    };
    const narrowTop = Math.max(0, bottom - Math.max(2, Math.round(h0 * 0.08)) + 1);
    let [baseLeft, baseRight] = spanFrom(narrowTop);
    const contentW = Math.max(1, right - left + 1);
    let wideTop = narrowTop;
    let [wideLeft, wideRight] = [baseLeft, baseRight];
    const floor = Math.max(top, bottom - Math.round(h0 * 0.22));
    while (wideRight - wideLeft < contentW * 0.5 && wideTop > floor) {
      wideTop -= Math.max(1, Math.round(h0 * 0.02));
      [wideLeft, wideRight] = spanFrom(wideTop);
    }
    if (baseRight < 0) {
      baseLeft = left;
      baseRight = right;
    }
    if (wideRight < 0) {
      wideLeft = baseLeft;
      wideRight = baseRight;
    }
    const contentH = Math.max(1, bottom - top + 1);
    const yA = top + Math.round(contentH * 0.12);
    const yB = top + Math.round(contentH * 0.28);
    let shoulder = Math.max(1, baseRight - baseLeft + 1);
    for (let y = yA; y <= yB; y++) {
      let rowL = w0;
      let rowR = -1;
      for (let x = left; x <= right; x++) {
        if (data[(y * w0 + x) * 4 + 3] > 48) {
          if (x < rowL) rowL = x;
          if (x > rowR) rowR = x;
        }
      }
      if (rowR >= rowL) shoulder = Math.max(shoulder, rowR - rowL + 1);
    }
    const wideSpan = Math.max(1, wideRight - wideLeft + 1);
    const narrowSpan = Math.max(1, baseRight - baseLeft + 1);
    let contactY = bottom;
    if (narrowSpan < wideSpan * 0.2) {
      let accL = w0;
      let accR = -1;
      for (let y = bottom; y >= wideTop; y--) {
        for (let x = left; x <= right; x++) {
          if (data[(y * w0 + x) * 4 + 3] > 48) {
            if (x < accL) accL = x;
            if (x > accR) accR = x;
          }
        }
        if (accR >= accL && accR - accL + 1 >= wideSpan * 0.7) {
          contactY = y;
          break;
        }
      }
    }
    const box = {
      w: w0,
      h: h0,
      top,
      bottom,
      cx: (baseLeft + baseRight) / 2,
      baseLeft,
      baseRight,
      wideCx: (wideLeft + wideRight) / 2,
      wideLeft,
      wideRight,
      shoulder,
      contactY,
    };
    spriteBox.set(img, box);
    return box;
  }
  function groundShadow(sx, sy, baseW, alpha) {
    const rx = Math.max(8, baseW * 0.5);
    const ry = Math.max(3, rx * 0.22);
    ctx.fillStyle = `rgba(40, 28, 16, ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  function drawCanopyShadow(e, name, opt) {
    if (!ready(name)) return false;
    const img = art[name];
    const foot = proj(e.x + (opt.bobX || 0), 0, e.z);
    const dh = unit(foot.s) * opt.h;
    const dw = dh * (img.naturalWidth / img.naturalHeight);
    ctx.fillStyle = "rgba(40, 28, 16, 0.26)";
    ctx.beginPath();
    ctx.ellipse(foot.sx, foot.sy, dw * 0.36, Math.max(3, dh * 0.065), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.drawImage(img, foot.sx - dw / 2, foot.sy - dh, dw, dh);
    return true;
  }
  function drawCutout(e, name, opt) {
    if (!ready(name)) return false;
    const img = art[name];
    const bobX = opt.bobX || 0;
    const bobY = opt.bobY || 0;
    const air = opt.air || 0;
    const p = proj(e.x + bobX, air + bobY, e.z);
    if (air) {
      const dh = unit(p.s) * opt.h;
      const dw = dh * (img.naturalWidth / img.naturalHeight);
      ctx.save();
      ctx.translate(p.sx, p.sy);
      if (opt.spin) ctx.rotate(opt.spin);
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
      return true;
    }
    const box = spriteMetrics(img);
    const contentH = Math.max(1, box.bottom - box.top + 1);
    const foot = proj(e.x + bobX, 0, e.z);
    const dhVis = unit(foot.s) * opt.h;
    const scale = dhVis / contentH;
    const spanL = opt.wide ? box.wideLeft : box.baseLeft;
    const spanR = opt.wide ? box.wideRight : box.baseRight;
    const anchor = opt.wide ? box.wideCx : box.cx;
    const baseW = opt.shoulders ? Math.max(6, box.shoulder * scale) : Math.max(6, (spanR - spanL + 1) * scale);
    const contactY = opt.wide ? box.contactY : box.bottom;
    if (opt.shadow || opt.contact) groundShadow(foot.sx, foot.sy - (box.bottom - contactY) * scale, baseW, opt.contact ? 0.16 : 0.3);
    ctx.drawImage(img, foot.sx - anchor * scale, foot.sy - box.bottom * scale, box.w * scale, box.h * scale);
    return true;
  }
  function drawTower(e) {
    if (!ready("lifeguard-tower")) return false;
    const img = art["lifeguard-tower"];
    const foot = proj(e.x, 0, e.z);
    const crown = proj(e.x, TOWER_TOP, e.z);
    const s = FOCAL / (FOCAL + Math.max(0.12, e.z));
    const spread = Math.min(w * 0.48, h * 0.52);
    const dw = TOWER_W * s * spread;
    const dh = Math.max(8, foot.sy - crown.sy);
    groundShadow(foot.sx, foot.sy, dw, 0.3);
    ctx.drawImage(img, foot.sx - dw / 2, crown.sy, dw, dh);
    return true;
  }
  function drawEntity(e) {
    const crabBob = Math.sin(time * 7 + e.zAbs) * 0.12;
    if (e.kind === "crab" && drawCutout(e, "crab", { h: 0.93, shadow: true, bobX: crabBob })) return;
    if (e.kind === "fries") {
      if (!e.sprite) e.sprite = chipSprite();
      if (e.sprite && drawCutout(e, e.sprite, { h: PERSON_H, shadow: true, shoulders: true })) return;
    }
    if (e.kind === "kite") {
      const bobY = Math.sin(time * 1.3 + e.zAbs) * 0.06;
      const flight = proj(e.x, CRUISE + bobY, e.z);
      const foot = proj(e.x, 0, e.z);
      ctx.strokeStyle = "rgba(62, 48, 36, 0.45)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(foot.sx, foot.sy);
      ctx.quadraticCurveTo((foot.sx + flight.sx) * 0.5 + Math.sin(time * 1.4 + e.zAbs) * 8, (foot.sy + flight.sy) * 0.5, flight.sx, flight.sy);
      ctx.stroke();
      if (drawAirPhoto(e, "kite", 0.82, bobY, Math.sin(time * 0.7 + e.zAbs) * 0.04)) return;
    }
    if ((e.kind === "ball" || e.kind === "frisbee") && drawAirPhoto(e, "beach-ball", 0.58, Math.sin(time * 2 + e.zAbs) * 0.05, time * 0.6 + e.zAbs)) return;
    if (e.kind === "flag" && drawRootedAir(e, "flag")) return;
    if ((e.kind === "towel" || e.kind === "deco-towel") && drawCutout(e, "beach-towel", { h: 0.78, contact: true, wide: true })) return;
    if (e.kind === "tower" && drawTower(e)) return;
    if (e.kind === "gull" && drawFlapGull(e)) return;
    if (e.kind === "crab") drawCrab(e);
    else if (e.kind === "fries" || e.kind === "squirt") drawPerson(e);
    else if (e.kind === "golden") drawGolden(e);
    else if (e.kind === "castle" && drawCutout(e, "sand-castle", { h: PERSON_H * 0.4, shadow: true, wide: true })) return;
    else if (e.kind === "castle") drawCastle(e);
    else if (e.kind === "chair" && drawCutout(e, "beach-chair", { h: PERSON_H * 0.5, shadow: true, wide: true })) return;
    else if (e.kind === "tent" && drawCutout(e, "beach-tent", { h: PERSON_H * 1.1, shadow: true, wide: true })) return;
    else if ((e.kind === "umbrella" || e.kind === "deco-brolly") && drawCanopyShadow(e, "sun-umbrella", { h: PERSON_H * 1.3 })) return;
    else if (e.kind === "umbrella" || e.kind === "deco-brolly") drawUmbrella(e);
    else if (e.kind === "frisbee" || e.kind === "ball") drawBall(e);
    else if (e.kind === "kite") drawKite(e);
    else if (e.kind === "flag") drawFlag(e);
    else if (e.kind === "drone") drawDrone(e);
    else if (e.kind === "gull") drawOtherGull(e);
  }

  function fillDeco() {
    const step = 6;
    const base = Math.floor(distance / step) * step;
    for (let i = 0; i < deco.length; i++) {
      const zAbs = base + i * step + 2;
      const n = Math.abs(Math.sin(zAbs * 17.13));
      deco[i].kind = n > 0.55 ? "deco-brolly" : "deco-towel";
      deco[i].x = 2.15 + (n * 0.9);
      deco[i].z = zAbs - distance;
      deco[i].zAbs = zAbs;
      deco[i].hue = (n * 5) | 0;
    }
  }

  function draw() {
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    if (shake > 0) ctx.translate((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 8);
    drawGround();
    fillDeco();
    const list = deco.filter((d) => d.z > 0.4 && d.z < 24);
    for (const e of ents) if (e.z > -0.2) list.push(e);
    list.push({ kind: "bird", z: PLAYER_Z, x: player.x });
    list.sort((a, b) => b.z - a.z);
    for (const item of list) {
      if (item.kind === "bird") {
        const birdY = mode === "over" ? Math.max(0.15, 1.15 - player.crashT * 1.1) : player.y;
        drawBird(player.x, birdY, 0.92);
      } else drawEntity(item);
    }
    for (const b of bits) {
      const p = proj(b.x, Math.max(0, b.y), b.z);
      ctx.save();
      ctx.globalAlpha = Math.max(0, b.life);
      ctx.translate(p.sx, p.sy);
      ctx.rotate((b.spin || 0) + time * 4);
      ctx.fillStyle = b.color;
      if (b.feather) {
        ctx.beginPath();
        ctx.ellipse(0, 0, 7, 3, 0, 0, Math.PI * 2);
        ctx.fill();
      } else ctx.fillRect(-2, -2, 4, 4);
      ctx.restore();
    }
    ctx.textAlign = "center";
    for (const pop of pops) {
      const p = proj(pop.x, pop.y, pop.z);
      ctx.globalAlpha = Math.max(0, pop.life);
      ctx.font = pop.text.includes("!") ? "800 22px Georgia, serif" : "700 16px Georgia, serif";
      ctx.fillStyle = "#e25b3a";
      ctx.fillText(pop.text, p.sx, p.sy);
      ctx.globalAlpha = 1;
    }
    if (mode === "menu" && Math.sin(time * 1.35) > 0.93) {
      const squawk = proj(player.x + 0.35, player.y + 0.35, 0.92);
      ctx.font = "800 18px Georgia, serif";
      ctx.fillStyle = "#e25b3a";
      ctx.fillText("skraw", squawk.sx, squawk.sy);
    }
    if (player.magnet > 0 && mode === "play") {
      ctx.fillStyle = "rgba(240, 180, 41, 0.18)";
      ctx.beginPath();
      ctx.arc(w / 2, h * 0.72, Math.min(w, h) * 0.18, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function climb() {
    if (mode !== "play") return;
    if (player.climbT > 0.05 || player.diveT > 0.05) return;
    player.climbT = CLIMB_DUR;
    sfx.flap();
  }
  function dive() {
    if (mode !== "play") return;
    if (player.diveT > 0.05 || player.climbT > 0.05) return;
    player.diveT = DIVE_DUR;
    sfx.flap();
  }
  function steer(dir) {
    if (mode !== "play") return;
    player.lane = Math.max(-1, Math.min(1, player.lane + dir));
    sfx.lane();
  }

  function onKey(event) {
    const key = event.key;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(key)) event.preventDefault();
    if (event.repeat) return;
    if (mode === "menu" && (key === "Enter" || key === " ")) { begin(); return; }
    if (mode === "over" && (key === "Enter" || key === " ")) { begin(); return; }
    if (mode === "pause" && (key === "Enter" || key === " ")) { resume(); return; }
    if (key === "ArrowLeft" || key === "a" || key === "A") steer(-1);
    else if (key === "ArrowRight" || key === "d" || key === "D") steer(1);
    else if (key === "ArrowUp" || key === "w" || key === "W") climb();
    else if (key === "ArrowDown" || key === "s" || key === "S") dive();
  }

  let touch = null;
  function onTouchStart(event) {
    if (event.target.closest("button, a")) return;
    const t = event.changedTouches[0];
    touch = { x: t.clientX, y: t.clientY };
  }
  function onTouchEnd(event) {
    if (!touch) return;
    const t = event.changedTouches[0];
    const dx = t.clientX - touch.x;
    const dy = t.clientY - touch.y;
    touch = null;
    if (Math.hypot(dx, dy) < 28) return;
    if (Math.abs(dx) > Math.abs(dy)) steer(dx > 0 ? 1 : -1);
    else if (dy < 0) climb();
    else dive();
  }

  function resume() {
    if (mode !== "pause") return;
    mode = "play";
    show("hud");
  }
  function onHide() {
    if (document.hidden && mode === "play") {
      mode = "pause";
      show("paused");
    }
  }

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.034, (now - last) / 1000);
    last = now;
    update(dt);
    draw();
    requestAnimationFrame(frame);
  }

  function voiceExt() {
    const probe = document.createElement("audio");
    if (probe.canPlayType('audio/ogg; codecs="vorbis"')) return "ogg";
    if (probe.canPlayType("audio/mp4")) return "m4a";
    return "mp3";
  }
  function loadVoices() {
    const a = ac();
    if (!a) return;
    const ext = voiceExt();
    const stamp = window.SG_VERSION || "";
    for (const name of [...VOICE_LINES.crab, ...VOICE_LINES.chip, ...VOICE_LINES.mine]) {
      fetch(`assets/${name}.${ext}?v=${stamp}`)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((raw) => (raw ? a.decodeAudioData(raw) : null))
        .then((buf) => { if (buf) voiceBufs[name] = buf; })
        .catch(() => {});
    }
  }

  function boot() {
    resize();
    try { soundOn = localStorage.getItem(SOUND_KEY) === "1"; } catch (err) { soundOn = false; }
    setSound(soundOn);
    $("mute").addEventListener("click", () => setSound(!soundOn));
    $("play").addEventListener("click", begin);
    $("retry").addEventListener("click", begin);
    $("resume").addEventListener("click", resume);
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", onKey);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchmove", (event) => event.preventDefault(), { passive: false });
    document.addEventListener("visibilitychange", onHide);
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    const stamp = window.SG_VERSION || "";
    for (const name of ART_NAMES) {
      const img = new Image();
      img.onload = () => { art[name] = img; paintPlay(); };
      img.onerror = () => { art[name] = null; paintPlay(); };
      img.src = `assets/${name}.webp?v=${stamp}`;
    }
    paintPlay();
    openMenu();
    loadVoices();
    requestAnimationFrame(frame);

    window.__seagle = {
      begin,
      finish,
      async measureAudio() {
        const rate = 44100;
        const out = {};
        for (const name of SOUND_NAMES) {
          const off = new OfflineAudioContext(1, rate * 2, rate);
          const dest = createOutput(off, off.destination);
          scheduleSound(name, off, dest, 0.05);
          const buf = await off.startRendering();
          const data = buf.getChannelData(0);
          let peak = 0;
          let maxJump = 0;
          for (let i = 1; i < data.length; i++) {
            const amp = Math.abs(data[i]);
            if (amp > peak) peak = amp;
            const jump = Math.abs(data[i] - data[i - 1]);
            if (jump > maxJump) maxJump = jump;
          }
          out[name] = { peak, maxJump };
        }
        return out;
      },
      state: () => ({
        mode, distance, score: total(), lane: player.lane, x: player.x, y: player.y,
        dive: player.diveT, climb: player.climbT,
        crabs, chips, inv: player.inv, magnet: player.magnet, ents: ents.length,
      }),
      release() { hold = false; },
      pose(list, stats) {
        resetRun();
        if (stats) {
          distance = stats.distance || 0;
          pickupScore = stats.pickup || 0;
          crabs = stats.crabs || 0;
          chips = stats.chips || 0;
        }
        for (const item of list) ents.push({ ...item, resolved: false, hue: item.hue || 1, zAbs: distance + item.z });
        if (stats && stats.y != null) player.y = stats.y;
        if (stats && stats.climb) player.climbT = stats.climb;
        if (stats && stats.dive) player.diveT = stats.dive;
        if (stats && stats.x != null) player.x = stats.x;
        if (stats && stats.lane != null) player.lane = stats.lane;
        if (stats && stats.loot) {
          player.loot = stats.loot;
          player.lootT = 1.2;
        }
        if (stats && stats.shout) {
          pops.push({ text: stats.shout, life: 1, x: player.x, y: (stats.y || CRUISE) + 0.7, z: 1 });
        }
        hold = true;
        mode = "play";
        show("hud");
        paintHud();
      },
      over(stats) {
        resetRun();
        mode = "play";
        distance = stats.distance;
        pickupScore = stats.pickup;
        crabs = stats.crabs;
        chips = stats.chips;
        finish(stats.reason);
      },
    };
  }

  boot();
})();
