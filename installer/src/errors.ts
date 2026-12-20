export class InstallerError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "InstallerError";
    this.code = code;
    this.status = status;
  }
}

export function asInstallerError(error: unknown): InstallerError {
  if (error instanceof InstallerError) {
    return error;
  }
  return new InstallerError(
    "INTERNAL_ERROR",
    "Installer encountered an unexpected error. Please try again.",
    500,
    error,
  );
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "no-store");
  }
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function errorResponse(error: unknown): Response {
  const err = asInstallerError(error);
  return jsonResponse(
    { ok: false, error: { code: err.code, message: err.message } },
    { status: err.status },
  );
}
