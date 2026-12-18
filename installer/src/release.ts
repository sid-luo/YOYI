import { readBoundedResponseBytes, readJsonResponse } from "./bounded-body";
import { InstallerError } from "./errors";
import {
  RELEASE_MANIFEST_PATH,
  RELEASE_SCHEMA_VERSION,
  type YoyiBase64AssetDescriptor,
  type YoyiRawAssetDescriptor,
  type YoyiReleaseManifest,
} from "./release-format";

const HASH_32 = /^[0-9a-f]{32}$/u;
const SHA_256 = /^[0-9a-f]{64}$/u;
const SAFE_RELEASE_PATH = /^\/releases\/current\/[A-Za-z0-9._/-]+$/u;
const MAX_WORKER_BYTES = 10 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validReleasePath(p: unknown): p is string {
  return typeof p === "string" && SAFE_RELEASE_PATH.test(p) && !p.includes("..");
}

function sha256Hex(bytes: Uint8Array): Promise<string> {
  return crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)).then((buf) =>
    [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join(""),
  );
}

export function validateReleaseManifest(value: unknown): YoyiReleaseManifest {
  if (!isRecord(value) || value.schemaVersion !== RELEASE_SCHEMA_VERSION) {
    throw new InstallerError("RELEASE_MANIFEST_INVALID", "YOYI release manifest is missing or incompatible.", 503);
  }
  const release = value.release;
  const worker = value.worker;
  const deployment = value.deployment;
  const assets = value.assets;
  if (!isRecord(release) || !isRecord(worker) || !isRecord(deployment) || !isRecord(assets)) {
    throw new InstallerError("RELEASE_MANIFEST_INVALID", "YOYI release manifest structure is invalid.", 503);
  }
  if (
    release.product !== "yoyi" ||
    typeof release.id !== "string" || !release.id ||
    typeof release.version !== "string" || !release.version ||
    !validReleasePath(worker.path) ||
    typeof worker.mainModule !== "string" || !worker.mainModule ||
    typeof worker.contentType !== "string" || !worker.contentType ||
    typeof worker.size !== "number" || worker.size <= 0 || worker.size > MAX_WORKER_BYTES ||
    typeof worker.sha256 !== "string" || !SHA_256.test(worker.sha256) ||
    typeof deployment.compatibilityDate !== "string" || !deployment.compatibilityDate ||
    !Array.isArray(deployment.compatibilityFlags) ||
    !Array.isArray(deployment.bindings) ||
    !Array.isArray(deployment.migrations) ||
    !isRecord(deployment.assets) || !isRecord(deployment.assets.config) ||
    !isRecord(assets.manifest) || !isRecord(assets.raw) || !isRecord(assets.base64)
  ) {
    throw new InstallerError("RELEASE_MANIFEST_INVALID", "YOYI release manifest fields are invalid.", 503);
  }
  for (const [urlPath, entry] of Object.entries(assets.manifest)) {
    if (!urlPath.startsWith("/") || !isRecord(entry) || typeof entry.hash !== "string" || !HASH_32.test(entry.hash) || typeof entry.size !== "number" || entry.size < 0) {
      throw new InstallerError("RELEASE_MANIFEST_INVALID", "Release asset manifest entry is invalid.", 503);
    }
    const raw = assets.raw[entry.hash];
    const b64 = assets.base64[entry.hash];
    if (
      !isRecord(raw) || !validReleasePath(raw.path) || typeof raw.size !== "number" || typeof raw.contentType !== "string" ||
      !isRecord(b64) || !validReleasePath(b64.path) || typeof b64.size !== "number"
    ) {
      throw new InstallerError("RELEASE_MANIFEST_INVALID", "Release asset descriptor is missing.", 503);
    }
  }
  return value as unknown as YoyiReleaseManifest;
}

export async function openReleaseFile(assetsBinding: Fetcher, requestUrl: string, releasePath: string): Promise<Response> {
  if (!validReleasePath(releasePath)) {
    throw new InstallerError("RELEASE_PATH_INVALID", "Invalid release asset path.", 500);
  }
  const url = new URL(releasePath, requestUrl);
  const response = await assetsBinding.fetch(new Request(url.href, { method: "GET" }));
  if (!response.ok) {
    if (response.body !== null) await response.body.cancel();
    throw new InstallerError("RELEASE_FILE_MISSING", "YOYI release bundle file is missing.", 503);
  }
  return response;
}

export async function loadReleaseManifest(env: Env, requestUrl: string): Promise<YoyiReleaseManifest> {
  const response = await openReleaseFile(env.ASSETS, requestUrl, RELEASE_MANIFEST_PATH);
  const parsed = await readJsonResponse(response, 512 * 1024);
  return validateReleaseManifest(parsed);
}

export async function loadWorkerModule(
  env: Env,
  requestUrl: string,
  manifest: YoyiReleaseManifest,
): Promise<Uint8Array> {
  const response = await openReleaseFile(env.ASSETS, requestUrl, manifest.worker.path);
  const bytes = await readBoundedResponseBytes(response, MAX_WORKER_BYTES);
  if (bytes.byteLength !== manifest.worker.size) {
    throw new InstallerError("WORKER_BUNDLE_SIZE_MISMATCH", "Worker bundle size check failed.", 503);
  }
  const actualSha = await sha256Hex(bytes);
  if (actualSha !== manifest.worker.sha256) {
    throw new InstallerError("WORKER_BUNDLE_HASH_MISMATCH", "Worker bundle SHA-256 verification failed.", 503);
  }
  return bytes;
}

export function rawAssetDescriptor(manifest: YoyiReleaseManifest, hash: string): YoyiRawAssetDescriptor {
  const desc = manifest.assets.raw[hash];
  if (!desc) {
    throw new InstallerError("RELEASE_ASSET_MISSING", "Requested static asset is missing from release bundle.", 503);
  }
  return desc;
}

export function base64AssetDescriptor(manifest: YoyiReleaseManifest, hash: string): YoyiBase64AssetDescriptor {
  const desc = manifest.assets.base64[hash];
  if (!desc) {
    throw new InstallerError("RELEASE_ASSET_MISSING", "Requested base64 static asset is missing from release bundle.", 503);
  }
  return desc;
}
