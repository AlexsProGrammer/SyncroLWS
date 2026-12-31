# Running the server

`apps/backend/docker-compose.yml` is for development. A server uses
`apps/backend/docker-compose.prod.yml`: built code, no source mount, your own
secrets, and only the backend port, bound to `127.0.0.1`.

## Before upgrading to 0.9.0

1. Back up the database and MinIO.
2. `docker compose up -d --build` (adds the table `upload_sessions`; also builds the portal).
3. Then update **all** desktop apps. A 0.8.0 app cannot show drawings made with 0.9.0 and
   does not know the new entry type.

Optional in `.env`: `MAX_FILE_BYTES` (default 1 GiB) and `MAX_WORKSPACE_BYTES` (default
20 GiB). A reverse proxy must allow request bodies of at least 4 MB (nginx:
`client_max_body_size 110m;` also covers portal uploads of up to 100 MB). Unfinished
uploads are kept in `UPLOAD_DIR` (default `/tmp/syncro_staging`, lost when the container
is recreated) and deleted after 24 hours.

## Before upgrading to 0.8.0

Back up the database. The migration creates a profile for every paired device. If one profile
ID was paired by two different users it stops and names the ID. Decide whose it is, delete the
other user's rows from `devices`, and start again:

```sql
SELECT id, user_id, name, last_seen_at FROM devices WHERE profile_id = '<id from the message>';
DELETE FROM devices WHERE id = '<row of the wrong user>';
```

## Before upgrading to 0.6.0

1. Back up the database:
   `docker exec syncrohws_postgres pg_dump -U syncrohws -Fc syncrohws > syncrohws-$(date +%F).dump`
2. Every user is signed out once. Tell them.
3. Update the desktop apps. Older ones keep syncing, but cannot renew their
   device token and must be paired again after 90 days.

## Settings for production (`apps/backend/.env`)

| Variable | Value |
|---|---|
| `JWT_SECRET` | `openssl rand -hex 32`. A new value signs out everyone and breaks share links. |
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` |
| `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` | your own values |
| `MINIO_IMAGE` | a fixed image tag or digest. `docker image inspect --format '{{index .RepoDigests 0}}' <your current image>` gives the one you run. |
| `TRUST_PROXY` | number of reverse proxies in front (default 1) |
| `CORS_ORIGINS` | only if a web page on another origin must call the server |

The server does not start with the example values from this repository.

### Existing database: change the password inside Postgres

`POSTGRES_PASSWORD` is only read when the volume is created. For an existing one:

```sh
docker exec -it syncrohws_postgres psql -U syncrohws -c "ALTER ROLE syncrohws PASSWORD '<new password>'"
```

Both compose files use the same volume names when started from the same folder.

## Start

```sh
cd apps/backend
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```

- `/health`: the process runs.
- `/ready`: the database and MinIO are reachable (503 otherwise).

Put a reverse proxy with HTTPS in front of port 3033.

`GET /events` is a long-lived stream for live updates. The proxy must not buffer it or close it
after less than 60 seconds of silence (the server sends a heartbeat every 25 seconds). nginx
follows the `X-Accel-Buffering: no` header the server sends. Without the stream, desktop apps
still sync by polling.

## Check existing share links once

Before 0.6.0, any admin or device could create links for any workspace. List the
active ones and revoke those you do not know:

```sh
docker exec syncrohws_postgres psql -U syncrohws -c \
  "SELECT id, label, workspace_id, created_at, expires_at FROM share_links WHERE revoked_at IS NULL ORDER BY created_at"

docker exec syncrohws_postgres psql -U syncrohws -c \
  "UPDATE share_links SET revoked_at = now() WHERE id = '<id>'"
```

## Export or delete a user's data

```sh
docker exec syncrohws_backend node dist/cli/user-data.js export user@example.com /tmp/export
docker cp syncrohws_backend:/tmp/export ./export

docker exec syncrohws_backend node dist/cli/user-data.js delete user@example.com \
  <workspaceId>=newowner@example.com
```

A workspace with other members needs a new owner; the command names it.
Backups still contain deleted data until you remove them.
