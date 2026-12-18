import type { EntryDoc } from "../types";

export type ResponseFormat = "json" | "tsv" | "csv";

export function detectFormat(pathname: string, acceptHeader: string | null): { basePath: string; format: ResponseFormat } {
  const lower = pathname.toLowerCase();
  if (lower.endsWith(".json")) return { basePath: pathname.slice(0, -5), format: "json" };
  if (lower.endsWith(".tsv") || lower.endsWith(".txt")) return { basePath: pathname.slice(0, -4), format: "tsv" };
  if (lower.endsWith(".csv")) return { basePath: pathname.slice(0, -4), format: "csv" };

  if (acceptHeader) {
    const acc = acceptHeader.toLowerCase();
    if (acc.includes("text/tab-separated-values")) return { basePath: pathname, format: "tsv" };
    if (acc.includes("text/csv")) return { basePath: pathname, format: "csv" };
  }
  return { basePath: pathname, format: "json" };
}

export function corsHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers(extra);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD");
  headers.set("Access-Control-Allow-Headers", "Content-Type, api-secret, Authorization, Accept, X-Requested-With");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

export function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "invalid_uri", "Malformed percent-encoding in URL path");
  }
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h === "0.0.0.0" ||
    h === "::" ||
    h === "::1" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".home.arpa")
  ) {
    return true;
  }
  // IPv4 literal check (including RFC1918, loopback, link-local, CGNAT, multicast)
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  // Decimal/hex/octal single-integer IP trick (e.g. http://2130706433)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(h)) return true;
  // IPv6 private/link-local/mapped-IPv4 ranges
  if (h.includes(":")) {
    if (
      h.startsWith("fc") ||
      h.startsWith("fd") ||
      h.startsWith("fe8") ||
      h.startsWith("fe9") ||
      h.startsWith("fea") ||
      h.startsWith("feb") ||
      h.startsWith("::ffff:")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that an outbound webhook / migration URL points to a public HTTP(S) host
 * (blocks SSRF against loopback, RFC1918 private LANs, cloud metadata, and credentialed URLs).
 */
export function assertSafeExternalUrl(rawUrl: string, opts?: { allowHttp?: boolean }): URL {
  const cleaned = rawUrl.trim();
  if (!cleaned || cleaned.length > 2048) {
    throw new HttpError(400, "invalid_url", "Invalid external URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new HttpError(400, "invalid_url", "Invalid external URL format");
  }
  const allowHttp = opts?.allowHttp === true;
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    throw new HttpError(400, "invalid_url", allowHttp ? "Only http/https URLs are allowed" : "Only https:// URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, "invalid_url", "Credentials inside external URLs are not allowed");
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new HttpError(400, "blocked_url", "Private, loopback, or internal host URLs are not allowed");
  }
  return parsed;
}

export function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = corsHeaders(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers });
}

export function textResponse(body: string, contentType: string, status = 200): Response {
  const headers = corsHeaders();
  headers.set("Content-Type", `${contentType}; charset=utf-8`);
  return new Response(body, { status, headers });
}

export function formatEntriesTsv(entries: readonly EntryDoc[]): string {
  return entries
    .map((e) => {
      const value = e.sgv ?? e.mbg ?? "";
      const dir = e.direction ?? "";
      const dev = e.device ?? "";
      return `${e.dateString}\t${e.date}\t${value}\t${dir}\t${dev}`;
    })
    .join("\n");
}

function csvCell(v: unknown): string {
  if (v === undefined || v === null) return "";
  let s = String(v);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) on non-numeric strings
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) {
    s = `'${s}`;
  }
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function formatEntriesCsv(entries: readonly EntryDoc[]): string {
  const header = "dateString,date,sgv,direction,type,device";
  const lines = entries.map((e) =>
    [e.dateString, e.date, e.sgv ?? e.mbg ?? "", e.direction ?? "", e.type, e.device ?? ""].map(csvCell).join(","),
  );
  return [header, ...lines].join("\n");
}

export async function readBodyText(request: Request, maxBytes = 8 * 1024 * 1024): Promise<string> {
  const contentEncoding = (request.headers.get("content-encoding") ?? "").toLowerCase().trim();
  let stream = request.body;
  if (!stream) return "";

  if (contentEncoding === "gzip" || contentEncoding === "deflate") {
    stream = stream.pipeThrough(new DecompressionStream(contentEncoding));
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new HttpError(413, "payload_too_large", `Payload exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function parseDocumentPayload(request: Request): Promise<{ items: Record<string, unknown>[]; wasArray: boolean }> {
  const text = (await readBodyText(request)).trim();
  if (!text) return { items: [], wasArray: false };

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();

  // Support application/x-www-form-urlencoded (legacy clients / forms)
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(text);
    const obj: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) {
      obj[k] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    }
    return { items: [obj], wasArray: false };
  }

  // Support plain TSV upload (dateString \t date \t sgv \t direction \t device)
  if (contentType.includes("text/plain") || contentType.includes("text/tab-separated-values")) {
    if (!text.startsWith("{") && !text.startsWith("[")) {
      const items: Record<string, unknown>[] = [];
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const cols = trimmed.split("\t");
        const entry: Record<string, unknown> = { type: "sgv" };
        if (cols[0]) entry.dateString = cols[0];
        if (cols[1] && !Number.isNaN(Number(cols[1]))) entry.date = Number(cols[1]);
        if (cols[2] && !Number.isNaN(Number(cols[2]))) entry.sgv = Number(cols[2]);
        if (cols[3]) entry.direction = cols[3];
        if (cols[4]) entry.device = cols[4];
        items.push(entry);
      }
      return { items, wasArray: items.length !== 1 };
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "Request body is not valid JSON");
  }

  if (Array.isArray(parsed)) {
    const items: Record<string, unknown>[] = [];
    for (const el of parsed) {
      if (el !== null && typeof el === "object" && !Array.isArray(el)) {
        items.push(el as Record<string, unknown>);
      }
    }
    return { items, wasArray: true };
  }
  if (parsed !== null && typeof parsed === "object") {
    return { items: [parsed as Record<string, unknown>], wasArray: false };
  }
  throw new HttpError(400, "invalid_payload", "Expected JSON object or array of objects");
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
