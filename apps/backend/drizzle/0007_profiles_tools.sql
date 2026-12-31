-- Plan 05 (devices, accounts, teams). Additive only.

-- C8: profiles exist on the server, so that a second device can pick one.
CREATE TABLE IF NOT EXISTS profiles (
  id         text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  color      text NOT NULL DEFAULT '#6366f1',
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  deleted_at timestamp with time zone
);
CREATE INDEX IF NOT EXISTS profiles_user_idx ON profiles (user_id);

-- A profile must belong to one user. If devices say otherwise, a person has to
-- look at it; guessing would hand one user's data to another.
DO $$
DECLARE shared text;
BEGIN
  SELECT string_agg(profile_id, ', ') INTO shared
    FROM (SELECT profile_id FROM devices GROUP BY profile_id HAVING count(DISTINCT user_id) > 1) s;
  IF shared IS NOT NULL THEN
    RAISE EXCEPTION 'These profile ids are paired by more than one user: %. Delete the wrong rows in "devices", then start again.', shared;
  END IF;
END $$;

INSERT INTO profiles (id, user_id, name, created_at)
SELECT profile_id, (array_agg(user_id))[1], 'Profile ' || left(profile_id, 8), min(created_at)
  FROM devices
 GROUP BY profile_id
ON CONFLICT DO NOTHING;

-- C8: the workspace list of a personal profile.
CREATE TABLE IF NOT EXISTS profile_workspaces (
  profile_id              text NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  id                      text NOT NULL,
  name                    text NOT NULL,
  description             text NOT NULL DEFAULT '',
  icon                    text NOT NULL DEFAULT 'folder',
  color                   text NOT NULL DEFAULT '#6366f1',
  parent_id               text,
  sort_order              integer NOT NULL DEFAULT 0,
  created_at              timestamp with time zone NOT NULL,
  updated_at              timestamp with time zone NOT NULL,
  deleted_at              timestamp with time zone,
  revision                bigint NOT NULL,
  last_modified_by_device uuid,
  PRIMARY KEY (profile_id, id)
);

-- C8: tool instances (boards, calendars, …) of a workspace.
CREATE TABLE IF NOT EXISTS workspace_tools (
  id                      uuid PRIMARY KEY,
  profile_id              text NOT NULL,
  workspace_id            text NOT NULL,
  tool_id                 text NOT NULL,
  name                    text NOT NULL,
  description             text NOT NULL DEFAULT '',
  config                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order              integer NOT NULL DEFAULT 0,
  created_at              timestamp with time zone NOT NULL,
  updated_at              timestamp with time zone NOT NULL,
  deleted_at              timestamp with time zone,
  revision                bigint NOT NULL,
  last_modified_by_device uuid
);
CREATE INDEX IF NOT EXISTS workspace_tools_scope_idx ON workspace_tools (profile_id, workspace_id);
CREATE INDEX IF NOT EXISTS workspace_tools_revision_idx ON workspace_tools (revision);
