import {
  CLAIM_WAIT,
  claimWin,
  cleanName,
  cleanTable,
  endQuiet,
  fireAt,
  freshGame,
  leaveSeat,
  markReady,
  publicView,
  requestRematch,
  seatPlayer,
  sitDown,
  surrender,
} from "./rules.js";

const DAY = 24 * 60 * 60 * 1000;

function logEvent(entry) {
  console.log(JSON.stringify(entry));
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function token() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return btoa(out).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export class GameTable {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS game (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        body TEXT NOT NULL
      )`);
    });
  }

  read() {
    const rows = this.ctx.storage.sql.exec("SELECT body FROM game WHERE id = 1").toArray();
    if (!rows.length) return null;
    return JSON.parse(rows[0].body);
  }

  write(game) {
    const body = JSON.stringify(game);
    const existing = this.ctx.storage.sql.exec("SELECT id FROM game WHERE id = 1").toArray();
    if (existing.length) {
      this.ctx.storage.sql.exec("UPDATE game SET body = ? WHERE id = 1", body);
    } else {
      this.ctx.storage.sql.exec("INSERT INTO game (id, body) VALUES (1, ?)", body);
    }
  }

  syncPresence(game) {
    if (!game) return;
    const live = new Set();
    for (const sock of this.ctx.getWebSockets()) {
      const att = sock.deserializeAttachment();
      if (att && att.seat != null) live.add(att.seat);
    }
    const now = Date.now();
    game.seats.forEach((seat, index) => {
      if (!seat) return;
      if (live.has(index)) {
        seat.connected = true;
        seat.offlineSince = null;
      } else {
        if (!seat.offlineSince) seat.offlineSince = now;
        seat.connected = false;
      }
    });
  }

  async arm(game, now = Date.now()) {
    let when = now + DAY;
    if (game && game.touched) when = Math.min(when, game.touched + DAY);
    if (game) {
      for (const seat of game.seats) {
        if (seat && seat.connected === false && seat.offlineSince) {
          const at = seat.offlineSince + CLAIM_WAIT;
          if (at > now) when = Math.min(when, at);
        }
      }
    }
    if (when <= now + 50) when = now + 1000;
    await this.ctx.storage.setAlarm(when);
  }

  async persist(game) {
    this.syncPresence(game);
    game.touched = Date.now();
    this.write(game);
    await this.arm(game);
    this.broadcast(game);
  }

  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (err) { /* the socket already closed */ }
  }

  broadcast(game) {
    for (const sock of this.ctx.getWebSockets()) {
      const att = sock.deserializeAttachment();
      if (!att || att.seat == null) continue;
      this.send(sock, publicView(game, att.seat));
    }
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("This table speaks over a websocket.", { status: 426 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws, message) {
    let msg;
    try {
      msg = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch (err) {
      this.send(ws, { type: "error", message: "That message was not understood." });
      return;
    }
    const game = this.read();
    try {
      if (msg.type === "join") await this.join(ws, game, msg);
      else if (msg.type === "ready") await this.ready(ws, game, msg);
      else if (msg.type === "fire") await this.fire(ws, game, msg);
      else if (msg.type === "rematch") await this.rematch(ws, game);
      else if (msg.type === "surrender") await this.surrender(ws, game);
      else if (msg.type === "claim") await this.claim(ws, game);
      else if (msg.type === "end") await this.end(ws, game);
      else if (msg.type === "leave") await this.leave(ws, game);
      else this.send(ws, { type: "error", message: "Unknown request." });
    } catch (err) {
      this.send(ws, { type: "error", message: "The table hit a snag. Try again." });
    }
  }

  seatOf(ws, game) {
    const att = ws.deserializeAttachment();
    if (!att || att.seat == null || !game || !game.seats[att.seat]) return null;
    if (game.seats[att.seat].tokenHash !== att.tokenHash) return null;
    return att.seat;
  }

  async join(ws, game, msg) {
    const table = cleanTable(msg.table);
    const passcode = String(msg.passcode || "");
    if (!table || !passcode.trim()) {
      this.send(ws, { type: "error", message: "Choose a table name and a passcode." });
      return;
    }
    const claimed = msg.token ? await sha256(String(msg.token)) : "";
    const opening = !game || !(game.seats[0] || game.seats[1]);
    const decision = sitDown(game, {
      table,
      passHash: await sha256(passcode.trim()),
      tokenHash: claimed,
    });
    if (decision.error) {
      this.send(ws, { type: "error", message: decision.error });
      try { ws.close(4000, "refused"); } catch (err) { /* already gone */ }
      return;
    }
    const current = decision.game;
    const seat = decision.seat;
    let issued = "";
    if (!decision.reclaim) {
      issued = token();
      seatPlayer(current, seat, cleanName(msg.name), await sha256(issued));
    }
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      const att = other.deserializeAttachment();
      if (att && att.seat === seat) {
        try { other.close(4001, "replaced"); } catch (err) { /* already gone */ }
      }
    }
    ws.serializeAttachment({ seat, tokenHash: current.seats[seat].tokenHash });
    if (opening) logEvent({ event: "table.created", table: current.table });
    if (!decision.reclaim) logEvent({ event: "player.joined", table: current.table, seat });
    if (issued) {
      const view = publicView(current, seat);
      await this.persist(current);
      this.send(ws, Object.assign({}, view, publicView(current, seat), { type: "welcome", token: issued }));
    } else {
      await this.persist(current);
    }
  }

  async ready(ws, game, msg) {
    if (!game) return;
    const seat = this.seatOf(ws, game);
    if (seat == null) {
      this.send(ws, { type: "error", message: "Sit down before you place a fleet." });
      return;
    }
    const problem = markReady(game, seat, msg.ships);
    if (problem) {
      this.send(ws, { type: "error", message: problem });
      return;
    }
    if (game.phase === "play") logEvent({ event: "game.started", table: game.table });
    await this.persist(game);
  }

  async fire(ws, game, msg) {
    if (!game) return;
    const seat = this.seatOf(ws, game);
    if (seat == null) return;
    const result = fireAt(game, seat, msg.cell);
    if (result.error) {
      this.send(ws, { type: "error", message: result.error });
      return;
    }
    if (game.phase === "over") logEvent({ event: "game.ended", table: game.table, winner: game.winner, reason: game.reason || "ships" });
    await this.persist(game);
  }

  async rematch(ws, game) {
    if (!game) return;
    const seat = this.seatOf(ws, game);
    if (seat == null) return;
    const before = game.phase;
    const problem = requestRematch(game, seat);
    if (problem) {
      this.send(ws, { type: "error", message: problem });
      return;
    }
    if (before === "over" && game.phase === "place") logEvent({ event: "rematch", table: game.table });
    await this.persist(game);
  }

  async act(ws, game, run) {
    if (!game) return;
    const seat = this.seatOf(ws, game);
    if (seat == null) {
      this.send(ws, { type: "error", message: "You are not seated." });
      return;
    }
    this.syncPresence(game);
    const problem = run(seat);
    if (problem) {
      this.send(ws, { type: "error", message: problem });
      return;
    }
    await this.persist(game);
  }

  async finish(ws, game, run) {
    const before = game && game.phase;
    await this.act(ws, game, run);
    if (game && before !== "over" && game.phase === "over") {
      logEvent({ event: "game.ended", table: game.table, winner: game.winner, reason: game.reason || "ships" });
    }
  }

  async surrender(ws, game) {
    await this.finish(ws, game, (seat) => surrender(game, seat));
  }

  async claim(ws, game) {
    await this.finish(ws, game, (seat) => claimWin(game, seat, Date.now()));
  }

  async end(ws, game) {
    await this.finish(ws, game, (seat) => endQuiet(game, seat, Date.now()));
  }

  async leave(ws, game) {
    if (!game) return;
    const seat = this.seatOf(ws, game);
    if (seat == null) {
      this.send(ws, { type: "error", message: "You are not seated." });
      return;
    }
    const result = leaveSeat(game, seat);
    ws.serializeAttachment({ seat: null });
    if (result === "empty") {
      this.ctx.storage.sql.exec("DELETE FROM game");
    } else {
      await this.persist(game);
    }
    try { ws.close(4003, "left"); } catch (err) { /* already gone */ }
  }

  async alarm() {
    const game = this.read();
    if (!game) return;
    const now = Date.now();
    if (now - (game.touched || 0) >= DAY) {
      logEvent({ event: "table.expired", table: game.table });
      for (const sock of this.ctx.getWebSockets()) {
        try { sock.close(4002, "expired"); } catch (err) { /* already gone */ }
      }
      this.ctx.storage.sql.exec("DELETE FROM game");
      return;
    }
    this.syncPresence(game);
    this.write(game);
    this.broadcast(game);
    await this.arm(game, now);
  }

  async webSocketClose(ws, code) {
    if (code === 4001 || code === 4003) return;
    const game = this.read();
    if (!game) return;
    const before = JSON.stringify(game.seats.map((seat) => seat && [seat.connected, seat.offlineSince]));
    this.syncPresence(game);
    const after = JSON.stringify(game.seats.map((seat) => seat && [seat.connected, seat.offlineSince]));
    if (before === after) return;
    this.write(game);
    this.broadcast(game);
    await this.arm(game);
  }

  async webSocketError() { /* the close handler follows */ }
}
