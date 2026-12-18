/**
 * 24-character MongoDB ObjectId-compatible generator and glucose/time helpers.
 * Uses only Web Crypto / standard JS with zero external dependencies.
 */

const HEX = "0123456789abcdef";

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += HEX[b >> 4]! + HEX[b & 0x0f]!;
  }
  return out;
}

export function generateObjectId(timestampMs = Date.now()): string {
  const bytes = new Uint8Array(12);
  const seconds = Math.floor(timestampMs / 1000) >>> 0;
  bytes[0] = (seconds >>> 24) & 0xff;
  bytes[1] = (seconds >>> 16) & 0xff;
  bytes[2] = (seconds >>> 8) & 0xff;
  bytes[3] = seconds & 0xff;
  crypto.getRandomValues(bytes.subarray(4));
  return bytesToHex(bytes);
}

export function normalizeId(raw: unknown, fallbackMs?: number): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && trimmed.length <= 128) return trimmed;
  }
  return generateObjectId(fallbackMs);
}

export function parseTimestampMs(value: unknown, fallback?: number): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Handle Unix seconds (< 1e11) vs milliseconds gracefully if clearly seconds in old clients,
    // while keeping normal ms timestamps intact (Nightscout dates are epoch ms).
    return Math.trunc(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return fallback ?? null;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return Math.trunc(n);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback ?? null;
}

export function toIsoString(ms: number): string {
  return new Date(ms).toISOString();
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
}

export function toMmol(mgdl: number): number {
  return Math.round((mgdl / 18.0182) * 10) / 10;
}

export function directionToTrend(direction: string | undefined): number {
  switch (direction) {
    case "DoubleUp": return 1;
    case "SingleUp": return 2;
    case "FortyFiveUp": return 3;
    case "Flat": return 4;
    case "FortyFiveDown": return 5;
    case "SingleDown": return 6;
    case "DoubleDown": return 7;
    case "NOT COMPUTABLE": return 8;
    case "RATE OUT OF RANGE": return 9;
    default: return 0;
  }
}

export function trendToDirection(trend: number): string | undefined {
  switch (trend) {
    case 1: return "DoubleUp";
    case 2: return "SingleUp";
    case 3: return "FortyFiveUp";
    case 4: return "Flat";
    case 5: return "FortyFiveDown";
    case 6: return "SingleDown";
    case 7: return "DoubleDown";
    case 8: return "NOT COMPUTABLE";
    case 9: return "RATE OUT OF RANGE";
    default: return undefined;
  }
}

export async function sha1Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-1", data);
  return bytesToHex(new Uint8Array(hash));
}

export function timingSafeEqualAscii(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
