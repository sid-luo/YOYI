/**
 * Nightscout-compatible Shiro wildcard permission matcher.
 * Supports colon-separated parts, comma-separated subparts, and `*` wildcards.
 * Examples:
 * - `*` matches everything
 * - `api:*:read` matches `api:entries:read`
 * - `api:entries:create,update` matches `api:entries:create` and `api:entries:update`
 * - `api:entries:*` matches `api:entries:read` and `api:entries:create`
 */

function partMatches(grantPart: string, reqPart: string): boolean {
  if (grantPart === "*") return true;
  if (grantPart === reqPart) return true;
  if (grantPart.includes(",")) {
    const subs = grantPart.split(",");
    return subs.includes("*") || subs.includes(reqPart);
  }
  return false;
}

export function permissionImplies(granted: string, required: string): boolean {
  if (granted === "*") return true;
  if (granted === required) return true;
  const gParts = granted.split(":");
  const rParts = required.split(":");

  for (let i = 0; i < rParts.length; i++) {
    if (i >= gParts.length) {
      // In Apache Shiro, a shorter permission implies any deeper suffix
      // (e.g., `api:entries` implies `api:entries:read`, and `*` implies everything).
      return true;
    }
    if (!partMatches(gParts[i]!, rParts[i]!)) return false;
  }

  // If granted has more parts than required, every trailing part must be `*`.
  for (let i = rParts.length; i < gParts.length; i++) {
    if (gParts[i] !== "*") return false;
  }
  return true;
}

export function hasPermission(grantedList: readonly string[], required: string): boolean {
  for (const g of grantedList) {
    if (permissionImplies(g, required)) return true;
  }
  return false;
}

export const BUILTIN_ROLES: Record<string, readonly string[]> = {
  admin: ["*"],
  readable: ["api:*:read", "readable"],
  careportal: ["api:treatments:create", "api:treatments:update", "api:treatments:delete", "api:treatments:read"],
  "devicestatus-upload": ["api:devicestatus:create"],
  "devicestatus-upload-only": ["api:devicestatus:create"],
  "status-only": ["api:status:read"],
  denied: [],
};
