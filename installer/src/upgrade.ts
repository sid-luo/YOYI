import {
  CloudflareApiError,
  getWorkerSettings,
  listInstallerBridges,
  listWorkerMetadata,
  readInstallerBridge,
  type InstallerBridge,
  type WorkerUploadMetadata,
} from "./cloudflare-api";
import { InstallerError } from "./errors";
import type { YoyiReleaseManifest } from "./release-format";

const INSTALL_ID = /^yoyi-install-[A-Za-z0-9_-]{22,64}$/u;

export interface UpgradeSnapshot extends InstallerBridge {
  revision: string;
  migrationTag: string;
  namespaceRevision: string;
}

export interface UpgradeTarget {
  snapshot: UpgradeSnapshot;
  settings: Record<string, unknown>;
  currentRelease: string | null;
  currentVersion: string | null;
  upToDate: boolean;
}

export function releaseAnnotation(manifest: YoyiReleaseManifest): string {
  return JSON.stringify({
    yoyiRelease: manifest.release.id,
    version: manifest.release.version,
    workerSha256: manifest.worker.sha256,
  });
}

function asObj(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function reject(message: string): never {
  throw new InstallerError("UPGRADE_UNSUPPORTED", message, 409);
}

export function validateUpgradeSettings(
  settings: Record<string, unknown>,
  migrationTag: string,
  bridge: InstallerBridge,
  manifest: YoyiReleaseManifest,
): void {
  const annotations = asObj(settings.annotations);
  if (!INSTALL_ID.test(bridge.installId) || annotations?.["workers/tag"] !== bridge.installId) {
    reject("Could not verify this Worker was created by YOYI Quick Installer.");
  }
  const latestTag = manifest.deployment.migrations.at(-1)?.tag;
  if (!migrationTag || migrationTag !== latestTag) {
    reject("Database schema version differs and requires a dedicated migration.");
  }
  if (!Array.isArray(settings.bindings)) {
    reject("Could not read existing Worker bindings safely.");
  }
  const bindings = settings.bindings.map(asObj);
  const seen = new Set<string>();
  for (const b of bindings) {
    if (!b || typeof b.name !== "string" || typeof b.type !== "string" || seen.has(b.name)) {
      reject("Existing bindings cannot be safely preserved.");
    }
    seen.add(b.name);
  }
  for (const expected of manifest.deployment.bindings) {
    const actual = bindings.find((item) => item?.name === expected.name);
    if (!actual || actual.type !== expected.type) {
      reject("Existing Worker is missing an expected YOYI binding.");
    }
    if (expected.type === "durable_object_namespace") {
      if (
        actual.class_name !== expected.class_name ||
        (actual.script_name != null && actual.script_name !== bridge.workerName) ||
        actual.environment != null ||
        typeof actual.namespace_id !== "string" || !actual.namespace_id
      ) {
        reject("Durable Object binding does not match YOYI storage.");
      }
    }
  }
  const expectedDoNames = new Set(
    manifest.deployment.bindings.filter((b) => b.type === "durable_object_namespace").map((b) => String(b.name)),
  );
  if (bindings.some((b) => b?.type === "durable_object_namespace" && !expectedDoNames.has(String(b.name)))) {
    reject("Instance contains unexpected extra Durable Object bindings.");
  }
  if (settings.containers != null || settings.exports != null) {
    reject("Instance contains custom container or export bindings.");
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const rec = asObj(value);
  if (rec) {
    return `{${Object.keys(rec).sort().map((k) => `${JSON.stringify(k)}:${canonical(rec[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function revisionOf(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(value)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function inspectUpgradeTarget(options: {
  accountId: string;
  projectName: string;
  accessToken: string;
  manifest: YoyiReleaseManifest;
  fetcher?: typeof fetch;
  known?: { bridge: InstallerBridge; scripts: Array<Record<string, unknown>> };
}): Promise<UpgradeTarget> {
  const bridge =
    options.known?.bridge ??
    (await readInstallerBridge(options.accountId, options.projectName, options.accessToken, options.fetcher));
  const [settings, scripts] = await Promise.all([
    getWorkerSettings(options.accountId, bridge.workerName, options.accessToken, options.fetcher),
    options.known?.scripts ?? listWorkerMetadata(options.accountId, options.accessToken, options.fetcher),
  ]);
  const script = scripts.find((s) => s.id === bridge.workerName);
  if (!script || typeof script.migration_tag !== "string" || typeof script.etag !== "string") {
    reject("Could not confirm current Worker version and database migration state.");
  }
  validateUpgradeSettings(settings, script.migration_tag, bridge, options.manifest);

  let release: Record<string, unknown> | null = null;
  try {
    release = asObj(JSON.parse(String(asObj(settings.annotations)?.["workers/message"] ?? "")));
  } catch {
    // Unknown legacy annotation
  }
  const currentRelease = typeof release?.yoyiRelease === "string" ? release.yoyiRelease : null;
  const currentVersion = typeof release?.version === "string" ? release.version : null;
  const namespaceRevision = await revisionOf(
    (settings.bindings as Array<Record<string, unknown>>)
      .filter((b) => b.type === "durable_object_namespace")
      .map((b) => ({ name: b.name, namespace: b.namespace_id, class: b.class_name }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name))),
  );
  const revision = await revisionOf({ bridge, settings, etag: script.etag, migrationTag: script.migration_tag });
  return {
    snapshot: { ...bridge, revision, namespaceRevision, migrationTag: script.migration_tag },
    settings,
    currentRelease,
    currentVersion,
    upToDate: currentRelease === options.manifest.release.id && release?.workerSha256 === options.manifest.worker.sha256,
  };
}

export async function discoverUpgrades(options: {
  accountId: string;
  accessToken: string;
  manifest: YoyiReleaseManifest;
  fetcher?: typeof fetch;
}): Promise<
  Array<{
    projectName: string;
    workerName: string;
    pagesUrl: string;
    revision: string | null;
    currentVersion: string | null;
    upToDate: boolean;
    eligible: boolean;
    reason?: string;
  }>
> {
  const bridges = await listInstallerBridges(options.accountId, options.accessToken, options.fetcher);
  if (bridges.length > 40) {
    throw new InstallerError("UPGRADE_DISCOVERY_LIMIT", "Too many YOYI instances to inspect at once.", 409);
  }
  const scripts = bridges.length ? await listWorkerMetadata(options.accountId, options.accessToken, options.fetcher) : [];
  const results = [];
  for (const bridge of bridges) {
    try {
      const target = await inspectUpgradeTarget({
        ...options,
        projectName: bridge.projectName,
        known: { bridge, scripts },
      });
      results.push({
        projectName: bridge.projectName,
        workerName: bridge.workerName,
        pagesUrl: bridge.pagesUrl,
        revision: target.snapshot.revision,
        currentVersion: target.currentVersion,
        upToDate: target.upToDate,
        eligible: true,
      });
    } catch (error) {
      if (error instanceof CloudflareApiError || !(error instanceof InstallerError) || error.code !== "UPGRADE_UNSUPPORTED") {
        throw error;
      }
      results.push({
        projectName: bridge.projectName,
        workerName: bridge.workerName,
        pagesUrl: bridge.pagesUrl,
        revision: null,
        currentVersion: null,
        upToDate: false,
        eligible: false,
        reason: error.message,
      });
    }
  }
  return results;
}

export function createUpgradeMetadata(
  manifest: YoyiReleaseManifest,
  target: UpgradeTarget,
  completionJwt: string,
): WorkerUploadMetadata {
  validateUpgradeSettings(target.settings, target.snapshot.migrationTag, target.snapshot, manifest);
  const bindings = target.settings.bindings as Array<Record<string, unknown>>;
  const metadata: WorkerUploadMetadata = {
    main_module: manifest.worker.mainModule,
    keep_bindings: [...new Set([...bindings.map((b) => String(b.type)), "plain_text", "json", "secret_text", "secret_key"])].filter(
      (type) => type !== "assets",
    ),
    bindings: manifest.deployment.bindings.filter((b) => b.type === "assets").map((b) => ({ ...b })),
    compatibility_date: manifest.deployment.compatibilityDate,
    compatibility_flags: [...manifest.deployment.compatibilityFlags],
    migrations: {
      old_tag: target.snapshot.migrationTag,
      new_tag: target.snapshot.migrationTag,
      steps: [],
    },
    assets: {
      jwt: completionJwt,
      config: { ...manifest.deployment.assets.config, ...asObj(asObj(target.settings.assets)?.config) },
    },
    annotations: {
      "workers/tag": target.snapshot.installId,
      "workers/message": releaseAnnotation(manifest),
    },
  };
  for (const key of [
    "observability",
    "limits",
    "placement",
    "logpush",
    "tail_consumers",
    "streaming_tail_consumers",
    "cache_options",
    "usage_model",
    "tags",
  ] as const) {
    if (target.settings[key] !== undefined) Object.assign(metadata, { [key]: target.settings[key] });
  }
  return metadata;
}
