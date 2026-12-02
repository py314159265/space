import fs from "node:fs";

function check(file, base) {
  const html = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  const marked = html.match(/window\.BS_VERSION\s*=\s*"([^"]+)"/);
  if (!marked) throw new Error(`${file} does not set window.BS_VERSION`);
  const version = marked[1];
  if (!/^[A-Za-z0-9._-]+$/.test(version)) throw new Error(`bad asset version ${version}`);
  const refs = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  const local = refs.filter((ref) => !ref.startsWith("data:") && !ref.startsWith("http") && !ref.startsWith("#") && ref !== "/");
  if (!local.length) throw new Error(`no local assets in ${file}`);
  for (const ref of local) {
    const query = new URL(ref, base).searchParams.get("v");
    if (query !== version) throw new Error(`${file} ${ref} is not tagged v=${version}`);
  }
  return version;
}

const navy = check("./index.html", "https://example.com/battleship/");
const pink = check("./pink/index.html", "https://example.com/battleship/pink/");
if (navy !== pink) throw new Error(`pink stamp ${pink} does not match ${navy}`);
console.log("ok battleship version", navy);
