/** The flat shape of a time log that the list, the reports and exports use. */
import type { AspectWithCore } from '@/core/entityStore';
import type { TimeLogAspectData } from '@syncrohws/shared-types';

export interface TimeLogPayload {
  description: string;
  start: string;
  end: string | null;
  duration_seconds: number | null;
  window_title: string;
  billable: boolean;
  hourly_rate_cents: number;
  project: string;
  manual: boolean;
}

export interface TimeLogItem {
  id: string;          // core entity id
  aspectId: string;    // aspect id
  /** Set when the log hangs directly on a project (or an entry). */
  projectId: string | null;
  tags: string[];
  payload: TimeLogPayload;
  created_at: string;
  updated_at: string;
}

export function toItem(row: AspectWithCore): TimeLogItem {
  const d = row.aspect.data as Partial<TimeLogAspectData>;
  return {
    id: row.core.id,
    aspectId: row.aspect.id,
    projectId: row.core.parent_id,
    tags: row.core.tags,
    payload: {
      description: row.core.title,
      start: d.start ?? row.core.created_at,
      end: d.end ?? null,
      duration_seconds: d.duration_seconds ?? null,
      window_title: d.window_title ?? '',
      billable: d.billable ?? false,
      hourly_rate_cents: d.hourly_rate_cents ?? 0,
      project: d.project ?? '',
      manual: d.manual ?? false,
    },
    created_at: row.core.created_at,
    updated_at: row.core.updated_at,
  };
}

/** New start and end with the matching duration; null if the end is before the start. */
export function timesPatch(start: string, end: string | null): Pick<TimeLogPayload, 'start' | 'end' | 'duration_seconds'> | null {
  if (!end) return { start, end: null, duration_seconds: null };
  const seconds = Math.floor((new Date(end).getTime() - new Date(start).getTime()) / 1000);
  return seconds >= 0 ? { start, end, duration_seconds: seconds } : null;
}

export { formatDuration } from '@/lib/duration';
