import { readJsonResponse } from "./bounded-body";
import { InstallerError } from "./errors";

const API_BASE = "https://api.cloudflare.com/client/v4";
const ACCOUNT_ID = /^[0-9a-f]{32}$/u;
const SCRIPT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const INSTALL_ID = /^yoyi-install-[A-Za-z0-9_-]{22,64}$/u;
const PAGES_SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pages\.dev$/u;
const PAGES_PRODUCTION_BRANCH = "main";
const PAGES_SERVICE_BINDING = "YOYI";
const PAGES_INSTALL_MARKER = "YOYI_INSTALL_ID";
const PAGES_DEPLOYMENT_MARKER_PREFIX = "YOYI bridge ";
const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PAGES_BRIDGE_SCRIPT = "export default { fetch(request, env) { return env.YOYI.fetch(request); } };\n";

interface ApiIssue {
  code?: number;
  message?: string;
}

interface ApiEnvelope {
  success: boolean;
  result?: unknown;
  errors?: ApiIssue[] | null;
  result_info?: {
    page?: number;
    total_pages?: number;
  };
}

export interface CloudflareAccount {
  id: string;
  name: string;
}

export interface AssetUploadSession {
  jwt: string;
  buckets: string[][];
}

export interface WorkerUploadMetadata {
  [key: string]: unknown;
  keep_bindings?: string[];
  main_module: string;
  bindings: Array<Record<string, unknown>>;
  compatibility_date: string;
  compatibility_flags: string[];
  migrations: {
    old_tag?: string;
    new_tag: string;
    steps: Array<Record<string, unknown>>;
  };
  assets: {
    jwt: string;
    config: Record<string, unknown>;
  };
  annotations: Record<string, string>;
  observability?: Record<string, unknown>;
}

export interface EnsurePagesBridgeOptions {
  accountId: string;
  projectName: string;
  workerName: string;
  installId: string;
  accessToken: string;
  fetcher?: typeof fetch;
}

export interface PagesBridgeResult {
  projectName: string;
  pagesUrl: string;
}

export interface InstallerBridge {
  projectName: string;
  workerName: string;
  installId: string;
  pagesUrl: string;
}

export class CloudflareApiError extends InstallerError {
  readonly upstreamCode: number | null;
  readonly upstreamStatus: number;

  constructor(status: number, upstreamCode: number | null, cause?: unknown) {
    const expired = status === 401;
    const forbidden = status === 403;
    super(
      expired ? "CLOUDFLARE_AUTH_EXPIRED" : forbidden ? "CLOUDFLARE_PERMISSION_DENIED" : "CLOUDFLARE_API_ERROR",
      expired
        ? "Cloudflare authorization expired. Please reconnect."
        : forbidden
          ? upstreamCode === null
            ? "Cloudflare denied this request due to missing permissions. Please reconnect and approve the required permissions."
            : `Cloudflare denied this request due to missing permissions (code ${upstreamCode}). Please reconnect and approve the required permissions.`
          : upstreamCode === null
            ? "Cloudflare could not complete the deployment request right now."
            : `Cloudflare rejected the request (code ${upstreamCode}).`,
      expired ? 401 : forbidden ? 403 : status === 429 ? 429 : 502,
      cause,
    );
    this.name = "CloudflareApiError";
    this.upstreamCode = upstreamCode;
    this.upstreamStatus = status;
  }
}

function isApiEnvelope(value: unknown): value is ApiEnvelope {
  return typeof value === "object" && value !== null && typeof (value as Record<string, unknown>).success === "boolean";
}

function firstErrorCode(envelope: ApiEnvelope): number | null {
  const code = envelope.errors?.[0]?.code;
  return typeof code === "number" && Number.isFinite(code) ? code : null;
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validateIdentifiers(accountId: string, scriptName?: string): void {
  if (!ACCOUNT_ID.test(accountId)) {
    throw new InstallerError("ACCOUNT_ID_INVALID", "Invalid Cloudflare account ID.", 400);
  }
  if (scriptName !== undefined && !SCRIPT_NAME.test(scriptName)) {
    throw new InstallerError("SCRIPT_NAME_INVALID", "Invalid Worker name.", 400);
  }
}

export function validateWorkerName(scriptName: string): boolean {
  return SCRIPT_NAME.test(scriptName);
}

export function validateAccountId(accountId: string): boolean {
  return ACCOUNT_ID.test(accountId);
}

function bearerHeaders(accessToken: string, extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${accessToken}`);
  return headers;
}

async function apiEnvelopeRequest(
  path: string,
  accessToken: string,
  init: RequestInit = {},
  fetcher: typeof fetch = fetch,
): Promise<ApiEnvelope> {
  const response = await fetcher(`${API_BASE}${path}`, {
    ...init,
    headers: bearerHeaders(accessToken, init.headers),
  });
  const parsed = await readJsonResponse(response);
  if (!isApiEnvelope(parsed)) throw new CloudflareApiError(response.status, null);
  if (!response.ok || !parsed.success) {
    throw new CloudflareApiError(response.status, firstErrorCode(parsed), parsed.errors?.[0]?.message);
  }
  return parsed;
}

function randomHex(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(length / 2)));
  let result = "";
  for (const byte of bytes) result += byte.toString(16).padStart(2, "0");
  return result.slice(0, length);
}

export async function getCurrentUserEmail(accessToken: string, fetcher: typeof fetch = fetch): Promise<string> {
  const envelope = await apiEnvelopeRequest("/user", accessToken, {}, fetcher);
  const rec = recordValue(envelope.result);
  const value = rec?.email;
  if (typeof value !== "string") throw new CloudflareApiError(502, null);
  const email = value.trim().toLowerCase();
  const sep = email.lastIndexOf("@");
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email) || sep < 1 || sep > 64 || email.length - sep - 1 > 253) {
    throw new CloudflareApiError(502, null);
  }
  return email;
}

export async function listAccounts(accessToken: string, fetcher: typeof fetch = fetch): Promise<CloudflareAccount[]> {
  const accounts: CloudflareAccount[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= 10; page += 1) {
    const envelope = await apiEnvelopeRequest(`/accounts?page=${page}&per_page=50&direction=asc`, accessToken, {}, fetcher);
    if (!Array.isArray(envelope.result)) throw new CloudflareApiError(502, null);
    for (const candidate of envelope.result) {
      const rec = recordValue(candidate);
      if (rec && typeof rec.id === "string" && ACCOUNT_ID.test(rec.id) && typeof rec.name === "string" && rec.name.length > 0 && rec.name.length <= 256 && !seen.has(rec.id)) {
        seen.add(rec.id);
        accounts.push({ id: rec.id, name: rec.name });
      }
    }
    const totalPages = envelope.result_info?.total_pages;
    if (envelope.result.length < 50 || typeof totalPages !== "number" || page >= totalPages) break;
  }
  return accounts;
}

export async function scriptExists(
  accountId: string,
  scriptName: string,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  validateIdentifiers(accountId, scriptName);
  const response = await fetcher(`${API_BASE}/accounts/${accountId}/workers/scripts/${scriptName}`, {
    headers: bearerHeaders(accessToken),
  });
  if (response.body !== null) await response.body.cancel();
  if (response.status === 404) return false;
  if (response.ok) return true;
  throw new CloudflareApiError(response.status, null);
}

async function getAccountSubdomain(accountId: string, accessToken: string, fetcher: typeof fetch): Promise<string | null> {
  try {
    const envelope = await apiEnvelopeRequest(`/accounts/${accountId}/workers/subdomain`, accessToken, {}, fetcher);
    const value = recordValue(envelope.result)?.subdomain;
    if (typeof value !== "string" || !SUBDOMAIN.test(value)) throw new CloudflareApiError(502, null);
    return value;
  } catch (error) {
    if (error instanceof CloudflareApiError && (error.upstreamCode === 10007 || error.upstreamStatus === 404)) {
      return null;
    }
    throw error;
  }
}

async function subdomainIsAvailable(accountId: string, candidate: string, accessToken: string, fetcher: typeof fetch): Promise<boolean> {
  try {
    await apiEnvelopeRequest(`/accounts/${accountId}/workers/subdomains/${candidate}`, accessToken, {}, fetcher);
    return true;
  } catch (error) {
    if (error instanceof CloudflareApiError && error.upstreamCode === 10032) return true;
    if (error instanceof CloudflareApiError && error.upstreamCode === 10031) return false;
    throw error;
  }
}

export async function ensureAccountSubdomain(
  accountId: string,
  scriptName: string,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  validateIdentifiers(accountId, scriptName);
  const existing = await getAccountSubdomain(accountId, accessToken, fetcher);
  if (existing !== null) return existing;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const suffix = randomHex(8);
    const base = scriptName.slice(0, 63 - suffix.length - 1).replace(/-+$/u, "") || "yoyi";
    const candidate = `${base}-${suffix}`;
    if (!(await subdomainIsAvailable(accountId, candidate, accessToken, fetcher))) continue;
    try {
      const envelope = await apiEnvelopeRequest(
        `/accounts/${accountId}/workers/subdomain`,
        accessToken,
        { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subdomain: candidate }) },
        fetcher,
      );
      const created = recordValue(envelope.result)?.subdomain;
      if (typeof created !== "string" || !SUBDOMAIN.test(created)) throw new CloudflareApiError(502, null);
      return created;
    } catch (error) {
      if (error instanceof CloudflareApiError && error.upstreamCode === 10031) continue;
      throw error;
    }
  }
  throw new InstallerError("WORKERS_SUBDOMAIN_UNAVAILABLE", "Could not register a workers.dev subdomain for this account.", 502);
}

export async function createAssetUploadSession(
  accountId: string,
  scriptName: string,
  accessToken: string,
  manifest: Record<string, { hash: string; size: number }>,
  fetcher: typeof fetch = fetch,
): Promise<AssetUploadSession> {
  validateIdentifiers(accountId, scriptName);
  const envelope = await apiEnvelopeRequest(
    `/accounts/${accountId}/workers/scripts/${scriptName}/assets-upload-session`,
    accessToken,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ manifest }) },
    fetcher,
  );
  const rec = recordValue(envelope.result);
  if (
    !rec ||
    typeof rec.jwt !== "string" || !rec.jwt || rec.jwt.length > 16_384 ||
    !Array.isArray(rec.buckets) ||
    !rec.buckets.every((b) => Array.isArray(b) && b.every((h) => typeof h === "string" && /^[0-9a-f]{32}$/u.test(h)))
  ) {
    throw new CloudflareApiError(502, null);
  }
  return { jwt: rec.jwt, buckets: rec.buckets as string[][] };
}

async function drainStreamToBytes(body: ReadableStream<Uint8Array>, expectedLength: number): Promise<Uint8Array> {
  const out = new Uint8Array(expectedLength);
  const reader = body.getReader();
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      out.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return out;
}

async function uploadProxiedAssetRequest(
  path: string,
  uploadJwt: string,
  body: ReadableStream<Uint8Array>,
  contentType: string,
  contentLength: number,
  fetcher: typeof fetch,
): Promise<string | null> {
  let response: Response;
  if (typeof FixedLengthStream === "function") {
    const fixedLengthBody = new FixedLengthStream(contentLength);
    const pipePromise = body.pipeTo(fixedLengthBody.writable);
    try {
      response = await fetcher(`${API_BASE}${path}`, {
        method: "POST",
        headers: { Accept: "application/json", Authorization: `Bearer ${uploadJwt}`, "Content-Type": contentType },
        body: fixedLengthBody.readable,
      });
      await pipePromise;
    } catch (error) {
      await fixedLengthBody.readable.cancel(error).catch(() => undefined);
      await pipePromise.catch(() => undefined);
      throw error;
    }
  } else {
    const bytes = await drainStreamToBytes(body, contentLength);
    response = await fetcher(`${API_BASE}${path}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${uploadJwt}`,
        "Content-Type": contentType,
        "Content-Length": String(contentLength),
      },
      body: Uint8Array.from(bytes),
    });
  }
  const parsed = await readJsonResponse(response);
  if (!isApiEnvelope(parsed)) throw new CloudflareApiError(response.status, null);
  if (!response.ok || !parsed.success) {
    throw new CloudflareApiError(response.status, firstErrorCode(parsed), parsed.errors?.[0]?.message);
  }
  if (parsed.result === undefined || parsed.result === null) return null;
  const rec = recordValue(parsed.result);
  if (!rec) throw new CloudflareApiError(502, null);
  const jwt = rec.jwt;
  if (jwt === undefined) return null;
  if (typeof jwt !== "string" || !jwt || jwt.length > 16_384) throw new CloudflareApiError(502, null);
  return jwt;
}

export async function proxyBulkAssetBucket(
  accountId: string,
  uploadJwt: string,
  body: ReadableStream<Uint8Array>,
  contentType: string,
  contentLength: number,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  validateIdentifiers(accountId);
  return uploadProxiedAssetRequest(
    `/accounts/${accountId}/workers/assets/upload?base64=true`,
    uploadJwt,
    body,
    contentType,
    contentLength,
    fetcher,
  );
}

export async function proxySingleAsset(
  accountId: string,
  hash: string,
  uploadJwt: string,
  body: ReadableStream<Uint8Array>,
  contentType: string,
  contentLength: number,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  validateIdentifiers(accountId);
  if (!/^[0-9a-f]{32}$/u.test(hash)) {
    throw new InstallerError("ASSET_HASH_INVALID", "Invalid asset hash requested by Cloudflare.", 502);
  }
  return uploadProxiedAssetRequest(
    `/accounts/${accountId}/workers/assets/upload/${hash}`,
    uploadJwt,
    body,
    contentType,
    contentLength,
    fetcher,
  );
}

export async function getWorkerDeploymentTag(
  accountId: string,
  scriptName: string,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  validateIdentifiers(accountId, scriptName);
  try {
    const envelope = await apiEnvelopeRequest(`/accounts/${accountId}/workers/scripts/${scriptName}/settings`, accessToken, {}, fetcher);
    const settings = recordValue(envelope.result);
    if (!settings) throw new CloudflareApiError(502, null);
    const tag = recordValue(settings.annotations)?.["workers/tag"];
    return typeof tag === "string" && tag.length <= 100 ? tag : null;
  } catch (error) {
    if (error instanceof CloudflareApiError && error.upstreamStatus === 404) return null;
    throw error;
  }
}

export async function uploadWorkerScript(
  accountId: string,
  scriptName: string,
  accessToken: string,
  metadata: WorkerUploadMetadata,
  workerModule: Uint8Array,
  contentType: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  validateIdentifiers(accountId, scriptName);
  const form = new FormData();
  form.append("metadata", JSON.stringify(metadata));
  form.append(
    metadata.main_module,
    new File([Uint8Array.from(workerModule).buffer], metadata.main_module, { type: contentType }),
    metadata.main_module,
  );
  const envelope = await apiEnvelopeRequest(
    `/accounts/${accountId}/workers/scripts/${scriptName}`,
    accessToken,
    { method: "PUT", headers: { "If-None-Match": "*" }, body: form },
    fetcher,
  ).catch((error: unknown) => {
    if (error instanceof CloudflareApiError && error.upstreamStatus === 412) {
      throw new InstallerError("WORKER_ALREADY_EXISTS", "A Worker with this name already exists and will not be overwritten.", 409, error);
    }
    throw error;
  });
  if (envelope.result === undefined) throw new CloudflareApiError(502, null);
}

export async function enableScriptSubdomain(
  accountId: string,
  scriptName: string,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  validateIdentifiers(accountId, scriptName);
  let lastError: CloudflareApiError | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const envelope = await apiEnvelopeRequest(
        `/accounts/${accountId}/workers/scripts/${scriptName}/subdomain`,
        accessToken,
        {
          method: "POST",
          headers: { "Cloudflare-Workers-Script-Api-Date": "2025-08-01", "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: true, previews_enabled: false }),
        },
        fetcher,
      );
      const res = recordValue(envelope.result);
      if (!res || res.enabled !== true || res.previews_enabled !== false) throw new CloudflareApiError(502, null);
      return;
    } catch (error) {
      if (!(error instanceof CloudflareApiError)) throw error;
      lastError = error;
      if (error.upstreamStatus !== 429 && error.upstreamStatus < 500) throw error;
    }
  }
  throw lastError ?? new CloudflareApiError(502, null);
}

interface PagesProjectSnapshot {
  name: string;
  subdomain: string;
  record: Record<string, unknown>;
}

function pagesDeploymentMarker(installId: string): string {
  return `${PAGES_DEPLOYMENT_MARKER_PREFIX}${installId}`;
}

function parsePagesProject(value: unknown, expectedName: string): PagesProjectSnapshot {
  const rec = recordValue(value);
  if (!rec || rec.name !== expectedName) throw new CloudflareApiError(502, null);
  const subdomain = rec.subdomain;
  if (typeof subdomain !== "string" || !PAGES_SUBDOMAIN.test(subdomain)) throw new CloudflareApiError(502, null);
  return { name: expectedName, subdomain, record: rec };
}

async function getPagesProject(accountId: string, projectName: string, accessToken: string, fetcher: typeof fetch): Promise<PagesProjectSnapshot | null> {
  try {
    const envelope = await apiEnvelopeRequest(`/accounts/${accountId}/pages/projects/${projectName}`, accessToken, {}, fetcher);
    return parsePagesProject(envelope.result, projectName);
  } catch (error) {
    if (error instanceof CloudflareApiError && error.upstreamStatus === 404) return null;
    throw error;
  }
}

function pagesProjectMatchesInstall(project: PagesProjectSnapshot, workerName: string, installId: string): boolean {
  if (project.record.production_branch !== PAGES_PRODUCTION_BRANCH || (project.record.source !== undefined && project.record.source !== null)) {
    return false;
  }
  const prod = recordValue(recordValue(project.record.deployment_configs)?.production);
  const marker = recordValue(recordValue(prod?.env_vars)?.[PAGES_INSTALL_MARKER]);
  const service = recordValue(recordValue(prod?.services)?.[PAGES_SERVICE_BINDING]);
  const entrypoint = service?.entrypoint;
  return (
    marker?.type === "plain_text" &&
    marker.value === installId &&
    service?.service === workerName &&
    service.environment === "production" &&
    (entrypoint === undefined || entrypoint === null || entrypoint === "")
  );
}

function deploymentMatchesInstall(value: unknown, projectName: string, installId: string): value is Record<string, unknown> {
  const dep = recordValue(value);
  const meta = recordValue(recordValue(dep?.deployment_trigger)?.metadata);
  return dep !== null && dep.project_name === projectName && dep.environment === "production" && meta?.commit_message === pagesDeploymentMarker(installId);
}

function deploymentCanBeReused(dep: Record<string, unknown>): boolean {
  if (dep.is_skipped === true) return false;
  const stage = recordValue(dep.latest_stage);
  return stage?.status !== "failure" && stage?.status !== "canceled" && stage?.status !== "skipped";
}

async function getLatestProductionPagesDeployment(accountId: string, projectName: string, accessToken: string, fetcher: typeof fetch): Promise<Record<string, unknown> | null> {
  const envelope = await apiEnvelopeRequest(`/accounts/${accountId}/pages/projects/${projectName}/deployments?env=production&page=1&per_page=1`, accessToken, {}, fetcher);
  if (!Array.isArray(envelope.result)) throw new CloudflareApiError(502, null);
  if (envelope.result.length === 0) return null;
  const dep = recordValue(envelope.result[0]);
  if (!dep) throw new CloudflareApiError(502, null);
  return dep;
}

export async function ensurePagesBridge({
  accountId,
  projectName,
  workerName,
  installId,
  accessToken,
  fetcher = fetch,
}: EnsurePagesBridgeOptions): Promise<PagesBridgeResult> {
  validateIdentifiers(accountId, workerName);
  if (!SCRIPT_NAME.test(projectName)) throw new InstallerError("PAGES_PROJECT_NAME_INVALID", "Invalid Pages project name.", 400);
  if (!INSTALL_ID.test(installId)) throw new InstallerError("INSTALL_ID_INVALID", "Invalid installation ID.", 400);

  let project = await getPagesProject(accountId, projectName, accessToken, fetcher);
  if (project === null) {
    try {
      await apiEnvelopeRequest(
        `/accounts/${accountId}/pages/projects`,
        accessToken,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: projectName,
            production_branch: PAGES_PRODUCTION_BRANCH,
            deployment_configs: {
              preview: {},
              production: {
                env_vars: { [PAGES_INSTALL_MARKER]: { type: "plain_text", value: installId } },
                services: { [PAGES_SERVICE_BINDING]: { service: workerName, environment: "production" } },
              },
            },
          }),
        },
        fetcher,
      );
    } catch (error) {
      if (!(error instanceof CloudflareApiError)) throw error;
      project = await getPagesProject(accountId, projectName, accessToken, fetcher);
      if (project === null) throw error;
    }
    project ??= await getPagesProject(accountId, projectName, accessToken, fetcher);
    if (project === null) throw new CloudflareApiError(502, null);
  }

  if (!pagesProjectMatchesInstall(project, workerName, installId)) {
    throw new InstallerError("PAGES_PROJECT_ALREADY_EXISTS", "A conflicting Pages project already exists and will not be overwritten.", 409);
  }

  let latest = await getLatestProductionPagesDeployment(accountId, projectName, accessToken, fetcher);
  if (latest !== null) {
    if (!deploymentMatchesInstall(latest, projectName, installId)) {
      throw new InstallerError("PAGES_PROJECT_ALREADY_EXISTS", "A conflicting Pages deployment already exists.", 409);
    }
    if (deploymentCanBeReused(latest)) {
      return { projectName: project.name, pagesUrl: `https://${project.subdomain}` };
    }
  }

  const form = new FormData();
  form.append("manifest", "{}");
  form.append("commit_dirty", "false");
  form.append("commit_message", pagesDeploymentMarker(installId));
  form.append("_worker.js", new File([PAGES_BRIDGE_SCRIPT], "_worker.js", { type: "application/javascript+module" }), "_worker.js");
  try {
    const envelope = await apiEnvelopeRequest(
      `/accounts/${accountId}/pages/projects/${projectName}/deployments`,
      accessToken,
      { method: "POST", body: form },
      fetcher,
    );
    if (!deploymentMatchesInstall(envelope.result, projectName, installId)) throw new CloudflareApiError(502, null);
  } catch (error) {
    if (!(error instanceof CloudflareApiError)) throw error;
    latest = await getLatestProductionPagesDeployment(accountId, projectName, accessToken, fetcher);
    if (!latest || !deploymentMatchesInstall(latest, projectName, installId) || !deploymentCanBeReused(latest)) throw error;
  }

  return { projectName: project.name, pagesUrl: `https://${project.subdomain}` };
}

function installerBridge(value: unknown): InstallerBridge | null {
  const project = recordValue(value);
  if (!project || typeof project.name !== "string" || !SCRIPT_NAME.test(project.name)) return null;
  const prod = recordValue(recordValue(project.deployment_configs)?.production);
  const service = recordValue(recordValue(prod?.services)?.[PAGES_SERVICE_BINDING]);
  const marker = recordValue(recordValue(prod?.env_vars)?.[PAGES_INSTALL_MARKER]);
  if (typeof service?.service !== "string" || !SCRIPT_NAME.test(service.service) || typeof marker?.value !== "string" || !INSTALL_ID.test(marker.value)) {
    return null;
  }
  const parsed = parsePagesProject(project, project.name);
  if (!pagesProjectMatchesInstall(parsed, service.service, marker.value)) return null;
  return { projectName: project.name, workerName: service.service, installId: marker.value, pagesUrl: `https://${parsed.subdomain}` };
}

export async function readInstallerBridge(accountId: string, projectName: string, accessToken: string, fetcher: typeof fetch = fetch): Promise<InstallerBridge> {
  validateIdentifiers(accountId, projectName);
  const project = await getPagesProject(accountId, projectName, accessToken, fetcher);
  const bridge = project && installerBridge(project.record);
  if (!bridge) throw new InstallerError("UPGRADE_UNSUPPORTED", "No matching YOYI Quick Installer instance was found.", 409);
  return bridge;
}

export async function listInstallerBridges(accountId: string, accessToken: string, fetcher: typeof fetch = fetch): Promise<InstallerBridge[]> {
  validateIdentifiers(accountId);
  const result: InstallerBridge[] = [];
  const seen = new Set<string>();
  const pageSize = 10;
  for (let page = 1; page <= 100; page += 1) {
    const envelope = await apiEnvelopeRequest(`/accounts/${accountId}/pages/projects?page=${page}&per_page=${pageSize}`, accessToken, {}, fetcher);
    if (!Array.isArray(envelope.result)) throw new CloudflareApiError(502, null);
    for (const raw of envelope.result) {
      const bridge = installerBridge(raw);
      if (bridge && !seen.has(bridge.projectName)) {
        seen.add(bridge.projectName);
        result.push(bridge);
      }
    }
    const totalPages = envelope.result_info?.total_pages;
    if (envelope.result.length < pageSize || (typeof totalPages === "number" && page >= totalPages)) return result;
  }
  throw new InstallerError("UPGRADE_DISCOVERY_LIMIT", "Too many Pages projects in account to scan safely.", 409);
}

export async function listWorkerMetadata(accountId: string, accessToken: string, fetcher: typeof fetch = fetch): Promise<Array<Record<string, unknown>>> {
  validateIdentifiers(accountId);
  const envelope = await apiEnvelopeRequest(`/accounts/${accountId}/workers/scripts`, accessToken, {}, fetcher);
  if (!Array.isArray(envelope.result) || envelope.result.some((v) => recordValue(v) === null)) throw new CloudflareApiError(502, null);
  return envelope.result as Array<Record<string, unknown>>;
}

export async function getWorkerSettings(accountId: string, scriptName: string, accessToken: string, fetcher: typeof fetch = fetch): Promise<Record<string, unknown>> {
  validateIdentifiers(accountId, scriptName);
  const envelope = await apiEnvelopeRequest(`/accounts/${accountId}/workers/scripts/${scriptName}/settings`, accessToken, {}, fetcher);
  const settings = recordValue(envelope.result);
  if (!settings) throw new CloudflareApiError(502, null);
  return settings;
}

export async function uploadExistingWorkerScript(
  accountId: string,
  scriptName: string,
  accessToken: string,
  metadata: WorkerUploadMetadata,
  workerModule: Uint8Array,
  contentType: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  validateIdentifiers(accountId, scriptName);
  if (!metadata.migrations.old_tag || metadata.migrations.steps.length !== 0 || !metadata.keep_bindings?.includes("durable_object_namespace")) {
    throw new InstallerError("UPGRADE_UNSUPPORTED", "Upgrade payload does not safely preserve existing Durable Object storage.", 409);
  }
  const form = new FormData();
  form.append("metadata", JSON.stringify(metadata));
  form.append(
    metadata.main_module,
    new File([Uint8Array.from(workerModule).buffer], metadata.main_module, { type: contentType }),
    metadata.main_module,
  );
  const envelope = await apiEnvelopeRequest(`/accounts/${accountId}/workers/scripts/${scriptName}`, accessToken, { method: "PUT", body: form }, fetcher);
  if (envelope.result === undefined) throw new CloudflareApiError(502, null);
}
