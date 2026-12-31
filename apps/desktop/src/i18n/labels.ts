/** Names of tools and kinds of entries, in the language of the app. */
import { t } from '@/i18n';

export function aspectLabel(type: string): string {
  const labels: Record<string, string> = {
    task: t('Task'),
    note: t('Note'),
    calendar_event: t('Event'),
    time_log: t('Time log'),
    bookmark: t('Bookmark'),
    habit: t('Habit'),
    pomodoro_session: t('Pomodoro'),
    project: t('Project'),
    canvas_document: t('Drawing'),
    file: t('File'),
    general: t('Entry'),
  };
  return labels[type] ?? type;
}

export function toolName(id: string, fallback = id): string {
  const names: Record<string, string> = {
    analytics: t('Analytics'),
    bookmarks: t('Bookmarks'),
    calendar: t('Calendar'),
    canvas: t('Canvas'),
    'file-manager': t('Files'),
    habits: t('Habits'),
    notes: t('Notes'),
    pomodoro: t('Pomodoro'),
    projects: t('Projects'),
    tasks: t('Tasks'),
    'time-intelligence': t('Time insights'),
    'time-tracker': t('Time Tracker'),
  };
  return names[id] ?? fallback;
}

export function toolDescription(id: string, fallback = ''): string {
  const texts: Record<string, string> = {
    analytics: t('Charts from your own tables and from your entries.'),
    bookmarks: t('Keep web links with tags, ready to find again.'),
    calendar: t('Events, planned tasks and tracked time by day, week and month.'),
    canvas: t('Draw boards freely with shapes, arrows and images.'),
    'file-manager': t('Store files with your entries and open them on any device.'),
    habits: t('Tick off daily or weekly habits and see your streaks.'),
    notes: t('Write notes with formatting, checklists and links.'),
    pomodoro: t('Work in focused rounds with breaks in between.'),
    projects: t('Collect tasks, notes, events and time in one project.'),
    tasks: t('Plan work on boards with columns, priorities and due dates.'),
    'time-intelligence': t('See where your time goes, with automatic categories.'),
    'time-tracker': t('Track how long you work on something and report it.'),
  };
  return texts[id] ?? fallback;
}
