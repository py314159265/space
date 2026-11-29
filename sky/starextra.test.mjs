import { readFileSync } from "node:fs";

const extra = JSON.parse(readFileSync(new URL("./data/star-extra.json", import.meta.url), "utf8"));
const stars = JSON.parse(readFileSync(new URL("./data/stars.json", import.meta.url), "utf8"));
const hips = new Set(stars.s.map((row) => String(row[4])));

let failed = 0;
function check(name, cond) {
  console.log(`${cond ? "ok" : "FAIL"} ${name}`);
  if (!cond) failed += 1;
}

check("Deneb is alpha Cygni", extra.desig["102098"] === "α Cyg");
check("Deneb has a spectrum", extra.spect["102098"] === "A2Ia");
check("Albireo keeps its Bayer number", extra.desig["95947"] === "β¹ Cyg");
check("a Flamsteed number is used when there is no Bayer letter", extra.desig["102724"] === "55 Cyg");
for (const hip of Object.keys(extra.desig)) {
  if (!hips.has(hip)) {
    check(`designation ${hip} belongs to the catalog`, false);
    break;
  }
}
check("every designation belongs to a shipped star", Object.keys(extra.desig).every((hip) => hips.has(hip)));
check("added names do not replace the catalog", !extra.name["32349"] && extra.name["2081"] === "Ankaa");

if (failed) process.exit(1);
console.log("star extra ok");
