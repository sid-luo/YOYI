CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  email TEXT PRIMARY KEY NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('zh', 'en', 'unknown')),
  source TEXT NOT NULL CHECK (source IN ('install_done', 'upgrade_done')),
  release_version TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  unsubscribe_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unsubscribed')),
  subscribed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS newsletter_subscribers_status_time_idx
  ON newsletter_subscribers (status, subscribed_at DESC);

CREATE INDEX IF NOT EXISTS newsletter_subscribers_ip_time_idx
  ON newsletter_subscribers (ip_address, updated_at DESC);
