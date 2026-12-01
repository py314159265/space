export const FLEET = [
  { id: "carrier", name: "Carrier", len: 5 },
  { id: "battleship", name: "Battleship", len: 4 },
  { id: "cruiser", name: "Cruiser", len: 3 },
  { id: "submarine", name: "Submarine", len: 3 },
  { id: "destroyer", name: "Destroyer", len: 2 },
];

const COLS = "ABCDEFGHIJ";

export function parseCell(raw) {
  const text = String(raw || "").trim().toUpperCase();
  if (!/^[A-J](?:10|[1-9])$/.test(text)) return null;
  return text;
}

export function cleanName(raw) {
  const name = String(raw || "").trim().replace(/\s+/g, " ").slice(0, 16);
  return name || "Sailor";
}

export function cleanTable(raw) {
  return String(raw || "").trim().replace(/\s+/g, " ").slice(0, 24);
}

export function freshGame(table) {
  return {
    table,
    phase: "lobby",
    turn: 0,
    winner: null,
    seats: [null, null],
    log: [],
  };
}

export function validateFleet(ships) {
  if (!Array.isArray(ships)) return "Place the whole fleet.";
  const used = new Set();
  const placed = [];
  for (const spec of FLEET) {
    const ship = ships.find((item) => item && item.id === spec.id);
    if (!ship || !Array.isArray(ship.cells)) return "The fleet is missing a ship.";
    const cells = ship.cells.map(parseCell);
    if (cells.some((cell) => !cell)) return `${spec.name} leaves the board.`;
    if (new Set(cells).size !== spec.len || cells.length !== spec.len) {
      return `${spec.name} must cover ${spec.len} squares.`;
    }
    const cols = cells.map((cell) => cell.charCodeAt(0));
    const rows = cells.map((cell) => Number(cell.slice(1)));
    const straightCol = cols.every((col) => col === cols[0]);
    const straightRow = rows.every((row) => row === rows[0]);
    if (!straightCol && !straightRow) return `${spec.name} must be straight.`;
    const line = (straightCol ? rows : cols).slice().sort((a, b) => a - b);
    for (let i = 1; i < line.length; i++) {
      if (line[i] !== line[i - 1] + 1) return `${spec.name} must be one piece.`;
    }
    for (const cell of cells) {
      if (used.has(cell)) return "Ships cannot overlap.";
      used.add(cell);
    }
    placed.push({ id: spec.id, name: spec.name, cells });
  }
  return placed;
}

function sunk(ship, fired) {
  return ship.cells.every((cell) => fired[cell] === "sunk");
}

export function shipsLeft(ships, fired) {
  if (!ships) return null;
  const shots = fired || {};
  return ships.filter((ship) => !sunk(ship, shots)).length;
}

export function publicView(game, seat) {
  const me = game.seats[seat];
  const them = game.seats[1 - seat];
  const incoming = (them && them.fired) || {};
  const enemy = (me && me.fired) || {};
  const sunkShips = them && them.ships
    ? them.ships.filter((ship) => sunk(ship, enemy)).map((ship) => ({ name: ship.name, cells: ship.cells }))
    : [];
  return {
    type: "state",
    table: game.table,
    phase: game.phase,
    seat,
    yourTurn: game.phase === "play" && game.turn === seat,
    winner: game.winner,
    you: me ? { name: me.name, ready: !!me.ready } : null,
    opponent: them ? { name: them.name, ready: !!them.ready } : null,
    shipsLeft: [shipsLeft(me && me.ships, incoming), shipsLeft(them && them.ships, enemy)],
    fleet: me && me.ships ? me.ships.map((ship) => ({ id: ship.id, name: ship.name, cells: ship.cells })) : null,
    incoming,
    enemy,
    sunk: sunkShips,
    log: game.log.slice(-14),
  };
}

export function seatPlayer(game, seat, name, tokenHash) {
  game.seats[seat] = {
    name,
    tokenHash,
    ready: false,
    ships: null,
    fired: {},
    rematch: false,
  };
  if (game.seats[0] && game.seats[1] && game.phase === "lobby") game.phase = "place";
}

export function markReady(game, seat, ships) {
  if (!game.seats[seat]) return "You are not seated.";
  if (game.phase !== "place") return "Wait until both of you are at the table.";
  if (game.seats[seat].ready) return "You are already ready.";
  const fleet = validateFleet(ships);
  if (typeof fleet === "string") return fleet;
  game.seats[seat].ships = fleet;
  game.seats[seat].ready = true;
  if (game.seats[0] && game.seats[0].ready && game.seats[1] && game.seats[1].ready) {
    game.phase = "play";
    game.turn = 0;
    game.winner = null;
  }
  return null;
}

export function fireAt(game, seat, raw) {
  if (game.phase !== "play") return { error: "The game has not started." };
  if (game.turn !== seat) return { error: "It is not your turn." };
  const cell = parseCell(raw);
  if (!cell) return { error: "That square is not on the board." };
  const me = game.seats[seat];
  const them = game.seats[1 - seat];
  if (!me || !them || !them.ships) return { error: "Both fleets are not ready." };
  if (me.fired[cell]) return { error: "You already fired at that square." };
  const ship = them.ships.find((item) => item.cells.includes(cell));
  if (!ship) {
    me.fired[cell] = "miss";
    game.log.push({ by: seat, cell, result: "miss" });
    game.turn = 1 - seat;
    return { result: "miss" };
  }
  me.fired[cell] = "hit";
  const covered = ship.cells.every((item) => me.fired[item] === "hit" || me.fired[item] === "sunk");
  if (!covered) {
    game.log.push({ by: seat, cell, result: "hit" });
    game.turn = 1 - seat;
    return { result: "hit" };
  }
  for (const item of ship.cells) me.fired[item] = "sunk";
  game.log.push({ by: seat, cell, result: "sunk", ship: ship.name });
  if (shipsLeft(them.ships, me.fired) === 0) {
    game.phase = "over";
    game.winner = seat;
  } else {
    game.turn = 1 - seat;
  }
  return { result: "sunk", ship: ship.name };
}

export function requestRematch(game, seat) {
  if (game.phase !== "over") return "The game is still going.";
  const me = game.seats[seat];
  if (!me) return "You are not seated.";
  me.rematch = true;
  if (game.seats[0] && game.seats[0].rematch && game.seats[1] && game.seats[1].rematch) {
    for (const player of game.seats) {
      player.ready = false;
      player.ships = null;
      player.fired = {};
      player.rematch = false;
    }
    game.phase = "place";
    game.turn = 0;
    game.winner = null;
    game.log = [];
  }
  return null;
}
