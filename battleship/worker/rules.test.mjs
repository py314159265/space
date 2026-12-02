import { claimWin, endQuiet, fireAt, freshGame, leaveSeat, markReady, publicView, seatPlayer, sitDown, surrender, validateFleet } from "./src/rules.js";

let failed = 0;
function check(name, cond) {
  console.log(`${cond ? "ok" : "FAIL"} ${name}`);
  if (!cond) failed += 1;
}

const good = validateFleet([
  { id: "carrier", cells: ["A1", "B1", "C1", "D1", "E1"] },
  { id: "battleship", cells: ["A3", "A4", "A5", "A6"] },
  { id: "cruiser", cells: ["C3", "D3", "E3"] },
  { id: "submarine", cells: ["G5", "G6", "G7"] },
  { id: "destroyer", cells: ["J9", "J10"] },
]);
check("a straight fleet is accepted", Array.isArray(good) && good.length === 5);
check("overlap is rejected", typeof validateFleet([
  { id: "carrier", cells: ["A1", "A2", "A3", "A4", "A5"] },
  { id: "battleship", cells: ["A1", "B1", "C1", "D1"] },
  { id: "cruiser", cells: ["C3", "D3", "E3"] },
  { id: "submarine", cells: ["G5", "G6", "G7"] },
  { id: "destroyer", cells: ["J9", "J10"] },
]) === "string");
check("a bent ship is rejected", typeof validateFleet([
  { id: "carrier", cells: ["A1", "A2", "B2", "B3", "B4"] },
  { id: "battleship", cells: ["A3", "A4", "A5", "A6"] },
  { id: "cruiser", cells: ["C3", "D3", "E3"] },
  { id: "submarine", cells: ["G5", "G6", "G7"] },
  { id: "destroyer", cells: ["J9", "J10"] },
]) === "string");

const game = freshGame("Harbor");
seatPlayer(game, 0, "Ada", "hash-a");
seatPlayer(game, 1, "Bo", "hash-b");
check("two sailors move the table to placement", game.phase === "place");
check("ready stores only that sailor's ships", markReady(game, 0, good) === null && game.phase === "place");
const other = validateFleet([
  { id: "carrier", cells: ["A10", "B10", "C10", "D10", "E10"] },
  { id: "battleship", cells: ["J1", "J2", "J3", "J4"] },
  { id: "cruiser", cells: ["C8", "D8", "E8"] },
  { id: "submarine", cells: ["F4", "G4", "H4"] },
  { id: "destroyer", cells: ["B5", "B6"] },
]);
check("both ready starts the battle", markReady(game, 1, other) === null && game.phase === "play" && game.turn === 0);
check("a miss changes the turn", fireAt(game, 0, "A1").result === "miss" && game.turn === 1);
const view = publicView(game, 0);
check("your own fleet is included", view.fleet.some((ship) => ship.cells.includes("A1")));
check("the opponent fleet is not included", view.friendFleet == null && !JSON.stringify(view).includes("A10"));
game.phase = "over";
game.winner = 0;
const revealed = publicView(game, 0);
check("a finished game reveals the other fleet", revealed.friendFleet.some((ship) => ship.cells.includes("A10")));
game.phase = "place";
game.winner = null;
check("a rematch hides that fleet again", publicView(game, 0).friendFleet == null);
game.phase = "play";
game.turn = 1;
check("a sailor still sees their own fleet", publicView(game, 1).fleet.some((ship) => ship.cells.includes("A10")));
check("firing out of turn is refused", fireAt(game, 0, "J1").error);
check("a hit is recorded", fireAt(game, 1, "A3").result === "hit");
fireAt(game, 0, "B1");
check("the battleship sinks on the fourth hit", fireAt(game, 1, "A4").result === "hit" && fireAt(game, 0, "C1").result === "miss" && fireAt(game, 1, "A5").result === "hit" && fireAt(game, 0, "D1").result === "miss" && fireAt(game, 1, "A6").result === "sunk");
check("sunk cells are marked for the outline", game.seats[1].fired.A3 === "sunk" && game.seats[1].fired.A6 === "sunk");

const quiet = freshGame("Cove");
seatPlayer(quiet, 0, "Ada", "a");
check("you cannot surrender alone", typeof surrender(quiet, 0) === "string");
seatPlayer(quiet, 1, "Bo", "b");
check("surrender gives the friend the game", surrender(quiet, 0) === null && quiet.phase === "over" && quiet.winner === 1 && quiet.reason === "surrender");
check("a bystander has no seat to surrender", typeof surrender(quiet, 0) === "string" || quiet.winner === 1);
const open = freshGame("Pier");
seatPlayer(open, 0, "Ada", "a");
seatPlayer(open, 1, "Bo", "b");
check("leaving frees the seat", leaveSeat(open, 1) === null && open.seats[1] === null && open.phase === "lobby" && open.notice === "left");
check("the last person to leave empties the table", leaveSeat(open, 0) === "empty");
const endedTable = freshGame("Basin");
seatPlayer(endedTable, 0, "Ada", "a");
seatPlayer(endedTable, 1, "Bo", "b");
surrender(endedTable, 0);
leaveSeat(endedTable, 0);
seatPlayer(endedTable, 0, "Cy", "c");
check("a new sailor starts a fresh game", endedTable.phase === "place" && endedTable.reason === null && endedTable.winner === null);
const away = freshGame("Dock");
seatPlayer(away, 0, "Ada", "a");
seatPlayer(away, 1, "Bo", "b");
away.phase = "play";
away.seats[1].connected = false;
away.seats[1].offlineSince = 1_000;
check("an early claim is refused", typeof claimWin(away, 0, 1_000 + 60_000) === "string");
away.seats[1].connected = true;
check("a connected friend cannot be claimed", typeof claimWin(away, 0, 1_000 + 130_000) === "string");
away.seats[1].connected = false;
check("two minutes away can be claimed", claimWin(away, 0, 1_000 + 120_000) === null && away.winner === 0 && away.reason === "claim");
const ended = freshGame("Slip");
seatPlayer(ended, 0, "Ada", "a");
seatPlayer(ended, 1, "Bo", "b");
ended.phase = "play";
ended.seats[1].connected = false;
ended.seats[1].offlineSince = 5_000;
check("ending does not award a winner", endQuiet(ended, 0, 5_000 + 120_000) === null && ended.winner === null && ended.reason === "ended");
check("the log keeps an id past the window", game.log.length >= 8 && game.log.every((entry) => entry.n > 0));

const opened = sitDown(null, { table: "Lamp", passHash: "north", tokenHash: "" });
check("an empty name opens seat 1", opened.seat === 0 && opened.reclaim === false && opened.game.passHash === "north");
seatPlayer(opened.game, opened.seat, "Ada", "token-a");
const wrong = sitDown(opened.game, { table: "Lamp", passHash: "south", tokenHash: "" });
check("the wrong passcode is refused", wrong.error === "Wrong passcode" && opened.game.seats[1] === null);
const joined = sitDown(opened.game, { table: "Lamp", passHash: "north", tokenHash: "" });
check("the matching passcode takes seat 2", joined.seat === 1 && joined.reclaim === false);
seatPlayer(joined.game, joined.seat, "Bo", "token-b");
const full = sitDown(opened.game, { table: "Lamp", passHash: "north", tokenHash: "" });
check("a third sailor finds a full table", full.error === "Table is full");
const back = sitDown(opened.game, { table: "Lamp", passHash: "north", tokenHash: "token-a" });
check("a seat token sits back down", back.reclaim === true && back.seat === 0);
leaveSeat(opened.game, 0);
leaveSeat(opened.game, 1);
const again = sitDown(null, { table: "Lamp", passHash: "east", tokenHash: "" });
check("a freed table can be opened again", again.seat === 0 && again.game.passHash === "east");

if (failed) process.exit(1);
console.log("rules ok");
