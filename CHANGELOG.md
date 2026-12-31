# Changelog

## [0.13.0] — 2026-12-31

Tool features (plan 10, all **A** items). Update every device: older versions can drop the new
fields when they save an entry.

### Added

- Tasks: a column can stand for a status, sorting by dragging, list view, assignee and labels
  of the board.
- Calendar: repetition editor, “this / this and following / all” for a series, week numbers,
  reminders.
- Notes: editor beside the list, tables, pictures stored as files, `#tags` from the text.
- Time: editable start and end, hourly rate per project, one place for reports with filters.
- Pomodoro: pause, sound and notification, choice whether the next phase starts by itself.
- Projects: deadline and budget with a warning at 80 %; archived projects leave selection lists.
- Habits: times per week, days off that keep a streak, reminders.
- Bookmarks: checked addresses, system browser, title and icon loaded from the page.
- Files: preview, open, save as, rename, where a file is used and a warning before deleting.
- Canvas: overview of all boards with preview picture and rename.
- Analytics: rename, delete and re-import datasets; dashboards are normal entries and sync.
  The imported rows stay on the importing device.

### Privacy

- Adding a bookmark contacts its website (can be turned off); see `docs/privacy.md`.

## [0.12.0] — 2026-12-31

UI/UX (plan 09): one consistent interface that shows what is going on and forgives mistakes.

> **Things have moved.** The header now holds back/forward, the running timer (no floating pill
> any more), “+ New” and the sync status with the conflicts (no floating button). Every tool has
> the same toolbar with the main action on the right. Canvas is now `Ctrl+0`. “Group by” in Tasks
> is gone. Settings are sorted into General, Account and sync, Workspace and Advanced.

### Added

- German and English; language, first day of the week, clock and currency in the settings.
- Header with breadcrumb menus, history (`Alt+←` / `Alt+→`), timer and quick create (`Ctrl+N`).
- Command palette with actions, tools, workspaces and entries; `>` shows actions only;
  `?` lists all shortcuts.
- The same filters (text, tag, project, status, date) in the tools, saved per instance.
- “Deleted – Undo” and a trash per workspace, emptied after 30 days.
- Conflict view with highlighted differences: Mine, Theirs, Keep both.
- Detail view: adjustable width, open beside or as a page, previous/next, save status.
- Sidebar: favourites, groups, hidden tools, adjustable width.
- Templates for new workspaces and a first start in three steps.

### Changed

- Dialogs close with Escape and give the focus back; the app uses its own confirm and input
  dialogs.
- Failures are shown with a message and technical details instead of only being logged.
- Text is at least 12 px, one icon set, better contrast, visible keyboard focus, reduced motion.
- Plain wording: “Entry”, “Also use as”, “Create share link”, “Advanced text rules”.

### Fixed

- `syncrohws://entity/<type>/<id>` links lost their first part.
- Tool shortcuts are saved when a tool is added; no two tools get the same number.

## [0.11.0] — 2026-12-31

Interconnectivity (plan 08): tools work together through one interface.

> Links in text are now stored in a new format. Update **all** your devices and the server
> before you edit notes; older versions drop these links when they save a text.

> **Existing data is changed** when a workspace is opened, after a backup: `[[Title]]` links with
> exactly one matching entry become permanent links. Time logs with a project name are linked to
> the project of that name, or you are asked. Without a successful backup nothing is changed.

### Added

- Today is the start page: events, due and overdue tasks, habits, running timer, hours, latest
  notes, and a quick input.
- Projects hold entries: a project picker everywhere and a project page with tabs and an overview.
  Choosing a shared project shows that the entry becomes visible through its link.
- One "Link to…" search dialog, "Linked to" / "Linked from" on every entry, `[[` and `@`
  suggestions in the editor. Links survive renaming. Files can be dropped on an entry.
- "Start timer" on tasks, projects and events; the pomodoro timer can count for a task.
- The calendar shows sources you can switch per calendar, plans tasks by drag and drop, ticks
  them off, and logs the time of past events.
- Analytics offers app data: hours per project, finished tasks, habit rate.
- A tool offers its actions, events, Today items and metrics in `capabilities.ts`
  (`docs/tool-interface.md`).

### Changed

- Long lists only draw what is visible and tools load when needed (start file 1.5 MB, was 4.0 MB).
- Pomodoro breaks are no longer saved; stopped sessions are. Old break entries can be deleted.

### Fixed

- Renewing a device token could lock the device out when bookkeeping of the same request ran late.

## [0.10.0] — 2026-12-31

Tool repairs (plan 07): every existing tool does what it shows.

> **All-day events have a new format.** Update **all** your devices before you edit or create
> one; older versions cannot read the plain dates. Updating the server updates the client
> portal.

> **Existing data is corrected** when a workspace is opened, after a backup: time logs that no
> list showed move to the time tracker, and weekly habits count per week. Without a successful
> backup nothing is changed.

### Added

- The running timer is shown on every screen and can be stopped from any workspace.
- Time logs that were never stopped are offered once: set an end time or delete them.
- Kanban columns can be renamed, reordered and deleted with a choice where the tasks go.
  Cards whose column is gone appear in “Without column”.
- Checklists are rows with tick boxes: Enter adds one, Backspace removes an empty one.
- Search results show the matching text. Keywords for time categories are saved per
  workspace, and existing entries can be recalculated after seeing how many change.

### Changed

- Only one timer runs at a time. “Track time” starts it.
- The pomodoro timer keeps running while its tool or the app is closed; settings are saved.
- Search finds the beginnings of words in any order, also in note text, addresses, file
  names, checklists, comments and milestones.
- Time categories compare whole words. Use `program*` for a prefix.
- Repeating events are changed in the editor; they cannot be dragged.

### Fixed

- Creating, moving and resizing events failed; repeating events had the wrong day and time.
- Timers were lost when switching tools; manual and pomodoro entries did not show up; new
  logs disappeared after 100 entries, and reports covered only the visible ones.
- Custom Kanban columns were not saved.
- Between midnight and 02:00 the previous day counted as today.
- AI summaries were not shown in the note; fast typing in a title could lose letters.
- “Today”, “This week” and “This month” showed the latest period with data.
- Analytics sorted numbers as text and cut data off without saying so.

## [0.9.0] — 2026-12-31

Files, canvas and portal (plan 06): files and drawings exist on every device, and clients can
use the portal.

> **Upgrade the server first** (back up, then `docker compose up -d --build`), then **all your
> desktop apps**. See [docs/server.md](docs/server.md).

> **The canvas is a different one.** tldraw was replaced by Excalidraw for licence reasons
> ([docs/licences.md](docs/licences.md)). A drawing is converted when you open its canvas.
> **Open your canvases first on the device where you drew them**: only there is the complete
> drawing. Elsewhere it is rebuilt from single shapes, and arrows and images may be missing.
> The old data on the device is not deleted in this release. Fonts, line styles and some
> positions can look different after the conversion.

### Added

- Drawings are synced. If two devices drew on the same canvas, you choose; “Keep both” creates
  a second canvas.
- Files are downloaded on other devices: automatically up to a size you choose, otherwise on
  click. Each file shows where it is: on this device, only on the server, waiting, failed.
- Uploads and downloads continue after an interruption and a restart.
- `GET /files/:hash` with partial downloads; limits per file and per workspace.
- Files that clients upload through the portal appear in the shared project, and you are
  notified about them and about submitted notes.
- The portal shows formatted notes.
- A list of third-party licences in the build, and a CI check for external addresses.

### Changed

- **Portal links** have the token after `#`, so it no longer appears in server logs. Old links
  still open the portal.
- SyncroLWS is licensed under GPL-3.0-only everywhere (`Cargo.toml` said MIT).
- “Canvas shape” entries are replaced by one entry per canvas.

### Fixed

- Pieces of a large upload that arrived twice or out of order gave a broken file.
- Files added on another device did not show up in the file manager.
- Large files are no longer read into memory as a whole, neither by the app nor by the server.

### Known limitations

- The portal downloads a file completely into the browser before saving it.
- Files are transferred for the workspace that is open.
- Drawings are sent as a whole on each change. Very large ones (about 5 MB and more) are slow
  to sync.
- Images in notes are not transferred and not shown in the portal.

## [0.8.0] — 2026-12-31

Devices, accounts and teams (plan 05): a second device shows the same workspaces and boards,
team sharing works, and accounts are better protected.

> **Upgrade the server first** (back up, then `docker compose up -d --build`), then **all your
> desktop apps**. The migration stops with a message if one profile was paired by two different
> users; see [docs/server.md](docs/server.md).

> **The first sync after the update downloads each workspace once more**, to fetch boards of
> other devices. Unsent changes are kept.

> **Two devices that were paired before still have two separate profiles.** They are not merged.
> Copy workspaces across with “Copy to profile”.

### Added

- A wizard to connect a device: server, sign-in, pick an existing profile or upload this one,
  first download. Also on the start screen: “I already use SyncroLWS on another device”.
- Every user can pair devices for their own profiles, not only admins.
- The workspace list of a personal profile and the boards, calendars and other tools of every
  workspace are synced. Changes to different settings of one tool are combined.
- Connected devices are listed under **Settings → Sync** and can be disconnected.
- Team workspaces: **Share workspace** uploads the content before anyone can be invited.
  Ownership can be transferred. A deleted or withdrawn workspace stays readable, and can be
  kept as a local copy or removed.
- Deleting a profile asks for its name, offers a backup and removes its files.

### Changed

- Tokens are kept in the keychain of the operating system. Without one, the app asks whether to
  use a file or to sign in at each start.
- An expired session only asks for the password.
- Switching to a password-protected or team profile always asks for the password.
- A copied or moved workspace gets new ids, so that it can be synced by the other profile.
  Shared workspaces can be copied, not moved.

### Removed

- The “encrypt at rest” switch, which did nothing. Local data is not encrypted; use disk
  encryption.

### Fixed

- The lock screen accepts input again after the waiting time.
- Team sessions now have an expiry, so “Continue as …” is offered while they are valid.
- Saving a keyboard shortcut no longer replaces the other settings of a tool.
- Imported workspaces are uploaded.

### Known limitations

- Viewers cannot save anything, but some views still show their edit buttons.
- Attachments of a workspace do not reach other devices yet (plan 06).
- If two devices rename the same workspace at once, the one that syncs last wins.

## [0.7.0] — 2026-12-31

Sync engine (plan 04): every row reaches every device, edits are no longer lost, and changes
appear within seconds.

> **Upgrade the server first** (`docker compose up -d --build`), then **all your desktop apps**.
> Older apps keep working with the new server, but still overwrite offline edits and ignore
> entries the server refuses.

> **The first sync after the update downloads each workspace once more**, to fetch rows that
> were skipped in the past. Unsent changes are kept.

### Fixed

- Large workspaces are downloaded completely. Before, rows could be skipped for good.
- A change on one device no longer replaces an unsent change on another.
- Text typed while an upload is running is no longer marked as saved and then lost.
- Switching workspace during a sync no longer writes rows of one workspace into the other.
- Two uploads at the same time can no longer make another device miss a row.
- An old upload no longer brings a deleted entry back, and deleting an entry on the server
  also removes its aspects and links.
- One invalid entry no longer blocks all other uploads.
- Deleted canvas shapes no longer stay stuck as unsent changes.
- Lists refresh when data arrives from another device.

### Added

- Conflicts: a button appears when an entry was changed in two places. Compare both versions
  and keep yours, take theirs, or keep both.
- Live updates through `GET /events`. Polling stays as a fallback.
- All workspaces of a profile are synced, not only the open one.
- **Settings → Sync** shows download progress and lists entries the server refused, with the
  reason.

### Changed

- Large uploads need far fewer database queries.

### Known limitations

- A change that arrives in the moment between typing into a description and its automatic
  save is overwritten without a conflict.
- The canvas does not show shapes from other devices yet (plan 06).

## [0.6.0] — 2026-12-31

Server security (plan 03): users can only reach their own data, and the server can be run on the internet.

> **Before upgrading the server** (details in [docs/server.md](docs/server.md)):
> - Back up the database.
> - Rebuild the image (`docker compose up -d --build`). Pulling the code alone is not enough:
>   the development setup reloads mounted sources, which now need a new package and migration.
> - **Every user is signed out once.**
> - Check your existing share links once and revoke the ones you do not know.

> **Desktop apps:** update them. Older versions keep syncing, but cannot renew their device
> token and need to be paired again after 90 days. A `DEVICE_TOKEN_TTL_SECONDS` in your `.env`
> still overrides the new default.

### Security

- Sync can no longer change, delete or restore rows of another user, device or workspace, or link to their entries. Refused rows are reported without a reason and logged.
- Devices can only write into a team workspace if their user may edit it. Creating a workspace cannot take over the ID of a personal one.
- Share links can only be created, listed and revoked for your own profile (devices) or workspaces you own (users).
- Logins are limited to 10 attempts per 15 minutes per IP address and per email. Unknown accounts take as long as known ones.
- Changing or resetting a password and disabling a user end their sessions. Devices of disabled users are refused. Device tokens last 90 days and are renewed while in use.
- New passwords need at least 10 characters; existing ones keep working.
- Files belong to whoever uploaded them: others cannot remove them, learn that they exist, or publish them through a share link. Chunked uploads of different callers are kept apart.
- The client portal sends only listed fields. By default it shows no time entries, habits, bookmarks, comments, assignees, rates or window titles. Uploads and submissions are limited per link.
- Security headers, CORS limited to the desktop app (plus `CORS_ORIGINS`), and no internal details in error messages.

### Added

- Production setup: `docker-compose.prod.yml`, a multi-stage image running built code as a normal user, and a refusal to start with example secrets.
- `/ready`, clean shutdown, and 503 answers instead of a crash while the database is down.
- Audit log: cleanup after `AUDIT_RETENTION_DAYS` (180), IP addresses shortened after 7 days, “Load more”, and entries for share links.
- Export and deletion of a user's data (`user-data` command), and [docs/privacy.md](docs/privacy.md).
- “Sign out all other devices” when changing the password.

### Fixed

- The portal is part of the server image, and its calendar shows event times.
- Downloads in the portal go through the server, so MinIO needs no public port.

### Known limitations

- Org admins still have access to all workspaces for sync (needed for their first login), but not for share links.
- The desktop app does not yet register team workspaces on the server, so team users cannot create share links from it unless the workspace exists there.
- Login limits are kept in memory and reset when the server restarts.

## [0.5.0] — 2026-12-31

Data protection (plan 02): no restart, click or crash should destroy data.

> **Upgrading the server:** back up the database first, then rebuild the backend image. The new
> migration runner recognises an existing database and does not run old scripts on it again.
> If you disabled `run-migrations.sh` by hand, nothing needs to be undone; the script is gone.

> **If your server lost entries** (check with the query below; anything above 0 means yes), update
> the desktop app and use **Settings → Sync → Upload everything again** on the device with the most
> complete data, **before** other devices do a full download.
>
> ```sql
> SELECT count(*) FROM entity_aspects a
> LEFT JOIN base_entities b ON b.id = a.entity_id WHERE b.id IS NULL;
> ```

### Fixed

- Restarting the server no longer empties `base_entities`. Each SQL file now runs once, in its own transaction, recorded in `schema_migrations`; the server does not start if one fails or an applied file was changed.
- Opening an entry no longer erases or rewrites its description. The editor saves only after a change, saves to the entry it was typed into, and shows changes that arrive from elsewhere.
- The AI summary of a note now appears in the note.
- A rejected input no longer leaves a half-created entry: entries and deletions are written in one transaction.
- A removed aspect can be added again.
- **Reset Data** deletes only the entries of that board or calendar. Entries also used elsewhere stay there, and the deletions sync.
- **Remove Tool** no longer hides entries: it says how many there are and moves them to another board or deletes them.
- An error after startup shows a notice instead of replacing the whole app. A crashing tool can be retried.

### Changed

- Backups hold the profile, all workspaces and all files, taken consistently while the app runs. Identical files are stored once. A restore is checked first, carried out while the app restarts, and keeps the previous state as `before-restore-…`.

### Added

- **Upload everything again** in Settings → Sync.
- A one-time offer to delete the empty “New event” entries an earlier error left behind.
- Last successful backup, folder and size in Settings → Backup, and a warning after a failed backup.
- Rust tests for transactions, backup and restore; CI runs them.

### Known limitations

- Restoring is not offered for a profile connected to a server, until the sync engine can merge an older state safely.
- Backups are stored on the same disk as the data.

## [0.4.0] — 2026-12-31

> **Before you rebuild the backend image:** back up the database. Every container start runs
> `run-migrations.sh`, which currently empties `base_entities` (audit finding C1, fixed in a later
> release). This release makes the image buildable again, so a rebuild now reaches that script.

> **Server addresses:** the desktop app now accepts plain `http://` only for `localhost` and
> `127.0.0.1`. Servers on another machine, including in a home network, need HTTPS.

### Fixed

- Production builds work again: added the missing `analytics_config` data schema and corrected chart tooltip and analytics types.
- The built desktop app can reach the server: the Content Security Policy now has `connect-src`, and also covers images, media, workers and fonts.
- A clear message appears when a server address needs HTTPS.
- The committed `tsconfig.tsbuildinfo` is removed, and a `.dockerignore` keeps local build output and `.env` files out of the image.

### Security

- Release builds no longer include devtools; `withGlobalTauri` is off.
- The analytics import builds the database path in Rust from validated IDs. The unused `stream_csv_to_sqlite` command is removed.
- Updated vulnerable packages (`express`, `multer`, TipTap and others); all TipTap packages of one major version now match.
- `rusqlite` is pinned to 0.32.

### Added

- Tests for desktop (Vitest, in-memory SQLite) and backend (temporary Postgres database), including a sync test with two devices. Run with `npm test`; needs `TEST_DATABASE_URL`, and the two-device test is skipped without it.
- CI on every push: lint, tests, desktop build, Docker build, `cargo check` and an audit for critical production vulnerabilities. Dependabot update pull requests.

### Changed

- The Express app moved to `apps/backend/src/app.ts`; `index.ts` only starts it.
- All packages are now version 0.4.0.

### Known issues

- `npm audit` still reports `zod` (the fix is the zod 4 major upgrade), and `minio` through `decode-uri-component` and `stream-json`. The affected functions are not used by this code.
- The development-only `vite` 5 has a critical advisory; the fix is a major upgrade.

## [0.3.0] — 2026-05-29

### Added — Categorical Encoder & String Enum Mapping Engine

- **`CategoryMapping` type & `YSeriesItem` extensions** (`AxisConfigurator.tsx`) — exported `CategoryMapping = Record<string, number>` type; `YSeriesItem` extended with required `mode: 'numeric' | 'categorical'` and `mappingRules: CategoryMapping`; new series defaults initialised with `mode: 'numeric'` and `mappingRules: {}`.
- **`CategoryMappingEditor` component** (`CategoryMappingEditor.tsx`) — new fully-controlled inline dictionary editor; renders paired string-key / numeric-weight input rows; "Add Dynamic Key Value Pair" button appends blank draft rows without triggering parent resets; JSON-equality sync guard prevents spurious row wipes on reference-identical parent re-renders; all processing is local — no network calls (DSGVO compliant).
- **Polymorphic CASE-statement SQL compiler** (`aggregationEngine.ts`) — `compileCategoricalExpr(colIndex, mapping)` builds a parameterised SQLite `CASE json_extract(cells, '$[N]') WHEN ... ELSE 0.0 END` expression; keys are SQL-escaped (`'` → `''`); weights are always safe `.toFixed(1)` floats; empty mapping safely returns `0.0` literal to avoid invalid SQL; `aggExpr` updated to branch on `mode === 'categorical'` and wrap the CASE expression inside the configured aggregate function.
- **Mode selector dropdown** (`AxisConfigurator.tsx`) — compact inline `<select>` per Y-series row toggling between "Numeric Data" and "Categorical Data Encoders"; `<CategoryMappingEditor />` rendered conditionally below each row when mode is categorical; header label resolves to the selected column name.
- **Dashboard normalization & error messaging** (`AnalyticsDashboard.tsx`) — `normalizeAxisConfig` helper back-fills `mode` and `mappingRules` defaults on configs persisted before this feature; generic error message updated to not mislead users in categorical mode.


### Added — Tokenized Preprocessing Engine & Dynamic Expression Formula Parser

- **`PreprocessConfig` schema** (`AxisConfigurator.tsx`) — new exported interface with `enabled`, `regexPattern`, and `formulaExpression` fields; `AxisConfig` extended with optional `xPreprocess`, `y1Preprocess`, `y2Preprocess`; `DEFAULT_AXIS_CONFIG` populated with safe disabled defaults.
- **Axis Configurator UI** (`AxisConfigurator.tsx`) — collapsible `<PreprocessPanel />` revealed per-axis via a compact `f(x)` toggle button; panel includes an enable `Switch`, a monospace regex input (with named-group placeholder), and a monospace formula input (with arithmetic example); panel button highlights when preprocessing is active.
- **Sandboxed formula evaluator** (`aggregationEngine.ts`) — `evaluateSafeFormula(formula, tokens)` performs named-token substitution (longest-first) then parses arithmetic with a hand-written recursive-descent parser (`ArithParser`); supports `+ − * / ( )` and unary minus; blocks all `eval`/`Function` code execution; returns `0` on any invalid input or injection attempt.
- **JS in-memory aggregation pipeline** (`aggregationEngine.ts`) — `buildAggregationQuery` returns a `QueryDescriptor` discriminated union (`mode: 'aggregated' | 'raw'`); when any preprocess config is enabled it emits a raw `LIMIT 10000` select; `applyLocalPreprocessing(rawRows, config, headers)` applies `new RegExp()` extraction, feeds named groups to `evaluateSafeFormula`, groups results with a `Map`, and reduces with in-memory `AVG`/`SUM`/`COUNT` — fully offline, no network calls.
- **Dashboard pipeline integration** (`AnalyticsDashboard.tsx`) — `runQuery` branches on `built.mode`; raw rows are routed through `applyLocalPreprocessing`; regex syntax errors surface as a user-visible `queryError` message without crashing the chart view.
