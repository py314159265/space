import {
  cleanName,
  cleanTable,
  fireAt,
  freshGame,
  markReady,
  publicView,
  requestRematch,
  seatPlayer,
} from "./rules.js";

const DAY = 24 * 60 * 60 * 1000;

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

  async touch() {
    await this.ctx.storage.setAlarm(Date.now() + DAY);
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
    let current = game;
    if (!current) current = freshGame(table);
    const claimed = msg.token ? await sha256(String(msg.token)) : "";
    let seat = claimed ? current.seats.findIndex((player) => player && player.tokenHash === claimed) : -1;
    let issued = "";
    if (seat < 0) {
      if (claimed) {
        this.send(ws, { type: "error", message: "That seat has expired. Sit down again." });
        return;
      }
      seat = current.seats.findIndex((player) => !player);
      if (seat < 0) {
        this.send(ws, { type: "error", message: "This table is full." });
        try { ws.close(4000, "full"); } catch (err) { /* already gone */ }
        return;
      }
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
    this.write(current);
    await this.touch();
    if (issued) {
      this.send(ws, Object.assign({}, publicView(current, seat), { type: "welcome", token: issued }));
    }
    this.broadcast(current);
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
    this.write(game);
    await this.touch();
    this.broadcast(game);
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
    this.write(game);
    await this.touch();
    this.broadcast(game);
  }

  async rematch(ws, game) {
    if (!game) return;
    const seat = this.seatOf(ws, game);
    if (seat == null) return;
    const problem = requestRematch(game, seat);
    if (problem) {
      this.send(ws, { type: "error", message: problem });
      return;
    }
    this.write(game);
    await this.touch();
    this.broadcast(game);
  }

  async alarm() {
    for (const sock of this.ctx.getWebSockets()) {
      try { sock.close(4002, "expired"); } catch (err) { /* already gone */ }
    }
    this.ctx.storage.sql.exec("DELETE FROM game");
  }

  async webSocketClose() { /* the seat is kept so a refresh can sit back down */ }
  async webSocketError() { /* the close handler follows */ }
}
