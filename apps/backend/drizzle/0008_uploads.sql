-- Plan 06 (files). Additive only.

-- M5: upload sessions survive a restart and belong to one caller.
CREATE TABLE IF NOT EXISTS upload_sessions (
  id           uuid PRIMARY KEY,
  caller       text NOT NULL,
  workspace_id text NOT NULL DEFAULT '',
  hash         text NOT NULL,
  total_size   bigint NOT NULL,
  chunk_size   integer NOT NULL,
  chunk_count  integer NOT NULL,
  mime_type    text NOT NULL,
  received     integer[] NOT NULL DEFAULT '{}',
  created_at   timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS upload_sessions_caller_idx ON upload_sessions (caller, hash);
CREATE INDEX IF NOT EXISTS upload_sessions_created_idx ON upload_sessions (created_at);
