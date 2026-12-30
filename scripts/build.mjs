import esbuild from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(rootDir, "src/index.ts")],
  bundle: true,
  format: "cjs",
  target: "es2020",
  platform: "neutral",
  mainFields: ["module", "main"],
  minify: true,
  outfile: path.join(distDir, "main.js"),
  legalComments: "none"
});

const bundle = readFileSync(path.join(distDir, "main.js"), "utf8");
const forbidden = [
  "new URL(",
  "URLSearchParams",
  "TextDecoder",
  "TextEncoder",
  "AbortController",
  "structuredClone"
];
for (const token of forbidden) {
  if (bundle.includes(token)) {
    throw new Error(`Forbidden runtime API found in dist/main.js: ${token}`);
  }
}

cpSync(path.join(rootDir, "info.json"), path.join(distDir, "info.json"));
const iconsDir = path.join(rootDir, "assets/icons");
const icons = [
  "icon.png",
  "icon-fast.png",
  "icon-accurate.png",
  "icon-polish.png",
  "icon-dict.png"
];
for (const name of icons) {
  cpSync(path.join(iconsDir, name), path.join(distDir, name));
}

console.log(`Built dist/main.js (${Buffer.byteLength(bundle, "utf8")} bytes) + info.json + ${icons.length} icons.`);
