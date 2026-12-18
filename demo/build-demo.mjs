import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const OUT_DIR = path.join(ROOT, "demo-dist");
const MOCK_SRC = path.join(__dirname, "demo-mock.js");

function copyRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const entry of fs.readdirSync(OUT_DIR)) {
  fs.rmSync(path.join(OUT_DIR, entry), { recursive: true, force: true });
}
copyRecursive(PUBLIC_DIR, OUT_DIR);
fs.copyFileSync(MOCK_SRC, path.join(OUT_DIR, "demo-mock.js"));

// Patch demo-dist/index.html:
// 1. Inject demo-mock.js BEFORE app.js
// 2. Rewrite root-absolute asset paths (/app.css, /app.js, /favicon.svg, etc.) to relative ./ paths
//    so the static bundle works identically on Cloudflare Pages root AND GitHub Pages subpaths (/yoyi/).
let html = fs.readFileSync(path.join(OUT_DIR, "index.html"), "utf8");
html = html
  .replace(/<title>YOYI<\/title>/, "<title>YOYI — Interactive Demo</title>")
  .replace(/(href|src)="\/(favicon\.svg|apple-touch-icon\.png|manifest\.webmanifest|app\.css|app\.js)/g, '$1="./$2')
  .replace(
    /<script\s+src="\.\/app\.js([^"]*)"([^>]*)><\/script>/,
    '<script src="./demo-mock.js?v=20261216a"></script>\n  <script src="./app.js$1"$2></script>',
  );
if (!html.includes("demo-mock.js")) {
  throw new Error("Failed to inject demo-mock.js into demo-dist/index.html");
}
fs.writeFileSync(path.join(OUT_DIR, "index.html"), html, "utf8");

// Patch manifest.webmanifest icon URLs to relative paths as well
const manifestPath = path.join(OUT_DIR, "manifest.webmanifest");
if (fs.existsSync(manifestPath)) {
  const mf = fs.readFileSync(manifestPath, "utf8").replace(/"\/(icon-|apple-touch)/g, '"./$1').replace(/"start_url":\s*"\/"/, '"start_url": "./"');
  fs.writeFileSync(manifestPath, mf, "utf8");
}

// Static hosting headers (Cloudflare Pages) — allow blob: for local CSV export
const headers = `/
  Cache-Control: no-cache, no-store, must-revalidate
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://install.hiyoyi.com; font-src 'self' data:; base-uri 'self'; frame-ancestors 'none'; object-src 'none'

/index.html
  Cache-Control: no-cache, no-store, must-revalidate
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://install.hiyoyi.com; font-src 'self' data:; base-uri 'self'; frame-ancestors 'none'; object-src 'none'
`;
fs.writeFileSync(path.join(OUT_DIR, "_headers"), headers, "utf8");
fs.writeFileSync(path.join(OUT_DIR, ".nojekyll"), "", "utf8");

// Count files & total size
let count = 0;
let bytes = 0;
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else { count += 1; bytes += fs.statSync(p).size; }
  }
}
walk(OUT_DIR);
console.log(`YOYI static demo built -> demo-dist/ (${count} files, ${(bytes / 1024).toFixed(1)} KiB)`);
