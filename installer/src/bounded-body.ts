import { InstallerError } from "./errors";

async function readLimitedBytes(
  body: ReadableStream<Uint8Array> | null,
  maximumBytes: number,
  tooLargeCode: string,
): Promise<Uint8Array> {
  if (body === null) {
    return new Uint8Array();
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new InstallerError(tooLargeCode, "Request or response payload exceeds allowed size.", 413);
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readJsonRequest(request: Request, maximumBytes = 16 * 1024): Promise<unknown> {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new InstallerError("CONTENT_TYPE_INVALID", "Content-Type must be application/json.", 415);
  }
  const contentLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > maximumBytes) {
    throw new InstallerError("REQUEST_TOO_LARGE", "Request payload too large.", 413);
  }
  const bytes = await readLimitedBytes(request.body, maximumBytes, "REQUEST_TOO_LARGE");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch (error) {
    throw new InstallerError("JSON_INVALID", "Invalid JSON request body.", 400, error);
  }
}

export async function readJsonResponse(response: Response, maximumBytes = 256 * 1024): Promise<unknown> {
  const bytes = await readLimitedBytes(response.body, maximumBytes, "UPSTREAM_RESPONSE_TOO_LARGE");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch (error) {
    throw new InstallerError("UPSTREAM_RESPONSE_INVALID", "Unrecognized response from Cloudflare API.", 502, error);
  }
}

export async function readBoundedResponseBytes(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const contentLength = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > maximumBytes) {
    throw new InstallerError("RELEASE_FILE_TOO_LARGE", "Release artifact exceeds size limit.", 500);
  }
  return readLimitedBytes(response.body, maximumBytes, "RELEASE_FILE_TOO_LARGE");
}
