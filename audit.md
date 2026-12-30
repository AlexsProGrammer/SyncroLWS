# SyncroLWS audit

30 December 2026 · commit `adc4298` · backend, shared types and desktop app

1. [Summary](#1-summary)
2. [Issues in the code](#2-issues-in-the-code): critical, high, medium
3. [Features and interconnectivity](#3-features-and-interconnectivity)
4. [UI/UX](#4-uiux)
5. [Suggested order of work](#5-suggested-order-of-work)
6. [How this was tested](#6-how-this-was-tested)

---

## 1. Summary

The basic design is good. One entity can carry several "aspects" (note, task, time log and so on), and entities can be linked to each other. This is a solid base for a many-tools-in-one app, and most competitors don't have it.

The app is **not ready for real data yet**, for three reasons:

1. **It loses data.** Restarting the backend container empties the main entity table. Opening an entry and closing it again erases its description. Sync skips rows and overwrites edits without telling the user.
2. **Users are not separated from each other on the server.** Any logged-in user can create a share link to another user's workspace, read it, and then change or delete its content.
3. **Sync does not deliver its main promise yet.** Two personal devices cannot reach the same data, and the production build blocks connections to the server.

The tools work mostly side by side. The data model could connect them, but the UI rarely uses it: a task can't start a timer, a time log doesn't know its project, and a project is only a card.

| | Critical | High | Medium |
|---|---|---|---|
| Issues | 9 | 24 | 26 |

**Before anything else:** back up the Postgres database (`pg_dump`) and don't restart the backend container until [C1](#c1-restarting-the-backend-deletes-all-entities) is fixed.

---

## 2. Issues in the code

- **Tested** means I reproduced it by running the code.
- **Read** means I found it in the code but did not run it.

### Critical

#### C1. Restarting the backend deletes all entities
**Tested** · [entrypoint.sh](apps/backend/entrypoint.sh), [run-migrations.sh](apps/backend/run-migrations.sh), [0001_phase_i_sync.sql:11](apps/backend/drizzle/0001_phase_i_sync.sql#L11)

Every container start runs all migrations again. One of them contains `DROP TABLE IF EXISTS "base_entities"`. In my test, 700 entities became 0, while their 700 aspects stayed behind without a parent. Errors are sent to `/dev/null`, so nothing shows up in the logs. The desktop apps don't repair this, because they consider those rows already synced.

**Fix:** record applied migrations in a table and run each one once (drizzle's migrator does this). Stop on the first error. If a server has already lost rows, mark all rows as `dirty = 1` on a device that still has them, so they are pushed again.

#### C2. Any user can overwrite or delete another user's entities
**Tested** · [sync.ts:282-453](apps/backend/src/routes/sync.ts#L282)

`sync.push` finds the existing row by `id` only. It does not check whether that row belongs to the caller's workspace, and it trusts the `base_revision` sent by the client. My test user Bob, who was not a member of Alice's workspace, changed the title of Alice's entity and then deleted it. Bob needs the entity's UUID, and C3 provides it.

**Fix:** add `workspace_id` (and `profile_id` for devices) to every lookup, update and delete in the push. If the ID exists in another workspace, reject it.

#### C3. Any user can create a share link to any workspace
**Tested** · [share-admin.ts:30-125](apps/backend/src/routes/share-admin.ts#L30), [index.ts:135](apps/backend/src/index.ts#L135)

The `/share-links` routes check that the caller is logged in, but not that the workspace is theirs. Bob created a link for Alice's workspace and read all of its data through the client portal. The list also shows every user's links, and anyone can revoke them.

**Fix:** require the owner or admin role in the workspace for create, list and revoke.

#### C4. Opening and closing an entry erases its description
**Tested** · [RichTextEditor.tsx:154](apps/desktop/src/ui/components/RichTextEditor.tsx#L154) and [:238](apps/desktop/src/ui/components/RichTextEditor.tsx#L238), [EntityDetailSheet.tsx:319](apps/desktop/src/ui/components/EntityDetailSheet.tsx#L319)

In the detail sheet's "General" tab, the editor starts before the entity has loaded, so it shows an empty text. When the sheet closes, the editor saves that empty text over the real description. This happens without typing anything, for example when an entry is opened from search. Sync then copies the loss to other devices.

**Fix:** show the editor only after the entity has loaded, give it `key={entity.id}`, and save only if the user changed something.

#### C5. Sync permanently skips rows on larger workspaces
**Tested** · [sync.ts:128-191](apps/backend/src/routes/sync.ts#L128)

`sync.pull` limits each table separately but returns the highest revision of all tables as the next starting point. Everything in between is never sent. A new device received 500 of 700 entities and will never get the other 200.

**Fix:** if a table was cut off, continue from the lowest "last revision" among the cut-off tables. Or read all tables as one stream ordered by revision.

#### C6. Local edits disappear during sync
**Tested** · [core/sync.ts:266-390](apps/desktop/src/core/sync.ts#L266), [:469](apps/desktop/src/core/sync.ts#L469)

- **Editing on two devices:** an offline edit is replaced by the newer server version. The app reports 0 conflicts.
- **Typing while a sync is running:** the row is marked as synced although the newest text was never sent. The next sync brings the old text back ("hello world" became "hel").

**Fix:** never overwrite a row with `dirty = 1`; save it as a conflict and show it. Clear `dirty` only if the row has not changed since it was sent, for example with a local version counter.

#### C7. Switching workspace during a sync mixes two workspaces
**Tested** · [core/sync.ts:505-576](apps/desktop/src/core/sync.ts#L505)

The sync asks for "the current database" again after each network call. If the user switches workspace in between, rows from workspace A are written into workspace B's database. With separate private, work and school areas, this is also a privacy problem.

**Fix:** take the database and workspace ID once at the start, pass them through, and cancel the cycle on a switch.

#### C8. Two personal devices cannot sync with each other
**Read** · [profileStore.ts:76](apps/desktop/src/store/profileStore.ts#L76), [workspaceStore.ts:106](apps/desktop/src/store/workspaceStore.ts#L106), [SettingsView.tsx:315](apps/desktop/src/ui/SettingsView.tsx#L315)

Each device creates its own random profile ID and workspace IDs and pairs using its own profile ID. The server only returns rows with the same profile ID. A second device therefore never sees the first device's data. There is no "use my existing profile" step.

Even with matching IDs, boards, calendars and other tool instances (`workspace_tools`) are not synced. Synced entities would point to boards that don't exist on the second device.

**Fix:** after login, list the account's existing profiles and workspaces and let the user choose one. Sync workspaces and tool instances like normal entities.

#### C9. Production builds fail
**Tested** (TypeScript step; I did not run the full Docker or Tauri build) · [base-entity.ts:504](packages/shared-types/src/base-entity.ts#L504)

`analytics_config` is missing from `ASPECT_DATA_SCHEMAS`, so `tsc` fails in `shared-types`. Both the backend Dockerfile and the desktop build run this step. The desktop also has type errors in [IntelligenceDashboard.tsx](apps/desktop/src/modules/time-intelligence/IntelligenceDashboard.tsx) (lines 371, 407 and 517).

**Fix:** add the schema, correct the chart types, and add a CI job that builds everything on each push.

### High

#### Security

| ID | Issue | Fix | Basis |
|---|---|---|---|
| H1 | **Login can be guessed without limit.** 15 wrong passwords caused no delay or lock. Response time also reveals whether an email exists (254 ms against 4 ms). | Rate limit per IP and account; run a dummy bcrypt check for unknown emails. | Tested |
| H2 | **50 known vulnerabilities in production packages** (1 critical, 42 high), including `express`, `multer`, `@tiptap/*` and `minio`. | `npm audit fix`, then plan the major updates for `minio` and `zod`. Repeat in CI. | Tested |
| H3 | **Disabled users and old tokens keep access.** Device tokens ignore `users.disabled_at` and live for one year. A password change revokes nothing. [index.ts:55-72](apps/backend/src/index.ts#L55) | Check the user on each request; revoke tokens on password change and disable. | Read |
| H4 | **Any logged-in user can delete any uploaded file** if they know its hash. [upload.ts:108](apps/backend/src/routes/upload.ts#L108) | Track which workspace uses a file; allow removal only there. | Read |
| H5 | **The client portal shows too much.** It returns full internal data, such as hourly rates, and ignores the link's `scope`. [portal.ts:151](apps/backend/src/routes/portal.ts#L151) | Return an explicit list of allowed fields for each scope. | Read |
| H6 | **Tokens are stored in plain text** in localStorage and the database is not encrypted. The "encrypt at rest" switch does nothing. | Use the OS keychain. Hide the switch until it works. | Read |
| H7 | **Profile passwords can be bypassed.** Switching profile in the sidebar doesn't ask for the password. [Sidebar.tsx:497](apps/desktop/src/ui/Sidebar.tsx#L497) | Send every switch through the lock screen. | Read |
| H8 | **Unsafe server defaults.** Default passwords in compose, the example JWT secret is accepted, CORS is open to everyone, no `helmet`, and Docker runs the dev server as root. | Refuse to start with example secrets; add a production image and an allowed-origins list. | Read |

#### Data loss and reliability

| ID | Issue | Fix | Basis |
|---|---|---|---|
| H9 | **Production app can't reach the server.** The CSP has no `connect-src`, so requests to other hosts are blocked, including sync and AI. [tauri.conf.json:29](apps/desktop/src-tauri/tauri.conf.json#L29) | Add `connect-src`, or send requests through Rust. Test in a real build. | Read |
| H10 | **The backend stops if the database is briefly unreachable.** One request to `/share-links` is enough. [index.ts:103](apps/backend/src/index.ts#L103) | Catch errors in the async middleware and return 503. | Tested |
| H11 | **"Reset tool" deletes too much.** Resetting one board deletes the tasks of all boards, plus any entity that also has a task aspect. The deletion isn't synced. [Sidebar.tsx:961](apps/desktop/src/ui/Sidebar.tsx#L961) | Limit it to the tool instance and soft delete. The existing dialog should say what will be deleted. | Read |
| H12 | **Creating events by selecting a day or time fails.** The date format is rejected and only the console shows it. Each attempt leaves a hidden "New event" entity. Dragging and resizing use the same format. [CalendarView.tsx:174](apps/desktop/src/modules/calendar/CalendarView.tsx#L174) | Convert with `new Date(...).toISOString()`; keep all-day events as plain dates. | Tested (creating) |
| H13 | **Recurring events are wrong.** A weekly event starting 2 November at 09:00 did not appear in November and later appeared at 00:00. [CalendarView.tsx:136](apps/desktop/src/modules/calendar/CalendarView.tsx#L136) | Pass the start date (`DTSTART`) with the rule. | Tested |
| H14 | **A running timer is lost when switching tools.** The log stays open forever and can't be stopped. Pomodoro has the same design. [TimeTrackerView.tsx](apps/desktop/src/modules/time-tracker/TimeTrackerView.tsx) | Move timers to a global store ([3.3](#33-the-biggest-wins)). | Tested (tracker) |
| H15 | **Manual time entries are invisible.** They are saved without a tool instance, and the list filters by it. [ManualEntryForm.tsx:62](apps/desktop/src/modules/time-tracker/ManualEntryForm.tsx#L62) | Save `tool_instance_id`; repair existing rows. | Tested |
| H16 | **New time logs disappear after 100 entries.** The list loads the oldest 100 and shows 50. PDF and CSV reports use those same 50. [TimeTrackerView.tsx:111](apps/desktop/src/modules/time-tracker/TimeTrackerView.tsx#L111) | Sort by newest; let reports query the full date range. | Read |
| H17 | **Custom Kanban columns are not saved.** They vanish when leaving the board, and their tasks no longer appear. [TasksView.tsx:60](apps/desktop/src/modules/tasks/TasksView.tsx#L60) | Save columns in the tool instance's config. | Tested (columns) |
| H18 | **Canvas drawings exist only on one device.** Shapes are written to SQLite but never read back, so synced, restored or copied workspaces show an empty canvas. [CanvasView.tsx:45](apps/desktop/src/modules/canvas/CanvasView.tsx#L45) | Store one tldraw snapshot per canvas and load from it. | Read |
| H19 | **Files don't reach other devices.** The desktop has no download route, failed uploads are never retried, and files from elsewhere aren't listed. | Add an authenticated download route and an upload queue; show remote files as "not downloaded". | Read |
| H20 | **Any unhandled error replaces the whole app** with a "startup error" page. [index.html:20-31](apps/desktop/index.html#L20) | Remove this handler once the app has started; show a message instead. | Read |
| H21 | **The lock screen stays locked** after three wrong passwords until the app restarts. [LockScreen.tsx:33](apps/desktop/src/ui/LockScreen.tsx#L33) | Calculate the remaining time on each render. | Read |
| H22 | **Backups are incomplete.** Only the active workspace is saved, without files, and copied while the database is open. [backup.ts:74](apps/desktop/src/core/backup.ts#L74) | Use `VACUUM INTO`; include all workspaces and files; test the restore. | Read |
| H23 | **Team sync is incomplete.** New workspaces are never created on the server, so pushes are refused. Deleted workspaces come back. [sharing.ts:127](apps/desktop/src/core/sharing.ts#L127), [:173](apps/desktop/src/core/sharing.ts#L173) | Create the remote workspace on sharing; respect local deletion. | Read |
| H24 | **Licences conflict.** `LICENSE` is GPL-3.0, `Cargo.toml` says MIT, and tldraw has its own licence with rules for production use. | Decide on one licence and check tldraw's terms before release. | Read |

### Medium

#### Backend

| ID | Issue | Basis |
|---|---|---|
| M1 | Revision numbers are assigned before commit. With parallel pushes, a device can miss a row that commits late. | Read |
| M2 | A push runs at least two queries per row and takes no row locks. Large first syncs will be slow. | Read |
| M3 | Deleting an entity on the server leaves its aspects and relations. An old push can bring deleted rows back. | Read |
| M4 | One invalid row blocks the whole push queue, and the error message doesn't say which. | Read |
| M5 | Uploads up to 100 MB are held in memory. Chunk order and total size aren't checked, and unfinished uploads never expire. | Read |
| M6 | Portal downloads link to the internal address `minio:9000`, which browsers outside Docker can't open. The portal web app isn't built in the Dockerfile. | Read |
| M7 | The health check ignores the database, and there is no clean shutdown. | Read |
| M8 | Audit logs keep IP and email forever. There is no export or deletion of user data, which matters for the GDPR/DSGVO. | Read |

#### Desktop

| ID | Issue | Basis |
|---|---|---|
| M9 | Lists don't refresh after a sync. Only the detail sheet reacts, so new data appears after reopening a view. | Read |
| M10 | "Instant" sync is polling (15 or 60 seconds) and covers only the active workspace. | Read |
| M11 | Creating an entity isn't a transaction; if an aspect is invalid, half of it stays. [entityStore.ts:193](apps/desktop/src/core/entityStore.ts#L193) | Tested |
| M12 | Adding an aspect again after removing it fails with a database error. [db.ts:397](apps/desktop/src/core/db.ts#L397) | Tested |
| M13 | Search finds only exact words: "important" gives 1 result, "impor" gives 0. Note content isn't searched. [db.ts:520](apps/desktop/src/core/db.ts#L520) | Tested |
| M14 | "Today" uses UTC. Between 00:00 and 02:00 German time (01:00 in winter), habits, pomodoro and time statistics use the wrong day. | Read |
| M15 | Weekly habits: "Today" in the editor and the main view save under different keys, so they don't match. | Read |
| M16 | Time categories match parts of words: "Social dinner" counts as work, "Community garden" as school. [logParser.ts:119](apps/desktop/src/modules/time-intelligence/utils/logParser.ts#L119) | Tested |
| M17 | The "Today", "This week" and "This month" cards show the latest available period, even if it is old. | Read |
| M18 | An AI summary of a note isn't shown in the editor, and the next edit overwrites it. | Read |
| M19 | Pressing Enter in the task checklist field doesn't add a line. | Tested |
| M20 | Analytics cuts data off without a hint (500 groups, 10,000 rows) and sorts numbers as text on the x-axis. | Read |
| M21 | Titles are saved on every keystroke and then reloaded, which can undo fast typing. | Read |
| M22 | Any change reloads complete lists, and search loads each result separately. This will slow down with a few thousand entries. | Read |
| M23 | All 12 tools load at start in one 4.0 MB JavaScript file (1.2 MB gzipped). Load canvas, analytics and calendar on demand. | Tested |
| M24 | tldraw loads icons and fonts from `cdn.tldraw.com`, against the app's own "no external requests" rule. The production CSP would block them. | Tested (bundle) |
| M25 | `devtools` is enabled in release builds, `rusqlite` has version `*`, and `withGlobalTauri` is on without need. | Read |
| M26 | There are no automated tests. `SettingsView` (1,896 lines) and `Sidebar` (1,616) should be split, and tRPC helpers, password hashing and icons are duplicated. | Read |

---

## 3. Features and interconnectivity

Everything in sections 3 and 4 comes from reading the code, unless an issue ID points to a test.

### 3.1 What is connected today

| From → to | Today | Should be |
|---|---|---|
| Task → timer | Creates an open log, but no timer runs | Start and stop on the task; total time on the card |
| Task → calendar | Shown as an all-day event, can't be moved | Drag a task into a time slot |
| Task → project | No link | Choose a project; the project shows its progress |
| Time log → project | Free text | Real link, with hours against budget |
| Time log → calendar | Logs of all trackers shown, can't be hidden | One switch per source |
| Pomodoro → time tracker | Creates a log that no tracker shows | Focus time counts on the chosen task |
| Pomodoro → task | No link | "Focus on this task" |
| Note → any entry | `[[title]]`, no suggestions, breaks on rename | Suggestions while typing, linked by ID |
| File → any entry | Requires pasting an entity ID | Drag and drop, or a file picker |
| Habit → calendar, statistics | No link | Habits in the Today view and in analytics |
| Analytics → app data | Only imported CSV/XLSX | Use time logs, tasks and habits directly |
| Canvas → any entry | No link | Place tasks and notes on the canvas as cards |

### 3.2 Why the tools feel separate

1. **No common interface.** Each tool builds its own connections. The calendar, for example, contains special code for tasks and time logs.
2. **No shared "project".** It exists as a tool, but other tools can't refer to it.
3. **Tool instances hide data.** Entries saved without an instance appear nowhere (H15, pomodoro logs, some promoted entries).
4. **Links are hard to create.** The relation table is good, but there is no simple way to choose an entry to link.

### 3.3 The biggest wins

**1. A tool contract.** Extend the manifest so that each tool describes what it offers. The calendar, search, command palette and Today view can then use any tool without special code:

```ts
interface ToolCapabilities {
  quickCreate?: { label: string; create(input: string): Promise<EntityId> };
  calendarSource?: {
    list(range: DateRange): Promise<CalendarItem[]>;
    move?(id: EntityId, range: DateRange): Promise<void>;
  };
  actions?: EntityAction[];          // "Start timer", "Mark done", "Add to today"
  searchText?(entity: Entity): string;
  todayItems?(date: LocalDate): Promise<TodayItem[]>;
  metrics?: MetricSource[];          // data for analytics
}
```

**2. One global timer.** A single running timer in the header, stored in the database. It survives tool switches and restarts and can be started from a task, project, event or pomodoro. This also fixes H14.

**3. Projects as the centre.** Add a `belongs_to` relation. A project page then shows its tasks, notes, files, events and hours, with progress and budget.

**4. One link picker.** The same search dialog everywhere, plus `[[` and `@` in text. Each entry shows "Linked to" and "Linked from".

**5. A Today view.** Events, due tasks, habits, the running timer and hours worked, as the start page.

### 3.4 Improvements per tool

| Tool | Most useful next steps |
|---|---|
| **Tasks** | Link columns to a status (a "Done" column should complete the task). Sort inside a column. Add list view, subtasks, recurring tasks, and editing of assignee and labels. |
| **Calendar** | Simple repeat options instead of RRULE text. Week starting on Monday, German language. Reminders, ICS import and export, filters per source. |
| **Notes** | Edit in the main area instead of the side sheet. Search in content. Keep formatting in the portal. Turn on tables and images. Make `#tags` work. |
| **Time tracker** | Edit start and end with automatic duration, entries across midnight, choice of currency, one running timer. Merge its reports with Time Intelligence. |
| **Time Intelligence** | Save keywords, goals and milestones. Send notifications even when the view is closed. |
| **Pomodoro** | Pause, sound and system notification, saved settings. Count partly finished sessions. Don't list breaks as entries. |
| **Projects** | Project page, sub-projects (`parent_id` already exists), status, deadline and budget. |
| **Habits** | Reminders, notes per day, flexible goals such as "3 times a week". |
| **Bookmarks** | Add missing `https://`, load title and icon, import from browser, open in the system browser. |
| **Files** | Preview for PDF and images, "Open" and "Save as", folders or tags, show where a file is used. |
| **Canvas** | Sync (H18), several canvases, entries as cards. Don't create one entity per shape, because it fills up search. |
| **Analytics** | Use app data, rename and delete datasets, sync dashboards. |

---

## 4. UI/UX

### 4.1 Header

The header is now only a breadcrumb that can't be clicked. It has room for what users need most often:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ‹ ›  Work / Website relaunch      [ Search or run a command…  Ctrl+K ]   │
│                          ● 00:42 Fix login ■    + New    ✓ Synced    AG  │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Back and forward**, and a breadcrumb that can be clicked.
- **Running timer** with a stop button, visible in every tool.
- **+ New** for a task, note, event, time entry or bookmark from anywhere.
- **Sync status:** synced, syncing, offline, or "2 conflicts". Today it is only visible in the settings.

### 4.2 One toolbar for all tools

Each tool now has its own layout for search, filters and buttons. Build one component and use it everywhere:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Tasks ▾    Board | List | Calendar    Filter ▾   Sort ▾   ⋯   [+ Task]   │
└──────────────────────────────────────────────────────────────────────────┘
```

The name on the left switches between instances, such as boards. Views are in the middle, and the main action is always on the right.

### 4.3 Safety and feedback

| Problem today | Better |
|---|---|
| Some deletes ask first, others don't. Nothing can be undone. | Delete directly with an "Undo" message, plus a trash. Most deletes are already soft. |
| Errors often go only to the console: 63 `console.error` calls in tools and UI, 4 user notifications in the tools. | One error helper that shows a clear message and, where possible, "Retry". |
| Sync conflicts are written only to the console. | A conflict view with "mine", "theirs" and "keep both". The existing `DiffEditor` could be a starting point. |
| Deleting a profile in the settings has no confirmation. | Ask the user to type the profile name. |
| Browser dialogs for links, images and deletion. | The app's own dialogs. |

### 4.4 Detail sheet and dialogs

- The detail sheet has no close button and doesn't react to Escape (tested). Only a click on the background closes it.
- Sheets and dialogs have no focus trap or `role="dialog"`. Replacing the custom versions with Radix Dialog solves all of this.
- The sheet is narrow for writing. Offer "open as full page" and "open beside", so a note and a board can be visible together.
- Show "Saved" or "Saving…", so the user knows the text is safe.

### 4.5 Navigation

- **Command palette:** it only searches. Add actions such as "New task", "Start timer", "Go to calendar" and "Switch workspace". List the hidden prefixes `:time` and `:stats`.
- **Shortcuts:** show default shortcuts in the UI. Projects and Canvas both use "9".
- **Sidebar:** let users pin favourites and group or hide tools.
- **Settings:** ten tabs are many. Group them as General, Account and sync, Workspace, and Advanced, with a search field.

### 4.6 First start

All 12 tools are switched on for a new workspace, with no explanation. Offer templates instead:

- **Work:** tasks, projects, time tracker, calendar, files
- **School:** notes, calendar, tasks, pomodoro
- **Private:** calendar, habits, bookmarks, notes

Empty views should explain the tool in one sentence and offer the first action.

### 4.7 Words

| Today | Better |
|---|---|
| Entity | Entry |
| Aspect, personality | "Also use as: task, note, event" |
| Promote | Add to… |
| Dirty | Not synced yet |
| Mint share link | Create share link |
| Regex Lab | Advanced text rules |

### 4.8 Look and accessibility

- Text is often too small: 92 places use 9–11 px. Use at least 12 px.
- Many icon buttons have no name; there are only 7 `aria-label`s in the app. Add labels and tooltips.
- Some actions appear only on hover (12 places). Keep them visible, at least as a "⋯" menu.
- Use one icon set. Emojis, lucide icons and custom SVGs are mixed.
- Add visible keyboard focus and support for reduced motion.
- Add German and local formats for dates, week start and currency. The app is English only, with `$` fixed in the time tracker.

---

## 5. Suggested order of work

**Step 1: protect the data**
C1, C4, C6, C7, H11, H15, H22. Back up first.

**Step 2: close the security holes**
C2, C3, H1–H5, H8. Don't open the server to other users before this is done.

**Step 3: make builds and sync work**
C9 and H9 first, so that a real build can be tested. Then C5, C8, H10, H18, H19, H20, H23, M9. Add CI and a test in which two devices sync with each other.

**Step 4: repair daily use**
H6, H7, H12–H14, H16, H17, H21, M11–M15, and the detail sheet (4.4).

**Step 5: connect the tools**
Tool contract, global timer, project links, link picker, then the Today view.

**Step 6: polish**
Header, shared toolbar, undo and trash, templates, wording, German. Clarify the licences (H24) before publishing.

I would add no new tools until step 5 is done. The app has enough tools; its value will come from connecting them.

---

## 6. How this was tested

I read the backend, shared types, Tauri code and desktop source. A few parts I only skimmed: the end of the Time Intelligence dashboard and its metrics, the analytics axis settings, the audit log panel, and the report layout.

I ran the tests on a separate copy, with an empty test database and invented users. Nothing in this repository was changed except this file.

- **Backend:** the real server against a temporary Postgres, with two users.
- **Desktop:** the real components and stores in a simulated browser with in-memory SQLite, time zone Berlin.
- **Builds:** TypeScript checks, `vite build` and `npm audit`.

**Not tested:** the finished Tauri app, the Docker image, MinIO uploads, the client portal in a browser, Windows and macOS, and speed with large amounts of data. Section 4 is therefore based on the code, not on using the app on screen. For "Read" findings, reproduce the problem before fixing it, starting with C8 and H9.
