interface Env {
  ASSETS: Fetcher;
  INSTALLER_ORIGIN: string;
  OAUTH_CLIENT_ID: string;
  OAUTH_CLIENT_SECRET: string;
  OAUTH_SCOPES: string;
  SESSION_SECRET: string;
  SESSION_TTL_SECONDS?: string;
}
