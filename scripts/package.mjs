import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const releaseDir = path.join(rootDir, "release");
const appcastPath = path.join(rootDir, "appcast.json");

// 1. Run build
execFileSync(process.execPath, [path.join(__dirname, "build.mjs")], {
  stdio: "inherit"
});

// 2. Validate required root files
const info = JSON.parse(readFileSync(path.join(distDir, "info.json"), "utf8"));
const requiredFiles = [
  "info.json",
  "main.js",
  "icon.png",
  "icon-fast.png",
  "icon-accurate.png",
  "icon-polish.png",
  "icon-dict.png"
];
for (const file of requiredFiles) {
  if (!existsSync(path.join(distDir, file))) {
    throw new Error(`Missing required file in dist/: ${file}`);
  }
}

// 3. Create flat zip (.bobplugin)
mkdirSync(releaseDir, { recursive: true });
const assetName = `breeze-v${info.version}.bobplugin`;
const outFile = path.join(releaseDir, assetName);
rmSync(outFile, { force: true });

execFileSync("zip", ["-r", "-X", "-q", outFile, ...requiredFiles], {
  cwd: distDir,
  stdio: "inherit"
});

// 4. Compute SHA-256 and update appcast.json
const sha256 = createHash("sha256").update(readFileSync(outFile)).digest("hex");
const repoSlug = process.env.GITHUB_REPOSITORY || "pipi242526/bob-plugin-breeze";
const downloadUrl = `https://github.com/${repoSlug}/releases/download/v${info.version}/${assetName}`;
const releaseDesc = process.env.RELEASE_DESC || `Breeze v${info.version}`;

let appcast = {
  identifier: info.identifier,
  versions: []
};
if (existsSync(appcastPath)) {
  try {
    const existing = JSON.parse(readFileSync(appcastPath, "utf8"));
    if (Array.isArray(existing.versions)) {
      appcast = existing;
    }
  } catch {
    // Recreate malformed appcast
  }
}

const nextEntry = {
  version: info.version,
  desc: releaseDesc,
  sha256,
  url: downloadUrl,
  minBobVersion: info.minBobVersion,
  timestamp: Date.now()
};

appcast.identifier = info.identifier;
appcast.versions = [
  nextEntry,
  ...appcast.versions.filter((v) => v && v.version !== info.version)
];

writeFileSync(appcastPath, JSON.stringify(appcast, null, 2) + "\n", "utf8");
console.log(`Packaged ${assetName} (sha256=${sha256.slice(0, 12)}…) and updated appcast.json.`);
