interface Env {
  ASSETS: Fetcher;
  DEPLOYMENT_STATS_DB?: D1Database;
  SUBSCRIBERS_DB?: D1Database;
  INSTALLER_ORIGIN: string;
  OAUTH_CLIENT_ID: string;
  OAUTH_CLIENT_SECRET: string;
  OAUTH_SCOPES: string;
  SESSION_SECRET: string;
  SESSION_TTL_SECONDS?: string;
}
