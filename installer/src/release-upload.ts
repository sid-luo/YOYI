import { InstallerError } from "./errors";
import { base64AssetDescriptor, openReleaseFile, rawAssetDescriptor } from "./release";
import type { YoyiReleaseManifest } from "./release-format";
import { randomBase64Url } from "./session";

const MAX_BULK_BODY_BYTES = 32 * 1024 * 1024;
const encoder = new TextEncoder();

type UploadSegment =
  | { kind: "bytes"; bytes: Uint8Array }
  | { kind: "release"; path: string; size: number };

export interface PreparedReleaseUpload {
  body: ReadableStream<Uint8Array>;
  contentType: string;
  contentLength: number;
}

function checkedTotal(parts: number[]): number {
  let total = 0;
  for (const part of parts) {
    if (!Number.isSafeInteger(part) || part < 0 || total > Number.MAX_SAFE_INTEGER - part) {
      throw new InstallerError("RELEASE_UPLOAD_LENGTH_INVALID", "Invalid release upload length.", 500);
    }
    total += part;
  }
  return total;
}

function releaseStream(
  assetsBinding: Fetcher,
  requestUrl: string,
  segments: UploadSegment[],
): ReadableStream<Uint8Array> {
  let idx = 0;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let activeSize = 0;
  let activeRead = 0;

  const closeReader = (): void => {
    if (activeReader !== null) {
      activeReader.releaseLock();
      activeReader = null;
    }
    activeSize = 0;
    activeRead = 0;
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (idx < segments.length) {
          const segment = segments[idx];
          if (!segment) break;
          if (segment.kind === "bytes") {
            idx += 1;
            if (segment.bytes.byteLength > 0) {
              controller.enqueue(segment.bytes);
              return;
            }
            continue;
          }
          if (activeReader === null) {
            const response = await openReleaseFile(assetsBinding, requestUrl, segment.path);
            const cl = response.headers.get("Content-Length");
            if (cl !== null && (!/^(?:0|[1-9][0-9]*)$/u.test(cl) || Number(cl) !== segment.size)) {
              if (response.body !== null) await response.body.cancel();
              throw new InstallerError("RELEASE_FILE_SIZE_INVALID", "Release asset size mismatch.", 503);
            }
            if (segment.size === 0) {
              if (response.body !== null) await response.body.cancel();
              idx += 1;
              continue;
            }
            if (response.body === null) {
              throw new InstallerError("RELEASE_FILE_MISSING", "Release asset stream unavailable.", 503);
            }
            activeReader = response.body.getReader();
            activeSize = segment.size;
            activeRead = 0;
          }
          const result = await activeReader.read();
          if (result.done) {
            if (activeRead !== activeSize) {
              closeReader();
              throw new InstallerError("RELEASE_FILE_SIZE_INVALID", "Release asset truncated.", 503);
            }
            closeReader();
            idx += 1;
            continue;
          }
          activeRead += result.value.byteLength;
          if (activeRead > activeSize) {
            await activeReader.cancel("exceeded declared size");
            closeReader();
            throw new InstallerError("RELEASE_FILE_SIZE_INVALID", "Release asset exceeded declared size.", 503);
          }
          if (result.value.byteLength > 0) {
            controller.enqueue(result.value);
            return;
          }
        }
        controller.close();
      } catch (error) {
        if (activeReader !== null) {
          await activeReader.cancel(error).catch(() => undefined);
          closeReader();
        }
        controller.error(error);
      }
    },
    async cancel(reason) {
      if (activeReader !== null) {
        await activeReader.cancel(reason).catch(() => undefined);
        closeReader();
      }
    },
  });
}

export function createBulkReleaseUpload(options: {
  assetsBinding: Fetcher;
  requestUrl: string;
  manifest: YoyiReleaseManifest;
  hashes: string[];
}): PreparedReleaseUpload {
  if (options.hashes.length === 0) {
    throw new InstallerError("DEPLOY_JOB_INVALID", "Empty asset upload batch.", 400);
  }
  const boundary = `yoyi-${randomBase64Url(18)}`;
  const segments: UploadSegment[] = [];
  const lengths: number[] = [];
  for (const hash of options.hashes) {
    const raw = rawAssetDescriptor(options.manifest, hash);
    const b64 = base64AssetDescriptor(options.manifest, hash);
    const prefix = encoder.encode(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${hash}"; filename="${hash}"\r\n` +
        `Content-Type: ${raw.contentType}\r\n\r\n`,
    );
    const suffix = encoder.encode("\r\n");
    segments.push(
      { kind: "bytes", bytes: prefix },
      { kind: "release", path: b64.path, size: b64.size },
      { kind: "bytes", bytes: suffix },
    );
    lengths.push(prefix.byteLength, b64.size, suffix.byteLength);
  }
  const closing = encoder.encode(`--${boundary}--\r\n`);
  segments.push({ kind: "bytes", bytes: closing });
  lengths.push(closing.byteLength);
  const contentLength = checkedTotal(lengths);
  if (contentLength > MAX_BULK_BODY_BYTES) {
    throw new InstallerError("RELEASE_UPLOAD_TOO_LARGE", "Asset batch exceeds safe upload limit.", 500);
  }
  return {
    body: releaseStream(options.assetsBinding, options.requestUrl, segments),
    contentType: `multipart/form-data; boundary=${boundary}`,
    contentLength,
  };
}

export function createSingleReleaseUpload(options: {
  assetsBinding: Fetcher;
  requestUrl: string;
  manifest: YoyiReleaseManifest;
  hash: string;
}): PreparedReleaseUpload {
  const descriptor = rawAssetDescriptor(options.manifest, options.hash);
  return {
    body: releaseStream(options.assetsBinding, options.requestUrl, [
      { kind: "release", path: descriptor.path, size: descriptor.size },
    ]),
    contentType: descriptor.contentType,
    contentLength: descriptor.size,
  };
}
