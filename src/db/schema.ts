export const SQLITE_BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  group_id TEXT PRIMARY KEY,
  group_name TEXT,
  first_seen INTEGER,
  last_seen INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS members (
  member_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  nickname TEXT,
  card TEXT,
  last_seen INTEGER,
  PRIMARY KEY (group_id, member_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT,
  sender_card TEXT,
  message_time INTEGER NOT NULL,
  message_type TEXT NOT NULL,
  text_content TEXT NOT NULL DEFAULT '',
  raw_message TEXT NOT NULL DEFAULT '',
  segments_json TEXT NOT NULL DEFAULT '[]',
  raw_event_json TEXT,
  is_self INTEGER NOT NULL DEFAULT 0,
  is_recalled INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, group_id, message_id)
);

CREATE INDEX IF NOT EXISTS messages_group_time_idx ON messages (group_id, message_time);
CREATE INDEX IF NOT EXISTS messages_sender_time_idx ON messages (sender_id, message_time);
CREATE INDEX IF NOT EXISTS messages_time_idx ON messages (message_time);
CREATE INDEX IF NOT EXISTS messages_group_sender_time_idx ON messages (group_id, sender_id, message_time);

CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  storage_kind TEXT NOT NULL,
  local_path TEXT,
  original_name TEXT,
  original_url TEXT,
  mime_type TEXT,
  file_size INTEGER,
  sha256 TEXT,
  download_status TEXT NOT NULL,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS media_message_idx ON media (message_id);
CREATE INDEX IF NOT EXISTS media_sha256_idx ON media (sha256);
CREATE INDEX IF NOT EXISTS media_status_idx ON media (download_status, created_at);

CREATE TABLE IF NOT EXISTS notification_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  provider TEXT NOT NULL,
  recipient TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);

CREATE INDEX IF NOT EXISTS notification_status_idx ON notification_records (status, created_at);
CREATE INDEX IF NOT EXISTS notification_recipient_idx ON notification_records (recipient, created_at);
`;

export const SQLITE_FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  text_content,
  sender_name,
  sender_card,
  content='messages',
  content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text_content, sender_name, sender_card)
  VALUES (new.id, new.text_content, new.sender_name, new.sender_card);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text_content, sender_name, sender_card)
  VALUES ('delete', old.id, old.text_content, old.sender_name, old.sender_card);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text_content, sender_name, sender_card)
  VALUES ('delete', old.id, old.text_content, old.sender_name, old.sender_card);
  INSERT INTO messages_fts(rowid, text_content, sender_name, sender_card)
  VALUES (new.id, new.text_content, new.sender_name, new.sender_card);
END;
`;

export const POSTGRES_BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  group_id TEXT PRIMARY KEY,
  group_name TEXT,
  first_seen BIGINT,
  last_seen BIGINT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS members (
  member_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  nickname TEXT,
  card TEXT,
  last_seen BIGINT,
  PRIMARY KEY (group_id, member_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT,
  sender_card TEXT,
  message_time BIGINT NOT NULL,
  message_type TEXT NOT NULL,
  text_content TEXT NOT NULL DEFAULT '',
  raw_message TEXT NOT NULL DEFAULT '',
  segments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_event_json JSONB,
  is_self BOOLEAN NOT NULL DEFAULT FALSE,
  is_recalled BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (account_id, group_id, message_id)
);

CREATE INDEX IF NOT EXISTS messages_group_time_idx ON messages (group_id, message_time);
CREATE INDEX IF NOT EXISTS messages_sender_time_idx ON messages (sender_id, message_time);
CREATE INDEX IF NOT EXISTS messages_time_idx ON messages (message_time);
CREATE INDEX IF NOT EXISTS messages_group_sender_time_idx ON messages (group_id, sender_id, message_time);

CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  storage_kind TEXT NOT NULL,
  local_path TEXT,
  original_name TEXT,
  original_url TEXT,
  mime_type TEXT,
  file_size BIGINT,
  sha256 TEXT,
  download_status TEXT NOT NULL,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS media_message_idx ON media (message_id);
CREATE INDEX IF NOT EXISTS media_sha256_idx ON media (sha256);
CREATE INDEX IF NOT EXISTS media_status_idx ON media (download_status, created_at);

CREATE TABLE IF NOT EXISTS media_blob (
  sha256 TEXT PRIMARY KEY,
  content BYTEA NOT NULL,
  file_size BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_records (
  id BIGSERIAL PRIMARY KEY,
  channel TEXT NOT NULL,
  provider TEXT NOT NULL,
  recipient TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  sent_at BIGINT
);

CREATE INDEX IF NOT EXISTS notification_status_idx ON notification_records (status, created_at);
CREATE INDEX IF NOT EXISTS notification_recipient_idx ON notification_records (recipient, created_at);
`;
