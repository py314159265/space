import { fireAt, freshGame, markReady, publicView, seatPlayer, validateFleet } from "./src/rules.js";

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
check("the opponent fleet is not included", !JSON.stringify(view).includes("A10"));
check("a sailor still sees their own fleet", publicView(game, 1).fleet.some((ship) => ship.cells.includes("A10")));
check("firing out of turn is refused", fireAt(game, 0, "J1").error);
check("a hit is recorded", fireAt(game, 1, "A3").result === "hit");
fireAt(game, 0, "B1");
check("the battleship sinks on the fourth hit", fireAt(game, 1, "A4").result === "hit" && fireAt(game, 0, "C1").result === "miss" && fireAt(game, 1, "A5").result === "hit" && fireAt(game, 0, "D1").result === "miss" && fireAt(game, 1, "A6").result === "sunk");
check("sunk cells are marked for the outline", game.seats[1].fired.A3 === "sunk" && game.seats[1].fired.A6 === "sunk");

if (failed) process.exit(1);
console.log("rules ok");
