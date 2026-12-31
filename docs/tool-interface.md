# The tool interface

A tool is a folder in `apps/desktop/src/modules/`. The registry finds its files by
name; nothing else has to be edited.

| File | Loaded | Content |
|---|---|---|
| `manifest.json` | at start | id, name, icon, aspect type |
| `index.ts` | at start | `init()`, titles for search results |
| `capabilities.ts` | at start | what the tool offers to the rest of the app |
| `*View.tsx` or `*Dashboard.tsx` | on first use | the page of the tool |
| `AspectEditor.tsx` | on first use | its tab in the detail sheet |

## Rules

- A module does not import from another module. Shared code goes to `core/` or `lib/`.
- Nothing outside `modules/` imports a module.
- `index.ts` and `capabilities.ts` must not import a view.

`npm run lint` checks all three (`scripts/check-module-imports.mjs`).

## `capabilities.ts`

Export `capabilities: ToolCapabilities` (`registry/capabilities.ts`). Every part is
optional. `modules/tasks/capabilities.ts` uses all of them and serves as the example.

| Part | Where it appears |
|---|---|
| `quickCreate` | input on Today, “+ New” on the project page |
| `actions` | context menu of a row and menu of the detail sheet |
| `calendarSource` | list of sources in every calendar |
| `todayItems(day)` | a section on Today |
| `metrics` | “App data” in Analytics |
| `reminders(from, to, ws)` | system notifications due in that time, for any workspace of the profile |

A new tool that only adds actions needs one file:

```ts
// modules/hello/capabilities.ts
import { Hand } from 'lucide-react';
import type { ToolCapabilities } from '@/registry/capabilities';

export const capabilities: ToolCapabilities = {
  actions: [{ id: 'hello', label: 'Say hello', icon: Hand, appliesTo: () => true, run: async () => {} }],
};
```

A reminder has a `key` that is unique per occurrence; the same key is shown once. It is
only shown while the app runs, so read through the given `ws` and not the open workspace.

A calendar item of a repeating entry also gives `series.change` and `series.remove`, which
take a scope (`one`, `following` or `all`). The calendar asks for the scope.

An error in one tool is logged and hides only what that tool offers.

Every write goes through `core/entityStore.ts`.

## Texts

Every text the user sees goes through `t()` (`i18n/index.ts`); the English text is the key and
`i18n/de.json` holds the German one (a test checks this). Do not call `t()` when a module is
loaded, because the language is not there yet: use a getter (`get label() { return t('…'); }`).
Dates, numbers and money are formatted with `i18n/format.ts`. A button that shows only an icon
needs a tooltip (`ui/components/IconButton.tsx`).
