import {
  createAssetUploadSession,
  enableScriptSubdomain,
  ensureAccountSubdomain,
  ensurePagesBridge,
  getWorkerDeploymentTag,
  listAccounts,
  proxyBulkAssetBucket,
  proxySingleAsset,
  scriptExists,
  uploadExistingWorkerScript,
  uploadWorkerScript,
  validateAccountId,
  validateWorkerName,
  type WorkerUploadMetadata,
} from "./cloudflare-api";
import { InstallerError } from "./errors";
import { loadReleaseManifest, loadWorkerModule } from "./release";
import type { YoyiReleaseManifest } from "./release-format";
import { createBulkReleaseUpload, createSingleReleaseUpload } from "./release-upload";
import {
  openOpaqueToken,
  randomBase64Url,
  randomLowercaseAlphanumeric,
  sealOpaqueToken,
  timingSafeStringEqual,
  type AuthSessionPayload,
} from "./session";
import {
  createUpgradeMetadata,
  inspectUpgradeTarget,
  releaseAnnotation,
  type UpgradeSnapshot,
  type UpgradeTarget,
} from "./upgrade";

const JOB_PURPOSE = "yoyi-deploy-job-v1";
const JOB_SCHEMA_VERSION = 1;
const HASH_32 = /^[0-9a-f]{32}$/u;
const DEPLOYMENT_ID = /^yoyi-install-[A-Za-z0-9_-]{22,64}$/u;
const PAGES_PROJECT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const MAX_ASSETS = 5_000;
const MAX_UPLOAD_JWT_LENGTH = 16_384;

const WEAK_SECRETS = new Set([
  "123456789012",
  "password1234",
  "nightscout12",
  "lightscout12",
  "yoyi12345678",
  "qwertyuiop12",
  "aaaaaaaaaaaa",
]);

export type DisplayUnits = "mmol" | "mg";
export type PrivacyMode = "private" | "public";

export interface InstallSettings {
  displayUnits: DisplayUnits;
  privacyMode: PrivacyMode;
  customTitle: string;
}

export const DEFAULT_INSTALL_SETTINGS: Readonly<InstallSettings> = Object.freeze({
  displayUnits: "mmol",
  privacyMode: "public",
  customTitle: "YOYI",
});

export interface DeployInput {
  accountId: string;
  scriptName: string;
  apiSecret: string;
  settings: InstallSettings;
}

export interface UpgradeInput {
  accountId: string;
  projectName: string;
  revision: string;
  confirmUpgrade: true;
}

export type DeployMode = "bulk" | "single";

export interface DeployStepResult {
  ok: true;
  jobToken: string;
  mode: DeployMode;
  totalBatches: number;
  progress: {
    completed: number;
    total: number;
    uploadedAssets: number;
    totalAssets: number;
  };
  hasMore: boolean;
}

export interface FinishedDeployment {
  ok: true;
  url: string;
  pagesUrl: string;
  workerUrl: string;
  scriptName: string;
  pagesProjectName: string;
  version: string;
  deploymentId: string;
  jobId: string;
  upgraded?: true;
}

interface DeploymentJob {
  kind: "deploy-job";
  schemaVersion: typeof JOB_SCHEMA_VERSION;
  jobId: string;
  deploymentId: string;
  pagesProjectName: string;
  upgrade?: UpgradeSnapshot;
  sessionId: string;
  releaseId: string;
  releaseWorkerSha256: string;
  accountId: string;
  scriptName: string;
  apiSecret?: string;
  settings?: InstallSettings;
  mode: DeployMode;
  batches: string[][];
  nextBatch: number;
  uploadJwt: string;
  completionJwt?: string;
  createdAt: number;
  expiresAt: number;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function validateApiSecretStrength(secret: string): { ok: true } | { ok: false; reason: string } {
  if (secret.length < 12 || secret.length > 128) {
    return { ok: false, reason: "API_SECRET must be between 12 and 128 characters." };
  }
  if (/[\r\n\0]/u.test(secret)) {
    return { ok: false, reason: "API_SECRET cannot contain control characters." };
  }
  if (!/[a-z]/u.test(secret) || !/[A-Z]/u.test(secret) || !/[0-9]/u.test(secret)) {
    return { ok: false, reason: "API_SECRET must contain uppercase, lowercase, and numeric characters." };
  }
  if (WEAK_SECRETS.has(secret.toLowerCase())) {
    return { ok: false, reason: "API_SECRET is too weak. Please choose a stronger password." };
  }
  return { ok: true };
}

function parseInstallSettings(raw: unknown): InstallSettings {
  if (raw === undefined || raw === null) return { ...DEFAULT_INSTALL_SETTINGS };
  const obj = asObj(raw);
  if (!obj) throw new InstallerError("SETTINGS_INVALID", "Invalid installation preferences.", 400);
  const displayUnits: DisplayUnits = obj.displayUnits === "mg" ? "mg" : obj.displayUnits === "mmol" || obj.displayUnits === undefined ? "mmol" : (() => {
    throw new InstallerError("SETTINGS_INVALID", "displayUnits must be mmol or mg.", 400);
  })();
  const privacyMode: PrivacyMode = obj.privacyMode === "private" ? "private" : obj.privacyMode === "public" || obj.privacyMode === undefined ? "public" : (() => {
    throw new InstallerError("SETTINGS_INVALID", "privacyMode must be private or public.", 400);
  })();
  const rawTitle = typeof obj.customTitle === "string" ? obj.customTitle.trim() : "YOYI";
  const customTitle = rawTitle.length > 0 && rawTitle.length <= 40 ? rawTitle : "YOYI";
  return { displayUnits, privacyMode, customTitle };
}

export function parseDeployInput(value: unknown): DeployInput {
  const obj = asObj(value);
  if (!obj || typeof obj.accountId !== "string" || !validateAccountId(obj.accountId)) {
    throw new InstallerError("ACCOUNT_ID_INVALID", "Please select a valid Cloudflare account.", 400);
  }
  const scriptName = typeof obj.scriptName === "string" && obj.scriptName.trim()
    ? obj.scriptName.trim().toLowerCase()
    : `yoyi-${randomLowercaseAlphanumeric(6)}`;
  if (!validateWorkerName(scriptName)) {
    throw new InstallerError("SCRIPT_NAME_INVALID", "Worker name must use lowercase letters, digits, and hyphens.", 400);
  }
  if (typeof obj.apiSecret !== "string") {
    throw new InstallerError("API_SECRET_INVALID", "Please enter an API_SECRET.", 400);
  }
  const apiSecret = obj.apiSecret.trim();
  const strength = validateApiSecretStrength(apiSecret);
  if (!strength.ok) {
    throw new InstallerError("API_SECRET_WEAK", strength.reason, 400);
  }
  return {
    accountId: obj.accountId,
    scriptName,
    apiSecret,
    settings: parseInstallSettings(obj.settings),
  };
}

export function parseUpgradeInput(value: unknown): UpgradeInput {
  const obj = asObj(value);
  if (
    !obj ||
    typeof obj.accountId !== "string" || !validateAccountId(obj.accountId) ||
    typeof obj.projectName !== "string" || !PAGES_PROJECT_NAME.test(obj.projectName) ||
    typeof obj.revision !== "string" || !/^[0-9a-f]{64}$/u.test(obj.revision) ||
    obj.confirmUpgrade !== true
  ) {
    throw new InstallerError("UPGRADE_INPUT_INVALID", "Please select an instance and confirm the upgrade.", 400);
  }
  return {
    accountId: obj.accountId,
    projectName: obj.projectName,
    revision: obj.revision,
    confirmUpgrade: true,
  };
}

export function parseJobTokenInput(value: unknown): string {
  const obj = asObj(value);
  if (!obj || typeof obj.jobToken !== "string" || obj.jobToken.length < 32 || obj.jobToken.length > 64 * 1024) {
    throw new InstallerError("DEPLOY_JOB_INVALID", "Invalid deployment job token.", 400);
  }
  return obj.jobToken;
}

export function parseFinishInput(value: unknown): { jobToken: string; locale?: "zh" | "en" } {
  const jobToken = parseJobTokenInput(value);
  const obj = asObj(value);
  const locale = obj?.locale === "zh" || obj?.locale === "en" ? obj.locale : undefined;
  return locale ? { jobToken, locale } : { jobToken };
}

function parseUploadJwt(jwt: string): { singleAssetUploads: boolean; expiresAt: number | null } {
  const parts = jwt.split(".");
  if (parts.length !== 3) return { singleAssetUploads: false, expiresAt: null };
  try {
    const padded = parts[1]!.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (parts[1]!.length % 4)) % 4);
    const parsed = JSON.parse(atob(padded)) as Record<string, unknown>;
    const exp = typeof parsed.exp === "number" && Number.isFinite(parsed.exp) ? Math.floor(parsed.exp * 1000) : null;
    return { singleAssetUploads: parsed.single_asset_uploads === true, expiresAt: exp };
  } catch {
    return { singleAssetUploads: false, expiresAt: null };
  }
}

function normalizeBatches(rawBuckets: string[][], mode: DeployMode, manifest: YoyiReleaseManifest): string[][] {
  const validHashes = manifest.assets.raw;
  const seen = new Set<string>();
  const batches: string[][] = [];
  for (const bucket of rawBuckets) {
    const clean: string[] = [];
    for (const hash of bucket) {
      if (!HASH_32.test(hash) || !validHashes[hash] || seen.has(hash)) continue;
      seen.add(hash);
      clean.push(hash);
    }
    if (clean.length === 0) continue;
    if (mode === "single") {
      for (const h of clean) batches.push([h]);
    } else {
      batches.push(clean);
    }
  }
  return batches;
}

function validJob(value: unknown): value is DeploymentJob {
  const j = asObj(value);
  if (!j) return false;
  if (
    j.kind !== "deploy-job" ||
    j.schemaVersion !== JOB_SCHEMA_VERSION ||
    typeof j.jobId !== "string" || j.jobId.length < 16 ||
    typeof j.deploymentId !== "string" || !DEPLOYMENT_ID.test(j.deploymentId) ||
    typeof j.pagesProjectName !== "string" || !PAGES_PROJECT_NAME.test(j.pagesProjectName) ||
    typeof j.sessionId !== "string" || j.sessionId.length < 32 ||
    typeof j.releaseId !== "string" || !j.releaseId ||
    typeof j.releaseWorkerSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(j.releaseWorkerSha256) ||
    typeof j.accountId !== "string" || !validateAccountId(j.accountId) ||
    typeof j.scriptName !== "string" || !validateWorkerName(j.scriptName) ||
    (j.mode !== "bulk" && j.mode !== "single") ||
    !Array.isArray(j.batches) ||
    typeof j.nextBatch !== "number" || !Number.isSafeInteger(j.nextBatch) || j.nextBatch < 0 || j.nextBatch > j.batches.length ||
    typeof j.uploadJwt !== "string" || !j.uploadJwt || j.uploadJwt.length > MAX_UPLOAD_JWT_LENGTH ||
    (j.completionJwt !== undefined && (typeof j.completionJwt !== "string" || !j.completionJwt || j.completionJwt.length > MAX_UPLOAD_JWT_LENGTH)) ||
    typeof j.createdAt !== "number" || typeof j.expiresAt !== "number" || j.expiresAt <= j.createdAt
  ) {
    return false;
  }
  let count = 0;
  for (const batch of j.batches) {
    if (!Array.isArray(batch) || batch.length === 0) return false;
    count += batch.length;
  }
  return count <= MAX_ASSETS;
}

async function sealJob(job: DeploymentJob, env: Env): Promise<string> {
  return sealOpaqueToken(job, env.SESSION_SECRET, JOB_PURPOSE);
}

async function openJob(
  jobToken: string,
  session: AuthSessionPayload,
  manifest: YoyiReleaseManifest,
  env: Env,
  now = Date.now(),
): Promise<DeploymentJob> {
  const value = await openOpaqueToken(jobToken, env.SESSION_SECRET, JOB_PURPOSE);
  if (!validJob(value)) throw new InstallerError("DEPLOY_JOB_INVALID", "Deployment job is invalid or tampered.", 400);
  if (value.expiresAt <= now) throw new InstallerError("DEPLOY_JOB_EXPIRED", "Deployment job expired. Please restart.", 401);
  if (value.expiresAt > session.expiresAt || !(await timingSafeStringEqual(value.sessionId, session.sessionId))) {
    throw new InstallerError("DEPLOY_JOB_SESSION_MISMATCH", "Deployment job does not match the current session.", 403);
  }
  if (value.releaseId !== manifest.release.id || value.releaseWorkerSha256 !== manifest.worker.sha256) {
    throw new InstallerError("DEPLOY_RELEASE_CHANGED", "Installer release changed. Please restart.", 409);
  }
  return value;
}

async function assertAccountAuthorized(accountId: string, accessToken: string, fetcher: typeof fetch): Promise<void> {
  const accounts = await listAccounts(accessToken, fetcher);
  if (!accounts.some((a) => a.id === accountId)) {
    throw new InstallerError("ACCOUNT_NOT_AUTHORIZED", "Selected Cloudflare account is not authorized in this session.", 403);
  }
}

async function stepResult(job: DeploymentJob, env: Env): Promise<DeployStepResult> {
  let uploadedAssets = 0;
  let totalAssets = 0;
  for (let i = 0; i < job.batches.length; i += 1) {
    const len = job.batches[i]?.length ?? 0;
    totalAssets += len;
    if (i < job.nextBatch) uploadedAssets += len;
  }
  return {
    ok: true,
    jobToken: await sealJob(job, env),
    mode: job.mode,
    totalBatches: job.batches.length,
    progress: {
      completed: job.nextBatch,
      total: job.batches.length,
      uploadedAssets,
      totalAssets,
    },
    hasMore: job.nextBatch < job.batches.length,
  };
}

async function prepareDeploymentJob(options: {
  env: Env;
  session: AuthSessionPayload;
  accessToken: string;
  manifest: YoyiReleaseManifest;
  accountId: string;
  scriptName: string;
  apiSecret?: string;
  settings?: InstallSettings;
  upgrade?: UpgradeTarget;
  fetcher?: typeof fetch;
  now?: number;
}): Promise<DeployStepResult> {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now();
  const upload = await createAssetUploadSession(
    options.accountId,
    options.scriptName,
    options.accessToken,
    options.manifest.assets.manifest,
    fetcher,
  );
  const uploadJwt = parseUploadJwt(upload.jwt);
  const mode: DeployMode = uploadJwt.singleAssetUploads ? "single" : "bulk";
  const batches = normalizeBatches(upload.buckets, mode, options.manifest);
  const expiresAt = Math.min(options.session.expiresAt, uploadJwt.expiresAt ?? options.session.expiresAt);
  if (expiresAt <= now) {
    throw new InstallerError("ASSET_UPLOAD_SESSION_EXPIRED", "Cloudflare asset upload session expired.", 502);
  }
  const installId = options.upgrade?.snapshot.installId ?? `yoyi-install-${randomBase64Url(18)}`;
  const pagesProjectName = options.upgrade?.snapshot.projectName ?? `yoyi-${randomLowercaseAlphanumeric(8)}`;
  const job: DeploymentJob = {
    kind: "deploy-job",
    schemaVersion: JOB_SCHEMA_VERSION,
    jobId: randomBase64Url(24),
    deploymentId: installId,
    pagesProjectName,
    ...(options.upgrade ? { upgrade: options.upgrade.snapshot } : {}),
    sessionId: options.session.sessionId,
    releaseId: options.manifest.release.id,
    releaseWorkerSha256: options.manifest.worker.sha256,
    accountId: options.accountId,
    scriptName: options.scriptName,
    ...(options.apiSecret !== undefined ? { apiSecret: options.apiSecret } : {}),
    ...(options.settings !== undefined ? { settings: options.settings } : {}),
    mode,
    batches,
    nextBatch: 0,
    uploadJwt: upload.jwt,
    ...(batches.length === 0 ? { completionJwt: upload.jwt } : {}),
    createdAt: now,
    expiresAt,
  };
  return stepResult(job, options.env);
}

export async function startDeployment(options: {
  env: Env;
  requestUrl: string;
  accessToken: string;
  session: AuthSessionPayload;
  input: DeployInput;
  fetcher?: typeof fetch;
  now?: number;
}): Promise<DeployStepResult> {
  const fetcher = options.fetcher ?? fetch;
  const manifest = await loadReleaseManifest(options.env, options.requestUrl);
  await assertAccountAuthorized(options.input.accountId, options.accessToken, fetcher);
  if (await scriptExists(options.input.accountId, options.input.scriptName, options.accessToken, fetcher)) {
    throw new InstallerError("WORKER_ALREADY_EXISTS", "A Worker with this name already exists and will not be overwritten.", 409);
  }
  return prepareDeploymentJob({
    ...options,
    manifest,
    accountId: options.input.accountId,
    scriptName: options.input.scriptName,
    apiSecret: options.input.apiSecret,
    settings: options.input.settings,
  });
}

export async function startUpgrade(options: {
  env: Env;
  requestUrl: string;
  accessToken: string;
  session: AuthSessionPayload;
  input: UpgradeInput;
  fetcher?: typeof fetch;
  now?: number;
}): Promise<DeployStepResult> {
  const fetcher = options.fetcher ?? fetch;
  const manifest = await loadReleaseManifest(options.env, options.requestUrl);
  await assertAccountAuthorized(options.input.accountId, options.accessToken, fetcher);
  const target = await inspectUpgradeTarget({
    accountId: options.input.accountId,
    projectName: options.input.projectName,
    accessToken: options.accessToken,
    manifest,
    fetcher,
  });
  if (target.upToDate) {
    throw new InstallerError("UPGRADE_ALREADY_CURRENT", "This YOYI instance is already on the latest release.", 409);
  }
  if (target.snapshot.revision !== options.input.revision) {
    throw new InstallerError("UPGRADE_TARGET_CHANGED", "Instance settings changed after inspection. Please refresh and try again.", 409);
  }
  return prepareDeploymentJob({
    ...options,
    manifest,
    accountId: options.input.accountId,
    scriptName: target.snapshot.workerName,
    upgrade: target,
  });
}

/**
 * 100% 边缘机房内部流式直传：直接从 Installer 自身的 ASSETS 读取静态资产并推给 Cloudflare API，
 * 0 字节经过用户的本地网络。
 */
export async function advanceDeploymentAssetsFromRelease(options: {
  env: Env;
  requestUrl: string;
  session: AuthSessionPayload;
  jobToken: string;
  fetcher?: typeof fetch;
  now?: number;
}): Promise<DeployStepResult> {
  const fetcher = options.fetcher ?? fetch;
  const manifest = await loadReleaseManifest(options.env, options.requestUrl);
  const job = await openJob(options.jobToken, options.session, manifest, options.env, options.now);
  const hashes = job.batches[job.nextBatch];
  if (!hashes || hashes.length === 0) {
    return stepResult(job, options.env);
  }

  let completionJwt: string | null = null;
  if (job.mode === "single") {
    const hash = hashes[0]!;
    const prepared = createSingleReleaseUpload({
      assetsBinding: options.env.ASSETS,
      requestUrl: options.requestUrl,
      manifest,
      hash,
    });
    completionJwt = await proxySingleAsset(
      job.accountId,
      hash,
      job.uploadJwt,
      prepared.body,
      prepared.contentType,
      prepared.contentLength,
      fetcher,
    );
  } else {
    const prepared = createBulkReleaseUpload({
      assetsBinding: options.env.ASSETS,
      requestUrl: options.requestUrl,
      manifest,
      hashes,
    });
    completionJwt = await proxyBulkAssetBucket(
      job.accountId,
      job.uploadJwt,
      prepared.body,
      prepared.contentType,
      prepared.contentLength,
      fetcher,
    );
  }

  job.nextBatch += 1;
  if (completionJwt !== null) {
    job.completionJwt = completionJwt;
  }
  return stepResult(job, options.env);
}

function buildNewInstallMetadata(
  manifest: YoyiReleaseManifest,
  job: DeploymentJob,
  completionJwt: string,
): WorkerUploadMetadata {
  const settings = job.settings ?? DEFAULT_INSTALL_SETTINGS;
  const bindings: Array<Record<string, unknown>> = manifest.deployment.bindings.map((b) => ({ ...b }));
  bindings.push(
    { name: "API_SECRET", type: "plain_text", text: job.apiSecret ?? "" },
    { name: "AUTH_DEFAULT_ROLES", type: "plain_text", text: settings.privacyMode === "public" ? "readable" : "denied" },
    { name: "DISPLAY_UNITS", type: "plain_text", text: settings.displayUnits },
    { name: "CUSTOM_TITLE", type: "plain_text", text: settings.customTitle },
  );
  const latestMigration = manifest.deployment.migrations.at(-1);
  if (!latestMigration) {
    throw new InstallerError("RELEASE_MANIFEST_INVALID", "Release manifest is missing SQLite migrations.", 500);
  }
  return {
    main_module: manifest.worker.mainModule,
    bindings,
    compatibility_date: manifest.deployment.compatibilityDate,
    compatibility_flags: [...manifest.deployment.compatibilityFlags],
    migrations: {
      new_tag: latestMigration.tag,
      steps: manifest.deployment.migrations.map((m) => ({
        ...(m.new_sqlite_classes ? { new_sqlite_classes: [...m.new_sqlite_classes] } : {}),
      })),
    },
    assets: {
      jwt: completionJwt,
      config: { ...manifest.deployment.assets.config },
    },
    annotations: {
      "workers/tag": job.deploymentId,
      "workers/message": releaseAnnotation(manifest),
    },
    ...(manifest.deployment.observability ? { observability: { ...manifest.deployment.observability } } : {}),
  };
}

export async function finishDeployment(options: {
  env: Env;
  requestUrl: string;
  accessToken: string;
  session: AuthSessionPayload;
  jobToken: string;
  fetcher?: typeof fetch;
  now?: number;
}): Promise<FinishedDeployment> {
  const fetcher = options.fetcher ?? fetch;
  const manifest = await loadReleaseManifest(options.env, options.requestUrl);
  const job = await openJob(options.jobToken, options.session, manifest, options.env, options.now);
  if (job.nextBatch < job.batches.length || !job.completionJwt) {
    throw new InstallerError("ASSETS_UPLOAD_INCOMPLETE", "Static assets upload is not complete yet.", 409);
  }

  const workerModule = await loadWorkerModule(options.env, options.requestUrl, manifest);

  if (job.upgrade) {
    const target = await inspectUpgradeTarget({
      accountId: job.accountId,
      projectName: job.upgrade.projectName,
      accessToken: options.accessToken,
      manifest,
      fetcher,
    });
    if (target.snapshot.revision !== job.upgrade.revision) {
      throw new InstallerError("UPGRADE_TARGET_CHANGED", "Instance changed during upgrade. Please refresh and retry.", 409);
    }
    const metadata = createUpgradeMetadata(manifest, target, job.completionJwt);
    await uploadExistingWorkerScript(
      job.accountId,
      job.scriptName,
      options.accessToken,
      metadata,
      workerModule,
      manifest.worker.contentType,
      fetcher,
    );
    const subdomain = await ensureAccountSubdomain(job.accountId, job.scriptName, options.accessToken, fetcher);
    const workerUrl = `https://${job.scriptName}.${subdomain}.workers.dev`;
    return {
      ok: true,
      upgraded: true,
      url: job.upgrade.pagesUrl,
      pagesUrl: job.upgrade.pagesUrl,
      workerUrl,
      scriptName: job.scriptName,
      pagesProjectName: job.upgrade.projectName,
      version: manifest.release.version,
      deploymentId: job.deploymentId,
      jobId: job.jobId,
    };
  }

  const existingTag = await getWorkerDeploymentTag(job.accountId, job.scriptName, options.accessToken, fetcher);
  if (existingTag !== null && existingTag !== job.deploymentId) {
    throw new InstallerError("WORKER_ALREADY_EXISTS", "A Worker with this name already exists and will not be overwritten.", 409);
  }
  if (existingTag === null) {
    const metadata = buildNewInstallMetadata(manifest, job, job.completionJwt);
    await uploadWorkerScript(
      job.accountId,
      job.scriptName,
      options.accessToken,
      metadata,
      workerModule,
      manifest.worker.contentType,
      fetcher,
    );
  }

  const subdomain = await ensureAccountSubdomain(job.accountId, job.scriptName, options.accessToken, fetcher);
  await enableScriptSubdomain(job.accountId, job.scriptName, options.accessToken, fetcher);
  const bridge = await ensurePagesBridge({
    accountId: job.accountId,
    projectName: job.pagesProjectName,
    workerName: job.scriptName,
    installId: job.deploymentId,
    accessToken: options.accessToken,
    fetcher,
  });
  const workerUrl = `https://${job.scriptName}.${subdomain}.workers.dev`;
  return {
    ok: true,
    url: bridge.pagesUrl,
    pagesUrl: bridge.pagesUrl,
    workerUrl,
    scriptName: job.scriptName,
    pagesProjectName: bridge.projectName,
    version: manifest.release.version,
    deploymentId: job.deploymentId,
    jobId: job.jobId,
  };
}
