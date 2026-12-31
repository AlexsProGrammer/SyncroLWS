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
  payload: TimeLogPayload;
  created_at: string;
  updated_at: string;
}

export function toItem(row: AspectWithCore): TimeLogItem {
  const d = row.aspect.data as Partial<TimeLogAspectData>;
  return {
    id: row.core.id,
    aspectId: row.aspect.id,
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

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}
