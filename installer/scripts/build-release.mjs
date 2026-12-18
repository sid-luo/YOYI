#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { hash: blake3Hash } = require("blake3-wasm");

export const RELEASE_SCHEMA_VERSION = 1;
const MAX_CLOUDFLARE_ASSET_BYTES = 25 * 1024 * 1024;
const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff2": "font/woff2",
};

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultProjectRoot = path.resolve(scriptDir, "../..");
const defaultOutDir = path.join(defaultProjectRoot, "installer/public/releases/current");

function stripJsonCommentsAndCommas(src) {
  let out = "";
  let inStr = false;
  let esc = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLine) {
      if (ch === "\n" || ch === "\r") {
        inLine = false;
        out += ch;
      }
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      inLine = true;
      i += 1;
    } else if (ch === "/" && next === "*") {
      inBlock = true;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/gu, "$1");
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function wranglerAssetHash(filePath, content) {
  const ext = path.extname(filePath).slice(1);
  const input = `${Buffer.from(content).toString("base64")}${ext}`;
  return blake3Hash(input).toString("hex").slice(0, 32);
}

export function contentTypeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

async function exists(p) {
  try {
    await access(p, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function walkFiles(rootDir, relDir = "") {
  const full = path.join(rootDir, relDir);
  const entries = await readdir(full, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, ...rel.split("/"));
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(rootDir, rel)));
    } else if (entry.isFile()) {
      files.push({ abs, rel });
    }
  }
  return files;
}

export async function buildYoyiRelease({
  projectRoot = defaultProjectRoot,
  outputDir = defaultOutDir,
  publicBasePath = "/releases/current",
} = {}) {
  const pkg = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  const wranglerConfig = JSON.parse(
    stripJsonCommentsAndCommas(await readFile(path.join(projectRoot, "wrangler.jsonc"), "utf8")),
  );

  // 1. Build real Worker bundle via Wrangler dry-run
  const tmpBuildDir = await mkdtemp(path.join(tmpdir(), "yoyi-release-build-"));
  let workerBytes;
  try {
    const wranglerBin = path.join(projectRoot, "node_modules/.bin/wrangler");
    execFileSync(wranglerBin, ["deploy", "--dry-run", "--outdir", tmpBuildDir], {
      cwd: projectRoot,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, WRANGLER_LOG: "none", NO_D1_WARNING: "true" },
    });
    const builtFiles = (await readdir(tmpBuildDir)).filter((f) => f.endsWith(".js") || f.endsWith(".mjs"));
    const mainEntry = builtFiles.find((f) => f === "index.js") ?? builtFiles[0];
    if (!mainEntry) throw new Error("Wrangler dry-run did not emit a Worker entry bundle");
    workerBytes = await readFile(path.join(tmpBuildDir, mainEntry));
  } finally {
    await rm(tmpBuildDir, { recursive: true, force: true });
  }

  const workerSha256 = sha256Hex(workerBytes);

  // 2. Collect static assets from public/
  const assetDir = path.resolve(projectRoot, wranglerConfig.assets.directory);
  const st = await stat(assetDir);
  if (!st.isDirectory()) throw new Error(`Missing assets directory: ${assetDir}`);

  const excludedMeta = new Set(["_headers", "_redirects", ".assetsignore"]);
  const rawFiles = (await walkFiles(assetDir)).filter(
    ({ rel }) => !excludedMeta.has(rel) && !rel.endsWith(".map") && !rel.endsWith(".DS_Store"),
  );
  if (rawFiles.length === 0) throw new Error("Static assets directory is empty");

  const headersPath = path.join(assetDir, "_headers");
  const redirectsPath = path.join(assetDir, "_redirects");
  const headersText = (await exists(headersPath)) ? await readFile(headersPath, "utf8") : undefined;
  const redirectsText = (await exists(redirectsPath)) ? await readFile(redirectsPath, "utf8") : undefined;

  const assetManifest = {};
  const rawDescriptors = {};
  const base64Descriptors = {};
  const uniqueBlobs = new Map();
  let totalAssetBytes = 0;

  for (const file of rawFiles) {
    const info = await lstat(file.abs);
    if (info.size > MAX_CLOUDFLARE_ASSET_BYTES) {
      throw new Error(`Asset too large (>25 MiB): ${file.rel}`);
    }
    const content = await readFile(file.abs);
    const hash = wranglerAssetHash(file.rel, content);
    const urlPath = `/${file.rel}`;
    const contentType = contentTypeForPath(file.rel);
    assetManifest[urlPath] = { hash, size: content.byteLength };
    totalAssetBytes += content.byteLength;

    if (!uniqueBlobs.has(hash)) {
      const base64Buf = Buffer.from(content.toString("base64"), "utf8");
      uniqueBlobs.set(hash, { content, base64Buf, contentType });
      rawDescriptors[hash] = {
        path: `${publicBasePath}/assets/raw/${hash}`,
        size: content.byteLength,
        sha256: sha256Hex(content),
        contentType,
      };
      base64Descriptors[hash] = {
        path: `${publicBasePath}/assets/base64/${hash}.b64`,
        size: base64Buf.byteLength,
        sha256: sha256Hex(base64Buf),
      };
    }
  }

  // 3. Assemble clean release directory
  await rm(outputDir, { recursive: true, force: true });
  await mkdir(path.join(outputDir, "worker"), { recursive: true });
  await mkdir(path.join(outputDir, "assets/raw"), { recursive: true });
  await mkdir(path.join(outputDir, "assets/base64"), { recursive: true });

  await writeFile(path.join(outputDir, "worker/main.mjs"), workerBytes);
  for (const [hash, blob] of uniqueBlobs.entries()) {
    await writeFile(path.join(outputDir, "assets/raw", hash), blob.content);
    await writeFile(path.join(outputDir, "assets/base64", `${hash}.b64`), blob.base64Buf);
  }

  const assetConfig = {
    html_handling: wranglerConfig.assets.html_handling ?? "auto-trailing-slash",
    not_found_handling: wranglerConfig.assets.not_found_handling ?? "single-page-application",
    ...(Array.isArray(wranglerConfig.assets.run_worker_first)
      ? { run_worker_first: wranglerConfig.assets.run_worker_first }
      : {}),
    ...(headersText !== undefined ? { _headers: headersText } : {}),
    ...(redirectsText !== undefined ? { _redirects: redirectsText } : {}),
  };

  const bindings = [
    { name: wranglerConfig.assets.binding, type: "assets" },
    ...(wranglerConfig.durable_objects?.bindings ?? []).map((b) => ({
      name: b.name,
      type: "durable_object_namespace",
      class_name: b.class_name,
    })),
  ];

  const todayStamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const version =
    (typeof process.env.YOYI_RELEASE_VERSION === "string" && process.env.YOYI_RELEASE_VERSION.trim()) ||
    (typeof pkg.releaseVersion === "string" && pkg.releaseVersion.trim()) ||
    todayStamp;
  const releaseId = `yoyi-${version}-${workerSha256.slice(0, 10)}`;

  const manifest = {
    schemaVersion: RELEASE_SCHEMA_VERSION,
    release: {
      id: releaseId,
      product: "yoyi",
      version,
      builtAt: new Date().toISOString(),
    },
    worker: {
      path: `${publicBasePath}/worker/main.mjs`,
      mainModule: "main.mjs",
      contentType: "application/javascript+module",
      size: workerBytes.byteLength,
      sha256: workerSha256,
    },
    deployment: {
      compatibilityDate: wranglerConfig.compatibility_date,
      compatibilityFlags: Array.isArray(wranglerConfig.compatibility_flags)
        ? wranglerConfig.compatibility_flags
        : [],
      bindings,
      migrations: wranglerConfig.migrations ?? [],
      assets: { config: assetConfig },
      ...(wranglerConfig.observability ? { observability: wranglerConfig.observability } : {}),
    },
    assets: {
      totalFiles: Object.keys(assetManifest).length,
      totalBytes: totalAssetBytes,
      manifest: assetManifest,
      raw: rawDescriptors,
      base64: base64Descriptors,
    },
  };

  await writeFile(path.join(outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = await buildYoyiRelease();
  console.log(
    `Built YOYI release ${manifest.release.id}: worker=${manifest.worker.size}B, assets=${manifest.assets.totalFiles} files (${manifest.assets.totalBytes}B)`,
  );
}
