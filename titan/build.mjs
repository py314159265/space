import * as esbuild from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

function minifyWgsl(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const wgsl = {
  name: "wgsl",
  setup(build) {
    build.onLoad({ filter: /shaders\.js$/ }, async (args) => {
      let text = await readFile(args.path, "utf8");
      text = text.replace(/`(?:\\`|[^`])*`/g, (lit) => {
        const body = lit.slice(1, -1);
        return "`" + minifyWgsl(body) + "`";
      });
      return { contents: text, loader: "js" };
    });
  },
};

const result = await esbuild.build({
  entryPoints: [path.join(root, "source/main.js")],
  bundle: true,
  format: "iife",
  minify: true,
  legalComments: "none",
  target: "es2022",
  write: false,
  plugins: [wgsl],
});

let js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const htmlPath = path.join(root, "source/template.html");
let html = await readFile(htmlPath, "utf8");
if (!html.includes("/*BUNDLE*/")) throw new Error("template is missing /*BUNDLE*/");
html = html.replace("/*BUNDLE*/", js);
const out = path.join(root, "index.html");
await writeFile(out, html);
const bytes = Buffer.byteLength(html);
const gz = gzipSync(html).length;
console.log("titan/index.html " + bytes + " bytes (" + (bytes / 1024).toFixed(1) + " KB), gzip " + gz);
