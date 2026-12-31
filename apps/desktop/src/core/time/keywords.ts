/** The classification keywords, saved in the config of the Time Intelligence tool. */
import { listToolRows, resolveToolInstance, updateToolConfig } from '@/core/toolInstances';
import { listByAspect, updateCore } from '@/core/entityStore';
import { eventBus } from '@/core/events';
import {
  DEFAULT_SCHOOL_KEYWORDS,
  DEFAULT_WORK_KEYWORDS,
  parseTimeLogDescription,
  setSchoolKeywords,
  setWorkKeywords,
} from './logParser';
import type { TimeLogAspectData } from '@syncrohws/shared-types';

export interface Keywords {
  school: string[];
  work: string[];
}

function use(keywords: Keywords): void {
  setSchoolKeywords(keywords.school);
  setWorkKeywords(keywords.work);
}

/** Take over the keywords of the open workspace, or the defaults. */
export async function loadKeywords(): Promise<Keywords> {
  let keywords: Keywords = { school: DEFAULT_SCHOOL_KEYWORDS, work: DEFAULT_WORK_KEYWORDS };
  for (const row of await listToolRows('time-intelligence')) {
    const saved = (JSON.parse(row.config || '{}') as { keywords?: Keywords }).keywords;
    if (saved) {
      keywords = saved;
      break;
    }
  }
  use(keywords);
  return keywords;
}

export async function saveKeywords(keywords: Keywords, toolInstanceId?: string): Promise<void> {
  // Where they are saved already, or they would be read from the old place.
  const rows = await listToolRows('time-intelligence');
  const saved = rows.find((r) => 'keywords' in (JSON.parse(r.config || '{}') as object));
  const id = saved?.id ?? (await resolveToolInstance('time-intelligence', toolInstanceId));
  await updateToolConfig(id, { keywords });
  use(keywords);
}

export interface BucketChange {
  id: string;
  tags: string[];
}

/** Time logs whose bucket differs from what the current keywords give. */
export async function planRebucket(): Promise<BucketChange[]> {
  await loadKeywords();
  const changes: BucketChange[] = [];
  for (const { core, aspect } of await listByAspect('time_log')) {
    const own = core.tags.filter((t) => !t.startsWith('bucket:'));
    const { project } = aspect.data as Partial<TimeLogAspectData>;
    const text = [project ? `[${project}]` : '', core.title, ...own.map((t) => `#${t}`)].join(' ').trim();
    const bucket = `bucket:${parseTimeLogDescription(text).bucket}`;
    const current = core.tags.filter((t) => t.startsWith('bucket:'));
    if (current.length === 1 && current[0] === bucket) continue;
    changes.push({ id: core.id, tags: [...own, bucket] });
  }
  return changes;
}

export async function applyRebucket(changes: BucketChange[]): Promise<void> {
  for (const { id, tags } of changes) await updateCore(id, { tags });
}

eventBus.on('workspace:switched', () => {
  void loadKeywords().catch((err) => console.warn('[time-intelligence] keywords load failed:', err));
});
