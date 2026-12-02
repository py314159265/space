(function () {
  const COLS = "ABCDEFGHIJ";
  const FLEET = [
    { id: "carrier", name: "Carrier", len: 5 },
    { id: "battleship", name: "Battleship", len: 4 },
    { id: "cruiser", name: "Cruiser", len: 3 },
    { id: "submarine", name: "Submarine", len: 3 },
    { id: "destroyer", name: "Destroyer", len: 2 },
  ];
  const STORE = "battleship-seat";
  const $ = (id) => document.getElementById(id);

  const state = {
    socket: null,
    table: "",
    passcode: "",
    token: "",
    view: null,
    cursor: { primed: false, seen: 0 },
    left: false,
    awayTimer: 0,
    phaseSeen: "",
    draft: [],
    active: "carrier",
    across: true,
    aim: "",
  };

  function workerBase() {
    const host = location.hostname;
    if (host === "localhost" || host === "127.0.0.1") return "http://127.0.0.1:8787";
    return window.BATTLESHIP_WORKER;
  }

  async function tableKey(name) {
    const text = name.trim().replace(/\s+/g, " ").slice(0, 24).toLowerCase();
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function loadSeat() {
    try { return JSON.parse(localStorage.getItem(STORE) || "null"); } catch (err) { return null; }
  }
  function saveSeat() {
    localStorage.setItem(STORE, JSON.stringify({
      table: state.table,
      passcode: state.passcode,
      token: state.token,
      name: $("name").value.trim(),
    }));
  }
  function clearSeat() {
    localStorage.removeItem(STORE);
    state.token = "";
  }

  function toast(text) {
    for (const id of ["toast", "place-toast"]) {
      const node = $(id);
      if (!node || node.closest("[hidden]")) continue;
      node.hidden = !text;
      node.textContent = text || "";
    }
    const visible = document.querySelector("section:not([hidden]) .toast");
    if (visible) {
      visible.hidden = !text;
      visible.textContent = text || "";
    }
  }

  function show(id) {
    for (const section of document.querySelectorAll("main > section")) section.hidden = section.id !== id;
    toast("");
  }

  function paintSeats(view) {
    const seats = [null, null];
    if (view) {
      const mine = view.seat;
      seats[mine] = view.you;
      seats[1 - mine] = view.opponent;
    }
    for (let i = 0; i < 2; i++) {
      const node = $("seat-" + i);
      const person = seats[i];
      node.className = person ? "seat filled" : "seat open";
      node.innerHTML = person
        ? `<span>Seat ${i + 1}</span><b></b>`
        : `<span>Seat ${i + 1}</span><b>open</b>`;
      if (person) node.querySelector("b").textContent = person.name;
    }
  }

  function shipById(id) { return FLEET.find((ship) => ship.id === id); }

  function cellsFrom(origin, len, across) {
    const col = COLS.indexOf(origin[0]);
    const row = Number(origin.slice(1));
    if (col < 0) return null;
    const cells = [];
    for (let i = 0; i < len; i++) {
      const c = col + (across ? i : 0);
      const r = row + (across ? 0 : i);
      if (c > 9 || r < 1 || r > 10) return null;
      cells.push(COLS[c] + r);
    }
    return cells;
  }

  function occupied(except) {
    const taken = new Set();
    for (const ship of state.draft) {
      if (ship.id === except) continue;
      for (const cell of ship.cells) taken.add(cell);
    }
    return taken;
  }

  function renderShipList() {
    const list = $("ship-list");
    list.replaceChildren();
    for (const spec of FLEET) {
      const btn = document.createElement("button");
      btn.type = "button";
      const down = state.draft.some((ship) => ship.id === spec.id);
      btn.className = spec.id === state.active ? "on" : down ? "down" : "";
      btn.textContent = `${spec.name} · ${spec.len}`;
      btn.addEventListener("click", () => {
        state.active = spec.id;
        const placed = state.draft.find((ship) => ship.id === spec.id);
        if (placed) state.draft = state.draft.filter((ship) => ship.id !== spec.id);
        renderShipList();
        paintPlace();
      });
      list.append(btn);
    }
  }

  function boardShell(host) {
    host.replaceChildren();
    const board = document.createElement("div");
    board.className = "board";
    const cols = document.createElement("div");
    cols.className = "col-labels";
    cols.append(document.createElement("i"));
    const marks = document.createElement("div");
    marks.className = "marks";
    for (const letter of COLS) {
      const span = document.createElement("span");
      span.textContent = letter;
      marks.append(span);
    }
    cols.append(marks);
    const body = document.createElement("div");
    body.className = "body";
    const rows = document.createElement("div");
    rows.className = "row-labels";
    const cells = document.createElement("div");
    cells.className = "cells";
    const map = {};
    for (let row = 1; row <= 10; row++) {
      const label = document.createElement("span");
      label.textContent = String(row);
      rows.append(label);
      for (let col = 0; col < 10; col++) {
        const id = COLS[col] + row;
        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = "cell";
        cell.dataset.cell = id;
        cell.setAttribute("aria-label", id);
        cells.append(cell);
        map[id] = cell;
      }
    }
    body.append(rows, cells);
    board.append(cols, body);
    host.append(board);
    return map;
  }

  let placeCells = {};
  let enemyCells = {};
  let ownCells = {};

  function clearCell(cell) {
    cell.className = "cell";
    cell.replaceChildren();
  }

  function mark(cell, kind) {
    cell.classList.add(kind);
  }

  function paintPlace() {
    for (const cell of Object.values(placeCells)) clearCell(cell);
    for (const ship of state.draft) {
      for (const id of ship.cells) placeCells[id].classList.add("ship");
    }
    $("ready").disabled = state.draft.length !== 5;
    $("rotate").textContent = state.across ? "Rotate · across" : "Rotate · down";
  }

  function paintBattle(view) {
    for (const cell of Object.values(enemyCells)) clearCell(cell);
    for (const cell of Object.values(ownCells)) clearCell(cell);
    for (const [id, result] of Object.entries(view.enemy || {})) {
      if (enemyCells[id]) enemyCells[id].classList.add(result === "miss" ? "miss" : result === "sunk" ? "sunk" : "hit");
    }
    if (view.fleet) {
      for (const ship of view.fleet) {
        for (const id of ship.cells) if (ownCells[id]) ownCells[id].classList.add("ship");
      }
    }
    for (const [id, result] of Object.entries(view.incoming || {})) {
      if (!ownCells[id]) continue;
      ownCells[id].classList.add(result === "miss" ? "miss" : result === "sunk" ? "sunk" : "hit");
    }
    if (state.aim && enemyCells[state.aim] && !(view.enemy || {})[state.aim]) {
      enemyCells[state.aim].classList.add("aimed");
      const bar = document.createElement("i");
      bar.className = "cross-v";
      enemyCells[state.aim].append(bar);
    }
    const yours = view.shipsLeft[0] == null ? "—" : view.shipsLeft[0];
    const theirs = view.shipsLeft[1] == null ? "—" : view.shipsLeft[1];
    $("left").textContent = `Ships left ${yours} : ${theirs}`;
    const you = view.you ? view.you.name : "You";
    const friend = view.opponent ? view.opponent.name : "Friend";
    $("versus").textContent = `${you} vs ${friend}`;
    const pill = $("turn-pill");
    if (view.phase === "over") {
      if (view.reason === "surrender" && view.winner !== view.seat) pill.textContent = "You surrendered";
      else if (view.winner == null) pill.textContent = "Game ended";
      else pill.textContent = view.winner === view.seat ? "You win" : "You lose";
      pill.className = "pill";
    } else if (view.opponent && view.opponent.online === false) {
      pill.textContent = "Friend disconnected";
      pill.className = "pill";
    } else if (view.yourTurn) {
      pill.textContent = "Your turn";
      pill.className = "pill";
    } else {
      pill.textContent = "Friend's turn";
      pill.className = "pill quiet";
    }
    $("surrender-play").hidden = view.phase === "over";
    const fire = $("fire");
    fire.disabled = !view.yourTurn || !state.aim || !!(view.enemy || {})[state.aim];
    fire.textContent = state.aim ? `Fire at ${state.aim}` : "Fire";
    const lines = view.log || [];
    const log = $("log");
    log.replaceChildren();
    if (lines.length) {
      log.append(document.createTextNode(lineText(lines[lines.length - 1], view.seat)));
      if (lines.length > 1) {
        const older = document.createElement("span");
        older.textContent = lineText(lines[lines.length - 2], view.seat);
        log.append(older);
      }
    }
    const over = $("overlay");
    over.hidden = view.phase !== "over";
    $("show-boards").hidden = view.phase !== "over";
    if (view.phase === "over") {
      const [title, note] = resultCopy(view);
      $("overlay-title").textContent = title;
      $("overlay-note").textContent = note;
    }
  }

  function resultCopy(view) {
    const won = view.winner === view.seat;
    if (view.reason === "surrender") {
      return won
        ? ["You win — they surrendered", "The table is yours."]
        : ["You surrendered", "Your friend takes this one."];
    }
    if (view.reason === "claim") {
      return won
        ? ["You win", "They were away."]
        : ["You lose", "You were away, and your friend claimed the win."];
    }
    if (view.reason === "ended" || view.winner == null) return ["Game ended", "The table is clear."];
    return won ? ["You win", "Their harbor is quiet."] : ["You lose", "Your fleet is at rest."];
  }

  let revealOwn = null;
  let revealFriend = null;

  function paintFleet(cells, ships, shots) {
    for (const cell of Object.values(cells)) clearCell(cell);
    const marks = shots || {};
    for (const ship of ships || []) {
      for (const id of ship.cells) if (cells[id]) cells[id].classList.add("ship");
    }
    for (const [id, result] of Object.entries(marks)) {
      if (!cells[id]) continue;
      cells[id].classList.add(result === "miss" ? "miss" : result === "sunk" ? "sunk" : "hit");
    }
  }

  function paintReveal(view) {
    const you = view.you && view.you.name ? view.you.name : "You";
    const friend = view.opponent && view.opponent.name ? view.opponent.name : "Friend";
    $("reveal-you").textContent = `Your fleet · ${you}`;
    $("reveal-friend").textContent = `Friend's fleet · ${friend}`;
    paintFleet(revealOwn, view.fleet, view.incoming);
    paintFleet(revealFriend, view.friendFleet, view.enemy);
  }

  function openReveal() {
    if (!state.view || state.view.phase !== "over") return;
    $("reveal").hidden = false;
    paintReveal(state.view);
  }

  function closeReveal() {
    $("reveal").hidden = true;
  }

  function lineText(entry, seat) {
    const who = entry.by === seat ? "You" : "Friend";
    if (entry.result === "sunk") return `${who} fired at ${entry.cell} — sunk their ${entry.ship}`;
    return `${who} fired at ${entry.cell} — ${entry.result}`;
  }

  function cue(entry) {
    const sound = window.BattleSound;
    if (!sound) return;
    if (entry.result === "miss") sound.playMiss();
    else if (entry.result === "sunk") {
      sound.playSunk();
      sound.buzz(40);
    } else {
      sound.playHit();
      sound.buzz(18);
    }
  }

  function playNewSounds(view) {
    const cues = window.BattleCues;
    if (!cues) return;
    const fresh = cues.pending(state.cursor, view.log || []);
    for (const entry of fresh) {
      try { cue(entry); } catch (err) { /* one shot cannot silence the next */ }
      cues.markPlayed(state.cursor, entry);
    }
  }

  function paintAway(view) {
    if (state.awayTimer) {
      clearTimeout(state.awayTimer);
      state.awayTimer = 0;
    }
    const away = $("away");
    const show = view && view.opponent && view.opponent.online === false
      && (view.phase === "place" || view.phase === "play");
    away.hidden = !show;
    if (!show) return;
    const skew = (view.serverNow || Date.now()) - Date.now();
    const waited = view.opponent.offlineSince ? Date.now() + skew - view.opponent.offlineSince : 0;
    const ready = waited >= 120000;
    $("away-actions").hidden = !ready;
    if (!ready && view.opponent.offlineSince) {
      state.awayTimer = setTimeout(() => { if (state.view) paintAway(state.view); }, Math.max(250, 120000 - waited + 40));
    }
  }

  function applyView(view) {
    if (state.left) return;
    state.view = view;
    playNewSounds(view);
    paintAway(view);
    if (state.phaseSeen !== "over" && view.phase === "over" && window.BattleSound) {
      if (view.winner === view.seat) window.BattleSound.playWin();
      else if (view.winner != null) window.BattleSound.playLose();
    }
    if (view.phase !== "over") closeReveal();
    else if (state.phaseSeen !== "over") openReveal();
    else if (!$("reveal").hidden) paintReveal(view);
    state.phaseSeen = view.phase;
    paintSeats(view);
    if (view.phase === "lobby") {
      show("screen-lobby");
      $("wait").hidden = false;
      $("leave-lobby").hidden = false;
      for (const id of ["name", "table", "pass", "sit"]) $(id).disabled = true;
      if (view.notice === "left") toast("Your friend left the table.");
      return;
    }
    $("leave-lobby").hidden = true;
    for (const id of ["name", "table", "pass", "sit"]) $(id).disabled = false;
    if (view.phase === "place") {
      show("screen-place");
      $("place-table").textContent = view.table;
      const friend = view.opponent ? view.opponent.name : "your friend";
      $("place-versus").textContent = `${view.you.name} vs ${friend}`;
      if (view.opponent && view.opponent.online === false) $("place-pill").textContent = "Friend disconnected";
      else $("place-pill").textContent = view.you.ready ? "Waiting for your friend…" : "Place your fleet";
      if (view.you.ready) $("ready").disabled = true;
      paintPlace();
      return;
    }
    show("screen-play");
    $("play-table").textContent = view.table;
    if (state.aim && (view.enemy || {})[state.aim]) state.aim = "";
    paintBattle(view);
  }

  function connect() {
    if (state.socket) {
      state.socket.onclose = null;
      state.socket.close();
    }
    return tableKey(state.table).then((key) => {
      const base = workerBase().replace(/^http/, "ws");
      const socket = new WebSocket(`${base}/connect?key=${key}`);
      state.socket = socket;
      socket.addEventListener("open", () => {
        socket.send(JSON.stringify({
          type: "join",
          table: state.table,
          passcode: state.passcode,
          name: $("name").value.trim(),
          token: state.token || "",
        }));
      });
      socket.addEventListener("message", (event) => {
        let msg;
        try { msg = JSON.parse(event.data); } catch (err) { return; }
        if (msg.type === "error") {
          toast(msg.message);
          if (/expired/i.test(msg.message)) clearSeat();
          return;
        }
        if (msg.token) {
          state.token = msg.token;
          saveSeat();
        }
        if (state.left) return;
        if (msg.phase) applyView(msg);
      });
      socket.addEventListener("close", () => {
        if (state.socket === socket && state.view && state.view.phase !== "lobby") {
          toast("The connection closed. Refresh to sit back down.");
        }
      });
    });
  }

  function onJoin(event) {
    event.preventDefault();
    if (window.BattleSound) window.BattleSound.unlock();
    state.table = $("table").value.trim().replace(/\s+/g, " ");
    state.passcode = $("pass").value.trim();
    state.token = "";
    state.view = null;
    state.cursor = { primed: false, seen: 0 };
    state.left = false;
    state.phaseSeen = "";
    state.draft = [];
    if (!state.table || !state.passcode) {
      toast("Choose a table name and a passcode.");
      return;
    }
    connect();
  }

  function placeAt(origin) {
    const spec = shipById(state.active);
    if (!spec) return;
    const already = state.draft.find((ship) => ship.cells.includes(origin));
    if (already) {
      state.draft = state.draft.filter((ship) => ship.id !== already.id);
      state.active = already.id;
      renderShipList();
      paintPlace();
      return;
    }
    const cells = cellsFrom(origin, spec.len, state.across);
    const taken = occupied(spec.id);
    if (!cells || cells.some((cell) => taken.has(cell))) {
      toast("That ship does not fit there.");
      return;
    }
    toast("");
    state.draft = state.draft.filter((ship) => ship.id !== spec.id);
    state.draft.push({ id: spec.id, cells });
    const next = FLEET.find((ship) => !state.draft.some((item) => item.id === ship.id));
    if (next) state.active = next.id;
    renderShipList();
    paintPlace();
  }

  function randomFleet() {
    const grid = Array.from({ length: 10 }, () => Array(10).fill(false));
    const draft = [];
    for (const spec of FLEET) {
      let placed = false;
      for (let attempt = 0; attempt < 300 && !placed; attempt++) {
        const across = Math.random() < 0.5;
        const col = Math.floor(Math.random() * (across ? 11 - spec.len : 10));
        const row = 1 + Math.floor(Math.random() * (across ? 10 : 11 - spec.len));
        const cells = [];
        let ok = true;
        for (let i = 0; i < spec.len; i++) {
          const c = col + (across ? i : 0);
          const r = row + (across ? 0 : i) - 1;
          if (grid[r][c]) { ok = false; break; }
          cells.push(COLS[c] + (r + 1));
        }
        if (!ok) continue;
        for (const id of cells) {
          const c = COLS.indexOf(id[0]);
          const r = Number(id.slice(1)) - 1;
          grid[r][c] = true;
        }
        draft.push({ id: spec.id, cells });
        placed = true;
      }
      if (!placed) return randomFleet();
    }
    return draft;
  }

  function send(obj) {
    if (state.socket && state.socket.readyState === 1) state.socket.send(JSON.stringify(obj));
  }

  function speaker(on) {
    const icon = $("mute-icon");
    icon.innerHTML = on
      ? '<path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3z"/><path fill="none" stroke="currentColor" stroke-width="1.6" d="M16 9.2a3.4 3.4 0 0 1 0 5.6M18.2 7a6 6 0 0 1 0 10"/>'
      : '<path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3z"/><path fill="none" stroke="currentColor" stroke-width="1.6" d="M16 10l5 5M21 10l-5 5"/>';
    $("mute").setAttribute("aria-pressed", on ? "true" : "false");
    $("mute").setAttribute("aria-label", on ? "Sound on" : "Sound off");
  }

  function bootMute() {
    const on = window.BattleSound ? window.BattleSound.isOn() : true;
    speaker(on);
    $("mute").addEventListener("click", () => {
      const next = !window.BattleSound.isOn();
      window.BattleSound.setOn(next);
      speaker(next);
    });
  }

  function bootBoards() {
    placeCells = boardShell($("place-board"));
    enemyCells = boardShell($("enemy-board"));
    ownCells = boardShell($("own-board"));
    for (const [id, cell] of Object.entries(placeCells)) {
      cell.addEventListener("click", () => placeAt(id));
    }
    for (const [id, cell] of Object.entries(enemyCells)) {
      cell.addEventListener("click", () => {
        const view = state.view;
        if (!view || view.phase !== "play" || !view.yourTurn) return;
        if ((view.enemy || {})[id]) return;
        state.aim = id;
        paintBattle(view);
      });
    }
  }

  $("join-form").addEventListener("submit", onJoin);
  $("rotate").addEventListener("click", () => {
    state.across = !state.across;
    paintPlace();
  });
  $("random").addEventListener("click", () => {
    if (window.BattleSound) window.BattleSound.unlock();
    state.draft = randomFleet();
    renderShipList();
    paintPlace();
  });
  $("ready").addEventListener("click", () => {
    if (window.BattleSound) window.BattleSound.unlock();
    send({ type: "ready", ships: state.draft });
  });
  $("fire").addEventListener("click", () => {
    if (window.BattleSound) window.BattleSound.unlock();
    if (!state.aim) return;
    send({ type: "fire", cell: state.aim });
  });
  $("show-boards").addEventListener("click", openReveal);
  $("reveal-close").addEventListener("click", closeReveal);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("reveal").hidden) closeReveal();
  });
  $("rematch").addEventListener("click", () => {
    state.draft = [];
    state.active = "carrier";
    state.aim = "";
    $("confirm").hidden = true;
    send({ type: "rematch" });
  });
  function askSurrender() {
    if (window.BattleSound) window.BattleSound.unlock();
    $("confirm").hidden = false;
  }
  $("surrender-place").addEventListener("click", askSurrender);
  $("surrender-play").addEventListener("click", askSurrender);
  $("surrender-no").addEventListener("click", () => { $("confirm").hidden = true; });
  $("surrender-yes").addEventListener("click", () => {
    $("confirm").hidden = true;
    send({ type: "surrender" });
  });
  $("claim").addEventListener("click", () => send({ type: "claim" }));
  $("end").addEventListener("click", () => send({ type: "end" }));
  function leaveTable() {
    state.left = true;
    send({ type: "leave" });
    clearSeat();
    if (state.socket) {
      state.socket.onclose = null;
      state.socket.close();
      state.socket = null;
    }
    state.view = null;
    state.cursor = { primed: false, seen: 0 };
    state.phaseSeen = "";
    $("confirm").hidden = true;
    closeReveal();
    $("away").hidden = true;
    $("wait").hidden = true;
    $("leave-lobby").hidden = true;
    show("screen-lobby");
    for (const id of ["name", "table", "pass", "sit"]) $(id).disabled = false;
    paintSeats(null);
  }
  $("leave").addEventListener("click", leaveTable);
  $("leave-lobby").addEventListener("click", leaveTable);

  bootMute();
  bootBoards();
  revealOwn = boardShell($("reveal-own"));
  revealFriend = boardShell($("reveal-friend-board"));
  renderShipList();
  paintPlace();

  function suggestTable() {
    const words = ["Harbor", "Quay", "Cove", "Pier", "Basin", "Slip", "Mooring", "Lantern"];
    const word = words[Math.floor(Math.random() * words.length)];
    return word + " " + String(1000 + Math.floor(Math.random() * 9000));
  }

  const saved = loadSeat();
  if (!$("table").value.trim()) $("table").value = suggestTable();
  if (saved && saved.table && saved.passcode && saved.token) {
    $("name").value = saved.name || "";
    $("table").value = saved.table;
    $("pass").value = saved.passcode;
    state.table = saved.table;
    state.passcode = saved.passcode;
    state.token = saved.token;
    connect();
  }

  window.__battle = state;
})();
