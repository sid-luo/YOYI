#!/usr/bin/env node
/**
 * Build YOYI static official website -> site-dist/
 * Zero-backend, zero-CDN, reuses docs/assets screenshots & guides without duplicating binaries in git.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SITE_PUBLIC = path.join(__dirname, "public");
const DOCS_ASSETS = path.join(ROOT, "docs", "assets");
const APP_PUBLIC = path.join(ROOT, "public");
const OUT = path.join(ROOT, "site-dist");

const siteConfig = {
  demoUrl: process.env.SITE_DEMO_URL || "https://demo.hiyoyi.com",
  installUrl: process.env.SITE_INSTALL_URL || "https://install.hiyoyi.com",
  upgradeUrl: process.env.SITE_UPGRADE_URL || (process.env.SITE_INSTALL_URL ? `${process.env.SITE_INSTALL_URL.replace(/\/+$/, "")}/upgrade/` : "https://install.hiyoyi.com/upgrade/"),
  repoUrl: process.env.SITE_REPO_URL || "https://github.com/sid-luo/yoyi",
  xUrl: process.env.SITE_X_URL || "https://x.com/Sid_Luo",
  deployButtonUrl: process.env.SITE_DEPLOY_BTN_URL || "https://deploy.workers.cloudflare.com/?url=https://github.com/sid-luo/yoyi",
};

function cleanDirContents(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    return;
  }
  for (const name of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name.startsWith(".DS_Store")) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}

cleanDirContents(OUT);
copyTree(SITE_PUBLIC, OUT);

// Reuse brand icons & social preview from app/docs
for (const icon of ["favicon.svg", "apple-touch-icon.png", "icon-192.png", "icon-512.png"]) {
  const src = path.join(APP_PUBLIC, icon);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(OUT, icon));
}

const assetsOut = path.join(OUT, "assets");
fs.mkdirSync(assetsOut, { recursive: true });
const social = path.join(DOCS_ASSETS, "social-preview.png");
if (fs.existsSync(social)) fs.copyFileSync(social, path.join(assetsOut, "social-preview.png"));
copyTree(path.join(DOCS_ASSETS, "screenshots"), path.join(assetsOut, "screenshots"));
copyTree(path.join(DOCS_ASSETS, "guides"), path.join(assetsOut, "guides"));

fs.writeFileSync(
  path.join(OUT, "site-config.js"),
  `window.YOYI_SITE_CONFIG = ${JSON.stringify(siteConfig, null, 2)};\n`,
  "utf8",
);
fs.writeFileSync(path.join(OUT, ".nojekyll"), "", "utf8");

let files = 0;
let bytes = 0;
function tally(d) {
  for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, entry.name);
    if (entry.isDirectory()) tally(p);
    else { files += 1; bytes += fs.statSync(p).size; }
  }
}
tally(OUT);
console.log(`YOYI static site built -> site-dist/ (${files} files, ${(bytes / (1024 * 1024)).toFixed(2)} MiB)`);
