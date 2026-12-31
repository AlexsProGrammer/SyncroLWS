-- Plan 03 (server security). Additive only.

-- C3: remember who created a share link.
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS created_by_user_id uuid;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS created_by_device_id uuid;

-- H5: limits for uploads and submissions per link.
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS submission_count integer NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS upload_count integer NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS upload_bytes bigint NOT NULL DEFAULT 0;

-- H1/H3: tokens can be invalidated; device tokens can be renewed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS previous_token_hash text;

-- H4: who holds which file. `orphaned_at` is set when the last reference is
-- removed on request; only such files are ever deleted.
ALTER TABLE files ADD COLUMN IF NOT EXISTS orphaned_at timestamp with time zone;

CREATE TABLE IF NOT EXISTS file_refs (
  hash         text NOT NULL,
  workspace_id text NOT NULL,
  profile_id   text NOT NULL,
  created_at   timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (hash, workspace_id, profile_id)
);

INSERT INTO file_refs (hash, workspace_id, profile_id)
SELECT DISTINCT a.data->>'hash', a.workspace_id, a.profile_id
  FROM entity_aspects a
  JOIN files f ON f.hash = a.data->>'hash'
 WHERE a.aspect_type = 'file_attachment'
ON CONFLICT DO NOTHING;

-- Attachments of tasks hold files too.
INSERT INTO file_refs (hash, workspace_id, profile_id)
SELECT DISTINCT item->>'hash', a.workspace_id, a.profile_id
  FROM entity_aspects a
 CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(a.data->'attachments') = 'array'
              THEN a.data->'attachments' ELSE '[]'::jsonb END) AS item
  JOIN files f ON f.hash = item->>'hash'
 WHERE a.aspect_type = 'task'
ON CONFLICT DO NOTHING;
