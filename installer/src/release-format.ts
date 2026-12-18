export const RELEASE_SCHEMA_VERSION = 1;
export const RELEASE_MANIFEST_PATH = "/releases/current/manifest.json";

export interface YoyiAssetEntry {
  hash: string;
  size: number;
}

export interface YoyiRawAssetDescriptor {
  path: string;
  size: number;
  sha256: string;
  contentType: string;
}

export interface YoyiBase64AssetDescriptor {
  path: string;
  size: number;
  sha256: string;
}

export interface YoyiReleaseManifest {
  schemaVersion: typeof RELEASE_SCHEMA_VERSION;
  release: {
    id: string;
    product: "yoyi";
    version: string;
    builtAt: string;
  };
  worker: {
    path: string;
    mainModule: string;
    contentType: string;
    size: number;
    sha256: string;
  };
  deployment: {
    compatibilityDate: string;
    compatibilityFlags: string[];
    bindings: Array<Record<string, unknown>>;
    migrations: Array<{
      tag: string;
      new_sqlite_classes?: string[];
    }>;
    assets: {
      config: Record<string, unknown>;
    };
    observability?: Record<string, unknown>;
  };
  assets: {
    totalFiles: number;
    totalBytes: number;
    manifest: Record<string, YoyiAssetEntry>;
    raw: Record<string, YoyiRawAssetDescriptor>;
    base64: Record<string, YoyiBase64AssetDescriptor>;
  };
}
