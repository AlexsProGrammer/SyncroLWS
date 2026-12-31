import { t } from '@/i18n';
import React from 'react';
import {
  AlarmClock, Bookmark, Calendar, BarChart3, Clock, FileText, Folder, FolderKanban, Grid3x3, Image,
  SquareCheckBig,
} from 'lucide-react';
import type { HybridEntity } from '@syncrohws/shared-types';

// ── Icon registry ─────────────────────────────────────────────────────────────

const iconMap: Record<string, React.FC<{ className?: string }>> = {
  notes: FileText,
  tasks: SquareCheckBig,
  calendar: Calendar,
  timer: Clock,
  files: Folder,
  pomodoro: AlarmClock,
  habit: Grid3x3,
  bookmark: Bookmark,
  project: FolderKanban,
  canvas: Image,
  analytics: BarChart3,
};

// ── Manifest type ─────────────────────────────────────────────────────────────

export interface ToolManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  icon: string;
  entityTypes: string[];
  shortcut?: string;
  hasPortalView: boolean;
  portalPermissions: string[];
  configSchema: Record<string, unknown>;
  /**
   * Phase B — Optional aspect plugin block. Modules that own an aspect type
   * declare it here; ToolRegistry then exposes an editor + summary component
   * to the universal `EntityDetailSheet`.
   */
  aspect?: {
    type: string;
    label: string;
    defaultData: Record<string, unknown>;
    requiresToolInstance: boolean;
  };
}

// ── Tool interface ────────────────────────────────────────────────────────────

export interface ToolViewProps {
  toolInstanceId?: string;
}

export interface Tool {
  id: string;
  name: string;
  icon: React.FC<{ className?: string }>;
  /** Loaded on first use; render it inside `Suspense`. */
  component: React.FC<ToolViewProps>;
  /** Fetch the code of the view ahead of time. */
  preload?: () => void;
  /** Keyboard shortcut number (Ctrl+N). Omit for no shortcut. */
  shortcut?: string;
  /** Entity types this tool manages (for nav:open-entity mapping). */
  entityTypes?: string[];
  /** Module init function called at bootstrap. */
  init?: () => void;
  /** Full manifest metadata. */
  manifest?: ToolManifest;
  /**
   * Optional custom renderer for search results in the command palette.
   * If omitted, the default title + type badge is used.
   */
  renderSearchResult?: (entity: HybridEntity) => React.ReactNode;
  /**
   * Extract a display title from a hybrid entity.
   * If omitted, falls back to core.title.
   */
  getEntityTitle?: (entity: HybridEntity) => string;
  /**
   * Extract a short subtitle / description from a hybrid entity.
   * Shown below the title in search results.
   */
  getEntitySubtitle?: (entity: HybridEntity) => string | undefined;
}

// ── Registry ──────────────────────────────────────────────────────────────────

const _tools: Map<string, Tool> = new Map();

/**
 * Register a tool in the global registry.
 * Duplicate IDs overwrite — last registration wins.
 */
export function registerTool(tool: Tool): void {
  _tools.set(tool.id, tool);
}

/** Get a tool by id (or undefined if not registered). */
export function getTool(id: string): Tool | undefined {
  return _tools.get(id);
}

/** Get all registered tools as an ordered array. */
export function getAllTools(): Tool[] {
  return [..._tools.values()];
}

/** Find a tool by one of its entity types. */
export function getToolByEntityType(entityType: string): Tool | undefined {
  return getAllTools().find((t) => t.entityTypes?.includes(entityType));
}

// ── Aspect plugin registry (Phase B) ──────────────────────────────────────────
//
// Aspect plugins describe how a single aspect type is rendered + edited inside
// the universal `EntityDetailSheet`. A module declares its aspect in
// manifest.json (`aspect: { … }`) and contributes an `AspectEditor.tsx` file;
// the registry stitches them together at boot.

import type { EntityAspect, EntityCore } from '@syncrohws/shared-types';

export interface AspectEditorProps {
  /** Shared core (read-only here — edited via the General tab). */
  core: EntityCore;
  /** The aspect being edited. */
  aspect: EntityAspect;
  /** Patch this aspect's `data` (deep-merged + revalidated by the entityStore). */
  onChange: (data: Record<string, unknown>) => void;
  /** Detach this aspect from the entity. */
  onRemove: () => void;
}

export interface AspectPlugin {
  /** Aspect type id (must match an entry in ASPECT_TYPES). */
  type: string;
  /** Display label for the detail-sheet tab. */
  label: string;
  /** Owning tool (manifest.id) — used to resolve target tool instances. */
  toolId: string;
  /** Lucide-style icon component (re-uses tool's icon by default). */
  icon: React.FC<{ className?: string }>;
  /** Default `data` payload when this aspect is freshly attached. */
  defaultData: Record<string, unknown>;
  /** Whether the aspect must be scoped to a tool instance (board/calendar). */
  requiresToolInstance: boolean;
  /** React component rendered inside the corresponding tab of EntityDetailSheet. */
  editorComponent: React.FC<AspectEditorProps>;
}

const _aspectPlugins: Map<string, AspectPlugin> = new Map();

export function registerAspectPlugin(plugin: AspectPlugin): void {
  _aspectPlugins.set(plugin.type, plugin);
}

export function getAspectPlugin(type: string): AspectPlugin | undefined {
  return _aspectPlugins.get(type);
}

export function getAllAspectPlugins(): AspectPlugin[] {
  return [..._aspectPlugins.values()];
}

// ── Manifest-based auto-discovery ─────────────────────────────────────────────

// Eagerly import all manifest.json files under modules/
const manifests = import.meta.glob<{ default: ToolManifest } | ToolManifest>(
  '../modules/*/manifest.json',
  { eager: true },
);

// Eagerly import all module index.ts files (for init + entity hooks)
const moduleInits = import.meta.glob<{
  init?: () => void;
  renderSearchResult?: (entity: HybridEntity) => React.ReactNode;
  getEntityTitle?: (entity: HybridEntity) => string;
  getEntitySubtitle?: (entity: HybridEntity) => string | undefined;
}>(
  '../modules/*/index.ts',
  { eager: true },
);

// Views and aspect editors are loaded when they are first needed. Convention:
// one `*View.tsx` or `*Dashboard.tsx` per module, and `AspectEditor.tsx`.
type Loader = () => Promise<Record<string, unknown>>;

const viewLoaders = import.meta.glob<Record<string, unknown>>([
  '../modules/*/*View.tsx',
  '../modules/*/*Dashboard.tsx',
]);

const editorLoaders = import.meta.glob<Record<string, unknown>>('../modules/*/AspectEditor.tsx');

function lazyExport<P extends object>(load: Loader, pick: (key: string) => boolean): React.FC<P> {
  return React.lazy(async () => {
    const module = await load();
    const found = Object.entries(module).find(([key]) => pick(key));
    if (!found) throw new Error(t('The module has no matching component.'));
    return { default: found[1] as React.FC<P> };
  }) as unknown as React.FC<P>;
}

/**
 * Discover and register all tools from their manifest.json files.
 * Called once during app bootstrap.
 */
export function discoverAndRegisterTools(): void {
  for (const [manifestPath, rawManifest] of Object.entries(manifests)) {
    // Handle both { default: {...} } and direct object forms
    const manifest: ToolManifest =
      (rawManifest as { default?: ToolManifest }).default ?? (rawManifest as ToolManifest);

    if (!manifest?.id) {
      console.warn(`[registry] Invalid manifest at "${manifestPath}", skipping.`);
      continue;
    }

    // Extract module folder name: ../modules/<folder>/manifest.json → <folder>
    const folderMatch = manifestPath.match(/\.\.\/modules\/([^/]+)\/manifest\.json/);
    if (!folderMatch) continue;
    const folder = folderMatch[1];

    // Find init function
    const initModule = moduleInits[`../modules/${folder}/index.ts`];
    const init = initModule?.init;

    const viewPath = Object.keys(viewLoaders)
      .filter((path) => path.startsWith(`../modules/${folder}/`))
      .sort()[0];
    if (!viewPath) {
      console.warn(`[registry] No view component found for module "${manifest.id}", skipping.`);
      continue;
    }
    const load = viewLoaders[viewPath]!;
    const component = lazyExport<ToolViewProps>(load, (key) => /(View|Dashboard)$/.test(key));

    // Resolve icon
    const icon = iconMap[manifest.icon] ?? FileText;

    registerTool({
      id: manifest.id,
      name: manifest.name,
      icon,
      component,
      preload: () => void load().catch((err) => console.warn('[registry] preload failed:', err)),
      shortcut: manifest.shortcut,
      entityTypes: manifest.entityTypes,
      init,
      manifest,
      renderSearchResult: initModule?.renderSearchResult,
      getEntityTitle: initModule?.getEntityTitle,
      getEntitySubtitle: initModule?.getEntitySubtitle,
    });

    // Phase B — Register aspect plugin if both the manifest declares one
    // AND the module ships an AspectEditor.tsx.
    if (manifest.aspect) {
      const editor = editorLoaders[`../modules/${folder}/AspectEditor.tsx`];
      if (editor) {
        registerAspectPlugin({
          type: manifest.aspect.type,
          label: manifest.aspect.label,
          toolId: manifest.id,
          icon,
          defaultData: manifest.aspect.defaultData,
          requiresToolInstance: manifest.aspect.requiresToolInstance,
          editorComponent: lazyExport<AspectEditorProps>(editor, (key) => key === 'AspectEditor' || key === 'default'),
        });
      } else {
        console.warn(
          `[registry] Module "${manifest.id}" declares aspect "${manifest.aspect.type}" but no AspectEditor.tsx was found.`,
        );
      }
    }
  }

  console.log(
    `[registry] Discovered ${_tools.size} tools, ${_aspectPlugins.size} aspect plugins`,
  );
}
