import fs from "node:fs";

const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const marked = html.match(/window\.SG_VERSION\s*=\s*"([^"]+)"/);
if (!marked) throw new Error("seagle/index.html does not set window.SG_VERSION");
const version = marked[1];
if (!/^[A-Za-z0-9._-]+$/.test(version)) throw new Error(`bad asset version ${version}`);

const refs = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
const local = refs.filter((ref) => !ref.startsWith("data:") && !ref.startsWith("http") && !ref.startsWith("#") && ref !== "/");
if (!local.length) throw new Error("no local assets in seagle/index.html");
for (const ref of local) {
  const query = new URL(ref, "https://example.com/seagle/").searchParams.get("v");
  if (query !== version) throw new Error(`${ref} is not tagged v=${version}`);
}
console.log("ok seagle version", version, local.length, "files");
