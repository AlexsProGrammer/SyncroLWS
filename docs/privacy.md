# What the server stores

The server only holds data when a profile is connected to it. Local profiles
send nothing.

| Data | Content | Kept |
|---|---|---|
| Accounts (`users`) | email, display name, role, password hash (bcrypt) | until the user is deleted |
| Profiles and their workspace list (`profiles`, `profile_workspaces`) | names, colours | until the user is deleted |
| Tool instances (`workspace_tools`) | board and calendar names, settings | like the entries of the workspace |
| Devices (`devices`) | name, profile ID, token hash, last seen | until the user is deleted |
| Workspaces and members | names, roles, who invited whom | until deleted; a deleted workspace is only marked |
| Entries (`base_entities`, `entity_aspects`, `entity_relations`) | everything synced, **unencrypted**, including time entries and window titles | until deleted by a user |
| Deletion markers (`tombstones`) | ID and time | until the user is deleted |
| Unfinished uploads (`upload_sessions`, staging files) | content, who uploads it | 24 hours at most |
| Files (`files`, `file_refs`, MinIO) | content and who holds it | until the last holder removes it, then about a day |
| Share links | label, scope, token hash, usage counts | until the owner is deleted |
| Audit log | action, user, device, workspace, IP address, details (for logins: the email) | 180 days (`AUDIT_RETENTION_DAYS`) |
| IP addresses | full for 7 days, then only the network (`/24` or `/48`) | as the audit log |
| Login attempt counters | IP address and email, in memory | 15 minutes |

Container and reverse proxy logs are outside the application; set their
retention yourself.

## What the desktop app contacts and shows

- **Bookmarks:** when a bookmark is added, the app requests the page and its icon from that
  website to fill in title, description and icon. The website sees your IP address. Only
  `http`/`https` to public addresses, at most 5 redirects, 8 seconds, 512 KB for the page and
  200 KB for the icon; no system proxy is used. Turn it off under Settings → General.
- **Reminders and notifications:** calendar events, habits and the Pomodoro timer are shown as
  system notifications, with their titles, only while the app runs. The operating system may
  keep them in its notification history. Reminders can be turned off under Settings → General.
- **Analytics:** imported files stay on the device. Only the chart settings, the dataset name
  and its ID sync.

## What a share link shows

Only listed fields leave the server (`apps/backend/src/portal-filter.ts`).
By default: notes, tasks, calendar events, files and projects. Time entries,
habits, bookmarks, task comments, assignees, hourly rates, billing flags,
window titles and sync data are not shown.

## Access, portability and deletion

An administrator can export or delete everything about one user
([server.md](server.md#export-or-delete-a-users-data)). Content of workspaces
shared with others belongs to the team and stays. Deleted users remain in the
audit log as anonymous entries. Backups must be removed separately.
