CREATE TABLE IF NOT EXISTS deployment_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('install', 'upgrade')),
  oauth_email TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('zh', 'en', 'unknown')),
  release_version TEXT NOT NULL,
  completed_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS deployment_events_action_time_idx
  ON deployment_events (action, completed_at DESC);

CREATE INDEX IF NOT EXISTS deployment_events_email_idx
  ON deployment_events (oauth_email, completed_at DESC);

CREATE INDEX IF NOT EXISTS deployment_events_ip_idx
  ON deployment_events (ip_address, completed_at DESC);

CREATE INDEX IF NOT EXISTS deployment_events_time_idx
  ON deployment_events (completed_at DESC);
