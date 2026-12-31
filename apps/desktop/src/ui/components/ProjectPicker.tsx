/** Choosing the project of an entry, everywhere with the same control. */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { eventBus } from '@/core/events';
import { getProjectOf, setProject } from '@/core/projects';
import { isShared } from '@/core/shareLinks';
import { useProjects } from '@/ui/hooks/useProjects';
import { cn } from '@/lib/utils';

export const SHARED_TEXT = t('This entry becomes visible to people with the share link.');

/** Shown when the chosen project has a share link. */
export function SharedNotice({ projectId }: { projectId: string | null }): React.ReactElement | null {
  const [shared, setShared] = React.useState(false);
  React.useEffect(() => {
    let stale = false;
    setShared(false);
    if (projectId) {
      void isShared(projectId)
        .then((yes) => !stale && setShared(yes))
        .catch((err) => reportError(t('The share settings could not be loaded'), err));
    }
    return () => {
      stale = true;
    };
  }, [projectId]);
  return shared ? (
    <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
      {SHARED_TEXT}
    </p>
  ) : null;
}

/** A select of all projects, for entries that are not stored yet. */
export function ProjectSelect({
  value,
  onChange,
  className,
  autoFocus,
  onBlur,
}: {
  value: string | null;
  onChange: (projectId: string | null) => void;
  className?: string;
  autoFocus?: boolean;
  onBlur?: () => void;
}): React.ReactElement {
  const projects = useProjects(value);
  return (
    <div>
      <select
        aria-label={t('Project')}
        autoFocus={autoFocus}
        onBlur={onBlur}
        className={cn('h-8 max-w-full rounded-md border border-border bg-background px-2 text-xs', className)}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
      >
        <option value="">{t('No project')}</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title || t('Untitled Project')}
          </option>
        ))}
      </select>
      <SharedNotice projectId={value} />
    </div>
  );
}

/** The project of a stored entry; choosing another one saves it at once. */
export function useProjectOf(entityId: string): string | null {
  const [projectId, setProjectId] = React.useState<string | null>(null);
  React.useEffect(() => {
    let stale = false;
    const load = (): void =>
      void getProjectOf(entityId)
        .then((id) => !stale && setProjectId(id))
        .catch((err) => reportError(t('The projects could not be loaded'), err));
    load();
    eventBus.on('core:updated', load);
    eventBus.on('sync:applied', load);
    return () => {
      stale = true;
      eventBus.off('core:updated', load);
      eventBus.off('sync:applied', load);
    };
  }, [entityId]);
  return projectId;
}

function save(entityId: string, projectId: string | null): void {
  void setProject(entityId, projectId).catch((err) =>
    eventBus.emit('notification:show', {
      title: t('The project could not be set'),
      body: err instanceof Error ? err.message : String(err),
      type: 'error',
    }),
  );
}

export function ProjectPicker({ entityId, className }: { entityId: string; className?: string }): React.ReactElement {
  const projectId = useProjectOf(entityId);
  return <ProjectSelect value={projectId} onChange={(id) => save(entityId, id)} className={className} />;
}

/**
 * For cards and rows: shows the project name and turns into a select on click,
 * so that long lists stay light. `name` is what the list already knows.
 */
export function ProjectChip({
  entityId,
  projectId,
  name,
}: {
  entityId: string;
  projectId: string | null;
  name?: string;
}): React.ReactElement {
  const [editing, setEditing] = React.useState(false);
  // Clicks and drags stay here: the card below opens or moves otherwise.
  const stop = (e: React.SyntheticEvent): void => e.stopPropagation();
  return (
    <span onClick={stop} onPointerDown={stop} onKeyDown={stop} className="inline-block max-w-full">
      {editing ? (
        <ProjectSelect
          autoFocus
          value={projectId}
          onBlur={() => setEditing(false)}
          onChange={(id) => {
            save(entityId, id);
            setEditing(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="max-w-full truncate rounded border border-dashed border-border px-1.5 text-xs text-muted-foreground hover:bg-accent"
          title={t('Change project')}
        >
          {projectId ? (name ?? t('Project')) : t('+ project')}
        </button>
      )}
    </span>
  );
}
